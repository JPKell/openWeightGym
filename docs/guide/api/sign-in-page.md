<!--docs
title = "Building a sign-in page"
summary = "Make your own page the place people sign in for every app, using the login challenge."
order = 34
covers = []
-->
# Building a sign-in page

With single sign-on, people can sign in on a page of your own instead of the console's form. openWeightGym still checks the password, the authenticator and the group's rules; your page only shows the form and passes on what was typed. The exact fields and every answer are in the [app-builder brief](/docs/api/app-builder#app-sso-page); this guide is the walk-through.

## Before you start

- [Single sign-on](/docs/administration/single-sign-on) is set up, and you know the issuer address (`ISSUER` below, such as `https://auth.example.com`).
- The page has a server of its own. Its calls carry a key, so they never come from the browser.
- In **Users**, an account for the page is registered as an app with **This is the sign-in page** ticked, and its key has the **sign-in-page** ability. Keep that key (`PAGE_KEY`) in the server's environment, not in its source.

## How a sign-in goes

1. An app sends the browser to the issuer. When nobody is signed in, the issuer sends it on to your page as `YOUR_PAGE?challenge=ID`.
2. Your server asks `GET ISSUER/owg/sso/challenges/ID` which app is asking, and shows the form with that name.
3. The form posts to your server, which sends the name and password to `POST ISSUER/owg/sso/challenges/ID/sign-in`.
4. If openWeightGym needs more (an authenticator code, a new password), the answer says so and your page asks for it, then sends everything again.
5. On success, your server sends the browser to `redirect_to` with a 303. The issuer finishes the sign-in and returns the person to the app. The next app they open signs them in without asking.

## Do it

Call the issuer by its public address, as an app does. The issuer answers these addresses only on its own host name, so a call straight to the console's port is refused.

```python
import os
from urllib.parse import quote

import httpx

ISSUER = "https://auth.example.com"
owg = httpx.Client(base_url=ISSUER, timeout=10,
                   headers={"Authorization": "Bearer " + os.environ["OWG_SIGN_IN_PAGE_KEY"]})


def describe(challenge):
    """Which app is asking, or None when the challenge has run out."""
    answer = owg.get("/owg/sso/challenges/" + quote(challenge, safe=""))
    if answer.status_code == 404:
        return None
    answer.raise_for_status()
    return answer.json()  # {"app": "Kitchen", "trusted": true, "scopes": [...], "login_hint": null, "expires_in": 600}


def sign_in(challenge, typed, browser_address, user_agent):
    """Pass on what was typed. Returns ("go", address) or ("ask", error) for the next screen."""
    fields = {key: typed[key] for key in ("name", "password", "code", "new_password") if typed.get(key)}
    answer = owg.post("/owg/sso/challenges/" + quote(challenge, safe="") + "/sign-in", json=fields,
                      headers={"X-LoadCoach-From": browser_address, "X-LoadCoach-Agent": user_agent[:300]})
    if answer.status_code == 200:
        return "go", answer.json()["redirect_to"]
    error = answer.json()["error"]
    if answer.status_code == 429:
        error["retry_after"] = int(answer.headers.get("Retry-After", "60"))
    return "ask", error
```

Choose the next screen from the status and `error["code"]`:

| Status, `code` | Show |
|---|---|
| 401 `wrong` | "Wrong name or password", and the form again |
| 403 `code_required`, `code_wrong` | A field for the six-digit authenticator code or a recovery code. Send it with the name and password |
| 403 `passkey_required` | The passkey button, and a field for a recovery code |
| 403 `second_step_setup` | `error["secret"]` as text and `error["uri"]` as a QR code, then the code field |
| 403 `password_change` | Two fields for a new password of at least `error["password_min_length"]` characters; send it as `new_password` |
| 429 `throttled` | "Too many tries", and wait `retry_after` seconds |
| 404 | The sign-in ran out: offer a link back to the app |
| 503 | Single sign-on is off or not answering: "try again later" |

Keep the name, and the password, only for the length of one sign-in; never write them to a log or a cookie. To show a **Cancel** button, post to `ISSUER/owg/sso/challenges/ID/cancel` and send the browser to the `redirect` in the answer: the app is told the person declined.

### Offer a passkey

When the challenge's answer has `"passkeys": true`, show a **Sign in with a passkey** button. Your server fetches the options from `…/challenges/ID/passkey`, the browser answers them with `navigator.credentials.get`, and your server posts that answer to `…/challenges/ID/passkey/sign-in`. The [brief](/docs/api/app-builder#app-sso-page) has the exact calls.

Passkeys belong to a domain. Serve your page on the parent of the issuer's host (`example.com` for `auth.example.com`), or under it, so that the same passkey also works on the issuer's own form while your page is down. Moving the page to another domain later makes every passkey useless there: people sign in with a recovery code or an administrator forgets their second step.

### The person's address

Send the browser's own IP address as `X-LoadCoach-From`. openWeightGym uses it to slow down password guessing from one address and records it with each sign-in. Behind a reverse proxy, take the address the proxy reports (such as `X-Real-IP`), and only from your own proxy. If the page reported one address for everybody, one person's wrong guesses would slow everyone down.

### Health check

Give the page an address that answers 2xx while it can sign people in, and enter it as the **Sign-in page health check**. While it fails, people are shown the issuer's own form, so sign-in keeps working while your page is down.

## Self-service

To let people change their own password, authenticator, passkeys and recovery codes on your page, register the page as a trusted app that may ask for `owg-account`, sign the person in through it as any app does, and call the `ISSUER/owg/account/…` addresses with their access token. The brief lists the fields and answers. Changing a password ends the person's other sign-ins.

## Show the person's apps

Once someone is signed in through the page, `GET ISSUER/owg/sso/my-apps` with their access token lists the apps they may use, each with its title, home address, icon and description, for a launcher. Leave out the entry marked `sign_in_page`, which is your page itself. The console appears as the entry whose `client_id` is `console` when the administrator shows it to the person. The [brief](/docs/api/app-builder#app-sso) has the exact answer.

## Limits and troubleshooting

- **Every call answers 403:** the key lacks the **sign-in-page** ability.
- **Every call answers 404 with "Single sign-on answers at …":** the call went to a different host name than the issuer's.
- **People always see the issuer's form instead of your page:** the health check is failing, or **Sign-in page** in Settings is empty.
- A challenge lasts ten minutes and works once. A person who waits longer starts again from the app.

## Related

[Single sign-on setup](/docs/administration/single-sign-on) · [App-builder brief](/docs/api/app-builder#app-sso) · [Authentication and keys](/docs/api/authentication) · [Errors and limits](/docs/api/errors)
