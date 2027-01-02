"""The single sign-on addresses: OpenID Connect for apps, the challenge API for the sign-in page,
the issuer's own calls from weightroom, app registration and one's own shared sign-ins.

The decisions are turnstile/sso.py's. These handlers read requests, check who may make them, and
write what happened to the event log.

Who may call what:

- `/.well-known/openid-configuration`, `/oauth/jwks`, `/oauth/token`, `/oauth/revoke`: anyone;
  the token and revoke endpoints authenticate the app itself.
- `/oauth/userinfo`: a single sign-on access token.
- `/owg/sso/challenges/…`: a key with `sign-in-page` (the owner's sign-in page) or `sign-in`
  (weightroom's fallback form). Only these keys are believed about where the person is.
- `/owg/sso/authorize`, `resume`, `consent`, `end-session`, `console/client`, `config`: the
  issuer, which is weightroom, with its `sign-in` key.
- `/owg/sso/apps…`: `manage-users`, within the caller's reach.
- `/owg/sso/my-apps`: any key or access token of a person: the apps they may sign in to, and the console if they are shown it.
- `/owg/sso/access/accounts/…`: `manage-users`, within reach; `/owg/sso/access/groups/…`: `manage-groups`.
- `/owg/sso/sessions…`: one's own shared sign-ins; anyone's with `manage-users`.
- `/owg/account/…`: an access token with the `owg-account` scope.
"""

from __future__ import annotations

import base64
import json
from datetime import UTC, datetime
from functools import partial
from typing import Any
from urllib.parse import parse_qsl

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from loadcoach.users import SignInRefused
from turnstile import api
from turnstile.accounts import address, audited, error, key_of, password_refused, read_json
from turnstile.passkeys import PasskeyRefused
from turnstile.sso import SCOPES, Refused, SingleSignOn

NO_STORE = {"cache-control": "no-store", "pragma": "no-cache"}
# The JSON bodies the handlers below read are the models in turnstile/api.py; the app-builder brief lists the
# client-facing ones (sign-in, own password, own authenticator), and a test holds it to them.
# What the token endpoint reads. OAuth asks that anything else be ignored, not refused.
TOKEN_FIELDS = ("grant_type", "code", "redirect_uri", "code_verifier", "client_id", "client_secret", "refresh_token", "scope")


def instant(moment: float | None) -> str | None:
    """A stored time as UTC text, or None."""
    return None if moment is None else datetime.fromtimestamp(moment, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def oauth_error(refused: Refused) -> JSONResponse:
    """An OAuth error body, as RFC 6749 writes it."""
    headers = dict(NO_STORE)
    if refused.status == 401:
        headers["www-authenticate"] = f'Bearer error="{refused.error}"'
    return JSONResponse({"error": refused.error, "error_description": str(refused)}, status_code=refused.status, headers=headers)


def sign_in_refused(refused: SignInRefused, users, name: str) -> JSONResponse:
    """A refused sign-in, with exactly the body the console's sign-in answers with."""
    body = {"message": str(refused), "type": "loadcoach_error", "code": refused.code}
    if refused.secret:
        body["secret"] = refused.secret
        body["uri"] = f"otpauth://totp/LoadCoach:{name}?secret={refused.secret}&issuer=LoadCoach"
    if refused.code == "password_change":
        body["password_min_length"] = users.security_setting("password_min_length")
    return JSONResponse({"error": body}, status_code=refused.status,
                        headers={"Retry-After": str(refused.retry_after)} if refused.status == 429 else None)


async def read_form(request: Request) -> dict:
    """An application/x-www-form-urlencoded body, as the token endpoint receives it. At most 16 KiB."""
    body = await request.body()
    if len(body) > 16 * 1024:
        raise Refused("invalid_request", "The request body is too large.")
    if "json" in request.headers.get("content-type", ""):
        try:
            asked = json.loads(body or b"{}")
        except ValueError:
            raise Refused("invalid_request", "The body is not valid JSON.") from None
        return {str(key): str(value) for key, value in asked.items()} if isinstance(asked, dict) else {}
    return dict(parse_qsl(body.decode("utf-8", "replace"), keep_blank_values=True))


def client_credentials(request: Request, form: dict) -> tuple[str, str | None]:
    """The client ID and secret, from HTTP Basic or the form (client_secret_basic / _post / none)."""
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "basic":
        try:
            client_id, _, secret = base64.b64decode(value).decode().partition(":")
        except ValueError:
            raise Refused("invalid_client", "Malformed Basic authorization.", 401) from None
        from urllib.parse import unquote_plus
        return unquote_plus(client_id), unquote_plus(secret)
    return form.get("client_id", ""), form.get("client_secret")


def routes(sso: SingleSignOn, users, log, caller) -> list[Route]:
    """The single sign-on addresses. `caller(key)` is who a key belongs to, as turnstile says."""

    def who(request: Request):
        """The account a request's key belongs to, or None."""
        return caller(key_of(request))

    recorded = partial(audited, log, who=who)  # for each handler that changes who may use what
    tried = partial(audited, log, who=who, must=False)  # these work without the log, and their refusals are recorded

    def where(request: Request, user) -> tuple[str, str]:
        """The person's address and browser, as the sign-in page or weightroom reports them; else the caller's own."""
        if user and (user.can("sign-in-page") or user.can("sign-in")):
            return (request.headers.get("x-loadcoach-from") or address(request))[:100], request.headers.get("x-loadcoach-agent", "")[:300]
        return address(request), request.headers.get("user-agent", "")[:300]

    def issuer_only(request: Request) -> Response | None:
        """The 403 unless the caller is weightroom, the issuer's face."""
        user = who(request)
        return None if user and user.can("sign-in") else error(403, "Only the sign-in service itself may ask this.")

    def decided(work) -> Response:
        """Run one decision; a refusal becomes the error the issuer shows."""
        try:
            return JSONResponse(work(), headers=NO_STORE)
        except Refused as refused:
            return JSONResponse({"error": {"message": str(refused), "code": refused.error}}, status_code=refused.status, headers=NO_STORE)

    # ---- for apps -----------------------------------------------------------------------------

    async def discovery(request: Request) -> Response:
        """The OpenID Provider configuration."""
        try:
            return JSONResponse(sso.discovery(), headers={"cache-control": "public, max-age=300"})
        except Refused as refused:
            return oauth_error(refused)

    async def jwks(request: Request) -> Response:
        """The public keys ID tokens are signed with."""
        if not sso.issuer:
            return oauth_error(Refused("temporarily_unavailable", "Single sign-on is not set up.", 503))
        return JSONResponse(sso.signer.jwks(), headers={"cache-control": "public, max-age=300"})

    async def token(request: Request) -> Response:
        """Exchange a code or a refresh token for tokens."""
        try:
            form = {key: value for key, value in (await read_form(request)).items() if key in TOKEN_FIELDS}
            client_id, secret = client_credentials(request, form)
            return JSONResponse(sso.token(form, client_id, secret), headers=NO_STORE)
        except Refused as refused:
            return oauth_error(refused)

    async def revoke(request: Request) -> Response:
        """Revoke a refresh or access token (RFC 7009)."""
        try:
            form = await read_form(request)
            client_id, secret = client_credentials(request, form)
            sso.revoke(form.get("token", ""), sso.client(client_id, secret))
            return Response(status_code=200, headers=NO_STORE)
        except Refused as refused:
            return oauth_error(refused)

    async def userinfo(request: Request) -> Response:
        """What the access token's scopes say about the person, as things are now."""
        try:
            return JSONResponse(sso.userinfo(key_of(request)), headers=NO_STORE)
        except Refused as refused:
            return oauth_error(refused)

    # ---- for the sign-in page -----------------------------------------------------------------

    def sign_in_page(request: Request) -> Response | None:
        """The 403 unless the caller is the sign-in page or weightroom's fallback form."""
        user = who(request)
        if user and (user.can("sign-in-page") or user.can("sign-in")):
            return None
        return error(403, "Only the registered sign-in page may ask this: its key needs the sign-in-page ability.")

    async def challenge(request: Request) -> Response:
        """What the sign-in page may show about a challenge."""
        if denied := sign_in_page(request):
            return denied
        return decided(lambda: sso.described(request.path_params["challenge"]))

    async def challenge_sign_in(request: Request) -> Response:
        """Check what was typed on the sign-in page; on success, where to send the browser."""
        if denied := sign_in_page(request):
            return denied
        asked = await read_json(request, api.names(api.SignIn))
        if isinstance(asked, Response):
            return asked
        name, password = asked.get("name"), asked.get("password")
        if not isinstance(name, str) or not isinstance(password, str) or not all(
                isinstance(asked.get(field), str | None) for field in ("code", "new_password")):
            return error(400, "Give a name and a password; code and new_password are text when given.")
        user = who(request)
        peer, agent = where(request, user)
        via = "sign-in page" if user.can("sign-in-page") else "fallback"
        try:
            return JSONResponse(await sso.challenge_sign_in(request.path_params["challenge"], name, password, asked.get("code"),
                                                            asked.get("new_password"), via, peer, agent), headers=NO_STORE)
        except Refused as refused:
            return JSONResponse({"error": {"message": str(refused), "code": refused.error}}, status_code=refused.status, headers=NO_STORE)
        except SignInRefused as refused:
            if refused.status == 429:
                log.add("sign-in", "throttled", name.lower(), peer, retry_after=refused.retry_after, via=via)
            else:
                log.add("refused", "sign-in", name.lower(), peer, why=refused.code, via=via)
            return sign_in_refused(refused, users, name.lower())

    async def challenge_passkey(request: Request) -> Response:
        """What the browser needs to answer this challenge with a passkey."""
        if denied := sign_in_page(request):
            return denied
        try:
            return decided(lambda: sso.passkey_options(request.path_params["challenge"]))
        except PasskeyRefused as refused:
            return error(400, str(refused), "passkey_unavailable")

    async def challenge_passkey_sign_in(request: Request) -> Response:
        """Check a passkey's answer; on success, where to send the browser."""
        if denied := sign_in_page(request):
            return denied
        asked = await read_json(request, api.names(api.PasskeySignIn))
        if isinstance(asked, Response):
            return asked
        user = who(request)
        peer, agent = where(request, user)
        via = "sign-in page" if user.can("sign-in-page") else "fallback"
        try:
            return decided(lambda: sso.passkey_sign_in(request.path_params["challenge"], asked.get("credential"), via, peer, agent))
        except PasskeyRefused as refused:
            log.add("refused", "sign-in", "", peer, why="passkey_wrong", via=via)
            return error(401, str(refused), "passkey_wrong")

    async def challenge_cancel(request: Request) -> Response:
        """The person chose not to sign in."""
        if denied := sign_in_page(request):
            return denied
        return decided(lambda: sso.cancel(request.path_params["challenge"]))

    # ---- for the issuer (weightroom) ----------------------------------------------------------

    async def config(request: Request) -> Response:
        """What the issuer needs to know: its address, the sign-in page and how to check it is up."""
        if denied := issuer_only(request):
            return denied
        return JSONResponse({"issuer": sso.issuer, "sign_in_page": sso.setting("sso_sign_in_page") or "",
                             "sign_in_page_health": sso.setting("sso_sign_in_page_health") or "",
                             "console": (sso.setting("sso_console_address") or "").rstrip("/"),
                             "passkeys": sso.passkeys.works_on(sso.issuer)})

    async def issuer_call(request: Request, shape: type[api.Body], work) -> Response:
        """Read one of the issuer's calls and run its decision."""
        if denied := issuer_only(request):
            return denied
        asked = await read_json(request, api.names(shape))
        if isinstance(asked, Response):
            return asked
        return decided(lambda: work(asked))

    async def authorize(request: Request) -> Response:
        """An authorization request, with the browser's shared sign-in cookie and flow cookie."""
        def work(asked):
            """Pass the app's parameters to the issuer, refusing anything but a flat object."""
            params = asked.get("params")
            if not isinstance(params, dict):
                raise Refused("invalid_request", "params must be an object.")
            return sso.authorize({str(key): str(value) for key, value in params.items()}, asked.get("session"), str(asked.get("flow") or ""))
        return await issuer_call(request, api.SsoAuthorize, work)

    async def resume(request: Request) -> Response:
        """Carry on after the sign-in page."""
        return await issuer_call(request, api.SsoResume, lambda asked: sso.resume(str(asked.get("challenge")), str(asked.get("flow") or "")))

    async def consent(request: Request) -> Response:
        """The person's answer on the consent page."""
        return await issuer_call(request, api.SsoConsent,
                                 lambda asked: sso.consent(str(asked.get("challenge")), str(asked.get("flow") or ""), asked.get("allow") is True))

    async def end_session(request: Request) -> Response:
        """Sign out of the shared sign-in."""
        def work(asked):
            """End the shared sign-in, returning to the app's after-sign-out address if registered."""
            params = asked.get("params") if isinstance(asked.get("params"), dict) else {}
            return sso.end_session(asked.get("session"), {str(key): str(value) for key, value in params.items()})
        return await issuer_call(request, api.SsoEndSession, work)

    async def console_client(request: Request) -> Response:
        """A new secret for the console's own OAuth client, for Weight Room as it starts (phase 10). It takes no body."""
        if denied := issuer_only(request):
            return denied
        answer: Response = decided(sso.console_secret)
        return answer

    # ---- registering apps ---------------------------------------------------------------------

    def shown(app, secret=None) -> dict:
        """An app's registration as the console shows it. Never the stored secret."""
        account = users.by_identity(app.account)
        return {"client_id": app.client_id, "account": account.name if account else None, "title": app.title, "kind": app.kind,
                "redirects": list(app.redirects), "logout_redirects": list(app.logout_redirects), "trusted": app.trusted,
                "sign_in_page": app.sign_in_page, "groups": list(app.groups), "models": app.models, "enabled": app.enabled,
                "offline": app.offline, "home": app.home, "icon": app.icon, "description": app.description,
                **({"client_secret": secret} if secret else {})}

    def manager(request: Request, name: str | None = None):
        """The 403 unless the caller may manage users, and the account is within their reach."""
        user = who(request)
        if user is None:
            return error(401, "Missing or wrong API key.")
        if not user.can("manage-users"):
            return error(403, "Registering apps for single sign-on needs manage-users.")
        if name:
            from loadcoach.groups import beyond
            them = users.by_name(name, also_disabled=True)
            if them is None:
                return error(404, f"No user named {name!r}.")
            if more := beyond(user.group, them.group):
                return error(403, f"{name} may do more than you: {more}. Only someone who may do that too can register it.")
        return None

    async def app_list(request: Request) -> Response:
        """Every registered app."""
        if denied := manager(request):
            return denied
        return JSONResponse({"apps": [shown(app) for app in sso.apps()], "issuer": sso.issuer,
                             "scopes": list(SCOPES)})

    async def app_one(request: Request) -> Response:
        """One account's registration, or 404."""
        name = request.path_params["name"]
        if denied := manager(request, name):
            return denied
        app = sso.app_for(users.identity(name) or "")
        return JSONResponse(shown(app)) if app else error(404, f"{name} is not registered for single sign-on.")

    @recorded
    async def app_put(request: Request) -> Response:
        """Register an account as an app, or change its registration. A new secret is shown once."""
        name = request.path_params["name"]
        if denied := manager(request, name):
            return denied
        asked = await read_json(request, api.names(api.SsoApp))
        if isinstance(asked, Response):
            return asked
        existed = sso.app_for(users.identity(name) or "") is not None
        try:
            app, secret = sso.register(name, asked)
        except ValueError as problem:
            return error(400, str(problem))
        log.add("sso", "app-changed" if existed else "app-registered", who(request).name, address(request), name=name, settings=asked)
        return JSONResponse(shown(app, secret), status_code=200 if existed else 201, headers=NO_STORE)

    @recorded
    async def app_secret(request: Request) -> Response:
        """Replace a confidential app's secret; shown once."""
        name = request.path_params["name"]
        if denied := manager(request, name):
            return denied
        try:
            secret = sso.new_secret(name)
        except ValueError as problem:
            return error(400, str(problem))
        log.add("sso", "secret-regenerated", who(request).name, address(request), name=name)
        return JSONResponse({"client_secret": secret}, headers=NO_STORE)

    @recorded
    async def app_remove(request: Request) -> Response:
        """Remove a registration; sign-ins through the app end."""
        name = request.path_params["name"]
        if denied := manager(request, name):
            return denied
        if not sso.unregister(name):
            return error(404, f"{name} is not registered for single sign-on.")
        log.add("sso", "app-removed", who(request).name, address(request), name=name)
        return JSONResponse({"removed": name})

    # ---- who may use which app ----------------------------------------------------------------

    async def my_apps(request: Request) -> Response:
        """The apps the caller may sign in to, and the console if they are shown it, by title. Any key or access token of the person."""
        user = who(request)
        if user is None:
            return error(401, "Missing or wrong API key.")
        return JSONResponse({"apps": [{"client_id": app.client_id, "title": app.title, "home": app.home or None,
                                       "icon": app.icon or None, "description": app.description or None,
                                       "sign_in_page": app.sign_in_page} for app in sso.apps_for(user)]},
                            headers={"cache-control": "no-store"})

    @recorded
    async def account_access(request: Request) -> Response:
        """Which apps an account may use, and which its group may: read, or set exactly with `apps` (client IDs)."""
        name = request.path_params["name"]
        if denied := manager(request, name):
            return denied
        caller = who(request)
        if request.method == "POST" and caller.name == name and not caller.can("superuser"):
            return error(403, "Nobody changes their own apps from here. That is done by someone else who manages users.")
        try:
            if request.method == "GET":
                return JSONResponse({"apps": sso.account_access(name)})
            asked = await read_json(request, api.names(api.AppAccess))
            if isinstance(asked, Response):
                return asked
            if not isinstance(asked.get("apps"), list) or not all(isinstance(one, str) for one in asked["apps"]):
                return error(400, "apps is a list of client IDs.")
            listed = sso.set_account_access(name, asked["apps"])
        except ValueError as problem:
            return error(404 if str(problem).startswith("No user") else 400, str(problem))
        log.add("sso", "access-changed", who(request).name, address(request), name=name,
                apps=[one["title"] for one in listed if one["allowed"]])
        return JSONResponse({"apps": listed})

    @recorded
    async def group_access(request: Request) -> Response:
        """Which apps a group's members may use: read, or set exactly with `apps` (client IDs)."""
        name = request.path_params["name"]
        user = who(request)
        if user is None:
            return error(401, "Missing or wrong API key.")
        if not user.can("manage-groups"):
            return error(403, "Choosing a group's apps needs manage-groups.")
        group = users.groups.get(name)
        if group is None:
            return error(404, f"No group named {name!r}.")
        from loadcoach.groups import beyond
        if request.method == "POST" and (more := beyond(user.group, group)):
            return error(403, f"{name} may do more than you: {more}. Only someone who may do that too can change it.")
        if request.method == "POST" and name == user.group_name and not user.can("superuser"):
            return error(403, "Nobody changes the group they are in from here. That is done on the control node, with the weightroom command.")
        try:
            if request.method == "GET":
                return JSONResponse({"apps": sso.group_access(name)})
            asked = await read_json(request, api.names(api.AppAccess))
            if isinstance(asked, Response):
                return asked
            if not isinstance(asked.get("apps"), list) or not all(isinstance(one, str) for one in asked["apps"]):
                return error(400, "apps is a list of client IDs.")
            listed = sso.set_group_access(name, asked["apps"])
        except ValueError as problem:
            return error(400, str(problem))
        log.add("sso", "access-changed", user.name, address(request), group=name,
                apps=[one["title"] for one in listed if one["allowed"]])
        return JSONResponse({"apps": listed})

    # ---- one's own shared sign-ins ------------------------------------------------------------

    async def sessions(request: Request) -> Response:
        """Live shared sign-ins and offline grants: one's own, or another account's with manage-users."""
        user = who(request)
        if user is None:
            return error(401, "Missing or wrong API key.")
        name = request.query_params.get("name") or user.name
        if name != user.name and (denied := manager(request, name)):
            return denied
        current = sso.sso_of_key(key_of(request))
        listed = [{**one, "current": one["id"] == current} for one in sso.sessions_of(name)]
        return JSONResponse({"sessions": listed, "offline_grants": sso.offline_grants(name)},
                            headers={"cache-control": "private, no-store"})

    @tried
    async def session_end(request: Request) -> Response:
        """End a shared sign-in or revoke an offline grant with the same ownership checks."""
        user = who(request)
        if user is None:
            return error(401, "Missing or wrong API key.")
        sid = request.path_params["sid"]
        row = users.db.execute("SELECT u.name,0 FROM sso_sessions s JOIN users u ON u.identity=s.account WHERE s.id=? "
                               "UNION ALL SELECT u.name,1 FROM sso_offline_grants g "
                               "JOIN users u ON u.identity=g.account WHERE g.id=?", (sid, sid)).fetchone()
        if row is None:
            return error(404, "No such shared sign-in or offline grant.")
        owner, offline = row
        if owner != user.name and (denied := manager(request, owner)):
            return denied
        if offline:
            sso.end_offline(sid)
        else:
            sso.end(sid)
        log.add("sso", "offline-revoked" if offline else "session-revoked", user.name, address(request), name=owner)
        return JSONResponse({"ended": True, **({"offline": True} if offline else {})})

    # ---- self-service for the sign-in page ----------------------------------------------------

    def account_token(request: Request) -> tuple[Any, Response | None]:
        """The person behind an owg-account access token, or the error to answer with."""
        scope = sso.scope_of(key_of(request))
        user = who(request)
        if user is None or scope is None or "owg-account" not in scope.split():
            return None, error(403, "This needs a single sign-on access token with the owg-account scope.", "scope_missing")
        return user, None

    @tried
    async def own_password(request: Request) -> Response:
        """Change one's own password, proving the current one. Other shared sign-ins end; this one stays."""
        user, denied = account_token(request)
        if denied:
            return denied
        asked = await read_json(request, api.names(api.OwnPassword))
        if isinstance(asked, Response):
            return asked
        if denied := await password_refused(users, log, request, user, asked.get("password", ""), "Your current password is incorrect.", "password_wrong"):
            return denied
        try:
            users.change(user.name, password=str(asked.get("new_password", "")))
        except ValueError as problem:
            return error(400, str(problem), "password_policy")
        keep = sso.sso_of_key(key_of(request))
        users.end_sessions(user.name)
        for one in sso.sessions_of(user.name):
            if one["id"] != keep:
                sso.end(one["id"])
        log.add("user", "changed", user.name, address(request), name=user.name, password=True, via="single sign-on")
        return JSONResponse({"changed": ["password"]})

    @tried
    async def own_second_step(request: Request) -> Response:
        """Set up, confirm or remove one's own authenticator, proving the current password."""
        user, denied = account_token(request)
        if denied:
            return denied
        asked = await read_json(request, api.names(api.OwnSecondStep))
        if isinstance(asked, Response):
            return asked
        if denied := await password_refused(users, log, request, user, asked.get("password", ""), "Your current password is incorrect.", "password_wrong"):
            return denied
        action = asked.get("action")
        try:
            if action == "start":
                secret = users.start_second_step(user.name)
                return JSONResponse({"secret": secret, "uri": f"otpauth://totp/LoadCoach:{user.name}?secret={secret}&issuer=LoadCoach"},
                                    headers=NO_STORE)
            if action == "confirm":
                users.confirm_second_step(user.name, str(asked.get("code", "")))
            elif action == "remove":
                users.remove_second_step(user.name)
            else:
                return error(400, "action is start, confirm or remove.")
        except ValueError as problem:
            return error(400, str(problem), "second_step")
        log.add("user", "changed", user.name, address(request), name=user.name, second_step=action, via="single sign-on")
        return JSONResponse({"second_step": action != "remove"})

    async def own_sign_in(request: Request) -> Response:
        """How this person signs in: their authenticator, passkeys and how many recovery codes are left. No secrets."""
        user, denied = account_token(request)
        if denied:
            return denied
        domain = sso.passkeys.domain()
        return JSONResponse({
            "authenticator": users.listing(user.name)[0]["second_step"],
            "second_step_required": users.second_step_required(user.name),
            "passkeys_available": domain is not None,
            "passkeys": [{"id": one["id"], "name": one["name"], "created": instant(one["created"]), "last_used": instant(one["last_used"]),
                          "works_here": one["domain"] == domain} for one in users.factors.passkeys(user.identity)],
            "recovery_codes_left": users.factors.recovery_codes_left(user.identity),
        }, headers=NO_STORE)

    @tried
    async def own_passkeys(request: Request) -> Response:
        """Add a passkey (`start`, then `finish` with the browser's answer) or `remove` one. Starting and removing prove the password."""
        user, denied = account_token(request)
        if denied:
            return denied
        asked = await read_json(request, api.names(api.OwnPasskeys))
        if isinstance(asked, Response):
            return asked
        action = asked.get("action")
        if action not in ("start", "finish", "remove"):
            return error(400, "action is start, finish or remove.")
        if action != "finish" and (denied := await password_refused(
                users, log, request, user, asked.get("password", ""), "Your current password is incorrect.", "password_wrong")):
            return denied
        try:
            if action == "start":
                return JSONResponse({"options": sso.passkeys.start_adding(user.identity, user.name)}, headers=NO_STORE)
            if action == "finish":
                made = sso.passkeys.add(user.identity, asked.get("credential"), str(asked.get("name") or ""))
                log.add("user", "changed", user.name, address(request), name=user.name, passkey="added", passkey_name=made["name"], via="single sign-on")
                return JSONResponse({"passkey": made}, status_code=201, headers=NO_STORE)
            if not users.remove_passkey(user.name, str(asked.get("id") or "")):
                return error(404, "You have no such passkey.", "passkey")
        except (PasskeyRefused, ValueError) as problem:
            return error(400, str(problem), "passkey")
        log.add("user", "changed", user.name, address(request), name=user.name, passkey="removed", via="single sign-on")
        return JSONResponse({"removed": True})

    @tried
    async def own_recovery_codes(request: Request) -> Response:
        """Ten new single-use recovery codes, shown this once, in place of any before them. Proves the password."""
        user, denied = account_token(request)
        if denied:
            return denied
        asked = await read_json(request, api.names(api.OwnRecoveryCodes))
        if isinstance(asked, Response):
            return asked
        if denied := await password_refused(users, log, request, user, asked.get("password", ""), "Your current password is incorrect.", "password_wrong"):
            return denied
        if not users.listing(user.name)[0]["second_step"] and not users.factors.passkeys(user.identity):
            return error(400, "Recovery codes stand in for a passkey or an authenticator. Set one up first.", "second_step")
        codes = users.factors.new_recovery_codes(user.identity)
        log.add("user", "changed", user.name, address(request), name=user.name, recovery_codes="made", via="single sign-on")
        return JSONResponse({"codes": codes}, status_code=201, headers=NO_STORE)

    return [
        Route("/.well-known/openid-configuration", discovery),
        Route("/oauth/jwks", jwks),
        Route("/oauth/token", token, methods=["POST"]),
        Route("/oauth/revoke", revoke, methods=["POST"]),
        Route("/oauth/userinfo", userinfo, methods=["GET", "POST"]),
        Route("/owg/sso/challenges/{challenge}", challenge),
        Route("/owg/sso/challenges/{challenge}/sign-in", challenge_sign_in, methods=["POST"]),
        Route("/owg/sso/challenges/{challenge}/passkey", challenge_passkey, methods=["POST"]),
        Route("/owg/sso/challenges/{challenge}/passkey/sign-in", challenge_passkey_sign_in, methods=["POST"]),
        Route("/owg/sso/challenges/{challenge}/cancel", challenge_cancel, methods=["POST"]),
        Route("/owg/sso/config", config),
        Route("/owg/sso/authorize", authorize, methods=["POST"]),
        Route("/owg/sso/resume", resume, methods=["POST"]),
        Route("/owg/sso/consent", consent, methods=["POST"]),
        Route("/owg/sso/end-session", end_session, methods=["POST"]),
        Route("/owg/sso/console/client", console_client, methods=["POST"]),
        Route("/owg/sso/apps", app_list),
        Route("/owg/sso/apps/{name}", app_one),
        Route("/owg/sso/apps/{name}", app_put, methods=["POST"]),
        Route("/owg/sso/apps/{name}", app_remove, methods=["DELETE"]),
        Route("/owg/sso/apps/{name}/secret", app_secret, methods=["POST"]),
        Route("/owg/sso/my-apps", my_apps),
        Route("/owg/sso/access/accounts/{name}", account_access, methods=["GET", "POST"]),
        Route("/owg/sso/access/groups/{name}", group_access, methods=["GET", "POST"]),
        Route("/owg/sso/sessions", sessions),
        Route("/owg/sso/sessions/{sid}", session_end, methods=["DELETE"]),
        Route("/owg/account/password", own_password, methods=["POST"]),
        Route("/owg/account/second-step", own_second_step, methods=["POST"]),
        Route("/owg/account/sign-in", own_sign_in),
        Route("/owg/account/passkeys", own_passkeys, methods=["POST"]),
        Route("/owg/account/recovery-codes", own_recovery_codes, methods=["POST"]),
    ]


class SsoScope:
    """ASGI middleware: a single sign-on access token reaches only what its scopes allow.

    Without `owg-models` it reaches only userinfo, revocation and the person's own app list, and with `owg-account` one's own
    password and authenticator. With `owg-models` it reaches what any session made through the
    app may, limited by both the person and the app's account. The console's own client alone is given `owg-console`,
    which reaches everything the person may, as a console session key does. Every other key passes untouched.
    """

    ALWAYS = ("/oauth/userinfo", "/oauth/revoke", "/owg/sso/my-apps")

    def __init__(self, app, sso: SingleSignOn) -> None:
        """Wrap the application."""
        self.app, self.sso = app, sso

    @staticmethod
    def key(scope) -> str:
        """The bearer key, or the key in the address, that a request or websocket came with."""
        for name, value in scope.get("headers", []):
            if name == b"authorization":
                kind, _, key = value.decode("latin-1").partition(" ")
                if kind.lower() == "bearer":
                    return key
        query = dict(parse_qsl(scope.get("query_string", b"").decode("latin-1")))
        return query.get("key", "")

    def allowed(self, path: str, granted: set[str]) -> bool:
        """Whether a token with these scopes may reach this path. The console's `owg-console` reaches everything its person may."""
        if path in self.ALWAYS or "owg-console" in granted:
            return True
        if path.startswith("/owg/account/"):
            return "owg-account" in granted
        if path.startswith("/owg/sso/"):
            return False
        return "owg-models" in granted

    async def __call__(self, scope, receive, send):
        """Refuse a token outside its scopes; pass everything else on."""
        if scope["type"] in ("http", "websocket"):
            key = self.key(scope)
            granted = self.sso.scope_of(key) if key.startswith("lc_") else None
            if granted is not None and not self.allowed(scope.get("path", ""), set(granted.split())):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                    return
                answer = error(403, "This single sign-on token was not granted the scope this needs.", "scope_missing")
                await answer(scope, receive, send)
                return
        await self.app(scope, receive, send)
