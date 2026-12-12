# Single sign-on plan

Drafted **2026-12-11**; decisions settled with the owner on 2026-12-11 (see
[Decisions](#decisions)). Status: **phase 1 complete**: implemented, deployed 2026-12-11
(`378f13fa`, `ddcf6b0a`, `c8085afe`) and live-verified by the owner on 2026-12-12 at
`https://auth.jpk.sh`. Phases 2 and 3 not started.

## Goal

Let the owner's web apps share one sign-in, with permissions administered in one place. OWG
becomes an OpenID Connect provider:

- Accounts, groups, passwords and second steps stay in OWG.
- The owner's own landing page shows the sign-in screens. OWG checks what is typed there and
  issues the tokens.
- Signing in once lets a person into every app they are allowed: the landing page, the OWG
  console, the owner's own apps and off-the-shelf apps such as Gitea.
- What each person may do in each app is granted to groups on the existing Groups page.

## Where things stand

What exists and stays:

- **The account authority.** Turnstile owns accounts, groups, abilities, password checking,
  the second step (TOTP), forced password changes and sign-in throttling.
  `Users.sign_in` in [loadcoach/users.py](../loadcoach/users.py) raises `SignInRefused`
  codes such as `password_change`, `second_step_setup`, `code_required`, `code_wrong` and
  `throttled` (429). The route is `/loadcoach/sign-in` in
  [turnstile/accounts.py](../turnstile/accounts.py).
- **Sessions are keys.** A sign-in returns an ordinary API key that expires after the group's
  `session_hours`. The `keys` table keeps `via`, the app account it was made through. Through
  `limited()` in [loadcoach/groups.py](../loadcoach/groups.py), such a session can do no more
  than both the person and the app's account may. My account → Sessions lists and revokes
  them (`note_session`, `sign_out`).
- **Stable identity.** Each account has an `identity` that survives a rename
  (`users.identity`, `by_identity`). Telephone and personal records already key on it.
- **Console sign-in.** Weightroom's sign-in form ([weightroom/app.py](../weightroom/app.py)
  `sign_in`) passes the name and password to Turnstile using its own key, which holds
  `sign-in`. It also passes the browser's address as `x-loadcoach-from`, which Turnstile
  believes only from that key. The session key then lives in an HttpOnly cookie on the
  console's host.
- **Ability namespaces.** Abilities starting with `front-` belong to the control node and pass
  through LoadCoach untouched (`FRONT_PREFIX`). App abilities can follow the same pattern.
- **Signing.** `cryptography` is already a dependency. JWT signing (RS256) and JWKS need no
  new library.
- **Recording.** The Event log (`log.add`) and Alerts ([weightroom/alerts.py](../weightroom/alerts.py))
  already record and raise security episodes.

Gaps:

| Gap | Where |
|---|---|
| Apps sign people in by posting their password to Turnstile with a key holding `app-sign-in`, so every app handles passwords | `sign_in` in [turnstile/accounts.py](../turnstile/accounts.py) |
| The voice gateway's `app-sign-in` is really "may make phone sessions for callers", but shares the name | [turnstile/phone_store.py](../turnstile/phone_store.py), [turnstile/telephone.py](../turnstile/telephone.py), [scripts/install-suite-support.py](../scripts/install-suite-support.py) |
| No OpenID Connect endpoints, signing keys, app registry, authorization codes or refresh tokens | — |
| A console sign-in lasts only on the console's own host; nothing is shared with other apps | weightroom `welcome()` cookie |
| Sessions record the app (`via`), not a browser sign-in shared by several apps | `keys` table, [db/schemas.py](../db/schemas.py) |
| Accounts have no email address for apps that need one (Gitea links accounts by email). `notify_email` is a personal, unverified notification preference | [loadcoach/preferences.py](../loadcoach/preferences.py) |
| Abilities are OWG's own; apps cannot declare theirs | `ABILITIES` in [loadcoach/groups.py](../loadcoach/groups.py) |

## Design

### Addresses

| Host | Served by | What it does |
|---|---|---|
| `auth.<domain>` (the **issuer**) | Weightroom, on a host it recognises, reverse-proxied with TLS | Discovery, JWKS, authorize, token, userinfo, end session, the shared sign-in cookie, the consent page and the fallback sign-in form. Weightroom relays every decision to Turnstile, as it does for sign-in today. |
| `owg.<domain>` | Weightroom | The console. It is an OpenID Connect app of the issuer. |
| `<landing page>` | The owner's Python backend | The sign-in screens, invites and self-service. It is an OpenID Connect app of the issuer, and also the registered **sign-in page**. |
| App hosts | Each app | Ordinary OpenID Connect apps. |

New settings (catalogue-backed, in a Single sign-on settings group):
- `issuer`: the public HTTPS address of the auth host; empty turns single sign-on off;
- `sign_in_page`: the landing page's sign-in address;
- `sign_in_page_health`: the landing page's health address;
- access, ID-token and authorization-code lifetimes.

Turnstile owns all the state: apps, codes, sessions, refresh tokens and signing keys. It is
kept in the control-node accounts database through new migrations in
[db/schemas.py](../db/schemas.py).

### Shared sign-in (the SSO session)

- **New table `sso_sessions`:** a hash of the cookie secret, `identity`, created, expires,
  `remember`, second step done, address, user agent and last seen.
- **The cookie:** `owg_sso` on the auth host only. It is host-only, `Secure`, `HttpOnly` and
  `SameSite=Lax`.
- **Lifetime:** the group's `session_hours`, or `remember_days` when "keep me signed in" was
  ticked.
- **App sessions:** every app session made from it is an ordinary key in `keys`, with
  `via` = the app's account and a new `sso` column pointing at the SSO session.
- **Revoking:** revoking the SSO session (sign-out, My account → Sessions, an administrator,
  disabling the account or a password change) deletes its keys and refresh tokens. Each app
  notices at its next refresh, within the access-token lifetime.

### Signing in: the login challenge

1. An app redirects to `/oauth/authorize` with `client_id`, `redirect_uri`, `scope`, `state`,
   `nonce` and PKCE (`code_challenge`, S256).
2. Turnstile validates the request:
   - the app is registered and enabled;
   - the redirect address matches exactly;
   - PKCE is present;
   - the scopes are known.

   Errors that cannot safely go back to the app show on the auth host.
3. With a valid `owg_sso` cookie, and no `prompt=login` or exceeded `max_age`, it goes on to
   step 6. With `prompt=none` and no session, it answers `login_required` to the app.
4. Otherwise Turnstile creates a single-use **login challenge**, kept 10 minutes. Weightroom
   then checks `sign_in_page_health` (1.5 s timeout, result cached 10 s):
   - **Healthy:** redirect to `sign_in_page?challenge=…`.
   - **Unhealthy, or no sign-in page configured:** show OWG's own sign-in form on the auth
     host. This reuses the console's `sign_in.html` and its steps.
5. The landing page's backend calls the challenge API (below) with its own key, which holds
   the new `sign-in-page` ability. It passes what the person typed and their address. Turnstile
   runs `Users.sign_in` unchanged, so throttling, the second step, forced password changes and
   the event log apply as they do today. On success it accepts the challenge and answers with
   the address to send the browser to: `/oauth/authorize/resume?challenge=…`.
6. On the auth host, resume sets `owg_sso` if it is new. It checks that the person's group is
   among the app's **allowed groups**, refusing with a clear page and the OIDC error
   `access_denied` if not. If the app is not marked **trusted** and this person has not yet
   consented to these scopes, it shows the consent page.
7. It issues a single-use authorization code (60 s) and redirects back to the app.
8. The app exchanges the code at `/oauth/token`:
   - Confidential apps authenticate with `client_secret_basic` or `client_secret_post`.
   - Public apps prove PKCE only.

   The answer carries the access token, the ID token and a refresh token.

The consent page is OWG's, on the auth host. Withdrawing consent is in My account.

### Tokens

| Token | What it is | Lifetime |
|---|---|---|
| Access token | An ordinary OWG session key (`via` = app account, `sso` = session, new `scope` column) | 5 minutes (setting) |
| ID token | JWT, RS256, signed by the issuer key. Claims `iss`, `sub` (stable `identity`), `aud`, `exp`, `iat`, `auth_time`, `nonce`, `amr` (`pwd`, plus `otp` when the second step was used), `sid`, plus the profile and app claims | 5 minutes |
| Refresh token | Opaque and rotating; a hash is stored with its family. Reusing a spent one revokes the whole SSO session | Until the SSO session ends |

Because the access token is an OWG key, `/oauth/userinfo` and OWG's own routes accept it, and
every current check applies: revocation, Sessions, limits and the event log.

**Scopes:**
- `openid`: always requested.
- `profile`: `preferred_username`, `name`.
- `email`: `email`, `email_verified`.
- `groups`: the group claim, as the app's claim rules say.
- `owg-models`: lets the access token call `/v1` and the MCP listener. It is granted only if
  the app's registration allows it and the person's group can use models. Requests are then
  limited by both the person and the app account (`limited()`).
- `owg-account`: lets the landing page change the person's own password and second step.
  Only the registered sign-in page may ask for it.

**Enforcing scopes:** a key without `owg-models` is refused on `/v1/*`, `/loadcoach/*` model
routes and MCP with 403 `scope_missing`. Enforcement goes beside `AppView` in
[turnstile/app_view.py](../turnstile/app_view.py).

**Email:** a new administrator-set account field. `email_verified` is true only because an
administrator entered it. It is not taken from the personal `notify_email` preference.

**Signing keys:**
- RSA 3072, kept in the keys folder with owner-only permissions.
- JWKS publishes the current and previous keys.
- Rotation: by command, or every 90 days, keeping the old key for a day after its last token.

### Registered apps

An app is an OWG account with a sign-in registration (new table `sso_apps`, keyed by the
account's identity):

- display name, enabled;
- kind: `confidential` (secret hash, shown once, can be regenerated) or `public` (PKCE only,
  no secret);
- redirect addresses and sign-out return addresses, matched exactly;
- **trusted** (skips consent);
- **sign-in page** (exactly one app may be the sign-in page; it gets the `owg-account` scope
  and the challenge API);
- **allowed groups**;
- **allows `owg-models`**;
- **claim rules** (phase 2);
- **declared abilities** (phase 2).

The account's own group still caps what sessions through it can do, as `via` does today.
Registrations are edited on the account's page under Users, for accounts with the new
`sso-app` kind marker. The page reuses `form_section`, `credential_input`/`credential_state`
for the secret and the shared two-click confirmation.

Weightroom's console is a built-in trusted, confidential app named `owg-console`. Its code
exchange is an internal Turnstile call made with weightroom's own key, never over the public
token endpoint.

### The console

- **Its form starts the shared session.** A successful form sign-in (`sign-in` key, as today)
  also creates an SSO session. Turnstile returns a one-time **adopt ticket** (30 s). Weightroom
  redirects the browser through `auth.<domain>/sso/adopt?ticket=…&next=…`, which sets
  `owg_sso` and returns to the console. If `issuer` is empty, the console behaves exactly as
  today.
- **Signs in silently.** A full-page GET without a console cookie first redirects to the
  authorize endpoint with `prompt=none`. On `login_required` it shows its own form, with the
  original `next` kept. Background HTMX and polling requests never redirect.
- **Sign-out** ends the SSO session (RP-initiated logout at the issuer's `end_session` route),
  then clears the console cookie.
- **Admin recovery is unchanged.** Signing in on the control node itself (loopback) still
  works without the landing page.

### Challenge, invite and self-service API (for the sign-in page)

All routes need the sign-in page's key, which holds `sign-in-page`. All take
`x-loadcoach-from` and `x-loadcoach-agent`, believed from that key only.

| Route | Does |
|---|---|
| `GET /owg/sso/challenges/{id}` | App display name, whether it is trusted, requested scopes, `login_hint`, whether "keep me signed in" is offered (group `remember_days` > 0 is known only after the name, so the answer says whether it is enabled anywhere) |
| `POST /owg/sso/challenges/{id}/sign-in` | `{name, password, code?, new_password?, remember?}`. Errors are the same codes and bodies as `/loadcoach/sign-in`, including `secret`/`uri` for second-step setup and `Retry-After` on 429. Success: `{redirect_to}` |
| `POST /owg/sso/challenges/{id}/cancel` | Returns `access_denied` to the app |
| `GET /owg/sso/invites/{token}` | Account name and the password policy (phase 2) |
| `POST /owg/sso/invites/{token}` | `{password, code?}` sets the first password, and sets up the second step if the group requires it. Answers like a sign-in, so the person goes straight on to the app (phase 2) |

Self-service uses the person's own access token with `owg-account`. The landing page signs
itself in as an ordinary app:
- `POST /owg/account/password`: `{password, new_password}`;
- `POST /owg/account/second-step`: start, confirm or remove, with the current password.

These call the existing password and TOTP code in `Users`. A password change ends the
person's other SSO sessions, as it ends other sessions today.

### App abilities and claims (phase 2)

- **Declared abilities:** an app declares abilities such as `edit` and `share`. In OWG they
  are named `app.<app>.<ability>` under a new `APP_PREFIX` beside `FRONT_PREFIX`.
  `parse_group` accepts them only for registered apps. Removing an app removes its abilities
  from groups.
- **The Groups page** shows each app's abilities as an extra category in the existing ability
  ticks ([abilities.html](../weightroom/pages/abilities.html), categories in
  [user_parts.html](../weightroom/pages/user_parts.html)).
- **Claim rules** are an ordered list per app. Each rule sets:
  - a claim name (for example `groups` or `roles`);
  - a source: OWG group name, the app's abilities (without prefix), or a fixed value;
  - an optional value mapping (for example group `admin` → `Administrators`);
  - whether the claim goes in the ID token, userinfo or both.

  The default rules are `groups` (group name) and `roles` (the app's abilities). Rules are
  validated on save, and reserved claims (`sub`, `iss`, `aud`, …) are refused.
- **Freshness:** claims are recomputed at every refresh and at userinfo, so a changed
  permission reaches each app within the access-token lifetime.

### Removing password passing

- `/loadcoach/sign-in` accepts only weightroom's `sign-in` key and loopback callers. An
  `app-sign-in` key gets 403 with a message naming single sign-on.
- `app-sign-in` moves to `RETIRED`. A database migration grants **`phone-sessions`** where the
  voice gateway held `app-sign-in`. This covers the `voice-gateway` account's own abilities,
  the `install-suite-support.py` defaults and any group whose members are the gateway.
  Other holders lose it and get an Event log entry plus a one-time notice on the Users page,
  telling the administrator to register them as sign-in apps.
- `phone_store.scope_session` and `telephone.py` check `phone-sessions`.
- `limited()` and `via` are unchanged; SSO sessions use them.
- `OWN_KEY` and `PROGRAM_KEY` in [turnstile/accounts.py](../turnstile/accounts.py) gain
  `sign-in-page` and `phone-sessions`, and lose `app-sign-in`. The own-key list in
  `user_parts.html` and the CLI help in [loadcoach/cli.py](../loadcoach/cli.py) follow.

### Records

**Event log** entries, kind `sso`:
- `signed-in` (with app and `via sign-in page`, `console` or `fallback`);
- `refused` (with code);
- `consented`, `consent-withdrawn`;
- `token-refused` (bad code, PKCE mismatch, reused refresh token);
- `signed-out`, `session-revoked`;
- `app-registered`, `app-changed`, `secret-regenerated`;
- `invite-created`, `invite-used`.

These are searchable through the existing allowlisted fields
([loadcoach/event_filters.py](../loadcoach/event_filters.py)).

**Sessions:**
- My account → Sessions shows each SSO session with its device, address, "keep me signed in"
  and the apps signed in through it.
- Revoking a session ends all of them.
- The Users page shows the same, for administrators.

**Alerts** (phase 3): two new detections:
- repeated refusals for one account or from one address past a threshold within a window;
- refresh-token reuse.

Each raises an episode with evidence links to the Event log.

### Discovery and documentation

- `/.well-known/openid-configuration` publishes:
  - the endpoints;
  - `response_types_supported: ["code"]`;
  - `grant_types_supported: ["authorization_code", "refresh_token"]`;
  - `code_challenge_methods_supported: ["S256"]`;
  - `id_token_signing_alg_values_supported: ["RS256"]`;
  - the scopes and claims;
  - `token_endpoint_auth_methods_supported`;
  - `end_session_endpoint`.
- Not offered: implicit and hybrid flows, the password grant, and dynamic registration.
- The `/oauth/*` and `/owg/sso/*` / `/owg/account/*` routes are client-facing, so the
  [app-builder brief](guide/api/app-builder.md) documents them in the same commits, and
  `tests/test_api_guide.py` covers them.
- The weightroom-internal adopt and relay routes go in `NOT_FOR_APPS`.
- **The app-builder brief gets a "Sign people in with single sign-on" section.** The brief is
  handed whole to outside developers and AI agents, so this section alone must be enough to
  add OWG sign-in to an app. It covers:
  - what to ask the administrator for: client ID, secret (or public with PKCE), the redirect
    addresses to register, the allowed groups and scopes;
  - the discovery address, and that an OpenID Connect library should be configured from it;
  - the authorization-code flow with PKCE, `state` and `nonce`;
  - each scope and the claims it brings, including per-app claim rules and app abilities;
  - checking the ID token, using userinfo, and refreshing (with rotation, and that a reused
    refresh token ends the sign-in);
  - calling `/v1` with the access token under `owg-models`, and `scope_missing`;
  - `prompt=none` for silent sign-in, and RP-initiated sign-out;
  - every error the app can receive, with what to do.

  A separate part covers building a sign-in page: the challenge, invite and self-service
  routes, the headers it must send, and each sign-in error code with the screen to show.
  The brief is updated in the same commit as each of these routes, phase by phase, and the
  password-passing sign-in is removed from it in phase 1.
- New guides:
  - `docs/guide/administration/single-sign-on.md`: set up the issuer, the proxy, the sign-in
    page and apps;
  - `docs/guide/api/sign-in-page.md`: building a sign-in page against the challenge API.
- [authentication.md](guide/api/authentication.md) changes to describe single sign-on
  alongside API keys.

## Phases

Each phase ends with:
- the tests and `scripts/docs-coverage.py`;
- for UI, the component audit in `tests/test_ui_consistency.py` and the browser checks;
- a deployment through `owg update; owg restart`;
- the live verification listed for it.

### Phase 1: the provider, the console, the landing page, no more password passing

**Complete, 2026-12-12.** The owner signed in through the landing page to the console and an
app, and signing out of one ended the other. The telephone test call did not apply: the control
node has no telephone gateway account, so `phone-sessions` is covered by the migration tests
only. The sign-in page's walk-through is [sign-in-page.md](guide/api/sign-in-page.md), beside
the brief's exact reference.

1. Migrations: `sso_sessions`, `sso_apps`, `sso_consents`, `sso_codes`, `sso_challenges`,
   `sso_refresh`, `keys.sso`, `keys.scope`, `users.email`.
2. Signing keys and JWKS, discovery, and the issuer settings group.
3. The authorize flow with PKCE, the login challenge, the fallback form on the auth host, the
   health check, consent for apps that aren't trusted, and allowed groups.
4. The token endpoint (code and refresh, rotation with reuse detection), userinfo,
   end_session, the `openid profile email groups owg-models owg-account` scopes and their
   enforcement.
5. The challenge API and the `sign-in-page` ability. Self-service password and second-step
   routes.
6. The console as `owg-console`: shared session from its form, silent sign-in, single
   sign-out.
7. App registration on the Users page (no abilities or claim rules yet; `groups` defaults).
8. Removal of password passing, and migration of `app-sign-in` → `phone-sessions`.
9. Event log entries, and Sessions per app in My account and Users.
10. The brief, the guides and the authentication guide.

Tests:
- the authorize flow end to end against a test app (PKCE, wrong redirect, replayed code,
  `prompt=none`, `max_age`);
- the challenge flow through each `SignInRefused` code, throttling, and forged
  `x-loadcoach-from` from a non-sign-in-page key;
- refresh rotation and reuse;
- scope enforcement on `/v1`;
- revocation reaching app keys;
- console silent sign-in, and that HTMX requests never redirect;
- the health-check fallback;
- telephone calls still working after the ability migration;
- `app-sign-in` refused.

Live verification:
- the owner sets up the auth subdomain on the reverse proxy and registers the landing page;
- one full sign-in from the landing page into the console and one of the owner's apps;
- sign-out from one ending the other;
- a telephone test call through `scripts/voice-phone-check.py`.

### Phase 2: permissions, "keep me signed in", invites

1. Declared app abilities, `APP_PREFIX`, and their category on the Groups page.
2. Claim rules per app, with validation, a preview of the claims for a chosen person, and
   recomputation at refresh.
3. The `remember_days` group setting (default 30, 0 hides the tick), honoured by the challenge
   API and the fallback form.
4. Invites: an administrator creates a one-time link (7 days by default) for a new or
   password-less account from the Users page and copies it. The landing page completes it
   through the invite routes.

Live verification: a group change reaches a signed-in app within 5 minutes; an invite creates
a working account through the landing page.

### Phase 3: off-the-shelf apps, Alerts, hardening

1. Gitea verification: register Gitea as a confidential app, map `groups` to Gitea's
   admin/restricted group claims, and check sign-in, account linking by email, and sign-out.
   The tested configuration goes in the administration guide.
2. The Alerts detections for repeated refusals and refresh-token reuse.
3. Scheduled signing-key rotation, and the administration commands
   (`owg sso rotate-keys`, `owg sso revoke <account>`).
4. A security review of the whole flow against the OAuth 2.0 Security Best Current Practice
   (RFC 9700): open redirects, mix-up, CSRF on the consent and fallback forms, clickjacking
   headers on the auth host, and timing of secret comparisons.

## Decisions

Settled with the owner, 2026-12-11:

| Question | Decision |
|---|---|
| Provider | OWG (Turnstile) is the OpenID Connect provider; users stay administered in OWG |
| Apps | The owner's own web apps, off-the-shelf apps (verify with Gitea), and the OWG console. Home Assistant is left out for now |
| Where people sign in | The owner's landing page (Python backend, same parent domain, public behind a TLS reverse proxy), through the login-challenge API. If its health check fails, OWG's own form on the auth host |
| Console | Keeps only its own form; signing in there starts the shared session. It signs in silently when a shared session exists |
| Issuer | A dedicated auth subdomain |
| Second step | Stays a per-group setting |
| Keep me signed in | A new per-group setting, default 30 days, 0 hides it |
| App registration | In the console |
| Consent | Only for apps not marked trusted |
| Public apps | Allowed, with PKCE |
| User identifier | `sub` is the stable OWG identity; the name goes in `preferred_username` |
| Permissions | Apps declare abilities, granted to groups; groups allowed per app; claims configurable per app |
| Freshness | Changes reach apps within minutes (short access tokens) |
| Model access | An access token calls `/v1` only with the `owg-models` scope, limited by the person and the app's account |
| Password passing (`app-sign-in`) | Removed in phase 1; the telephone gateway's use becomes `phone-sessions`, migrated automatically |
| Self-service | Invite links (the administrator copies them; no email) and changing one's own password and second step on the landing page |
| Outside accounts (Google, GitHub…) | Not now |
| Integration | The documented HTTP API only; no helper package |
| Records | Event log entries, sessions per app with revoke, Alerts |
| Delivery | Phased; each phase deployed and verified |

Decided while drafting, open to change:
- The consent page is OWG's, on the auth host; the landing page handles only sign-in.
- Access and ID tokens last 5 minutes.
- Signing uses RS256: every OpenID Connect app supports it.
- An administrator-set email field on accounts feeds the `email` claim, because Gitea links
  accounts by email.
- Single sign-out ends the SSO session at once. Other apps find out at their next refresh;
  there is no back-channel sign-out.
