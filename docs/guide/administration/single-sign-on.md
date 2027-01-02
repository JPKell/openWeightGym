<!--docs
title = "Single sign-on"
summary = "Let your web apps sign people in with their OWG accounts, on your own sign-in page."
order = 35
covers = ["/users"]
-->
# Single sign-on

OWG is an OpenID Connect provider: your web apps send people to it to sign in, and they arrive back signed in with their OWG account. Accounts, groups, second steps and disabling stay on the **Users** and **Groups** pages; nothing is copied into the apps.

## Before you start

You need [account-management access](/docs/system/abilities#ability-manage-users) and a host name for the issuer, such as `auth.example.com`, on the same domain as your apps.

1. Point the issuer host at the console listener on your TLS reverse proxy, keeping the original `Host` header. The console answers only single sign-on addresses on that host.
2. Add the proxy's address to `trusted_proxies` in the console's settings file, so sign-in limits and records see each person's own address.

## Turn it on

In **Settings → Security → Single sign-on**:

1. Set **Issuer address** to the issuer host's HTTPS address. Empty turns single sign-on off.
2. Set **Console address** to the console's public HTTPS address. The console then signs people in through the issuer, as any app does (see [How the console signs in](#how-the-console-signs-in)). Everyone signed in to the console before signs in once more.
3. Optionally set **Sign-in page** and its **Sign-in page health check** to use your own page instead of the issuer's form. When the health check fails, people see the issuer's form instead.
4. **Access token lifetime** decides how soon a disabled account, a changed group or a removed app stops working in apps (5 by default).

## Register an app

Each app signs in through its own account.

1. In **Users**, add an account for the app and limit its group, models and tools as you would for a key: a sign-in through the app can do no more than both the app and the person.
2. In the account's **Single sign-on** card, fill in the name people see, the **Kind** (**Keeps a secret on its server**, or **Public** for a browser, mobile or desktop app, which must use PKCE), the exact redirect addresses, any after-sign-out addresses and, optionally, what a launcher of the person's apps shows: a **Home address** where it opens the app, an **Icon address** for its picture and a one-line **Description**.
3. Tick the **Groups that may sign in to it**. Mark it **Trusted** only for your own apps; others ask each person to agree once.
4. Tick **May use models on a person’s behalf** to let its access tokens call `/v1`. Tick **Allows offline access** when it needs to refresh after shared sign-out, subject to the [group’s offline grant policy](/docs/administration/groups).
5. Select **Register as an app** and copy the client secret shown once (a public app has none). Give the app the client ID, any secret and the issuer address; it reads everything else from the issuer's `/.well-known/openid-configuration`.

## Choose who may use each app

An app is open to the groups ticked in its registration. The same choice is on each group's page, under **What members may do → Single sign-on apps**, and saving either changes both.

To make an exception for one person, open their account in **Users**: **Permissions → Single sign-on apps** ticks the apps they may use. **group** marks the apps their group may; tick one their group may not to give it to them alone, or untick one to take it away from them. Exceptions stay with the account when its group changes, as given or taken abilities do. They apply at once: a person taken off an app cannot sign in to it again, and its refresh fails within the access-token lifetime.

Apps can show each person their own list through [`GET /owg/sso/my-apps`](/docs/api/app-builder#app-sso), for example as a launcher on your sign-in page.

### List the console

The console can appear in that list as well, with `console` as its client ID. It is chosen the same way: tick **openWeightGym** (marked **list only**) on a group's page or a person's. It starts ticked for no one. Its title, home, icon and description are in **Settings → Security → Single sign-on**: **Console title in app lists**, **Console home in app lists** (empty uses **Console address**), **Console icon in app lists** and **Console description in app lists**.

The ticks only decide whether the list shows the console. They do not stop anyone signing in to it: every account may sign in to the console.

## How the console signs in

Once the issuer and the console address are both set, the console is an ordinary client of its own issuer, with the client ID `console`. Weight Room registers it with Turnstile when it starts and keeps the client secret in memory alone; nothing needs registering by hand.

- A page asked for without a sign-in goes to `/auth/login`, then to the issuer. Someone already signed in there comes straight back; anyone else sees the sign-in page, or the issuer's own form when the page's health check fails.
- The console keeps a server-side session: the browser holds only a `__Host-session` cookie, and its tokens are sealed in the accounts store's `suite_sessions` table with a key in the keys folder (`console-session.key`, made on first use). A session lasts 7 days without use and 30 days at most.
- The session's access tokens carry the `owg-console` scope, which no other app may ask for, and reach what the person's account may do. They last the **Access token lifetime** and are refreshed one at a time.
- Every form and request that changes something carries the session's safety token: a `csrf_token` field in the console's forms, and the `X-CSRF-Token` header for its scripts. One without it is refused with 403 "This page's safety token has expired"; reloading the page fixes it.
- **Sign out** ends the console session and the shared sign-in, with every app's tokens it reached, and comes back to the console. Ending a shared sign-in on a person's account or in **My account** signs the console out too.
- The console answers people only on the console address: another address, such as a LAN address, sends the browser there. Its own sign-in form at `/sign-in` sends people to the issuer too, so console keys made by that form, and console cookies from before, no longer sign anyone in.

Without an issuer or a console address, the console signs people in with its own form, as before. The issuer's sign-in form remains the fallback for your sign-in page.

The issuer's own pages (its sign-in form, **Allow APP?**, **Signed out** and **Sign-in problem**) and the console's `/sign-in` need JavaScript, as the console does. On the issuer address they load only the console's own files from `/web/assets/`, under the strict content policy, and tell other sites nothing of the address they came from (`Referrer-Policy: same-origin`).

## Use your own sign-in page

Register the sign-in page as an app as above, tick **This is the sign-in page**, and give its account's own key the **sign-in-page** ability under **Permissions**. Put that key on the page's server only. [Building a sign-in page](/docs/api/sign-in-page) walks through the calls the page makes.

## Second steps: passkeys, authenticators and recovery codes

People set these up themselves on your sign-in page, if it offers the [self-service calls](/docs/api/sign-in-page#self-service).

- **A passkey** signs someone in without a password: their phone or computer checks a fingerprint, face or PIN. It cannot be phished and counts as the second step. It works on the sign-in page and on the issuer's own form.
- **An authenticator app** adds a six-digit code to the password. Once someone has set one up it is always asked for, whether or not their group requires it.
- **Recovery codes** stand in for either when a device is lost. Each of the ten works once.

**Settings → Security → Administrators need a second step** requires one of every account that is a superuser or may manage something. Someone without one sets up an authenticator at their next sign-in, so nobody is locked out. Groups can require the same of their members.

For someone who lost everything, open their account in **Users** and select **Forget their second step**: it removes their authenticator, passkeys and recovery codes. Without any administrator left, run `weightroom user forget-code NAME` on the control node.

## Signing keys

The issuer signs what apps receive with a key it replaces every 90 days (**Signing key replaced every**). The next key is published before it is used and the last one is kept until the replacement after, so nobody is signed out. `weightroom user signing-keys` on the control node lists them and `--rotate` replaces the key now. If a key may have leaked, `--leaked` also stops publishing the earlier keys at once; apps then refuse what those signed, and people open the app again.

The keys are in `keys/sso-signing-keys.json`, encrypted with the same key as authenticator seeds. If that encryption key is lost, move the file away and restart: new signing keys are made.

## Limits and troubleshooting

The **Single sign-on** card on a person's account lists shared sign-ins and offline grants. Use **End** to sign out of every app reached by that shared sign-in. Use **Revoke** to separately end an app's offline grant and its access tokens. Disabling an account or changing its password ends offline access. Everyone can see and revoke their own grants in **My account**. Sign-in and grant activity appear in the Event log.

A console sign-in that comes back without one (cancelled, too slow, or refused by the issuer) shows why on `/sign-in` with a **Sign in** button; it never retries on its own.

An app shown `access_denied` is not open to the person (their group may not use it, or it was taken away from them), or the person declined. `invalid_request` usually means the redirect address differs from the registered one in any character.

## Related

[Users](/docs/administration/users) · [Groups](/docs/administration/groups) · [Authentication and keys](/docs/api/authentication) · [Building apps](/docs/api/app-builder#app-sso)
