<!--docs
title = "Build an app on the API"
summary = "One self-contained brief for a developer or AI coding agent: addresses, authentication, every client endpoint, request fields, responses, errors and headers."
order = 3
covers = []
-->
# Build an app on the API

This page is written to be handed, whole, to a developer or an AI coding agent building a client
application. It states the client contract of the endpoints an application calls. Operator and
inter-service routes are left out; the [generated endpoint inventory](/docs/api/custom) lists
every declared route.

## Rules for the builder {#app-rules}

- The model API is **OpenAI-compatible**. Use an OpenAI SDK or plain HTTP with the base URL
  below. Where this page says "OpenAI-shaped", the OpenAI request and response formats apply,
  narrowed by the fields listed here.
- **Never hard-code model names.** Call `GET /v1/models` at start-up and offer only what it
  returns. Each account sees only the models and roles it may use. A role name (for example
  `docs-help`) can be sent wherever a model name goes.
- Pick a model by its `capabilities` before calling an endpoint: chat models for chat and
  Responses, `embedding: true` models for embeddings, `rerank: true` models for reranking, and
  image, video or audio models for those endpoints. A model refuses work of another kind with 400.
- Unknown request fields are **refused, not ignored**, on Responses and on the image, video,
  audio, rerank, classifier, extraction, file and batch endpoints. Send only the fields listed for
  that endpoint. Chat, completions and embeddings are passed to the model's engine instead (see
  [Chat](#app-chat)).
- Every request field, query parameter and header an app may send is listed on this page. A name
  that is not listed here is not part of the client contract.
- Images, audio and video are sent **inline** (base64 or data URLs) or as multipart uploads.
  Remote URLs and server file paths are refused.
- Treat every non-2xx response as an error object, as described in [Errors](#app-errors). Do not
  blindly retry writes or paid work: check the record first.

## Addresses and authentication {#app-connect}

| Listener | Default address | Used for |
|---|---|---|
| Model API | `http://CONTROL_NODE:8442/v1` | Every `/v1/…` endpoint and the `/owg/…` application endpoints below |
| Tools (MCP) | `http://CONTROL_NODE:8443/mcp` | MCP clients; `/mcp/docs` for Documentation tools only |
| Web console | `http://CONTROL_NODE:8440` | People in a browser; `/owg/docs/…` documentation reads |

`CONTROL_NODE` is the control node's host name or address, printed by the installer and by
`owg status`. Compute nodes' own ports are private: always call the control node.

Where the operator has turned on TLS (`tls_host`), the same listeners also answer over HTTPS on
that address: a suite app on the control node uses `https://turnstile.suite.internal:8442/v1` and
`https://turnstile.suite.internal:8443/mcp`. Trust only the suite certificate authority's root
for it, and present the app's own suite certificate if the operator requires one
(`tls_require_client_certificate`). Paths, keys and answers are the same as over HTTP.

An operator may also publish the model API through a reverse proxy at a public HTTPS address (for
the suite, `https://api.jpk.sh/v1`). There only `/v1/…` and `/owg/…` answer; anything else is 404.
Repeated wrong keys from one address lock that address out for a while, and one key may make at
most `proxy_unsafe_per_minute` changes (POST, PUT, PATCH, DELETE) a minute: both answer 429
`rate_limited` with `Retry-After`. Use this address from devices and scripts; suite apps on the
control node keep using `turnstile.suite.internal`.

`GET /health` (`{"status": "ok"}`) and `GET /health/ready` need no key and never wake a compute
node. Readiness answers in the suite's health shape: `status` is `ok`, `degraded` or `down`
(HTTP 503 only for `down`), with `checks.database` and `checks.models`; a sleeping compute node is
`degraded` with `detail: "compute_asleep"`, and requests still wake it as usual. Where the suite's
events are configured, `checks.events` reports `events_delayed` or `events_stuck` when publishing
falls behind; it never makes readiness `down`. `checks.model_storage` is `degraded` with `detail:
"storage_unavailable"` while the control node cannot reach its model files; requests still work.

Send `Authorization: Bearer API_KEY` on every request. A key is created under
**My account → API keys** and carries its account's model access, abilities, spending limits and
sensitivity ceiling. Keep it in the app's configuration or secret store, never in source or logs.
A missing or invalid key returns 401 `Missing or wrong API key.` A client that cannot set
headers may put the key in the address as `?key=API_KEY` instead; prefer the header, because
addresses end up in logs and browser history.

Some features need an ability on the account: tool calls need `use-tools`, unlogged requests need
`unlogged`, and high priority needs `high`. The [abilities reference](/docs/system/abilities)
explains each one.

An app that people sign in to with their own openWeightGym account uses
[single sign-on](#app-sso) instead of asking for their password: it never sees one.

To send work to one named compute node, add `?node=NAME` to the URL, the `X-Suite-Node: NAME`
header, or a `"node"` field where an endpoint's fields list it. This works only where the
administrator allows callers to choose a destination; leave it out to let the server choose.

## Single sign-on {#app-sso}

openWeightGym is an **OpenID Connect provider**. People sign in once, on the administrator's
sign-in page or on the web console, and every app they are allowed into signs them in without
asking again. Accounts, groups, passwords and authenticators stay in openWeightGym. **An app never
sees a password**, and must never ask for one.

**What to ask the administrator for.** They register the app on **Users → the app's account →
Single sign-on**, and give you:

- the **issuer** address, for example `https://auth.example.com`;
- the **client ID** (`owg_…`) and, for an app with a server, the **client secret** (`owgs_…`,
  shown to them once). A browser, mobile or desktop app is registered as *public* and has no secret;
- confirmation of your exact **redirect addresses** and, optionally, where to go after sign-out.
  HTTPS is required, except `http://localhost` while developing;
- which **groups** may sign in to the app (an administrator can also give or take it away from
  single accounts), and whether it may use models for people (`owg-models`);
- optionally, what a launcher of the person's apps shows for it: a **home address** where it opens, an
  **icon address** (a picture, HTTPS) and a one-line **description** of at most 200 characters.

Use an OpenID Connect client library and configure it from
`ISSUER/.well-known/openid-configuration`. All of the following are on the issuer's address; while
single sign-on is switched off they answer 503 `temporarily_unavailable`, so retry later:

| Endpoint | Purpose |
|---|---|
| `GET /.well-known/openid-configuration` | Discovery: every address and option below |
| `GET /oauth/authorize` | Send the browser here to sign in |
| `POST /oauth/token` | Exchange a code or a refresh token for tokens (`application/x-www-form-urlencoded`) |
| `GET /oauth/userinfo` | The person's current claims, with `Authorization: Bearer ACCESS_TOKEN` (POST works too) |
| `GET /oauth/jwks` | The public keys ID tokens are signed with |
| `POST /oauth/revoke` | Revoke a refresh token (with all that came from it) or an access token, with the app's credentials |
| `GET /oauth/end-session` | Send the browser here to sign out (POST works too) |

Only the **authorization code flow** is offered, and **PKCE with `S256` is required** of every
app, with or without a secret. ID tokens are signed with `RS256`. The token endpoint accepts
`client_secret_basic`, `client_secret_post`, or `none` for a public app.

**Authorization request** (query parameters of `/oauth/authorize`):

| Parameter | Value |
|---|---|
| `client_id` | The client ID |
| `redirect_uri` | Exactly one of the registered redirect addresses |
| `response_type` | `code` |
| `scope` | Space-separated; must include `openid` |
| `code_challenge`, `code_challenge_method` | PKCE: base64url SHA-256 of a 43–128 character verifier, and `S256` |
| `state` | Recommended; returned unchanged (at most 512 characters) |
| `nonce` | Recommended; copied into the ID token (at most 512 characters) |
| `prompt` | Optional: `none` (never show anything), `login` (sign in again) or `consent` (ask again) |
| `max_age` | Optional: seconds since the person last typed their password; older asks again |
| `login_hint` | Optional: an account name, passed to the sign-in page (at most 512 characters) |

The browser comes back to `redirect_uri` with `code`, `state` and `iss`. Check that `state` is
yours and that `iss` equals the issuer. On failure it comes back with `error`,
`error_description`, `state` and `iss` instead:

| `error` | Meaning |
|---|---|
| `access_denied` | The person's group may not use this app or issue offline grants, or they declined or cancelled |
| `login_required` | `prompt=none`, and nobody is signed in |
| `consent_required` | `prompt=none`, and the issuer needs consent for the requested scopes or offline grant |
| `invalid_scope` | A scope that does not exist or that this app may not ask for |
| `invalid_request` | PKCE missing or not `S256`, or another malformed parameter |
| `unsupported_response_type` | `response_type` was not `code` |

An unknown client ID or an unregistered redirect address is never sent back to the app: the
issuer shows the error on its own page.

**Scopes and claims.** Claims come in the ID token and from userinfo.

| Scope | Claims and effect |
|---|---|
| `openid` | `sub`: the account's permanent identifier, unchanged when the account is renamed; use it as the user's key. Also `iss`, `aud`, `azp`, `exp`, `iat`, `auth_time`, `sid`, `amr` (`pwd`, plus `otp` when an authenticator code was used) and `nonce` |
| `profile` | `preferred_username` and `name`: the account name. It can change; do not key on it |
| `email` | `email` and `email_verified` (always `true`: an administrator entered it). Absent when the account has no address |
| `groups` | `groups`: a list with the account's openWeightGym group |
| `owg-models` | The access token also works as an API key on the model API, if the app is allowed it |
| `owg-account` | The registered sign-in page only: change the person's own password and authenticator |
| `owg-console` | openWeightGym's own console only (client ID `console`); any other app that asks for it is refused with `invalid_scope` |
| `offline_access` | Keep refreshing after shared sign-out. Requires **Allows offline access** on the app registration and a group that allows offline grants |

People are asked to agree to an app's scopes the first time, unless the administrator marked the
app as trusted.

**Token request fields:** `grant_type`, `code`, `redirect_uri`, `code_verifier`, `client_id`, `client_secret`, `refresh_token`, `scope`

`grant_type` is `authorization_code` (with `code`, `redirect_uri` and `code_verifier`) or
`refresh_token` (with `refresh_token`, and optionally a narrower `scope`). Send the client
credentials with HTTP Basic, or as `client_id` and `client_secret` in the form; a public app
sends `client_id` only. The answer, with `Cache-Control: no-store`:

```json
{"access_token": "lc_…", "token_type": "Bearer", "expires_in": 300, "refresh_token": "owgr_…", "id_token": "eyJ…", "scope": "openid profile groups"}
```

- A **code** works once, within 60 seconds. Using one twice ends the sign-in it came from.
- **Refresh tokens rotate**. Keep the new token and discard the old one. Serialize refreshes for
  the same sign-in. Using a spent refresh token revokes its offline grant or ends the entire
  shared sign-in for a session-bound token. On `invalid_grant`, sign the person in again.
- The **ID token** lasts five minutes. Check its signature against `/oauth/jwks` (by `kid`), and
  that `iss` is the issuer, `aud` is your client ID and `nonce` is yours. Its claims are as things
  stood when it was issued; refresh, or call userinfo, for the current ones.
- The **access token** lasts a few minutes (`expires_in`, five by default). Changes to the
  person's group or permissions, and revoked sign-ins, reach your app within that time.
  Userinfo answers 401 `invalid_token` once it has expired or been revoked.
- With **`owg-models`**, use the access token as the `Authorization: Bearer` key for everything
  else in this brief. It may do only what both the person and the app's own account may.
  Without that scope, the model API answers 403 with the code `scope_missing`.

**Offline access.** Include `offline_access` in the authorization request when the app needs to
refresh while the person is away. Untrusted apps ask for consent before issuing a new offline
grant after revocation or expiry. Trusted apps skip the consent screen. The group sets the
grant's lifetime from sign-in (90 days by default, 0 disables access). Refreshing does not extend
it. A new sign-in with `offline_access` replaces the previous grant for that person and app.
The grant ends on expiry, revocation in My account or Users, account disable or password change,
or when the registration is removed, disabled, or its offline option cleared. Use `/oauth/revoke`
with the app's refresh token to end the grant and its access tokens explicitly.

Token errors are OAuth-shaped, for example `{"error": "invalid_grant", "error_description": "…"}`:
`invalid_client` (401: unknown or disabled client, wrong secret), `invalid_grant` (a bad, used or
expired code or refresh token, a wrong `code_verifier`, or a person no longer allowed),
`invalid_scope`, `unsupported_grant_type` and `invalid_request`.

**Silent sign-in.** Send `prompt=none` to find out whether the person is already signed in: they
come straight back with a code, or with `login_required` or `consent_required`, without seeing a
page.

**Signing out.** Send the browser to
`ISSUER/oauth/end-session?id_token_hint=ID_TOKEN&post_logout_redirect_uri=ADDRESS&state=STATE`.
It ends the shared sign-in and immediately revokes its session-bound access and refresh tokens.
Offline grants persist through shared sign-out. The browser returns to
`post_logout_redirect_uri` with `state` if that address is registered for the app named by
`id_token_hint` or `client_id`; otherwise the issuer shows that the person is signed out. Other
apps are not told directly. They find out when their access token stops working or their refresh
fails, within the access-token lifetime.

**The person's apps.** `GET ISSUER/owg/sso/my-apps` lists the apps the person may sign in to, for
a launcher or an "other apps" menu. Send any access token from their sign-in (no extra scope is
needed), or the person's own API key, as `Authorization: Bearer`. It reflects the current
settings: their group's apps, with those given to or taken from them alone.

```json
{"apps": [
  {"client_id": "console", "title": "openWeightGym", "home": "https://owg.example.com/",
   "icon": "https://owg.example.com/icon.png", "description": "Models, chat and images", "sign_in_page": false},
  {"client_id": "owg_…", "title": "Kitchen", "home": "https://kitchen.example.com/",
   "icon": null, "description": null, "sign_in_page": false}
]}
```

The list is ordered by `title` and leaves out turned-off apps. `home`, `icon` (a picture's
address) and `description` (one line, at most 200 characters) are each `null` when the
administrator has not set them. `sign_in_page` marks the sign-in page itself, which a launcher on
it would leave out. The entry with `client_id` `"console"` is the OWG console, listed when the
administrator shows it to the person; it is not an OAuth client. 401 without a valid key or token.

### Building the sign-in page {#app-sso-page}

This part is only for the one app the administrator registers as **the sign-in page**: the page
where people type their name and password. Its server needs an account key with the
`sign-in-page` ability (`PAGE_KEY` below). Call these on the issuer's address, from the page's
server only, never from the browser.

1. openWeightGym sends the browser to the sign-in page's address with `?challenge=ID`. A challenge
   lasts ten minutes and is used once.
2. `GET ISSUER/owg/sso/challenges/{ID}` with `Authorization: Bearer PAGE_KEY` tells you what to
   show: `{"app": "Kitchen", "trusted": true, "scopes": ["openid", "profile"], "login_hint": null, "expires_in": 600}`.
   404 means it has run out or was used: tell the person to go back to the app.
3. Send what the person typed to `POST ISSUER/owg/sso/challenges/{ID}/sign-in`, with
   `X-LoadCoach-From` (the browser's IP address, as your reverse proxy saw it) and
   `X-LoadCoach-Agent` (the browser's `User-Agent`).
4. On 200 the answer is `{"redirect_to": "…"}`: send the browser there with a 303.

**Sign-in page sign-in fields:** `name`, `password`, `code`, `new_password`

Refusals use the error object in [Errors](#app-errors). Branch on `code` and show the next step:

| Status, `code` | Show |
|---|---|
| 401 `wrong` | "Wrong name or password", and the form again |
| 403 `second_step_setup` | The group requires an authenticator and none is set up. The body also has `secret` and `uri` (`otpauth://…`): show both, as text and as a QR code, then ask for a code. Send the name, password and `code` again |
| 403 `code_required`, `code_wrong` | Ask for the six-digit authenticator code or a recovery code; send it as `code` with the name and password (and `new_password`, if it was asked for) |
| 403 `passkey_required` | The account signs in with a passkey: offer it (below), or ask for a recovery code and send that as `code` |
| 403 `password_change` | The password was set by an administrator. Ask for a new one of at least `password_min_length` characters (in the body), twice, and send it as `new_password` with the name and password |
| 429 `throttled` | Too many failures from this address or for this name. Wait `Retry-After` seconds |
| 404 | The challenge ran out; go back to the app |
| 503 `second_step_unavailable` | The account needs an authenticator, but this server cannot read authenticator secrets now. Show `message` and "try again later" |
| 503 | Single sign-on is switched off or not answering; `message` says which. Show your own "try again later" |

**Passkeys.** When the challenge's answer has `"passkeys": true`, offer a passkey instead of the form:

1. `POST ISSUER/owg/sso/challenges/{ID}/passkey` (no body) answers `{"options": {…}}`, in the JSON form
   of WebAuthn's request options: binary values are base64url. Pass them to
   `navigator.credentials.get({publicKey: …})` in the browser, with `challenge` as bytes.
2. `POST ISSUER/owg/sso/challenges/{ID}/passkey/sign-in` with `{"credential": {…}}`, the browser's answer with
   its binary values as base64url (`id`, `rawId`, `type` and `response` with `clientDataJSON`,
   `authenticatorData`, `signature` and `userHandle`). 200 `{"redirect_to": "…"}`, as for a password.

Both take the same key and headers as the password call. 401 `passkey_wrong` means the passkey was not accepted:
show `message` and keep the form. 400 `passkey_unavailable` means passkeys cannot be used on this server.
A passkey stands for the password and the second step; the ID token's `amr` is then `["pop", "mfa"]`.

**Passkey sign-in fields:** `credential`

To let the person give up, `POST ISSUER/owg/sso/challenges/{ID}/cancel` and send the browser to
the `redirect` in the answer: the app is told `access_denied`.

Serve the page over HTTPS and never log what was typed. The administrator can give openWeightGym
a health address for the page; while it does not answer 2xx, people are shown the issuer's own
sign-in form instead, so sign-in keeps working.

**Self-service.** For people to change their own password and authenticator on the sign-in
page, register it as an app too (trusted, with `owg-account`), sign the person in through it as
above, and call these with the person's access token as `Authorization: Bearer`:

- `POST ISSUER/owg/account/password` changes the password, proving the current one. 200
  `{"changed": ["password"]}`. 403 `password_wrong` for a wrong current password; 400
  `password_policy` for a new one that is too short. The person's other sign-ins end.
- `POST ISSUER/owg/account/second-step` with `action` `start`, `confirm` or `remove`, always
  with the current `password`. `start` answers `{"secret": "…", "uri": "otpauth://…"}`; `confirm`
  with a `code` from the authenticator finishes it; `remove` is refused with 400 `second_step`
  when the person needs a second step and has no passkey.
- `GET ISSUER/owg/account/sign-in` tells how the person signs in: `authenticator`, `second_step_required`,
  `passkeys_available`, `passkeys` (each with `id`, `name`, `created`, `last_used` and `works_here`) and
  `recovery_codes_left`.
- `POST ISSUER/owg/account/passkeys` with `action` `start` and the current `password` answers
  `{"options": {…}}` for `navigator.credentials.create`; `finish` with the browser's `credential` and a `name`
  keeps it (201 `{"passkey": {"id": "…", "name": "…"}}`); `remove` with an `id` and the `password` forgets one.
  400 `passkey` says why not; 404 `passkey` is an unknown `id`.
- `POST ISSUER/owg/account/recovery-codes` with the current `password` makes ten single-use recovery codes in
  place of any before them: 201 `{"codes": ["…"]}`. Show them once. 400 `second_step` when the person has
  neither a passkey nor an authenticator.

Every call that takes the current `password` answers 403 `password_wrong` for a wrong one, and after too many of
them 429 `throttled` with `Retry-After`. That lock does not stop the person signing in.

**Own password fields:** `password`, `new_password`

**Own authenticator fields:** `action`, `password`, `code`

**Own passkey fields:** `action`, `password`, `credential`, `name`, `id`

**Own recovery code fields:** `password`

A token without `owg-account` is refused with 403 `scope_missing`.

## Models {#app-models}

`GET /v1/models` returns the account's models and roles as an OpenAI list. Each entry adds
openWeightGym facts:

```json
{"object": "list",
 "data": [{"id": "qwen3-8b", "object": "model", "owned_by": "loadcoach",
           "capabilities": {"chat": true, "streaming": true, "embeddings": false, "images": false,
                            "json_schema": true},
           "context": {"guaranteed": 8192, "max": 32768},
           "machines": ["gpu-1", "gpu-2"],
           "locations": [{"machine": "gpu-1", "enabled": true, "context": {"guaranteed": 8192, "max": 32768},
                          "loaded_context": 20480},
                         {"machine": "gpu-2", "enabled": true, "context": {"guaranteed": 8192, "max": 32768}}]},
          {"id": "nomic-embed", "object": "model", "owned_by": "loadcoach",
           "capabilities": {"chat": false, "embeddings": true},
           "embedding": true, "context_tokens": 8192, "context": {"guaranteed": 8192, "max": 8192},
           "machines": ["gpu-1"], "locations": [{"machine": "gpu-1", "enabled": true}]}],
 "available_machines": ["gpu-1"], "unavailable_machines": []}
```

- `network` is `local` for inference on OWG nodes and `internet` for hosted inference.
  A role is `internet` if any of its permitted models can use a hosted provider.
- `availability` is `ready` for a loaded copy or configured hosted route, `can_load` for
  an eligible local copy on an answering node, `asleep` after a reported sleep, or
  `unavailable` when no eligible copy can currently answer. It is advisory. A seconds-valued
  `estimated_wait` uses the best available live scheduler estimate in seconds and is absent
  when there is no reliable estimate.
- Media `parameters` declare the profile bounds. For images, construct sizes from `width` and
  `height` (`min`, `max`, `step`) and keep their product within `max_pixels`. The object
  includes `steps`, `guidance`, `cfg_scale`, `sampler`, `scheduler`, configured `loras`,
  `references` and `mask`. A mask needs a reference image. If the model is hosted on multiple
  nodes with different profiles, each location lists its own bounds. Use that location's
  node selector when building a form from its bounds.
- Video parameters include `seconds`, `fps`, `frames` and `max_pixel_frames`. Derive a
  target frame count by rounding seconds × fps down, then apply `frames.step` from
  `frames.min` in the stated `frames.round` direction. The resulting count must fit
  `frames.max_effective`, the resulting duration and the pixel-frame budget.
- Audio parameters include `modes`, `limits`, `max_seconds`, and declared engine `options`.
  Generation exposes a `duration` range. Where available, the object includes voice choices
  (`voices`) or language choices (`languages`). List saved voices at `GET /v1/voices`.
- `capabilities` says what the model can do. Treat a missing key as "no", except `tools`, which
  is listed only when a model cannot call tools.
- `embedding: true` marks an embedding model and `rerank: true` a reranker. Like every other
  top-level mark, these keys are absent rather than false on other models. These models serve
  only their own endpoint.
- `context` is the model's per-request window, in tokens: a request within `guaranteed` always
  fits, and none can exceed `max`. The server loads the largest window that has room, so the
  window in use lies between the two. Prompt and answer (`max_tokens`) share it.
- `loaded_context`, in a location, is the window of the copy running on that node now. It is
  absent where the model is not loaded or the node did not answer. It is a snapshot: the model
  may be reloaded with another window before the next request. See
  [Context windows](#app-context).
- `context_tokens` appears on embedding models: the most tokens one input may have, equal to
  `context.guaranteed`.
- `unavailable_machines` lists nodes that did not answer. Their models may still be listed and
  can be requested; the server may wake an asleep node, which takes time.
- `GET /v1/models/NAME` returns one entry, or 404 when the account may not use that name.
- Entries carry no model IDs, settings fingerprints, engine builds, weight hashes, earlier names
  or outside providers; extraction models and records leave them out too. An account that may
  manage models is the exception.

MCP `tools/list` returns `annotations.network` on each tool. Remote tools and tools that
declare outside access are `internet`. Other locally run tools are `local`.

When configured and permitted, the MCP set `/mcp/web` contains `web_search` (`query`, optional
`limit` from 1–20) and `web_fetch` (`url`). Add it to a Responses request as an MCP tool with
`server_url: "/mcp/web"`. The caller needs `web-research` and the usual tool permissions.
Search returns result titles, URLs and snippets. Fetch returns the final `url`, `title`,
`text`, and UTC `fetched_at` for citation. It accepts public HTTP(S) HTML and plain text,
checks every redirect, and caps the body at 1 MiB, text at 48,000 characters and work at 12 seconds.

A registered app can expose tools from its HTTPS MCP endpoint. In **Settings → Tools** a
superuser supplies the endpoint, the app client ID, a static bearer key and a tool set.
A caller adds that set to Responses as `server_url: "/mcp/SET"` within their tool permissions.

For `tools/call`, ToolLocker sends the static bearer key plus `X-OWG-On-Behalf-Of`. The
second credential is an issuer-signed RS256 JWT with the app client ID in `aud`, the
person's stable account ID in `sub`, `purpose: "mcp-on-behalf-of"`, `iat`, `exp` (60
seconds after issue), `trace`, and `act.sub: "toollocker"`. A registered calling app appears
under `act.act.sub`. Verify the static credential, issuer, signature via its JWKS, audience,
purpose and time bounds, then apply your own access rules for `sub`. Tool discovery and
session setup use the static bearer key.

## Endpoint index {#app-endpoints}

All paths are on the model API listener unless the table says otherwise. `{id}` is the resource
identifier returned when it was created. The OpenAPI inventory uses the same route and field
sources as this guide. It includes closed field-set schemas where the server has a dedicated
allowlist and WebSocket operations under `x-websocket-paths`. See the sections below for
request types, cross-field constraints, examples, and response bodies.

| Endpoint | Purpose |
|---|---|
| `GET /v1/models` | Models and roles this account may use |
| `GET /v1/openapi.json` | Authenticated OpenAPI 3.1 endpoint and request-field inventory |
| `GET /v1/models/{id}` | One model entry |
| `POST /v1/chat/completions` | OpenAI chat, streaming, tools, JSON schema output, vision |
| `POST /v1/completions` | OpenAI raw text completion, for models whose `raw_completion` capability is true |
| `POST /v1/responses` | OpenAI Responses, streaming, server-run MCP tools, stored chains |
| `GET /v1/responses` | List the caller's stored responses |
| `GET /v1/responses/{id}` | One stored response |
| `POST /v1/responses/{id}/cancel` | Cancel an owned background response |
| `DELETE /v1/responses/{id}` | Delete a stored response |
| `GET /v1/responses/{id}/input_items` | Page through a stored response's inputs |
| `POST /v1/embeddings` | OpenAI embeddings, from an embedding model |
| `POST /v1/rerank` | Rank documents against a query, from a reranker (`/rerank` is an alias) |
| `POST /v1/classifier` | Typed classifier questions with probabilities |
| `POST /v1/systemone` | Native classifier questions, the same contract as `/v1/classifier` |
| `POST /v1/images/generations` | Generate images, or run a published image workflow |
| `POST /v1/images/edits` | Edit or extend reference images, with an optional mask |
| `GET /v1/workflows` | Published image workflows this account may run |
| `POST /v1/videos` | Queue one video clip |
| `GET /v1/videos` | List this account's video jobs |
| `GET /v1/videos/{id}` | One video job's status |
| `DELETE /v1/videos/{id}` | Delete a finished clip and its job |
| `POST /v1/videos/{id}/cancel` | Cancel a queued or running video job |
| `GET /v1/videos/{id}/content` | Download the WebM, or its poster with `?variant=thumbnail` |
| `POST /v1/videos/{id}/poster` | Attach a poster image when the server cannot make one |
| `POST /v1/videos/generations` | Internal render transport used by queued jobs; clients use `POST /v1/videos` |
| `POST /v1/audio/speech` | Speech from text, with built-in, cloned or designed voices |
| `POST /v1/audio/generations` | Music, sound or a multi-voice spoken script |
| `POST /v1/audio/transcriptions` | Speech to text |
| `POST /v1/audio/translations` | Speech to English text, for models that translate |
| `POST /v1/audio/diarizations` | Speech to text with speakers |
| `POST /v1/audio/transcriptions/jobs` | Start a background transcription of a long recording (also `"async": true` on `/v1/audio/transcriptions`) |
| `GET /v1/audio/transcriptions/jobs` | This account's transcription jobs |
| `GET /v1/audio/transcriptions/jobs/{id}` | One job's status and progress, with its transcript once completed |
| `GET /v1/audio/transcriptions/jobs/{id}/content` | A completed transcript as `json`, `verbose_json`, `text`, `srt` or `vtt` |
| `POST /v1/audio/transcriptions/jobs/{id}/cancel` | Stop a job |
| `DELETE /v1/audio/transcriptions/jobs/{id}` | Forget a job and its transcript |
| `POST /v1/holds` | Keep several local models loaded together for a while, or be refused at once with why |
| `GET /v1/holds` | This account's set holds |
| `GET /v1/holds/{id}` | One set hold and its time left |
| `POST /v1/holds/{id}` | Renew a set hold |
| `DELETE /v1/holds/{id}` | Release a set hold |
| `POST /v1/realtime/sessions` | Start a realtime voice session: a short-lived secret and the socket address |
| `WS /v1/realtime` | The realtime voice socket: microphone PCM in, speech and events out |
| `POST /v1/voices` | Save a voice from a reference recording, with the speaker's consent on record |
| `GET /v1/voices` | Saved voices this account owns or its group shares |
| `GET /v1/voices/{id}` | One saved voice |
| `DELETE /v1/voices/{id}` | Delete a saved voice with its reference and consent recordings |
| `POST /v1/files` | Upload a batch input file |
| `GET /v1/files` | List this account's uploads |
| `GET /v1/files/{id}` | One upload's details |
| `DELETE /v1/files/{id}` | Delete an upload no batch is using |
| `GET /v1/files/{id}/content` | Download an upload or a batch's output |
| `POST /v1/batches` | Start a durable batch from an uploaded file |
| `GET /v1/batches` | List this account's batches |
| `GET /v1/batches/{id}` | One batch's progress and output file IDs |
| `POST /v1/batches/{id}/cancel` | Stop a batch; finished lines are kept |
| `GET /owg/extraction-models` | Models that can extract structured data from images |
| `GET /owg/assets` | List the caller's retained media files |
| `POST /owg/assets` | Upload an owned image or audio input |
| `GET /owg/assets/{id}` | Read the caller's retained media file metadata |
| `GET /owg/assets/{id}/content` | Read original media bytes or a thumbnail with HTTP ranges |
| `DELETE /owg/assets/{id}` | Delete a retained media file |
| `GET /owg/jobs` | List the caller's retained image, video and audio jobs |
| `GET /owg/jobs/{id}` | Read the job's batch status, progress and retained outputs |
| `GET /owg/jobs/{id}/events` | Follow an owned job's progress and previews using SSE |
| `POST /owg/jobs/{id}/cancel` | Stop an active media job |
| `DELETE /owg/jobs/{id}` | Remove the job record and keep its output files |
| `POST /owg/extraction-assets` | Upload one source image for extraction |
| `GET /owg/extraction-assets/{id}` | Download an uploaded source |
| `DELETE /owg/extraction-assets/{id}` | Delete an uploaded source |
| `GET /owg/extraction-presets` | This account's saved extraction presets |
| `POST /owg/extraction-presets` | Save an extraction preset |
| `DELETE /owg/extraction-presets/{id}` | Delete a preset |
| `POST /owg/extractions` | Submit an image extraction job |
| `GET /owg/extractions` | Page through this account's extractions |
| `GET /owg/extractions/{id}` | One extraction and its result |
| `DELETE /owg/extractions/{id}` | Delete an extraction |
| `POST /owg/extractions/{id}/cancel` | Cancel pending extraction work |
| `GET /owg/extractions/{id}/export` | Download a result revision |
| `PATCH /owg/extractions/{id}/review` | Save corrections to a result |
| `GET /owg/sso/my-apps` | The apps the signed-in person may use, and the console if they are shown it, for a launcher ([Single sign-on](#app-sso)) |
| `GET /owg/sso/challenges/{id}` | Sign-in page: what a pending sign-in is for ([Single sign-on](#app-sso)) |
| `POST /owg/sso/challenges/{id}/sign-in` | Sign-in page: check what the person typed |
| `POST /owg/sso/challenges/{id}/passkey` | Sign-in page: what the browser needs to ask for a passkey |
| `POST /owg/sso/challenges/{id}/passkey/sign-in` | Sign-in page: sign the person in with a passkey |
| `POST /owg/sso/challenges/{id}/cancel` | Sign-in page: the person chose not to sign in |
| `POST /owg/account/password` | Sign-in page: change the signed-in person's own password |
| `POST /owg/account/second-step` | Sign-in page: set up, confirm or remove the person's own authenticator |
| `GET /owg/account/sign-in` | Sign-in page: the person's authenticator, passkeys and recovery codes left |
| `POST /owg/account/passkeys` | Sign-in page: add or remove the person's own passkeys |
| `POST /owg/account/recovery-codes` | Sign-in page: make ten new recovery codes |
| `GET /owg/docs/search` | Search the documentation this account may read (console listener) |
| `GET /owg/docs/article` | Read one documentation article (console listener) |
| `GET /owg/docs/catalogue` | List documentation topics (console listener) |

## Chat, completions and Responses {#app-chat}

`POST /v1/chat/completions` and `POST /v1/completions` are OpenAI-shaped and passed to the
model's engine, so the usual OpenAI and llama.cpp sampling fields apply (`temperature`, `top_p`,
`max_tokens`, `stop`, `seed` and so on). An engine may ignore a sampling field it lacks.
`POST /v1/embeddings` is passed on the same way. The server uses `model`, `stream` and the token
budget to route and admit the request, and checks tools, images and structured output against the
model's capabilities (below). The body otherwise reaches llama.cpp's
[server API](https://github.com/ggml-org/llama.cpp/tree/master/tools/server#api-endpoints)
unchanged, except `lora`, which the server replaces with the adapters the model is configured
with.

Two kinds of chat model accept less:

**Strata chat fields:** `model`, `messages`, `max_tokens`, `max_completion_tokens`, `stream`, `stream_options`, `temperature`, `top_p`, `top_k`, `min_p`, `seed`, `stop`, `reasoning_effort`

A model on the experimental Strata engine refuses any other field, and takes only `system`,
`user` and `assistant` messages with text content.

**Agent chat fields:** `model`, `messages`, `stream`, `reasoning_effort`, `n`

A model whose `owned_by` is `adaptor` is an agent run by a plugin. It runs its own tools, so it
refuses `tools`, `tool_choice`, `functions` and `function_call`; `n` must be 1. Any other field is
dropped and named in the `X-Suite-Ignored-Parameters` response header. Its session headers are
under [Headers](#app-headers).

```json
{"model": "qwen3-8b", "messages": [{"role": "user", "content": "Say hello."}], "max_tokens": 64}
```

- Read the answer from `choices[0].message.content` and the counts from `usage`.
- The answer's `model` (in every streamed chunk too) is the name you sent, for local and hosted
  models alike: never a file path or an outside service's own model name.
- `"stream": true` returns server-sent events: `data: {chunk}` lines with
  `choices[0].delta.content`, a last chunk with `finish_reason` and `usage`, then `data: [DONE]`.
- **Tools:** send OpenAI `tools`; the app runs each function and sends back a `tool` message. It
  needs a model whose `capabilities.tools` is not false and the `use-tools` ability; otherwise 400
  `unsupported_tools` or 403 `tools_not_allowed`.
- **Structured output:** `response_format: {"type": "json_schema", "json_schema": {...}}` on models
  whose `capabilities.json_schema` is true.
- **Vision:** `image_url` content parts with `data:image/...;base64,` URLs, on models whose
  `capabilities.images` is true.

`POST /v1/responses` is OpenAI-shaped. It accepts text input, inline image data, sampling
controls and text, JSON or schema formatting.

```json
{"model": "qwen3-8b", "input": "Say hello.", "store": false}
```

- A result has `object: "response"`, a `status`, and `output` items. The text is in the
  `message` item's `output_text` content.
- `store: false` keeps no record. Otherwise the response is stored for its owner, and
  `previous_response_id` continues it. New `instructions` replace earlier ones.
- Stored Responses are kept until deleted by default. The administrator can set expiry or
  per-account record and byte limits. A configured storage limit returns 409 `storage_limit`.
- `"stream": true` returns Responses events. Treat `response.completed`, `response.failed` and
  `response.incomplete` as the end.
- A stored stream continues on the control node after the client disconnects. Use the
  response ID from `response.created` to read the record after generation finishes.
  Streams sent with `store: false` stop when the client disconnects.
- Server-run tools: declare `{"type": "mcp", "server_label": "toollocker", "server_url": "/mcp/docs"}`
  with optional `allowed_tools`. Other MCP servers are refused. Function tools run in the app.
- Refused: remote image or file URLs, automatic truncation and other OpenAI
  resource parameters.

**Responses fields:** `model`, `input`, `instructions`, `text`, `store`, `stream`, `max_output_tokens`, `temperature`, `top_p`, `previous_response_id`, `background`, `truncation`, `tools`, `tool_choice`, `parallel_tool_calls`, `project`, `conversation`, `operation`

The optional context fields `project`, `conversation` and `operation` take 1–128 ASCII letters,
digits, dots, underscores, colons or dashes. Continuations inherit the previous response's
project and conversation when omitted. An operation sets the request trace. If you supply
`X-LoadCoach-Trace` too, it must match the operation or the request returns 400.

`GET /v1/responses/{id}` and entries in `GET /v1/responses` add an `owg` object to the stored
response. It contains `application`, `project`, `conversation`, `operation`, `request_id`,
`created`, `completed`, `owner_name` and `level`. Unknown attribution, context or request IDs
are null. Times are Unix seconds. Use `input_items` to read stored inputs separately.
The list returns `object: "list"`, `data`, `first_id`, `last_id` and `has_more`. It includes
the caller's records across all apps under their current clearance. An inaccessible or missing
cursor returns 404 `response_not_found`.

With `background: true` and storage enabled, submission returns a response object with
`status: "queued"`. Poll its ID for `in_progress`, `completed`, `incomplete`, `failed`
or `cancelled`. Send `GET /v1/responses/{id}?stream=true&starting_after=N` to replay
events after sequence number N and follow new events while generation runs. Omit
`starting_after` to replay from the beginning. After the 1 MiB or 4096-event replay limit is
exhausted, an attached request waits for the terminal event. If generation has already ended,
the GET returns the stored JSON response.

`POST /v1/responses/{id}/cancel` returns the cancelled record and preserves partial output.
It accepts no fields. Repeat cancellation returns the same record. It returns 409
`response_not_running` for other terminal records. Delete an active background response only
after cancelling it. Deletion and continuation of an active record return 409 `response_running`. On a control-node
restart, unfinished background responses become `failed` with error code `interrupted`.
A background tool run waiting for approval ends `incomplete` with reason `approval_required`
and includes its approval request in the output.

`model` is required. `input` is a string or 1–100 input items. `max_output_tokens` is 1–32768,
`temperature` 0–2 and `top_p` 0–1. `background` is a boolean and `truncation` only
`"disabled"`. `previous_response_id` names a stored response of this account.

**Responses message item fields:** `type`, `role`, `content`, `id`, `status`

`type` is `message` (the default); `role` is `user`, `assistant`, `system` or `developer`.
`content` is a string or a list of parts: `{"type": "input_text", "text": ...}` (or
`output_text`), or an image part:

**Responses image part fields:** `type`, `image_url`, `detail`

`type` is `input_image`; `image_url` is a `data:image/png`, `jpeg` or `webp` base64 URL;
`detail` is `auto` (default), `low` or `high`.

**Responses function_call item fields:** `type`, `id`, `status`, `call_id`, `name`, `arguments`

**Responses function_call_output item fields:** `type`, `id`, `call_id`, `output`

**Responses mcp_approval_response item fields:** `type`, `id`, `approval_request_id`, `approve`, `reason`

A `function_call` item replays a call the model made (`call_id` 1–128 characters, `arguments` a
JSON string); `function_call_output` returns the app's result as a string. An
`mcp_approval_response` answers an approval request of a server-run tool.

**Responses text format fields:** `type`, `name`, `schema`, `strict`, `description`

`text` is `{"format": {...}}`: `{"type": "text"}`, `{"type": "json_object"}`, or `json_schema`
with a `name` (1–64 characters), a `schema` and an optional boolean `strict`.

**Responses function tool fields:** `type`, `name`, `description`, `parameters`, `strict`

**Responses MCP tool fields:** `type`, `server_label`, `server_url`, `allowed_tools`, `require_approval`

A function tool has `type: "function"`; `tool_choice` is `auto`, `none`, `required` or
`{"type": "function", "name": ...}`. An MCP tool has `type: "mcp"` and `server_label: "toollocker"`;
`server_url` is `/mcp` (the default) or `/mcp/SET` on this server. `allowed_tools` lists at most 128
tool names. `require_approval` is `never` (default), `always`, or `{"never": {"tool_names": [...]}}`
/ `{"always": {"tool_names": [...]}}`. Server-run tools need a logged request, and approvals need
`store: true`.

**JSON Schema keywords:** `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `description`, `title`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `pattern`

These are the keywords allowed in a Responses `json_schema`, a Responses function tool's
`parameters` and a custom extraction `schema`. A schema no value could match is refused with 400:
a minimum above its maximum (`minLength`, `minItems`, `minimum`), an empty `enum`, or a closed
object requiring a field it does not define. Chat completions pass their schema to the engine.

OpenAI Assistants, Conversations, Realtime and fine-tuning are not implemented.

## Context windows {#app-context}

A chat or completion request is served with a window between the model's `context.guaranteed`
and `context.max`. Every answer says which in its `X-LoadCoach-Context-Tokens` header.

- A request that needs more than the loaded window, but not more than `max`, makes the server
  reload the idle model with a larger window when there is room now. The server counts the
  prompt roughly, about three bytes per token, plus `max_tokens`. The reload adds a load's
  delay to that request; the model then stays at the larger window.
- When there is no room, the server does not wait or stop anyone else's work. The engine judges
  the prompt against the loaded window, and a prompt that does not fit is refused at once with
  400 `context_too_small`. The error carries `loaded_context` and `max_context`:

```json
{"error": {"code": "context_too_small", "type": "exceed_context_size_error", "loaded_context": 20480, "max_context": 32768,
           "message": "the request exceeds the available context size, try increasing it. qwen3-8b is loaded with a 20480-token window now and allows up to 32768; shorten the request, or retry when there is room to load it larger."}}
```

When `loaded_context` is less than `max_context`, the app may shorten the request or retry
later. When they are equal, only a shorter request fits. Keep prompts within `guaranteed` when an
answer must not depend on what else is loaded.

## Keeping models loaded {#app-holds}

Loading a model takes seconds to minutes. An app that needs several models answering
quickly together, such as a chat model plus speech recognition and synthesis for a voice
assistant, can hold them as a set with `POST /v1/holds`. The account needs the `hold` ability,
and `seconds` is at most its group's hold limit (often 120). Renew before it runs out.

```json
{"models": ["qwen3-8b", "parakeet-tdt", "Qwen3-tts-1.7B-Base-q8"], "seconds": 120}
```

The server checks first whether the whole set can be resident together on one node (named with
`node`, or the first node that offers all of them). If not, it answers at once with 503
`Not admitted: …` and `Retry-After`, instead of waiting. Otherwise it loads the models, largest
first, and answers 201 when all are held. A model with a context range is loaded below its
largest context when that is what leaves room for the rest of the set. Idle members already
loaded are reloaded when their placement or context would block the others:

```json
{"id": "hold_9c2e…", "object": "hold", "models": ["qwen3-8b", "Qwen3-tts-1.7B-Base-q8", "parakeet-tdt"],
 "node": "gpu-1", "seconds": 120, "seconds_left": 119.8, "expires_at": 1796113044}
```

`POST /v1/holds/{id}` with `{"seconds": 120}` renews it; `DELETE /v1/holds/{id}` releases it;
`GET /v1/holds` lists the account's holds. A set is held until it runs out or is released, and
then renewal answers 404. A held model that stops (it crashed) stays held and is loaded again
by its next request.
While held, other requests that need the held memory are refused with 503 `Not admitted` and
the hold's remaining time as `Retry-After`. Realtime voice sessions hold their models
themselves.

**Hold fields:** `models`, `seconds`, `node`

## Thinking (reasoning) {#app-thinking}

Some models think before they answer. Whether they do is set per model by the administrator, and
a chat or completion request may change it for itself.

**Model default.** A model's settings may include llama-server's `reasoning` (`on`, `off` or
`auto`), `reasoning-effort`, `reasoning-budget` (0 turns thinking off), `reasoning-format` and
`chat-template-kwargs`. Requests that say nothing use them.

**Per request, on `POST /v1/chat/completions` and `/v1/completions`.** Both fields go to the
engine unchanged:

- `"chat_template_kwargs": {"enable_thinking": false}` turns thinking off (or `true` on) for
  models whose chat template has that switch, such as Qwen3. A template without it ignores the
  field. The Strata engine accepts only `{"enable_thinking": false}`.
- `"reasoning_effort": "low"` chooses how hard the model thinks, for templates that support it.
  `"none"` asks for no thinking.

A thinking model spends its tokens on `reasoning_content` first. With a small `max_tokens`
(say 50), every token can go to thinking and `content` comes back empty with
`finish_reason: "length"`. For short, quick answers (voice, autocomplete, classification) turn
thinking off: on qwen3.6-35b-a3b, `"reasoning_effort": "none"` cut the first answer token from
about 4 s to about 0.1 s in a 2026-12-01 client test. Qwen3 templates also honour
`chat_template_kwargs.enable_thinking: false`; sending both is harmless. Realtime voice sessions
send no thinking unless their `conversation.reasoning_effort` asks for it.

```json
{"model": "qwen3-8b", "messages": [{"role": "user", "content": "Say hello."}],
 "chat_template_kwargs": {"enable_thinking": false}}
```

**Discover support** in `GET /v1/models`. While a copy is loaded on a node, that node's location
carries `chat_template_caps`, as the running engine reports them. Examples are
`supports_reasoning_effort` and `reasoning_effort_levels` (lowest to highest). Where the model is
not loaded, or the engine is older, the field is absent. Nothing in the
API says whether a template has an `enable_thinking` switch; sending it is harmless when not.

**Read the thinking.** When the model's reasoning format separates it, the thinking is
`choices[0].message.reasoning_content`, and `choices[0].delta.reasoning_content` in a stream.
Otherwise it stays inside `content`, often between `<think>` tags. Responses returns it as a
`reasoning` output item whose `summary` holds the text, and counts it in
`usage.output_tokens_details.reasoning_tokens`. Responses does not accept a `reasoning`
parameter (400 `unsupported_parameter`): a Responses request thinks as the model's settings say.

Thinking tokens count against `max_tokens` and the [context window](#app-context). A
low `max_tokens` can end an answer during its thinking, leaving `content` empty.

## Embeddings, reranking and classifiers {#app-vectors}

`POST /v1/embeddings` is OpenAI-shaped. Choose a model whose `embedding` is true. `input` is a
string or a list of strings, each within the model's `context_tokens`; the vectors are in
`data[i].embedding`, in input order.

```json
{"model": "nomic-embed", "input": "How do I reset a key?", "encoding_format": "float"}
```

`POST /v1/rerank` takes a query and up to 1000 text documents, in all at most 32 MiB of text.
`top_n` (1–1000) limits the results, and `return_documents` copies the text back. The response
lists `results` with each document's `index` and `relevance_score`; sort by the score rather than
relying on the order.

**Rerank fields:** `model`, `query`, `documents`, `top_n`, `return_documents`

```json
{"model": "bge-reranker", "query": "How do I reset a key?", "documents": ["Keys are made in My account.", "Models are listed in /v1/models."], "top_n": 1}
```

`POST /v1/classifier` asks a classifier model typed questions about some content and returns a
probability for each answer. Probabilities are uncalibrated. Send `state` (text, an object or an
array) or chat `messages`, not both. `questions` holds 1–64 questions keyed by an ID of your
choice. Each question has a `type`, `instructions` and, depending on the type, `criteria`:

- `choice`: an object of 2–255 option labels, each with a description or `null`;
- `score`: a list of 2–10 ordered level descriptions;
- `noul`: an optional `{"true": ..., "false": ...}` description, for a yes/no answer.

`images` and `files` each take up to 16 inline image data URLs. The whole body must fit in 64 KiB.

**Classifier fields:** `model`, `state`, `messages`, `questions`, `files`, `images`, `node`

**Classifier question fields:** `type`, `instructions`, `criteria`

**Classifier noul criteria fields:** `true`, `false`

```json
{"model": "classifier-small", "state": "The order arrived broken and support never replied.",
 "questions": {"sentiment": {"type": "choice", "instructions": "Overall sentiment",
                             "criteria": {"positive": null, "neutral": null, "negative": null}},
               "urgent": {"type": "noul", "instructions": "Does this need a reply today?"}}}
```

A chat completion to a classifier model with a `response_format.json_schema` whose properties are
enums, booleans or bounded integers is answered the same way. Such a request takes only these
fields, and its schema and properties only these keys:

**Classifier chat fields:** `model`, `messages`, `response_format`, `stream`, `logprobs`, `top_logprobs`, `node`

**Classifier schema fields:** `type`, `properties`, `required`, `additionalProperties`, `title`, `description`

**Classifier property fields:** `type`, `enum`, `description`, `minimum`, `maximum`, `title`, `x-levels`

`x-levels` is an extension on an integer property: a list of 2–10 level descriptions, scored from
`minimum` (default 0) upward.

## Images and image workflows {#app-images}

`POST /v1/images/generations` and `POST /v1/images/edits` accept JSON, or the OpenAI SDK's
multipart form (`image`/`image[]` files and an optional `mask`). A request may be up to 60 MiB and
each image up to 20 MiB, as PNG, JPEG or WebP, base64 or a data URL.

**Image fields:** `model`, `prompt`, `negative_prompt`, `n`, `size`, `width`, `height`, `steps`, `seed`, `guidance`, `cfg_scale`, `sampler`, `scheduler`, `references`, `image`, `mask`, `strength`, `loras`, `upscale`, `stream`, `partial_images`, `response_format`, `output_format`, `user`, `quality`, `background`, `moderation`, `metadata`, `live_previews`, `reference_megapixels`, `detail_resize`, `advanced`, `upscale_with`, `control`, `project`, `conversation`, `operation`

```json
{"model": "sdxl-base", "prompt": "A lighthouse at dusk, oil painting", "size": "1024x1024", "n": 1, "seed": 7}
```

- `prompt` is 1–24000 characters. Give `size` as `WIDTHxHEIGHT` or `width`/`height`; each side is
  at least 256, a multiple of 16 (32 for Qwen Image), within the model's limits.
- `seed` -1 picks one at random. `strength` (0–1) sets how far an edit departs from its image.
- Results are PNG as `b64_json` only: `{"created": ..., "data": [{"b64_json": "..."}]}`. Other
  `response_format` or `output_format` values are refused. Images are also saved to the
  account's library.
- A Ming Image model returns PNGs that keep their alpha channel, so backgrounds may be
  transparent, and it refuses `negative_prompt`.
- `"stream": true` returns events; each finished image arrives as an
  `image_generation.completed` event with `b64_json`.
- `references` (or `image`, not both) is a list of input images and `mask` one image; `loras` is
  `{"ADAPTER": scale}` for at most 16 of the model's configured adapters; `upscale` is a factor
  of 1–4; `detail_resize` is `{"width": W, "height": H}`, the exact final size of an SDXL
  resize-and-detail pass; `metadata` is the caller's own record.
- `advanced`, `control` and `upscale_with` take these keys. `advanced` needs an exclusive model
  entry, and its `slg` and `hires` values are objects of their own. The
  [Image generation guide](/docs/web-app/image-generation) describes each and the families it
  applies to.

**Image advanced fields:** `clip_skip`, `eta`, `img_cfg`, `flow_shift`, `shifted_timestep`, `custom_sigmas`, `slg`, `hires`, `vae_tiling`, `cache_mode`, `cache_option`

**Image slg fields:** `scale`, `layer_start`, `layer_end`, `layers`

**Image hires fields:** `upscaler`, `scale`, `steps`, `denoising_strength`

**Image control fields:** `image`, `strength`, `edges`

**Image upscale_with fields:** `upscaler`, `factor`, `tile`

**Workflows:** `GET /v1/workflows` lists published multi-step workflows with their `id`
(`workflow:NAME`), inputs, overridable fields and bounds, outputs and models. Run one by sending
its `id` as the `model` of an image request, with `workflow_inputs` for exposed inputs:

```json
{"model": "workflow:sdxl-two-pass-hires", "prompt": "A lighthouse at dusk", "seed": 7, "n": 2,
 "workflow_inputs": {"base.steps": 30}}
```

**Workflow call fields:** `model`, `prompt`, `negative_prompt`, `size`, `seed`, `n`, `image`, `workflow_inputs`, `stream`, `user`, `response_format`, `output_format`, `quality`, `background`, `moderation`

A workflow call takes only these fields; its other settings come from the workflow.
`workflow:NAME@VERSION` runs one published version. Each output in `data` has its `output`
label, `step`, `seed`, size and `asset_id`. The
[Image workflows guide](/docs/model-guides/image-workflows#calling-a-workflow-from-the-api)
describes the inputs and stream events.

## Video {#app-video}

Video is asynchronous: create a job, poll it, then download the clip.

**Video fields:** `model`, `prompt`, `negative_prompt`, `size`, `width`, `height`, `seconds`, `fps`, `frames`, `seed`, `steps`, `guidance`, `sampler`, `scheduler`, `flow_shift`, `high_noise_steps`, `high_noise_guidance`, `moe_boundary`, `input_reference`, `init_image`, `end_image`, `reference_images`, `control_video`, `vace_strength`, `loras`, `soundtrack`, `vae_tiling`, `temporal_tiling`, `hires`, `output_format`, `metadata`, `stream`, `live_previews`

```json
{"model": "wan21-small", "prompt": "A red sailboat moving across a calm lake.", "seconds": 2.1, "size": "832x480", "seed": 42}
```

1. `POST /v1/videos` returns a job with an `id` and a `status` of `queued`.
2. Poll `GET /v1/videos/{id}` every few seconds. `status` moves through `in_progress` to
   `completed` or `failed`; a failed job's `error.code` says whether it failed, was cancelled or
   expired.
3. Download `GET /v1/videos/{id}/content` (WebM, with byte ranges), or
   `?variant=thumbnail` for its poster.

Dimensions, frame rate, frames and seconds are bounded by the model's profile. Input images are
inline or owned asset IDs. `loras` is `{"ADAPTER": strength}` for at most 16 configured adapters;
`soundtrack`, `vae_tiling`, `temporal_tiling`, `hires`, `stream` and `live_previews` are booleans.

**Video poster fields:** `b64_json`

`POST /v1/videos/{id}/poster` takes exactly that: a base64 image to use as a finished clip's
poster when the server could not make one. The [Video generation guide](/docs/web-app/video-generation) lists
the differences from the retired OpenAI Videos API.

## Audio {#app-audio}

`POST /v1/audio/speech` is OpenAI-shaped and returns the audio file itself. `response_format` is
`wav`, `mp3` (default), `flac`, `opus` or `pcm`. `voice` names a voice the model offers. A cloning
model also needs `voice_audio` (base64 recording) and `voice_text` (its transcript); a
voice-design model needs `instructions` describing the voice.

**Streamed speech.** `stream_format` sends the audio while it is made, always as 24 kHz 16-bit
little-endian mono PCM (`response_format` `pcm`, the default when streaming; any other format is
400). `"audio"` returns the raw PCM as a chunked `audio/pcm` body with `X-Audio-Sample-Rate: 24000`.
`"sse"` returns server-sent events: `speech.audio.delta` events with base64 PCM in `audio`, then
one `speech.audio.done` event with `sample_rate`, `format` and `timings` (`first_audio_ms`,
`total_ms`, `audio_ms`, `chunks`), then `data: [DONE]`. A failure after the stream starts ends it
with an `error` event. Qwen3-TTS models (Base cloning, VoiceDesign, CustomVoice) stream while they
generate; other models speak one sentence at a time, so the first audio arrives after the first
sentence is synthesized. Streaming works for built-in, cloned (`voice_audio`) and designed voices.

```json
{"model": "Qwen3-tts-1.7B-Base-q8", "input": "Dinner is ready.", "voice_audio": "<base64 WAV>",
 "voice_text": "Words spoken in the recording.", "stream_format": "sse"}
```

**Speech fields:** `model`, `input`, `voice`, `voice_id`, `voice_audio`, `voice_text`, `instructions`, `response_format`, `speed`, `seed`, `options`, `stream_format`, `user`

**Saved voices.** `"voice": {"id": "voice_…"}` (or `voice_id`) speaks in a voice saved with
`POST /v1/voices`, in `/v1/audio/speech` and in each line of a `/v1/audio/generations` script.
The server sends the voice's reference recording and words for you, so do not also send
`voice_audio`. Without `model`, speech uses the voice's saved `model`. An ID the account may not
use returns 404. Prepared voice conditioning is cached per model for the most recently used
voices (eight by default), so repeated requests in one voice skip preparing it again.

```json
{"model": "kokoro", "input": "Your order has shipped.", "voice": "af_heart", "response_format": "mp3"}
```

**Voices.** `POST /v1/voices` saves a voice for cloning models. Send JSON with
`reference_audio` as base64, or a multipart form with a `reference_audio` file and `consent` and
`metadata` as JSON text fields (`consent[speaker_name]`-style fields and an `evidence_audio` file
also work). `reference_audio` is 1–60 seconds; 5–20 seconds of one clear speaker works best.
Instead of uploading, `asset` may name one of your recordings already kept in the web app.
`reference_text` is the recording's exact words; when it is omitted, the server transcribes the
recording with `transcription_model` or the first transcription model the account may use.
`consent` is required. `metadata` is any JSON object up to 16 KiB, returned unchanged to the
owner. The answer (also from `GET /v1/voices/{id}`) is the voice:

```json
{"id": "voice_3f…", "object": "voice", "name": "Ada", "description": "", "model": "Qwen3-tts-1.7B-Base-q8",
 "reference_text": "The quick brown fox.", "reference_seconds": 8.4, "created_at": 1796112924, "mine": true,
 "consent": {"speaker_name": "Ada Example", "statement": "I agree…", "method": "spoken statement",
             "recorded_at": "2026-12-01T09:30:00Z", "evidence_audio_id": "aud_…"},
 "metadata": {"member": 7}, "shared_with": []}
```

A voice shared with your group (in the web app) is listed with `"mine": false` and without
`consent`, `metadata` or `shared_with`. Only the owner may delete a voice; deletion also removes
its reference and consent recordings unless another voice uses them.

**Voice fields:** `name`, `description`, `reference_audio`, `asset`, `reference_text`, `transcription_model`, `model`, `consent`, `metadata`

**Voice consent fields:** `speaker_name`, `statement`, `recorded_at`, `method`, `evidence_audio`

All but `evidence_audio` (base64 audio of the speaker giving consent) are required; `recorded_at`
is an ISO 8601 date and time.

`POST /v1/audio/transcriptions`, `/v1/audio/translations` and `/v1/audio/diarizations` accept
the OpenAI SDK's multipart form (a `file` field), or JSON with `file` as base64 audio. A request
may be up to 96 MiB. `response_format` is `json` (default), `text`, `srt`, `vtt` or
`verbose_json`. Translation always returns English, so it takes no `language`.

**Transcription fields:** `model`, `file`, `language`, `prompt`, `response_format`, `timestamp_granularities`, `temperature`, `user`

**Long recordings.** A single request suits recordings of a few minutes. For anything longer,
send the same request with `"async": true` (or to `/v1/audio/transcriptions/jobs`); multipart
forms send `async` as the text `true`. The answer is 202 with a job, and a `Location` header:

```json
{"id": "trjob_5a…", "object": "transcription.job", "status": "queued", "model": "parakeet-tdt",
 "diarization_model": "sortformer", "response_format": "verbose_json", "created_at": 1796113000,
 "started_at": null, "finished_at": null, "duration": 1800.0, "error": null,
 "progress": {"chunks": 16, "chunks_done": 0, "seconds_done": 0.0, "fraction": 0.0}}
```

The server cuts the recording (up to four hours) into `chunk_seconds` pieces (default 120,
30–600) that overlap by 4 seconds, transcribes them one after another as ordinary requests
from your account, and merges them: each word comes from the chunk that heard it furthest from
an edge, with times on the whole recording's clock. With `diarization_model`, each chunk is also
diarized and its speakers are linked across chunks by who speaks in each overlap; words and
segments then carry `speaker` (`SPEAKER_00`, `SPEAKER_01`, …). Speaker linking is a heuristic:
someone who does not speak in an overlap is matched by elimination to a speaker already heard.
Poll `GET …/jobs/{id}` every few seconds: `status` goes `queued`, `in_progress`, then
`completed`, `failed` (with `error.message`) or `cancelled`. A completed job includes `result`:

```json
{"task": "transcribe", "language": "en", "duration": 1800.0, "text": "…",
 "words": [{"word": "Hello", "start": 0.25, "end": 0.61, "speaker": "SPEAKER_00"}],
 "segments": [{"id": 0, "start": 0.25, "end": 4.1, "text": "Hello everyone.", "speaker": "SPEAKER_00"}],
 "speaker_turns": [{"speaker": "SPEAKER_00", "start": 0.0, "end": 52.3}],
 "speakers": [{"speaker": "SPEAKER_00", "seconds": 912.4}]}
```

`GET …/jobs/{id}/content?response_format=srt` (or `vtt`, `text`, `json`, `verbose_json`;
default the job's `response_format`) returns the transcript as a file; SRT lines start
`SPEAKER_00: ` and VTT uses `<v SPEAKER_00>` voice tags. It is 409 until the job completes.
Whisper models give segment times only, so their jobs have no `words`. An account has at most
four unfinished jobs and keeps at most 50; finished jobs are forgotten after a day, and a restart
of the control node ends unfinished ones. `X-LoadCoach-Log: off` applies to every chunk.

**Transcription job fields:** `model`, `file`, `language`, `prompt`, `response_format`, `temperature`, `user`, `async`, `diarization_model`, `chunk_seconds`

`POST /v1/audio/generations` makes music or sounds from a `prompt`, optionally with `lyrics`, or a
spoken `script` of up to 500 lines, each with its own voice.

**Music and sound fields:** `model`, `prompt`, `lyrics`, `instrumental`, `duration`, `seed`, `n`, `mode`, `audio`, `repaint_start`, `repaint_end`, `options`, `loop`, `stream`, `user`, `background`, `project`, `conversation`, `operation`

**Script fields:** `model`, `script`, `seed`, `gap`, `options`, `stream`, `user`, `background`, `project`, `conversation`, `operation`

**Script line fields:** `text`, `voice`, `voice_audio`, `voice_text`, `instructions`

Each script line needs `text`; the others are optional. Which modes and options a model takes depends on its family; an unsupported
combination returns 400 naming what the model accepts. The [Music and sounds](/docs/web-app/music-sounds)
and [Speech](/docs/web-app/speech) guides describe the families.

## Realtime voice {#app-realtime}

A realtime session turns an app into a voice assistant: the app streams microphone audio in and
plays audio out, and the server does the rest. It notices when the user starts and stops
speaking, transcribes each turn, asks the conversation model (or lets the app answer), runs tools
and speaks the answer sentence by sentence while it is still being written. When the user talks
over the answer it stops at once and remembers only what was heard. The account needs the
`front-voice` ability, and permission for each model it names. The
[Realtime voice guide](/docs/api/realtime-voice) has complete Python and browser examples.

**1. Create a session** with `POST /v1/realtime/sessions` and the account's key, from the app's
server (never put a key in a browser). The body is the session configuration below; it needs at
least a transcription model, a speech model and (unless the app owns the conversation) a chat
model. The server checks the models and keeps them loaded together for the session (a set hold,
as [Keeping models loaded](#app-holds) describes; an account without `hold` gets an unheld
session). A set that cannot be resident together is refused at once with 503
`not_admitted` and `Retry-After`.

```json
{"transcription": {"model": "parakeet-tdt"},
 "speech": {"model": "Qwen3-tts-1.7B-Base-q8", "voice": {"id": "voice_3f…"}},
 "conversation": {"model": "qwen3-8b", "instructions": "You are the family's kitchen assistant."}}
```

The answer (201):

```json
{"session_id": "rt_9a…", "object": "realtime.session", "protocol_version": 1,
 "client_secret": {"value": "kS2…", "expires_at": 1796113060},
 "ws_url": "wss://gym.example/v1/realtime?session_id=rt_9a…", "expires_at": 1796114800,
 "held": true, "held_models": ["parakeet-tdt", "Qwen3-tts-1.7B-Base-q8", "qwen3-8b"],
 "limits": {"max_session_minutes": 30, "secret_seconds": 60, "sessions_per_account": 2,
            "input_sample_rates": [16000, 24000], "output_sample_rate": 24000, "max_frame_ms": 100,
            "max_utterance_seconds": 60, "max_event_bytes": 262144},
 "config": {"…": "the effective configuration, defaults filled in"}}
```

**2. Connect** to `ws_url` within 60 seconds. A browser offers two WebSocket subprotocols,
`openweightgym.realtime.v1` and `openweightgym.secret.` followed by `client_secret.value`; the
secret works once. A server-side client may instead send `Authorization: Bearer API_KEY` (the
same account). A session has one connection: when the socket closes the session ends and its
models are released; reconnecting means creating a new session. Errors in creating are
`{"error": {"message", "type": "realtime_error", "code"}}` with the codes below.

**3. Talk.** Binary frames are audio; text frames are JSON events with a `type`. Send 16-bit
little-endian mono PCM at `input.sample_rate` (16000 or 24000) in frames of at most 100 ms (20 ms
is typical), as it is recorded. Audio sent more than 10 seconds ahead of real time is dropped
(`input_too_fast`). Play binary frames from the server as 24 kHz 16-bit mono PCM, in order.
Use the browser's echo cancellation: without it the assistant's own voice can interrupt it.

**Session configuration** (in the create body, and in `session.update` as a partial change):

| Section | Fields and defaults |
|---|---|
| `input` | `sample_rate` 16000 or 24000 (16000) |
| `turn_detection` | `type` `server_vad` (the server finds turns) or `manual` (hold-to-talk: the app sends `input.commit`); `silence_ms` 100–5000 (600) of quiet that ends a turn; `threshold` 0.0005–1 (0.02), the loudness (RMS, share of full scale) that counts as speech; `prefix_padding_ms` 0–2000 (300) kept before the onset; `min_speech_ms` 0–2000 (150) of speech before a turn starts; `interrupt_response` (true): speech over an answer stops it; `create_response` (true): answer each turn |
| `transcription` | `model`; `language` a code or `auto`; `partials` (false): interim `transcript.partial` events while the user speaks, every `partial_every_ms` 300–5000 (1000), each one an extra transcription request |
| `conversation` | `owner` `suite` (the server asks `model`) or `client` (the app sends the words); `model`; `instructions` (a short voice-style prompt); `reasoning_effort` `none` (default: no thinking, fastest), `low`, `medium`, `high` or `null` for the model's own setting; `max_output_tokens` 1–8192 (400); `temperature` 0–2 or `null`; `history`: up to 100 `{role, content}` messages to start from (`user`, `assistant` or `system`) |
| `tools` | Up to 64: `{"type": "function", "name", "description", "parameters", "filler"}` runs in the app; `{"type": "toollocker", "allowed_tools": [...]}` adds the account's ToolLocker tools, run on the server (needs `use-tools`) |
| `tool_choice` | `auto`, `none`, `required` or `{"type": "function", "name": …}` |
| `tool_settings` | `timeout_ms` 1000–300000 (15000) for the app to answer a tool call; `filler` ("One moment.") said when a tool takes longer than `filler_after_ms` 0–60000 (1500; 0 never) and nothing was said yet; a function tool's own `filler` replaces it; `parallel` (false) |
| `speech` | `model`; `voice`: a preset name, `{"id": "voice_…"}` ([saved voice](#app-audio)), `{"reference": base64 WAV, "text": its words}` or `{"design": description}`; `speed` 0.5–2 (1); `chunking` `sentence` or `clause` (also at commas: earlier first audio, flatter intonation) |
| `output` | `audio` (true) and `text` (true): with `audio` false the session answers in text only and needs no speech model |

**Realtime session fields:** `input`, `turn_detection`, `transcription`, `conversation`, `tools`, `tool_choice`, `tool_settings`, `speech`, `output`

**Realtime turn_detection fields:** `type`, `silence_ms`, `threshold`, `prefix_padding_ms`, `min_speech_ms`, `interrupt_response`, `create_response`

**Realtime transcription fields:** `model`, `language`, `partials`, `partial_every_ms`

**Realtime conversation fields:** `owner`, `model`, `instructions`, `reasoning_effort`, `max_output_tokens`, `temperature`, `history`

**Realtime tool_settings fields:** `timeout_ms`, `filler`, `filler_after_ms`, `parallel`

**Realtime speech fields:** `model`, `voice`, `speed`, `chunking`

**Realtime output fields:** `audio`, `text`

**Realtime input fields:** `sample_rate`

**Realtime function tool fields:** `type`, `name`, `description`, `parameters`, `filler`

**Events the app sends**

| Event | Fields | Effect |
|---|---|---|
| `input.commit` | | End the current utterance (hold-to-talk release) and answer it |
| `input.clear` | | Drop audio not yet committed |
| `response.create` | `instructions`, `input` (messages for this response only), `tool_choice` | Ask for a response now (server-owned conversations) |
| `say` | `text`, `interrupt` | Speak these words as the assistant; `interrupt: true` speaks over a response in progress |
| `response.cancel` | | Stop the response and its playback, as a barge-in does |
| `response.text.append` | `text`, `response_id` (optional, first append) | Client-owned conversations: words to speak, as they arrive |
| `response.text.done` | | Client-owned: the response's words are complete |
| `conversation.item.create` | `item: {role, content}` | Add a message to the conversation |
| `conversation.item.delete` | `item_id` | Remove one |
| `tool.result` | `call_id`, `output` (text or JSON) | The answer to a `tool.call` |
| `playback.progress` | `response_id`, `samples` | How many of the response's output samples have played; send it every 100–250 ms while playing. Without it the server assumes playback began with the first frame and runs in real time |
| `session.update` | `config` | Change the configuration; new models are checked and held first |
| `ping` | `id` | Answered by `pong` |

**Events the server sends**

| Event | Fields | Meaning |
|---|---|---|
| `session.ready` | `session_id`, `protocol_version`, `input`, `output`, `config`, `limits`, `held`, `expires_at` | First event |
| `session.state` | `state` (`listening`, `thinking`, `speaking`), `config` after an update | The session's state changed |
| `input.speech_started` | `item_id`, `audio_start_ms` | Speech began (input clock, from the socket's first sample) |
| `input.speech_stopped` | `item_id`, `audio_end_ms` | The turn ended |
| `transcript.partial` | `item_id`, `text` | Interim words, when `partials` is on |
| `transcript.final` | `item_id`, `text`, `words` (`word`, `start`, `end` in input-clock seconds, where the model gives them), `language` | The user's turn. Empty text starts no response |
| `response.started` | `response_id`, `item_id`, `trigger` (`turn`, `response.create`, `say`, `client`) | A response began |
| `response.text.delta` | `response_id`, `text` | The answer's words as they are written (with `output.text`) |
| `response.text.done` | `response_id`, `text` | The complete written answer |
| `tool.call` | `response_id`, `call_id`, `name`, `arguments` (JSON text) | Run the app's tool and send `tool.result` |
| `tool.call.cancelled` | `response_id`, `call_id`, `reason` | The call timed out or the response was interrupted; drop its result |
| `playback.segment` | `response_id`, `segment`, `text`, `start_sample`, `samples` | One spoken phrase was sent: its words and where its audio lies in the response's output |
| `playback.clear` | `response_id` | Stop playing and discard all queued audio of this response now. Sent ahead of any queued audio |
| `turn.interrupted` | `response_id`, `item_id`, `reason`, `heard_text`, `played_samples` | The response was cut off; `heard_text` is what the conversation keeps |
| `response.done` | `response_id`, `item_id`, `status` (`completed`, `cancelled`, `failed`), `usage`, `timings`, `output_samples`, `heard_text` (when cancelled) | The response ended; its audio frames all came before this event |
| `conversation.item.created`, `conversation.item.deleted` | `item`, `item_id` | Answers to the app's item events |
| `error` | `code`, `message`, `event_type`, `fatal`, and `response_id`, `item_id` or `call_id` where one applies | Something failed; only `fatal` errors end the session |
| `pong` | `id` | Answer to `ping` |

`timings` in `response.done`, in milliseconds (null where they do not apply): `vad_end_ms` (the
silence waited before the turn ended), `stt_ms`, `llm_first_token_ms`, `tts_first_audio_ms`,
`end_of_speech_to_first_audio_ms` (the user's last sound to the first answer audio leaving the
server) and `total_ms`. In a client-owned conversation, the client's first response after a
heard turn carries that turn's `vad_end_ms`, `stt_ms` and end-of-speech wait, which then includes
the app's own time to answer.

**Error codes:** `invalid_event`, `invalid_config`, `invalid_audio`, `unauthorized`, `model_unavailable`, `not_admitted`, `transcription_failed`, `response_failed`, `speech_failed`, `tool_failed`, `tool_timeout`, `response_active`, `client_owned`, `suite_owned`, `empty_input`, `input_too_fast`, `input_too_long`, `session_expired`, `internal_error`

If the session's models fail three times in a row (`transcription_failed`, `response_failed` or
`speech_failed` with no success between), the server sends a fatal `model_unavailable` error and
closes the socket rather than leave a session that can no longer hear or speak; create a new one.

**The conversation is what was heard.** A completed answer joins the history whole. An
interrupted one joins as `heard_text`: the phrases played completely, and the share of the
current phrase's words its played samples cover. Send `playback.progress` for an exact count.
The model is shown a cut-off reply inside the user's next message, as words it had begun when
the user cut in, rather than as a reply of its own: models copy the length of their earlier
replies, and would otherwise start answering in fragments.
When the user speaks again before a turn's answer has started, that turn's `transcript.final`
still arrives and its words join the history, and one answer follows the later turn for both.
Conversation history stays in the server's memory for the session only.

**Client-owned conversations** (`conversation.owner: "client"`) keep their own history and model:
the server sends `transcript.final`, the app decides what to say, and sends it with
`response.text.append` (as its own model streams) and `response.text.done`. Barge-in, speech and
`heard_text` work the same; `response.create` returns `client_owned`.

**Tools.** When the model calls a function tool the server sends `tool.call` and waits up to
`timeout_ms` for `tool.result`, saying the filler if it takes long. A timeout sends
`tool.call.cancelled`, an `error` with `tool_timeout`, and tells the model the tool did not
answer. ToolLocker tools run on the server under the account's permissions; the app sees only the
spoken result.

**Limits.** Two sessions per account and eight per server at once (`not_admitted` beyond);
30 minutes per session (`session_expired`, fatal); utterances up to 60 seconds; events up to
256 KiB. Every model call is an ordinary request from the account, so allowances, model
permissions and logging apply; create the session with `X-LoadCoach-Log: off` to make every call
unlogged (needs `unlogged`).

## Files and batches {#app-batches}

Batches run many requests durably, in the OpenAI Batch format.

1. Write a JSONL file, one request per line:
   `{"custom_id": "a1", "method": "POST", "url": "/v1/chat/completions", "body": {...}}`.
2. Upload it with `POST /v1/files` as a multipart form, with `purpose` set to `batch` and the
   JSONL file as `file`:

**File upload form fields:** `purpose`, `file`

3. `POST /v1/batches` with the returned file `id`:

**Batch fields:** `input_file_id`, `endpoint`, `completion_window`, `metadata`

```json
{"input_file_id": "file-123", "endpoint": "/v1/chat/completions", "completion_window": "24h"}
```

4. Poll `GET /v1/batches/{id}` for `status` and `request_counts`, then download
   `output_file_id` and `error_file_id` with `GET /v1/files/{id}/content`.

**Batch endpoints:** `/v1/chat/completions`, `/v1/responses`, `/v1/completions`, `/v1/embeddings`, `/v1/rerank`, `/v1/images/generations`, `/v1/images/edits`, `/v1/audio/generations`, `/v1/videos/generations`

`endpoint` and each line's `url` must be one of these; a video line takes the
[video fields](#app-video). Lines that do not suit the endpoint's models are refused before the batch
starts. File size and line limits are set by the administrator; a file over the limit returns 413.

## Retained media assets {#app-assets}

Use the `asset_id` already returned by a media job or workflow to read the same retained file
available in the console. `GET /owg/assets/{id}` returns `id`, `kind` (`image`, `audio`, `video`
or `upload` for references, masks and recordings), `media_type`, `bytes`, `sha256`, `created`
(Unix seconds), `job` (its originating job ID or null), `application`, `application_declared`,
`project`, `conversation` and `operation`. Unknown attribution and context are null.
Images and videos include `width` and `height`. Audio and video include `seconds`.

`POST /owg/assets` accepts multipart form data with exactly one `file`, plus optional
`project`, `conversation` and `operation` fields with the same syntax as Responses.
PNG, JPEG and WebP uploads are limited to 20 MiB and the account's pixel limit. WAV, FLAC, Ogg
and MP3 uploads use the account's audio upload limit (32 MiB by default). The API returns 201
with the asset facts and records the key's app or the self-declared `X-Suite-Application` label.
Unsupported formats return 415 `unsupported_media`. Oversize files return 413.

`GET /owg/assets` returns `object: "list"`, `data`, `first_id`, `last_id` and `has_more`.
Use `last_id` as the next `after` cursor. The list includes only the caller's retained assets.

Use `{"asset_id":"…"}` in place of an inline image in `image`, `references` or `mask`
on image requests. The same form works in music generation's `audio`, speech's
`voice_audio`, script lines' `voice_audio`, and JSON `file` on audio transcription,
translation and diarization. Normal request bounds still apply. Foreign, missing and temporary
references return 404 `asset_not_found`.

`GET /owg/assets/{id}/content` returns the original bytes by default. Use `variant=thumbnail`
for the retained image thumbnail or video poster (PNG) and `Range` for partial reads.
Unsupported variants return 400 `invalid_variant`. Missing files, temporary files, foreign
assets, and unavailable thumbnails return 404 `asset_not_found`.

`DELETE /owg/assets/{id}` returns `{"id":"…","deleted":true}`. Active job references and saved
voice references return 409 `asset_in_use`.

Retained media have no default storage quota. A site can set a positive quota for video.

## Retained media jobs {#app-media-jobs}

Set `"background": true` in JSON requests to `/v1/images/generations`, `/v1/images/edits`
or `/v1/audio/generations` to enqueue a retained job. The HTTP 202 reply contains `id`,
`object: "media.job"`, `status: "queued"` and `model`. Background work requires logging
and uses the current permissions of both the account and its registered app. Poll the job ID
or connect to its events endpoint. Background admission checks published model bounds before
queueing. Published image workflows have their own request contract and run live.

Direct, streamed and background submissions accept `project`, `conversation` and `operation` with the same
syntax as Responses. `operation` sets the request trace and must match
`X-LoadCoach-Trace` when both are supplied. App attribution comes from the key's app,
with `X-Suite-Application` used as a self-declared label for other keys.
An admitted direct or streamed generation with logging enabled returns `X-Suite-Media-Job`.
Published workflow calls also return the job header and retain the exact workflow version and stage settings.
The job record is available through the same read endpoints. Close the client connection
to stop live generation. A control-node restart ends unfinished live generations.

`GET /owg/jobs/{id}` reads an owned image, video or audio job from the same records used
by the console. It returns `id`, `object: "media.job"`, `kind`, `model`, `status`, `created`,
`completed`, `outputs`, `progress`, `application`, `application_declared`, `project`,
`conversation` and `operation`. Unrecorded context and attribution are null. Timestamps use Unix seconds; `completed` is null
until the batch ends. Outputs contain `asset_id` and any recorded `seed`, `output` or `step`.
The record includes `request` (saved request settings with inline media omitted), `source_assets`
(known input asset IDs), `effective.outputs` (retained per-output settings), `request_ids` and
`error` (the first failed line's code and a message, or null).
`started` is the first retained model request time. `usage` reports known `gpu_seconds`
and `cost` in USD from retained request outcomes. Unavailable measurements are null.
`progress` contains `done` (successful and failed lines), `total`, `failed` and the current
`queue_position` if known. Status is the batch status. A completed batch can contain failed lines.
Missing and foreign jobs return 404 `job_not_found`.

`GET /owg/jobs` returns `object: "list"`, `data`, `first_id`, `last_id` and `has_more`.
Use the previous page's `last_id` as `after`.

`GET /owg/jobs/{id}/events` streams `job.progress` snapshots and one `job.ended` snapshot
when the job reaches a terminal state. A snapshot may include `preview_b64` when the engine
provides a preview. On reconnect, send the last received SSE event ID in `Last-Event-ID`
to continue numbering. The server starts with the latest snapshot.

`POST /owg/jobs/{id}/cancel` takes no fields and returns the updated job. In-progress or
paused jobs can be cancelled. Repeat requests during or after cancellation return the existing
status. Other statuses return 409 `job_not_cancellable`.

`DELETE /owg/jobs/{id}` removes a finished job from the media history and returns
`{"id":"…","deleted":true}`. Saved outputs and the underlying Batch ledger entry remain.
Attempting to delete an active job returns 409 `job_running`.

## Image extraction {#app-extraction}

Extraction reads text, receipts, tables or custom fields from an image with a vision model, and
keeps the result for review. These endpoints are on the model API listener.

1. `GET /owg/extraction-models` lists the models this account may use for extraction.
2. Upload the image: `POST /owg/extraction-assets` as a multipart form with exactly one file
   part named `image` (or `file`). The response's `id` is the `asset_id`.
3. Submit a job with `POST /owg/extractions`:

**Extraction fields:** `asset_id`, `task`, `model`, `node`, `output_format`, `instructions`, `detail`, `schema`, `keep_breaks`, `mark_unclear`, `temporary`, `retry_of`

```json
{"asset_id": "ASSET_ID", "model": "qwen2.5-vl", "task": "receipt", "output_format": "json"}
```

4. Poll `GET /owg/extractions/{id}` until `status` is `completed` or `needs_review`, then read
   `text` (rendered output), `data` (structured result) and `warnings`.

`task` is `describe`, `text` (default), `receipt`, `table` or `custom`; `custom` needs a JSON
`schema`. `output_format` is `plain` (default), `layout`, `markdown`, `json` or `csv`; CSV is
for receipts and tables only. `detail` is `concise` or `detailed`. `schema` uses the
[JSON Schema keywords](#app-chat) listed under Responses. `temporary: true` keeps the job for a day
instead of 30 days; `retry_of` names an earlier extraction of this account to retry. Send an `Idempotency-Key` header (at most
120 printable characters, no spaces) so a resent submit returns the first job instead of a second.

**Extraction preset fields:** `name`, `spec`

`POST /owg/extraction-presets` saves `spec`, which takes the extraction fields above except
`asset_id`.

**Extraction review fields:** `revision`, `data`, `reviewed`

`PATCH /owg/extractions/{id}/review` saves corrected `data` against the job's current integer
`revision` (a stale revision returns 409; `data` that does not fit the task's shape returns 400
`invalid_structured_output`), with `reviewed` true or false. The
[Image extraction guide](/docs/web-app/image-extraction) covers review and exports.

## Errors {#app-errors}

Errors are JSON objects in the OpenAI shape:

```json
{"error": {"message": "The model 'qwen3-9b' does not exist. Available: qwen3-8b", "type": "loadcoach_error", "code": "model_not_found"}}
```

Show `message` to the user. Branch on the status and `code`, not on the message text.

| Status | Meaning | What the app should do |
|---|---|---|
| 400 | Invalid input: an unknown field, a value out of range or a model of the wrong kind | Fix the request; do not retry it unchanged |
| 400 `context_too_small` | The prompt and answer exceed the loaded window | Shorten it, or retry later if `loaded_context` < `max_context` ([Context windows](#app-context)) |
| 401 | Missing, wrong, revoked or expired key | Ask for a new key |
| 403 | The account lacks the model, ability or sensitivity level | Explain; do not retry |
| 403 `scope_missing` | A single sign-on access token without the scope this needs (`owg-models` for the model API) | Ask for that scope at sign-in, if the app is allowed it |
| 404 | No such model, or a record that is missing or not this account's | Refresh `GET /v1/models` or the list |
| 409 | A required model identity changed, every node holding the model is disabled for new work, or the request conflicts with current state | Read `message` before retrying |
| 413 | The body is too large | Send less |
| 429, 503 | Busy, out of allowance, or the model's node is unavailable | Wait for `Retry-After` when present; a spent allowance does not recover by retrying |
| 429 `rate_limited` | Through the operator's public address only: too many changes with this key in a minute, or too many wrong keys from this address | Wait for `Retry-After`; fix the key before retrying |
| 503 `Not admitted: …` | The node is quiet but the model cannot fit: other programs use the memory, or held models are in the way | Answered within seconds instead of waiting. `message` names what is in the way; `Retry-After` is when a hold in the way ends, unless renewed |
| 502, 504 | The model engine failed or timed out | Retry later, once |

A stream that started with 200 can still end early. Check for a final chunk or terminal event.

## Query parameters {#app-query}

Two parameters work on any endpoint: `key` (the API key, when the client cannot send
`Authorization`) and `node` (the compute node to use, where callers may choose). The endpoints
below read these as well; an endpoint not listed takes no other query parameters.

| Endpoint | Parameters | Values |
|---|---|---|
| `GET /v1/videos` | `after`, `limit`, `order` | `after` is the last job ID of the previous page; `limit` 1–100 (default 20); `order` `asc` or `desc` (default) |
| `GET /v1/videos/{id}/content` | `variant` | `video` (default, WebM) or `thumbnail` (the poster) |
| `GET /v1/responses/{id}/input_items` | `after`, `limit`, `order` | As for videos, with item IDs |
| `GET /v1/responses/{id}` | `stream`, `starting_after` | `stream=true` follows an owned background response. `starting_after` is a nonnegative sequence number |
| `GET /v1/responses` | `project`, `conversation`, `operation`, `application`, `model`, `status`, `since`, `until`, `after`, `limit`, `order` | Exact-match filters plus inclusive ISO 8601 creation times with UTC offsets. Use `last_id` as `after`. Limit 1–100 (default 20), order `asc` or `desc` (default) |
| `WS /v1/realtime` | `session_id` | The `session_id` from `POST /v1/realtime/sessions`; never put the key in the address |
| `GET /v1/audio/transcriptions/jobs/{id}/content` | `response_format` | `json`, `verbose_json`, `text`, `srt` or `vtt` (default the job's) |
| `GET /owg/extractions` | `cursor` | The previous page's `next_cursor` |
| `GET /owg/extractions/{id}/export` | `format`, `revision` | `format` is an output format (default the job's); `revision=original` exports the result before corrections |
| `GET /owg/extraction-assets/{id}` | `prepared` | `1` downloads the PNG the model was sent instead of the original upload |
| `GET /owg/assets/{id}/content` | `variant` | `original` (default) or `thumbnail` |
| `GET /owg/assets` | `kind`, `project`, `conversation`, `operation`, `application`, `job`, `since`, `until`, `after`, `limit`, `order` | Exact-match filters plus inclusive ISO 8601 creation times with UTC offsets. Use `last_id` as `after`. Limit 1–100 (default 20), order `asc` or `desc` (default) |
| `GET /owg/jobs` | `kind`, `status`, `project`, `conversation`, `operation`, `application`, `since`, `until`, `after`, `limit`, `order` | Exact-match filters, media kinds `image`, `video`, `audio`, and batch status. Date and paging parameters match the assets list |
| `GET /owg/docs/catalogue` | `offset` | Paging offset, in steps of 20 (`next_offset`) |
| `GET /owg/docs/search` | `q`, `scope`, `limit` | Query text; a section slug from the catalogue; 1–10 results |
| `GET /owg/docs/article` | `url`, `anchor`, `offset` | An article `url` from the catalogue or a search hit; an optional section `anchor`; a character `offset` for long articles |

A documentation request with an unknown or repeated parameter is refused with 400.

## Headers {#app-headers}

Header names are case-insensitive. Every header an app may send is in the first two tables; the
third lists what responses carry. The fourth names the server's own headers so they are not
mistaken for options.

**Standard headers an app sends**

| Header | Use |
|---|---|
| `Authorization: Bearer API_KEY` | Every request ([Addresses and authentication](#app-connect)) |
| `Content-Type` | `application/json`, or `multipart/form-data` for uploads and the OpenAI SDK's image and audio forms |
| `Idempotency-Key` | On `POST /owg/extractions` (at most 120 printable characters, no spaces) and on agent chat models (1–128 characters): a resend with the same key returns the first result; reusing it with a different body returns 409 |
| `Range` | A byte range of `GET /v1/videos/{id}/content`; 416 when it cannot be served |
| `traceparent` | Optional W3C trace context, adopted when valid |
| `User-Agent` | Shown beside the key's sessions under **My account → API keys** |
| `Mcp-Session-Id` | MCP clients on the tools listener; groups the session's calls when no trace is sent |

**openWeightGym headers an app may send**

| Header | Effect |
|---|---|
| `X-Suite-Application: my-app` | Declares a label in usage and logs (1–128 ASCII letters, digits, `.` `_` `:` `-`). The console's stored Responses ledger shows it in italics when the key has no app attribution. A key issued through an app records that app's account in the ledger regardless of this header. Invalid labels are ignored. The header grants no permissions |
| `X-Suite-Node: NAME` | The compute node to use, as `?node=NAME` does |
| `X-LoadCoach-Trace: job-42` | Groups related calls as one piece of work (1–128 letters, digits, `.` `-` `_` `:`). A trace keeps its highest sensitivity |
| `X-LoadCoach-Priority: high` | `high`, `normal` or `low` admission order; high needs the `high` ability |
| `X-LoadCoach-Sensitivity: sensitive` | `normal`, `sensitive` or `restricted`, within the account's allowance; non-normal work stays local |
| `X-LoadCoach-Log: off` | Keeps no record, where the account has `unlogged`. No other value; not with trace or sensitivity headers, hosted models or offload |
| `X-Turnstile-No-Wake: 1` | Fail fast with 503 instead of waking an asleep node |
| `X-LoadCoach-Offload: MODEL` | A hosted model the server may use instead when the local one would wait, subject to access, sensitivity and spending policy |
| `X-LoadCoach-Require-Model-ID`, `X-LoadCoach-Require-Fingerprint`, `X-LoadCoach-Require-Build` | Sent together (each 1–256 characters), they pin the exact local model, settings and engine build; a mismatch returns 409 before inference. Answers tell these values only to an account that may manage models: otherwise use the ones an administrator gives you from the model's Fingerprints record |
| `X-LoadCoach-Require-Model-Name: NAME` | Requires this exact local model name on any node; hosted models and offload are refused |
| `X-LoadCoach-Lock: TOKEN` | Runs on GPUs the caller reserved with `POST /loadcoach/lock` (the `lock` ability; an operator tool, not needed by apps) |
| `X-Suite-Session-Mode` | Agent chat models only: `fresh` (default) or `persistent` |
| `X-Suite-Session-ID` | Agent chat models only: resume a persistent session returned earlier |
| `X-ToolLocker-Sets: a,b` | MCP clients: limit the tools listed to these comma-separated tool sets, within the account's permissions |
| `X-LoadCoach-From: ADDRESS` | The sign-in page only, on its challenge calls: the browser's IP address, for throttling and the sign-in record. Believed only from a key with `sign-in-page`; ignored from any other |
| `X-LoadCoach-Agent: TEXT` | The sign-in page only, as above: the browser's `User-Agent` (at most 300 characters), shown beside the person's sign-ins |

**Response headers an app may read**

| Header | Meaning |
|---|---|
| `X-Request-ID` | On every response. Log it with errors |
| `X-LoadCoach-Request-ID` | The request number administrators see under **Model requests**; absent for unlogged work |
| `X-LoadCoach-Context-Tokens` | The context window a chat or completion answer was served with ([Context windows](#app-context)) |
| `X-LoadCoach-Answered` | The local model that answered, after any role pick: its name |
| `X-LoadCoach-Role`, `X-LoadCoach-Picked`, `X-LoadCoach-Because` | For a role: the role, the model it picked and why |
| `X-LoadCoach-Node`, `X-Turnstile-Node` | The node that answered, or the node that did not |
| `X-Turnstile` | `compute-off` or `busy` on a 503 that came from the gateway rather than the model |
| `X-LoadCoach-Outcome` | How compute ended a request it refused or could not load |
| `X-LoadCoach-Estimated-Wait`, `X-LoadCoach-Estimate-Basis` | Advisory queue wait in seconds (or `unknown`) and how it was estimated |
| `X-LoadCoach-Hosted` | A hosted model answered: its name |
| `X-Suite-Allowance` | JSON list of spending allowances near their limit (`scope`, `name`, `recorded`, `allowance`, `remaining`, `reset_at`), when the administrator warns instead of blocking |
| `X-Suite-Ignored-Parameters` | Agent chat models: the comma-separated fields that were dropped |
| `X-Suite-Image-Temporary`, `X-Suite-Audio-Temporary` | `1` when the generated file is not kept in the library |
| `X-Suite-Media-Job` | Retained job ID for an admitted logged direct or streamed image or audio generation |
| `X-Audio-Sample-Rate`, `X-Audio-Format` | Streamed speech: `24000` and `pcm_s16le` |
| `X-Suite-Retained` | `1` when a listing was answered from the last known state because a node did not answer |
| `X-Suite-Data-Owner` | The control node answered from its own records |
| `X-Suite-Proof` | Signature of a worker's answer, checked by the gateway; apps can ignore it |
| `Retry-After` | Seconds to wait, on 429 and 503 |
| `X-Content-Type-Options`, `X-Accel-Buffering` | Standard `nosniff` and stream buffering hints |
| `X-Frame-Options` | `DENY` on the single sign-on issuer's pages, which may not be framed |
| `Referrer-Policy` | `same-origin` on the single sign-on issuer's pages: an app is not told the issuer address a person came from |

An app is not told how the system is built. `X-LoadCoach-Model-ID`, `X-LoadCoach-Configured-Fingerprint`,
`X-LoadCoach-Fingerprint`, `X-LoadCoach-Build`, `X-LoadCoach-Answered-ID`, `X-LoadCoach-Answered-Fingerprint`
and `X-LoadCoach-Service` are kept for the site itself. An API key or a session made through an app
receives them only when its account may manage models, which can read every model's settings anyway.

**Server headers an app must not send**

These pass between openWeightGym's own services. The gateway strips or ignores them from
clients, or they need a signature an app cannot make; sending one does nothing useful.
`X-Suite-Statement`, `X-Suite-Client-Origin`, `X-Suite-Site-Call`, `X-Suite-Schedule`, `X-Suite-User-ID`,
`X-Suite-Instance`, `X-Suite-Model`, `X-Suite-Profile`, `X-Suite-Request-ID`, `X-Suite-Adaptor`,
`X-Suite-Signature`, `X-Suite-Dump-Method`, `X-Suite-Image-Owner`, `X-Suite-Audio-Owner`,
`X-LoadCoach-For`, `X-LoadCoach-Role-Context`,
`X-LoadCoach-Proxy-Seen`, `X-LoadCoach-Task`, `X-LoadCoach-Probe-ID`, `X-LoadCoach-Image-Owner`,
`X-LoadCoach-Upscaler-Path`, `X-MirrorWall-Job`, `X-MirrorWall-Line`, `X-MirrorWall-Intermediate`,
`X-SoundRoom-Job`, `X-SoundRoom-Line`, `X-Hermes-Session-Key`, `X-Twilio-Signature`,
`X-Turnstile-Report-Cache`, `X-Forwarded-For`, `X-Real-IP` (believed only from the operator's own reverse proxy), and `X-Forwarded-Host` and
`X-Forwarded-Proto` (set by a reverse proxy; the realtime `ws_url` follows them). Roles are chosen
with the `model` field, never a header. ToolLocker sends `X-Subscription-Token` only to the
configured hosted search provider. `X-OWG-On-Behalf-Of` is issued by OWG for outbound
registered MCP tool calls; client requests to OWG must omit it. `X-CSRF-Token` is the console's own:
its pages send their sign-in session's safety token with it, and the API takes no such header.

[Headers](/docs/api/headers) explains each in more depth.

## Changes {#app-changes}

| Date | App contract change |
|---|---|
| 2026-12-12 | Added offline grants, retained Responses and media records, model discovery, OpenAPI, web research and caller assertions for registered MCP apps. |
| 2026-12-12 | Added `GET /owg/sso/my-apps`, listing each person's apps, and the console when shown, with home, icon and description. |

## Related

[App integration overview](/docs/api/integration-overview) · [Authentication and keys](/docs/api/authentication) · [Examples](/docs/api/examples) ·
[OpenAI compatibility](/docs/api/openai) · [MCP endpoint](/docs/api/mcp) ·
[Generated endpoint inventory](/docs/api/custom)
