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
2. Set **Console address** to the console's public address. The console then signs in silently when someone is already signed in elsewhere, and its own sign-in form starts the shared sign-in.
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

The ticks only decide whether the list shows the console. They do not stop anyone signing in to it: every account may still sign in to the console with its password.

## Use your own sign-in page

Register the sign-in page as an app as above, tick **This is the sign-in page**, and give its account's own key the **sign-in-page** ability under **Permissions**. Put that key on the page's server only. [Building a sign-in page](/docs/api/sign-in-page) walks through the calls the page makes.

## Limits and troubleshooting

The **Single sign-on** card on a person's account lists shared sign-ins and offline grants. Use **End** to sign out of every app reached by that shared sign-in. Use **Revoke** to separately end an app's offline grant and its access tokens. Disabling an account or changing its password ends offline access. Everyone can see and revoke their own grants in **My account**. Sign-in and grant activity appear in the Event log.

An app shown `access_denied` is not open to the person (their group may not use it, or it was taken away from them), or the person declined. `invalid_request` usually means the redirect address differs from the registered one in any character.

## Related

[Users](/docs/administration/users) · [Groups](/docs/administration/groups) · [Authentication and keys](/docs/api/authentication) · [Building apps](/docs/api/app-builder#app-sso)
