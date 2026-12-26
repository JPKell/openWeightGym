"""The single sign-on issuer's pages: weightroom, answering on the issuer's own host name.

Turnstile decides everything (turnstile/sso.py). Weightroom is the face a browser sees:

- `/oauth/authorize` keeps two cookies on the issuer's host only: `owg_sso`, the shared sign-in,
  and `owg_flow`, which ties a sign-in started here to this browser. It asks turnstile what to
  do, then sends the browser back to the app, to the owner's sign-in page, or shows the consent
  page. If the sign-in page does not pass its health check, the issuer's own form is shown
  instead, the console's sign-in form with the challenge along.
- `/oauth/token`, `/oauth/userinfo`, `/oauth/revoke`, `/oauth/jwks`, discovery, and the sign-in
  page's own calls (`/owg/sso/challenges/…`, `/owg/account/…`) are passed to turnstile as they
  came, with the caller's own credentials and nothing of weightroom's.
- `/sso/adopt` takes over a shared sign-in the console's form started, and `/sso/console` hands
  this browser's shared sign-in to the console for its silent sign-in.

On any other host these addresses say why they do not answer (404 elsewhere, 503 while off), and on the issuer's host nothing else answers.
"""

from __future__ import annotations

import secrets
import time
from urllib.parse import quote, urlencode, urlsplit

import httpx
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response
from starlette.routing import Route

SESSION_COOKIE, FLOW_COOKIE = "owg_sso", "owg_flow"
RELAYED = ("/.well-known/openid-configuration", "/oauth/jwks", "/oauth/token", "/oauth/revoke", "/oauth/userinfo", "/owg/sso/my-apps")
# The sign-in page's own calls, so that it needs only the issuer's address.
RELAYED_UNDER = ("/owg/sso/challenges/", "/owg/account/")
PASSED_HEADERS = ("authorization", "content-type", "accept", "x-loadcoach-from", "x-loadcoach-agent")
PAGES = ("/oauth/authorize", "/oauth/authorize/resume", "/oauth/consent", "/oauth/sign-in", "/oauth/cancel",
         "/oauth/end-session", "/sso/adopt", "/sso/console")
# `same-origin`: no other site learns an issuer address (with its challenge), while the issuer's own forms still say
# where they came from; under `no-referrer` a browser posts them with `Origin: null`, which `ours()` refuses.
FRAMING = {"x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'", "cache-control": "no-store",
           "referrer-policy": "same-origin"}


class Issuer:
    """What weightroom needs to be the issuer: turnstile's settings, cached briefly, and the sign-in page's health."""

    def __init__(self, ask, loadcoach: httpx.AsyncClient, key: callable, health: httpx.AsyncClient | None = None) -> None:
        """`ask(method, path, key, **more)` calls turnstile; `key()` is weightroom's own key."""
        self.ask, self.loadcoach, self.key = ask, loadcoach, key
        self.health_client = health or httpx.AsyncClient(timeout=httpx.Timeout(1.5), follow_redirects=False)
        self.told: tuple[float, dict] = (0.0, {})
        self.checked: dict[str, tuple[float, bool]] = {}

    async def config(self) -> dict:
        """Turnstile's single sign-on settings, at most ten seconds old. Empty if it is not answering."""
        at, told = self.told
        if time.monotonic() - at < 10:
            return told
        try:
            answer = await self.ask("GET", "/owg/sso/config", self.key())
            told = answer.json() if answer.status_code == 200 else {}
        except Exception:  # noqa: BLE001 - turnstile not answering: single sign-on is simply unavailable
            told = {}
        self.told = (time.monotonic(), told)
        return told

    async def call(self, method: str, path: str, **more) -> httpx.Response:
        """Ask turnstile with weightroom's own key. A 503 with the usual error body when it is not answering."""
        try:
            return await self.ask(method, path, self.key(), **more)
        except Exception:  # noqa: BLE001 - weightroom's ServiceUnavailable, or the connection itself
            return httpx.Response(503, json={"error": {"message": "The sign-in service is not answering. Try again in a minute."}})

    def host(self, told: dict) -> str | None:
        """The issuer's host name, with any port, or None when single sign-on is off."""
        return urlsplit(told["issuer"]).netloc if told.get("issuer") else None

    async def healthy(self, address: str) -> bool:
        """Whether the sign-in page answers its health check: 2xx within 1.5 s. Remembered for ten seconds."""
        if not address:
            return True
        at, ok = self.checked.get(address, (0.0, False))
        if time.monotonic() - at < 10:
            return ok
        try:
            ok = (await self.health_client.get(address)).is_success
        except httpx.HTTPError:
            ok = False
        self.checked[address] = (time.monotonic(), ok)
        return ok


def routes(issuer: Issuer, page, ours, typed, address_of, console_cookie) -> list[Route]:
    """The issuer's addresses. `page(request, template, **more)` renders; `typed(request)` reads a form;
    `address_of(request)` is where the browser is;
    `console_cookie(response, key, seconds)` sets the console's own sign-in cookie."""

    async def here(request: Request) -> dict | None:
        """Turnstile's settings, if this request came to the issuer's host; else None."""
        told = await issuer.config()
        return told if told.get("issuer") and request.headers.get("host") == issuer.host(told) else None

    async def elsewhere(request: Request, for_apps: bool = False) -> Response:
        """Why an issuer address does not answer here: switched off, turnstile silent, or another host.

        Apps get the OAuth error body they can read; browsers get the issuer's error page.
        """
        told = await issuer.config()
        if told.get("issuer"):
            error, message, status = "invalid_request", f"Single sign-on answers at {told['issuer']}.", 404
        elif "issuer" in told:
            error, message, status = "temporarily_unavailable", "Single sign-on is not set up: set its issuer address in Settings → Security.", 503
        else:
            error, message, status = "temporarily_unavailable", "The sign-in service is not answering. Try again in a minute.", 503
        if for_apps and request.url.path.startswith("/owg/"):
            return JSONResponse({"error": {"message": message, "type": "loadcoach_error", "code": None}}, status_code=status)
        if for_apps:
            return JSONResponse({"error": error, "error_description": message}, status_code=status, headers={"cache-control": "no-store"})
        return shown_error(request, message, status)

    def secure(told: dict) -> bool:
        """Cookies travel over HTTPS only, unless the issuer is plain HTTP for local development."""
        return told["issuer"].startswith("https://")

    def framed(response: Response) -> Response:
        """Nobody may frame the issuer's pages, cache them or be told where they came from.

        A page's own policy (the issuer pages' strict one, which already says `frame-ancestors 'none'`) is kept."""
        response.headers.update({name: value for name, value in FRAMING.items()
                                 if not (name == "content-security-policy" and name in response.headers)})
        return response

    def go(where: str) -> Response:
        """Redirect, as a browser follows after a form or a link."""
        return framed(RedirectResponse(where, status_code=303))

    def keep(response: Response, told: dict, session: str | None = None, expires: float | None = None, flow: str | None = None) -> Response:
        """Set the shared sign-in and flow cookies, on the issuer's host only."""
        if session:
            response.set_cookie(SESSION_COOKIE, session, max_age=max(1, int((expires or time.time() + 3600) - time.time())),
                                httponly=True, samesite="lax", secure=secure(told), path="/")
        if flow:
            response.set_cookie(FLOW_COOKIE, flow, max_age=400 * 86400, httponly=True, samesite="lax", secure=secure(told), path="/")
        return response

    def shown_error(request: Request, message: str, status: int = 400) -> Response:
        """The issuer's own page for what cannot be sent back to an app."""
        return framed(page(request, "sso_error.html", why=message, status=status))

    async def decide(request: Request, told: dict, decision: Response, flow: str | None = None) -> Response:
        """Carry out turnstile's decision: back to the app, to the sign-in page or the issuer's form, or the consent page."""
        said = decision.json()
        if decision.status_code != 200:
            return shown_error(request, said.get("error", {}).get("message", "Single sign-on is unavailable."), decision.status_code)
        if "redirect" in said:
            answer = go(said["redirect"])
        elif "challenge" in said:
            target = told.get("sign_in_page")
            if target and await issuer.healthy(told.get("sign_in_page_health", "")):
                answer = go(target + ("&" if "?" in target else "?") + urlencode({"challenge": said["challenge"]}))
            else:
                answer = fallback_form(request, said["challenge"])
        elif "consent" in said:
            answer = framed(page(request, "sso_consent.html", consent=said["consent"]))
        else:
            answer = shown_error(request, "Single sign-on gave an answer this page does not know.", 502)
        return keep(answer, told, said.get("session"), said.get("expires"), flow)

    def fallback_form(request: Request, challenge: str, status: int = 200, **more) -> Response:
        """The issuer's own sign-in form: the console's, carrying the challenge."""
        return framed(page(request, "sign_in.html", status=status, action="/oauth/sign-in", hidden={"challenge": challenge},
                           restart="/oauth/cancel?" + urlencode({"challenge": challenge}), **more))

    # ---- browser pages ------------------------------------------------------------------------

    async def authorize(request: Request) -> Response:
        """An app's authorization request."""
        if not (told := await here(request)):
            return await elsewhere(request)
        flow = request.cookies.get(FLOW_COOKIE) or secrets.token_urlsafe(24)
        decision = await issuer.call("POST", "/owg/sso/authorize", json={
            "params": dict(request.query_params), "session": request.cookies.get(SESSION_COOKIE), "flow": flow})
        return await decide(request, told, decision, flow if flow != request.cookies.get(FLOW_COOKIE) else None)

    async def resume(request: Request) -> Response:
        """Back from the sign-in page: carry on with the app's request."""
        if not (told := await here(request)):
            return await elsewhere(request)
        decision = await issuer.call("POST", "/owg/sso/resume", json={
            "challenge": request.query_params.get("challenge", ""), "flow": request.cookies.get(FLOW_COOKIE, "")})
        return await decide(request, told, decision)

    async def consent(request: Request) -> Response:
        """The person's answer on the consent page."""
        if not (told := await here(request)):
            return await elsewhere(request)
        if not ours(request):
            return shown_error(request, "This form was not sent from the sign-in page itself.", 403)
        form = await typed(request)
        decision = await issuer.call("POST", "/owg/sso/consent", json={
            "challenge": str(form.get("challenge", "")), "flow": request.cookies.get(FLOW_COOKIE, ""), "allow": form.get("allow") == "yes"})
        return await decide(request, told, decision)

    async def sign_in(request: Request) -> Response:
        """The issuer's own sign-in form, used when the sign-in page is not answering."""
        if not await here(request):
            return await elsewhere(request)
        if not ours(request):
            return shown_error(request, "This form was not sent from the sign-in page itself.", 403)
        form = await typed(request)
        challenge, name, password = str(form.get("challenge", "")), str(form.get("name", "")).strip(), str(form.get("password", ""))
        again = lambda why, status=401, **more: fallback_form(request, challenge, status, name=name, password=password, why=why, **more)  # noqa: E731
        if form.get("new_password", "") != form.get("new_again", ""):
            return again("The two new passwords are not the same.", wants="password")
        asked = {"name": name, "password": password, **{field: str(form[field]).strip() for field in ("code", "new_password") if form.get(field)}}
        answer = await issuer.call("POST", f"/owg/sso/challenges/{quote(challenge, safe='')}/sign-in", json=asked,
                                  headers={"x-loadcoach-from": address_of(request), "x-loadcoach-agent": request.headers.get("user-agent", "")[:300]})
        said = answer.json()
        if answer.status_code == 200:
            return go(said["redirect_to"])
        why = said.get("error", {})
        if answer.status_code == 404:
            return shown_error(request, why.get("message", "This sign-in has run out."), 404)
        if answer.status_code == 429:
            response = again(why.get("message", "Too many sign-in failures. Try again later."), status=429)
            response.headers["Retry-After"] = answer.headers.get("retry-after", "60")
            return response
        if why.get("code") == "password_change":
            return again(why["message"], wants="password", minimum=why.get("password_min_length", 8))
        if why.get("code") in ("second_step_setup", "code_required", "code_wrong"):
            return again(why["message"], wants="code", secret=why.get("secret"), uri=why.get("uri"))
        return again(why.get("message", f"The sign-in service returned status {answer.status_code}."))

    async def cancel(request: Request) -> Response:
        """The person chose not to sign in: the app is told so."""
        if not await here(request):
            return await elsewhere(request)
        decision = await issuer.call("POST", f"/owg/sso/challenges/{quote(request.query_params.get('challenge', ''), safe='')}/cancel")
        said = decision.json()
        return go(said["redirect"]) if decision.status_code == 200 and "redirect" in said else shown_error(
            request, said.get("error", {}).get("message", "This sign-in has run out."), decision.status_code)

    async def end_session(request: Request) -> Response:
        """Sign out of the shared sign-in, and of every app it reached."""
        if not (told := await here(request)):
            return await elsewhere(request)
        params = dict(request.query_params)
        if request.method == "POST":
            if not ours(request):
                return shown_error(request, "This form was not sent from the sign-in page itself.", 403)
            params.update({key: str(value) for key, value in (await typed(request)).items()})
        decision = await issuer.call("POST", "/owg/sso/end-session", json={
            "session": request.cookies.get(SESSION_COOKIE), "params": params})
        said = decision.json() if decision.status_code == 200 else {}
        answer = go(said["redirect"]) if "redirect" in said else framed(page(request, "sso_signed_out.html"))
        answer.delete_cookie(SESSION_COOKIE, path="/", secure=secure(told), httponly=True, samesite="lax")
        return answer

    def back_to_console(told: dict, value: str) -> str:
        """A console address to return to: only the configured console's own pages."""
        console = told.get("console", "")
        return value if console and (value == console or value.startswith(console + "/")) else (console or "/") + "/"

    async def adopt(request: Request) -> Response:
        """The console's form started a shared sign-in: keep it here, then go back to the console."""
        if not (told := await here(request)):
            return await elsewhere(request)
        decision = await issuer.call("POST", "/owg/sso/adopt", json={"ticket": request.query_params.get("ticket", "")})
        answer = go(back_to_console(told, request.query_params.get("next", "")))
        if decision.status_code == 200:
            said = decision.json()
            keep(answer, told, said["session"], said["expires"])
        return answer

    async def console(request: Request) -> Response:
        """The console's silent sign-in: hand it this browser's shared sign-in, or say there is none."""
        if not (told := await here(request)) or not told.get("console"):
            return await elsewhere(request)
        next_path = request.query_params.get("next", "/")
        next_path = next_path if next_path.startswith("/") and not next_path.startswith("//") else "/"
        decision = await issuer.call("POST", "/owg/sso/console", json={"session": request.cookies.get(SESSION_COOKIE)})
        ticket = decision.json().get("ticket") if decision.status_code == 200 else None
        if ticket:
            return go(told["console"] + "/sso/console/done?" + urlencode({"ticket": ticket, "next": next_path}))
        return go(told["console"] + "/sign-in?" + urlencode({"next": next_path, "sso": "none"}))

    # ---- passed to turnstile as they came ------------------------------------------------------

    async def relayed(request: Request) -> Response:
        """Discovery, keys, tokens and userinfo: the app's own request, to turnstile, without weightroom's key."""
        if not await here(request):
            return await elsewhere(request, for_apps=True)
        # Turnstile believes where the person is only from the sign-in page's own key.
        headers = {name: value for name, value in request.headers.items() if name in PASSED_HEADERS}
        try:
            answer = await issuer.loadcoach.request(request.method, request.url.path, headers=headers, content=await request.body())
        except httpx.HTTPError:
            return JSONResponse({"error": "temporarily_unavailable", "error_description": "The sign-in service is not answering."},
                                status_code=503, headers={"cache-control": "no-store"})
        kept = {name: value for name, value in answer.headers.items() if name in ("content-type", "cache-control", "pragma", "www-authenticate")}
        return Response(answer.content, status_code=answer.status_code, headers=kept)

    # ---- on the console's own host ------------------------------------------------------------

    async def console_done(request: Request) -> Response:
        """Back from the issuer with this browser's shared sign-in: start a console session from it."""
        told = await issuer.config()
        next_path = request.query_params.get("next", "/")
        next_path = next_path if next_path.startswith("/") and not next_path.startswith("//") else "/"
        if not told.get("issuer"):
            return RedirectResponse("/sign-in", status_code=303)
        decision = await issuer.call("POST", "/owg/sso/console/redeem", json={"ticket": request.query_params.get("ticket", "")})
        if decision.status_code != 200:
            return RedirectResponse("/sign-in?" + urlencode({"next": next_path, "sso": "none"}), status_code=303)
        said = decision.json()
        answer = RedirectResponse(next_path, status_code=303)
        console_cookie(answer, said["key"], said["ends"] - time.time())
        return answer

    return [
        *[Route(path, relayed, methods=["GET", "POST"] if path == "/oauth/userinfo" else ["POST"] if path in ("/oauth/token", "/oauth/revoke") else ["GET"])
          for path in RELAYED],
        # Relays of Turnstile's documented routes; the same prefixes pass IssuerHost below.
        *[Route(prefix + "{rest:path}", relayed, methods=["GET", "POST"] if "challenges" in prefix else ["POST"])
          for prefix in RELAYED_UNDER],
        Route("/oauth/authorize", authorize),
        Route("/oauth/authorize/resume", resume),
        Route("/oauth/consent", consent, methods=["POST"]),
        Route("/oauth/sign-in", sign_in, methods=["POST"]),
        Route("/oauth/cancel", cancel),
        Route("/oauth/end-session", end_session, methods=["GET", "POST"]),
        Route("/sso/adopt", adopt),
        Route("/sso/console", console),
        Route("/sso/console/done", console_done),
    ]


class IssuerHost:
    """ASGI middleware: on the issuer's host name, only the issuer's addresses answer, with the files its pages load
    (`/static/`, and `/web/assets/` for the React app that draws them).

    The console stays on its own host, so its cookie and pages never mix with the shared sign-in's.
    """

    def __init__(self, app, issuer: Issuer) -> None:
        """Wrap the application."""
        self.app, self.issuer = app, issuer

    async def __call__(self, scope, receive, send):
        """Answer 404 for anything but the issuer's addresses on its host."""
        if scope["type"] == "http":
            host = dict(scope.get("headers", [])).get(b"host", b"").decode("latin-1")
            told = await self.issuer.config()
            path = scope.get("path", "")
            if told.get("issuer") and host == self.issuer.host(told) and path not in (*RELAYED, *PAGES) \
                    and not path.startswith(("/static/", "/web/assets/", *RELAYED_UNDER)):  # the pages' own files
                await Response("This address is only for signing in.", status_code=404, media_type="text/plain")(scope, receive, send)
                return
        await self.app(scope, receive, send)
