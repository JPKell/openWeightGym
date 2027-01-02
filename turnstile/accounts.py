"""The accounts, kept on the control node: users, their keys and passwords, and the groups.

These are the addresses that look after them. They were LoadCoach's until milestone 76 and keep
the same paths, so the site and any harness ask exactly as before. Turnstile answers them itself,
from the accounts file on this machine, and writes what changes into a log of its own beside it.
Compute is asked only for what it alone knows: whether an account has work under way
before it is renamed, and the rest of what /loadcoach/me says.
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from loadcoach.groups import ABILITIES, LEVELS, NOTHING, OWN_KEY, OWN_SETTINGS, adjusted, beyond, read_group, section_of, SESSION_HOURS_MAX
from loadcoach.log import Log
from loadcoach.users import ANONYMOUS, SignInRefused, User, Users, check_password

LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def error(status: int, message: str, code: str | None = None) -> JSONResponse:
    """Build a JSON failure response using the service error envelope."""
    return JSONResponse({"error": {"message": message, "type": "loadcoach_error", "code": code}}, status_code=status)


def key_of(request: Request) -> str:
    """The API key a request came with: as a bearer token, or in the address for a harness that cannot set headers."""
    scheme, _, key = request.headers.get("authorization", "").partition(" ")
    return key if scheme.lower() == "bearer" else request.query_params.get("key", "")


def address(request: Request) -> str:
    """Return the caller address, or a placeholder when unavailable."""
    return request.client.host if request.client else "?"


# Abilities only a program's own key holds: weightroom's, the control node's, a program following its settings.
PROGRAM_KEY = ("sign-in", "mirror-users", "follow-settings")


def sees_internals(user: User | None) -> bool:
    """Whether a caller is told which exact model, build and provider answered: the site, not an app.

    A person signed in at the site, the site's own program keys, a task's token (no user), a fresh
    install on this machine and a key that may manage models (which reads every model's settings and
    files anyway) see model IDs, fingerprints, builds, weight hashes, earlier names and hosted
    providers. Any other API key, a session made through an app and a request turnstile makes for a
    batch owner do not: an app is told only what it needs to use a model.
    """
    if user is None or user is ANONYMOUS:
        return True
    return bool(user.session and not user.via) or any(user.can(ability) for ability in (*PROGRAM_KEY, "manage-models"))


def lacks(user: User, ability: str) -> Response | None:
    """The 403 for a user without `ability`, or None if they have it."""
    return None if user.can(ability) else error(403, f"Your group may not {ABILITIES[ability]}.")


async def read_json(request: Request, allowed: set[str]) -> dict | Response:
    """The request body as a JSON object with only `allowed` fields, or the 400 saying why not."""
    try:
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 64 * 1024:
                return error(413, "Account requests may be at most 64 KiB.")
            body.extend(chunk)
        asked = json.loads(body or b"{}")
        unknown = asked.keys() - allowed
    except (ValueError, AttributeError):
        return error(400, "The body must be a JSON object.")
    return error(400, f"The body may set {sorted(allowed)}, nothing else.") if unknown else asked


def signed_in(caller, log: Log, handler):
    """Wrap a handler so it is only called for a known user, who is handed to it. `caller(key)` is who a key belongs to."""

    async def checked(request: Request) -> Response:
        """Resolve the caller's API key before dispatching an account operation."""
        user = caller(key_of(request))
        if user is None:
            log.add("refused", "401", "", address(request), path=request.url.path, why="Missing or wrong API key.")
            return error(401, "Missing or wrong API key.")
        return await handler(request, user)

    return checked


async def password_refused(users: Users, log: Log, request: Request, user: User, password: object, message: str, code: str | None = None) -> Response | None:
    """The refusal unless `password` is this signed-in person's own, or None.

    Wrong ones are counted as at sign-in, under the same limits. They are counted for the account alone, not for an address:
    a stolen sign-in cannot go on guessing, and cannot keep the owner from signing in either.
    """
    where = f"password check {user.identity or user.name}"
    left = users.failures.remaining(user.name, where)
    if not left:
        stored = users.password_hash(user.name)
        right: bool = bool(stored) and await asyncio.to_thread(partial(check_password, str(stored), str(password)))
        if right:
            users.failures.succeeded(user.name, where)
            return None
        left = users.failures.failed(user.name, where)
        if not left:
            return error(403, message, code)
    log.add("sign-in", "throttled", user.name, address(request), retry_after=left, path=request.url.path)
    refused = error(429, "Too many wrong passwords. Try again later.", "throttled")
    refused.headers["Retry-After"] = str(left)
    return refused


def audited(log: Log, handler: Callable[..., Awaitable[Response]], who: Callable[[Request], User | None] = lambda request: None, *,
            must: bool = True) -> Callable[..., Awaitable[Response]]:
    """Wrap a handler that changes accounts, groups, keys or app access, so that no change or refused try goes unrecorded.

    With `must`, nothing is changed while the event log cannot be written. Ending a sign-in or changing one's own
    password is without it: someone must be able to shut an intruder out even then. A 403 is recorded with what was tried and why not.
    `who(request)` is the caller, for a handler that is not handed the user. Reading is not recorded.
    """

    async def checked(request: Request, *user: User) -> Response:
        """Refuse without a log, and record a refusal; the handler records what it changed."""
        if request.method in ("GET", "HEAD"):
            return await handler(request, *user)
        person = user[0] if user else who(request)
        if must and not log.writable():
            return error(503, "Nothing was changed: the Event log cannot be written, and this change must be recorded.", "audit_unavailable")
        answer = await handler(request, *user)
        if answer.status_code == 403:
            log.add("refused", "403", person.name if person else "", address(request), path=request.url.path, method=request.method,
                    why=json.loads(bytes(answer.body))["error"]["message"])
        return answer

    return checked


def routes(users: Users, log: Log, caller, ask_compute, roles_for, outside=lambda user: [], batches=None, *, hosted_models=lambda: {}, forget_extractions=None, forget_responses=None, phone_numbers=lambda owner: [], forget_phone=lambda name: None, notification_threshold=lambda: 0, spending=None, sso=None, media_bytes=lambda owner: {}) -> list[Route]:
    """The account addresses. `caller(key)` is who a key belongs to, as turnstile says.
    `ask_compute(user, method, path, body)` asks compute as that user, or gives None if it is not answering.
    `roles_for(models)` are the roles someone who may use those models may ask for.
    `outside(user)` are the names of the hosted models that user may ask for, which are the control node's own.
    `sso` is single sign-on (turnstile/sso.py): signing out or changing a password ends the
    person's shared sign-ins."""

    signed_in_here = partial(signed_in, caller, log)
    recorded = partial(audited, log)  # for each handler that changes what someone may do

    # ---- three rules, so that nobody raises themselves through these doors ---------------------
    #
    # 1. Nobody changes their own account: its group, what it has of its own, whether it is enabled.
    #    Someone who can do everything has nothing to raise themselves to, so their group and what
    #    they have of their own are theirs to change. Disabling or removing oneself stays closed to all.
    # 2. Nobody changes the group they are in, unless they can do everything; even then they keep
    #    superuser in it, which they could not give back to themselves from here.
    # 3. Nobody hands out what they may not do themselves, to a group or to an account. And so
    #    nobody changes an account that may do more than they may: a new password for it would
    #    be a way to become it.
    #
    # The `weightroom user` and `weightroom group` commands are not held to these. Whoever can run them owns the file.
    ONES_OWN = "Nobody changes their own group, their own abilities or whether they are enabled from here. That is done on the control node, with the weightroom command."
    ONES_GROUP = "Nobody changes the group they are in from here. That is done on the control node, with the weightroom command."
    KEEP_SUPERUSER = "Your own group keeps superuser: without it you could not change it back from here. That is done on the control node, with the weightroom command."

    def own_group_closed(user: User, name: str) -> bool:
        """Whether rule 2 keeps this user from changing the group `name`."""
        return name == user.group_name and not user.can("superuser")

    def own_closed(user: User) -> set[str]:
        """What of their own account this user may not change: rule 1."""
        return {"enabled"} if user.can("superuser") else {"group", "enabled", "own"}

    def too_far(user: User, name: str) -> str | None:
        """Why the account `name` is out of this user's reach, in words. None if it is within reach."""
        them = users.by_name(name, also_disabled=True)
        more = them and beyond(user.group, them.group)
        return f"{name} may do more than you: {more}. Only someone who may do that too can change that account." if more else None

    def out_of_reach(user: User, name: str) -> Response | None:
        """Refuse management of an account whose effective privileges exceed the caller's."""
        why = too_far(user, name)
        return error(403, why) if why else None

    def too_much(user: User, wanted, whose: str) -> Response | None:
        """The 403 for handing out what one may not do oneself, or None if `wanted` is within what `user` may do."""
        more = beyond(user.group, wanted)
        return error(403, f"That would give {whose} {more}, which you may not do yourself.") if more else None

    def may_manage(user: User, name: str) -> Response | None:
        """Users may look after their own keys and password. Anyone else's needs manage-users, and that they are within reach."""
        return None if user.name == name else lacks(user, "manage-users") or out_of_reach(user, name)

    # ---- signing in -------------------------------------------------------------------------

    async def sign_in(request: Request) -> Response:
        """Check a name and password, and hand back a session key: an API key that ends after some hours.

        The password arrives as plain text, so it is accepted from two places only: this machine
        itself, and a caller whose own key has `sign-in`, which is weightroom passing on what
        someone typed into its page. Apps never see passwords: they sign people in through single
        sign-on (turnstile/sso.py), where the sign-in page's own key does this.
        """
        asking = caller(key_of(request))
        trusted = asking is not None and asking.can("sign-in")
        if not trusted and address(request) not in LOOPBACK:
            return error(403, "Sign in at the control node's site or on this machine itself. "
                              "Apps sign people in through single sign-on, and never see their password.", "use_single_sign_on")
        asked = await read_json(request, {"name", "password", "code", "new_password"})
        if isinstance(asked, Response):
            return asked
        name, password = asked.get("name"), asked.get("password")
        if not isinstance(name, str) or not isinstance(password, str):
            return error(400, "Give a name and a password.")
        name = name.lower()  # logs, authenticator labels and the reply use the stored spelling too
        # Where the person really is, as weightroom reports it. Believed only from its key.
        seen = {"at_front_from": request.headers["x-loadcoach-from"]} if trusted and "x-loadcoach-from" in request.headers else {}
        if trusted:
            seen['proxy_seen'] = request.headers.get('x-loadcoach-proxy-seen') == '1'

        def changed(**what: Any) -> None:
            """Record what this sign-in changed in the account: a password chosen, or an authenticator set up."""
            log.add("user", "changed", name, address(request), **{**seen, **what, "name": name, "via": "sign-in"})

        try:
            key = await users.sign_in(name, password, asked.get("code"), asked.get("new_password"),
                                      address=seen.get('at_front_from', address(request)),
                                      note=changed)
        except SignInRefused as refused:
            if refused.status == 429:
                log.add('sign-in','throttled',name,address(request), retry_after=refused.retry_after, **seen)
            else:
                log.add("refused", "sign-in", name, address(request), why=refused.code, **seen)
            body = {"message": str(refused), "type": "loadcoach_error", "code": refused.code}
            if refused.secret:  # setting up the second step: what their authenticator app needs
                body["secret"] = refused.secret
                body["uri"] = f"otpauth://totp/LoadCoach:{name}?secret={refused.secret}&issuer=LoadCoach"
            if refused.code == 'password_change':
                body['password_min_length'] = users.security_setting('password_min_length')
            return JSONResponse({"error": body}, status_code=refused.status,
                                headers={'Retry-After':str(refused.retry_after)} if refused.status == 429 else None)
        user = users.by_key(key)
        users.note_session(key, request.headers.get('x-loadcoach-agent', '') if trusted else request.headers.get('user-agent', ''),
                           seen.get('at_front_from', address(request)))
        log.add("user", "signed-in", name, address(request), hours=user.group.session_hours, **seen)
        ends = datetime.fromtimestamp(user.until).isoformat(timespec="seconds")
        return JSONResponse({"key": key, "name": name, "group": user.group_name, "can": sorted(user.group.can), "ends": ends,
                             'choices': users.choices(name)}, status_code=201)

    async def sign_out(request: Request, user: User) -> Response:
        """End the sign-in this request came with. An API key is not a sign-in and is left alone."""
        shared = sso.sso_of_key(key_of(request)) if sso else None
        ended = users.sign_out(key_of(request))
        if shared:  # signing out of the console signs out of every app the shared sign-in reached
            sso.end(shared)
        if ended:
            log.add("user", "signed-out", user.name, address(request))
        return JSONResponse({"signed_out": ended})

    # ---- oneself ----------------------------------------------------------------------------

    async def me(request: Request, user: User) -> Response:
        """Who this key belongs to and what they may do, from here, with what compute adds when it answers."""
        group = user.group
        mine = {key: value for one in users.listing(user.name) for key, value in one.items() if key in ("keys", "sessions", "password", "second_step")}
        said = {
            "name": user.name, "identity": user.identity or user.name, "group": user.group_name, "can": sorted(group.can),
            "model_access": "*" if group.models is None else list(group.models), "models": [], "roles": [],
            "priority": group.priority, "max_lock": group.max_lock, "max_hold": group.max_hold, "max_requests": group.max_requests,
            "max_sensitivity": group.max_sensitivity, "max_hosted_spend": group.max_hosted_spend,
            "limits": dict(group.limits),
            "tools": "*" if group.tools is None else list(group.tools), "hidden_tools": list(group.hidden_tools),
            # When this sign-in ends. None for an API key, which does not end.
            "session_ends": datetime.fromtimestamp(user.until).isoformat(timespec="seconds") if user.session and user.until else None,
            'api_key_max_days': users.security_setting('api_key_max_days'),
            'password_min_length': users.security_setting('password_min_length'),
            "via": user.via, "choices": users.choices(user.name), "compute": False, **mine,
        }
        answer = await ask_compute(user, "GET", "/loadcoach/me")
        if answer is not None and answer.status_code == 200:
            told = answer.json()  # models, chat, usage: the nodes' to say
            said.update(told, compute=bool(set(told.get("machines", [])) - set(told.get("unavailable_machines", []))))
        hosted = [name for name in outside(user) if name not in said["models"]]
        if hosted:  # the models at outside services are the control node's: compute does not know them
            said["models"] = [*said["models"], *hosted]
            configured = hosted_models()
            said.setdefault("chat", {"unlogged": False, "models": {}})["models"].update({name: {
                "context": 8192, "model_id": None, "name_history": [], "vision": configured.get(name, {}).get('vision', False),
                "json_schema": configured.get(name, {}).get('json_schema', False),
                "classifier": 'systemone' if configured.get(name, {}).get('systemone') else False,
                "tools": not configured.get(name, {}).get('systemone'),
                "provider": configured.get(name, {}).get('service', 'Cloud'), "hosted": True} for name in hosted})
        said["hosted_spent"] = round(log.spent(user.name), 4)  # in the last 24 hours, from this machine's log
        said["media_bytes"] = media_bytes(user.identity)
        if said["models"]:
            said["roles"] = roles_for(said["models"])  # kept here, for the models they may use
        said['limits'] = dict(group.limits)
        return JSONResponse(said)

    async def choose(request: Request, user: User) -> Response:
        """Keep what someone has chosen for themselves, such as whether to be shown the telemetry strip."""
        chosen = await read_json(request, set(users.choices(user.name)))
        if isinstance(chosen, Response):
            return chosen
        if chosen.get('notify_operational') is True and not user.can('manage-settings'):
            return error(403,'Operational notification subscriptions require manage-settings.')
        # Model references may be offline or plugin-owned. The browser form validates its
        # current catalogue; every consumer still checks availability and authorization.
        try:
            users.choose(user.name, chosen)
        except ValueError as problem:
            return error(400, str(problem))
        return JSONResponse(users.choices(user.name))

    async def sessions(request: Request, user: User) -> Response:
        """Owner-scoped session inspection and revocation; no credential verifiers leave control node."""
        key = key_of(request)
        if request.method == 'GET':
            return JSONResponse({'sessions': users.sessions(user.name, key)}, headers={'cache-control': 'private, no-store'})
        if request.method == 'POST':
            users.end_sessions(user.name, but=key)
            log.add('user', 'sessions-ended', user.name, address(request))
            return JSONResponse({'ended': True})
        if not users.revoke_session(user.name, request.path_params['identifier'], key):
            return error(404, 'No other active sign-in with that identifier.')
        log.add('user', 'session-ended', user.name, address(request))
        return JSONResponse({'ended': True})

    async def personal_notices(request: Request, user: User) -> Response:
        """Deliver only the current account's opted-in notices."""
        from .personal import notices
        return JSONResponse(notices(users, log, user, spending), headers={'cache-control': 'private, no-store'})

    async def notification_feed(request: Request,user: User) -> Response:
        """Only the console's account-mirroring key may fetch opted-in delivery metadata."""
        if not user.can('mirror-users'):
            return error(403,'Notification delivery requires the control node account-mirroring key.')
        from .personal import notices
        from loadcoach.preferences import DEFAULTS as safe_choices
        targets = []
        identity = request.query_params.get('identity','')
        if identity and (len(identity)>256 or any(ord(char)<32 for char in identity)):
            return error(400,'Choose an account identity.')
        metadata_only = request.query_params.get('metadata') == '1'
        with users.db,log.db:
            names = users.db.execute('SELECT name,notification_started FROM users WHERE enabled<>0 AND choices IS NOT NULL' +
                                     (' AND identity=?' if identity else ''),(identity,) if identity else ()).fetchall()
            for name,started in names:
                choices = users.choices(name)
                if not (choices.get('notify_ntfy_enabled') or choices.get('notify_email_enabled')):
                    continue
                account = users.by_name(name)
                if not account:
                    continue
                effective = {key:choices[key] for key in safe_choices if key.startswith(('notify_','alert_'))}
                effective['notify_operational'] = bool(choices.get('notify_operational') and account.can('manage-settings'))
                targets.append({'identity':account.identity,'name':name,'max_sensitivity':account.group.max_sensitivity,
                                'choices':effective,'since':started or 0,'notices':{'items':[]} if metadata_only else notices(users,log,account,spending)})
            conditions = []
            threshold = notification_threshold()
            if not metadata_only and threshold and users.db.execute('SELECT 1 FROM spending_allowances WHERE amount>0 LIMIT 1').fetchone():
                from .allowances import Allowances
                for row in (spending or Allowances(users,log)).report(ANONYMOUS)['rows']:
                    if not row['allowance']:
                        continue
                    percent = row['recorded']/row['allowance']*100
                    conditions.append({'key':'allowance:'+row['scope']+':'+row['subject'],'active':percent>=threshold,
                                       'title':row['name']+' recorded allowance','explanation':f'{percent:g}% recorded; threshold {threshold:g}%. Unknown and in-flight costs are excluded.',
                                       'recovery':'Recorded spending is below the configured allowance alert threshold.'})
        return JSONResponse({'targets':targets,'allowance_conditions':conditions},headers={'cache-control':'private, no-store'})

    # ---- users ------------------------------------------------------------------------------

    async def user_list(request: Request, user: User) -> Response:
        """List permitted account metadata without exposing stored credential verifiers."""
        return lacks(user, "manage-users") or JSONResponse({"groups": list(users.groups), "users": users.listing()})

    async def user_one(request: Request, user: User) -> Response:
        """One account: its group, what it has of its own, everything it may do, and how much it has asked for.

        `usage` is counted from the event log, which is kept here. `why_not` says
        why the one asking may not change this account, in the words a change would be refused
        with. It is null if they may.
        """
        name = request.path_params["name"]
        if denied := None if user.name == name else lacks(user, "manage-users"):
            return denied
        found = users.listing(only=name)
        if not found:
            return error(404, f"No user named {name!r}.")
        try:
            days = max(1, int(request.query_params.get("days", 28)))
        except ValueError:
            return error(400, "days must be a whole number.")
        await ask_compute(user, "POST", "/loadcoach/send-log")  # what compute has not sent yet, so the count is up to date; compute is not woken
        usage = {"usage": [{"days": span, **log.usage(name, span * 86400)} for span in (1, 7, days)], "keep_days": log.keep_days}
        why_not = ONES_OWN if user.name == name and "own" in own_closed(user) else too_far(user, name)
        return JSONResponse({**found[0], **usage, "why_not": why_not,
            "media_bytes": media_bytes(users.identity(name)),
            **({"sign_in_id": users.identity(name)} if user.can("manage-users") else {}),
            **({'phone_numbers': phone_numbers(users.identity(name))} if user.can('manage-settings') else {})})

    @recorded
    async def user_add(request: Request, user: User) -> Response:
        """Add an account. It gets a first key unless `key` is false, and with `temporary_password` true a password that only serves to choose one's own. Each is shown this once."""
        if denied := lacks(user, "manage-users"):
            return denied
        asked = await read_json(request, {"name", "group", "label", "own", "key", "temporary_password"})
        if isinstance(asked, Response):
            return asked
        name, group, own = str(asked.get("name", "")), str(asked.get("group", "")), asked.get("own") or {}
        try:
            users.check_new(name, group)
            if denied := too_much(user, adjusted(users.groups.get(group), own), name):  # rule 3
                return denied
            users.add(name, group)
            users.change(name, own=own)
        except (ValueError, TypeError, AttributeError) as problem:
            return error(400, str(problem))
        answer = {"name": name, "group": group}
        if asked.get("key", True) is not False:
            answer["key"] = users.new_key(name, str(asked.get("label", "first")))
        if asked.get("temporary_password") is True:
            answer["temporary_password"] = users.temporary_password(name)
        log.add("user", "added", user.name, address(request), name=name, group=group, **({"own": own} if own else {}))
        return JSONResponse(answer, status_code=201)

    @recorded
    async def user_change(request: Request, user: User) -> Response:
        """Change a user. One's own password is one's own to change; everything else needs manage-users.

        A password that somebody else sets is temporary: it only serves, at the next sign-in, to
        choose one's own. `temporary_password: true` makes one up and returns it.
        """
        name = request.path_params["name"]
        asked = await read_json(request, {"group", "enabled", "password", "current_password", "temporary_password", "second_step", "own", "email"})
        if isinstance(asked, Response):
            return asked
        needs_manager = asked.keys() - {"password", "current_password"}  # only the password is one's own to change
        if denied := lacks(user, "manage-users") if needs_manager else may_manage(user, name):
            return denied
        if not users.exists(name):
            return error(404, f"No user named {name!r}.")
        if user.name == name and asked.keys() & own_closed(user):
            return error(403, ONES_OWN)  # rule 1
        if denied := None if user.name == name else out_of_reach(user, name):  # rule 3, as they are now
            return denied
        group, enabled, password = asked.get("group"), asked.get("enabled"), asked.get("password")
        if "group" in asked or "own" in asked:  # rule 3, as they would become
            try:
                becoming = adjusted(users.groups.get(group if isinstance(group, str) else users.by_name(name, True).group_name, NOTHING), asked.get("own", users.own(name)) or {})
            except (TypeError, AttributeError):
                return error(400, f"own is an object that may set {', '.join(OWN_SETTINGS)}.")
            if denied := too_much(user, becoming, name):
                return denied
        if (
            (group is not None and not isinstance(group, str))
            or (enabled is not None and not isinstance(enabled, bool))
            or (password is not None and not isinstance(password, str))
            or asked.get("second_step", False) is not False
            or asked.get("temporary_password", True) is not True
            or not isinstance(asked.get("email", ""), str)
        ):
            return error(400, "group is a name, enabled is true or false, password is text, "
                              "second_step can only be set to false, temporary_password only to true.")  # fmt: skip
        own = user.name == name
        if password and own and users.password_hash(name):
            # A sign-in that fell into the wrong hands must not be enough to change the password.
            if denied := await password_refused(users, log, request, user, asked.get("current_password"),
                                                "Your current password is incorrect. Enter it again to change your password."):
                return denied
        try:
            users.change(name, group, enabled, password, must_change=not own, second_step=asked.get("second_step"), own=asked.get("own"),
                         email=asked["email"].strip() if "email" in asked else None)
        except ValueError as problem:
            return error(400, str(problem))
        answer: dict = {"changed": sorted(asked.keys() - {"current_password"})}
        if password:  # other sign-ins of theirs end; the one making this change, if it is their own, stays
            users.end_sessions(name, but=key_of(request) if own else None)
        if sso and (password or enabled is False):  # and so do their shared sign-ins, but the one this change came from
            keep = sso.sso_of_key(key_of(request)) if own else None
            for one in sso.sessions_of(name):
                if one["id"] != keep:
                    sso.end(one["id"])
        if asked.get("temporary_password"):
            answer["temporary_password"] = users.temporary_password(name)  # shown this once
        # What changed, and to what. Never a password itself, only that it was set.
        said = {key: True if "password" in key else value for key, value in asked.items() if key != "current_password"}
        log.add("user", "changed", user.name, address(request), name=name, **said)
        return JSONResponse(answer)

    @recorded
    async def user_rename(request: Request, user: User) -> Response:
        """Rename an idle account within the caller's reach, keeping its credentials and work.

        Compute is asked first: it refuses if the account has work under way there, and renames
        what it keeps under the name, such as batches. So a rename needs compute to answer.
        """
        name = request.path_params["name"]
        if denied := lacks(user, "manage-users") or out_of_reach(user, name):
            return denied
        asked = await read_json(request, {"name"})
        if isinstance(asked, Response):
            return asked
        new = asked.get("name")
        if not isinstance(new, str):
            return error(400, "Give the new user name as name.")
        if not users.exists(name):
            return error(404, f"No user named {name!r}.")
        try:
            users.check_name(new)
        except ValueError as problem:
            return error(400, str(problem))
        if batches and batches.busy(name):
            return error(409, f"{name} has a batch under way. Rename the account when it has ended.")
        there = await ask_compute(user, "POST", f"/loadcoach/users/{name}/rename", json.dumps({"name": new}).encode())
        if there is None:
            return error(503, "A node is not answering, and every node must agree that the account has no work under way before it is renamed.")
        if there.status_code != 200:
            return JSONResponse(there.json(), status_code=there.status_code)
        try:
            users.rename(name, new)
        except ValueError as problem:
            return error(400, str(problem))
        if batches:
            batches.renamed(name, new)
        log.add("user", "renamed", user.name, address(request), name=name, new_name=new)
        return JSONResponse({"renamed": name, "name": new})

    @recorded
    async def user_remove(request: Request, user: User) -> Response:
        """Remove a manageable account after active-work and self-removal checks."""
        name = request.path_params["name"]
        if denied := lacks(user, "manage-users"):
            return denied
        if not users.exists(name):
            return error(404, f"No user named {name!r}.")
        if user.name == name:
            return error(403, "Nobody removes their own account from here. That is done on the control node, with the weightroom command.")  # rule 1
        if denied := out_of_reach(user, name):
            return denied
        identity = users.identity(name)
        if forget_extractions:
            await forget_extractions(identity)
        if forget_responses:
            await forget_responses(identity)
        forget_phone(name)
        users.remove(name)
        log.add("user", "removed", user.name, address(request), name=name)
        return JSONResponse({"removed": name, "identity": identity})

    # ---- groups -----------------------------------------------------------------------------

    GROUP_SETTINGS = {"can", "models", "tools", "priority", "max_hold", "max_lock", "max_requests", "max_sensitivity", "max_hosted_spend", "session_hours", "offline_days", "second_step", "limits"}

    async def group_list(request: Request, user: User) -> Response:
        """Every group with all its settings and its members, and every ability there is with what it allows.

        `why_not` says why the one asking may not change a group, in words, or is null if they may.
        `own_key` names the abilities meant for a program's own key, which "superuser" does not include.
        """
        if not user.can("manage-users") and (denied := lacks(user, "manage-groups")):
            return denied  # someone who looks after users needs to see the groups they can put people in

        def why_not(name: str, group) -> str | None:
            """Explain why the caller may not edit the selected group."""
            if not user.can("manage-groups"):
                return f"Your group may not {ABILITIES['manage-groups']}."
            more = beyond(user.group, group)
            return ONES_GROUP if own_group_closed(user, name) else f"The group {name} allows more than you may: {more}." if more else None

        listed = []
        for name in users.groups:
            group = users.groups.get(name)
            listed.append({"name": name, **section_of(group), "members": users.members(name), "why_not": why_not(name, group)})
        return JSONResponse({"groups": listed, "abilities": ABILITIES, "own_key": sorted(OWN_KEY), "levels": list(LEVELS)})

    @recorded
    async def group_put(request: Request, user: User) -> Response:
        """Add or replace a group. PATCH changes only the supplied settings."""
        name = request.path_params["name"]
        if denied := lacks(user, "manage-groups"):
            return denied
        asked = await read_json(request, GROUP_SETTINGS)
        if isinstance(asked, Response):
            return asked
        existing = users.groups.get(name)
        if existing and "new" in request.query_params:
            return error(409, f"There is already a group named {name!r}.")
        if existing is None and (request.method == "PATCH" or "replace" in request.query_params):
            return error(404, f"No group named {name!r}.")  # ?replace never adds one: a stale page must not bring back a removed group
        if own_group_closed(user, name):
            return error(403, ONES_GROUP)  # rule 2
        kept = {**users.groups.stored(name), **asked} if existing and request.method == "PATCH" else asked
        hours = asked.get("session_hours")
        if isinstance(hours, int | float) and not isinstance(hours, bool) and hours > SESSION_HOURS_MAX:
            return error(400, f"Signed-in session hours must be at most {SESSION_HOURS_MAX} (one year).")
        try:
            wanted = read_group(name, kept)
        except (ValueError, TypeError) as problem:
            return error(400, str(problem))
        if existing and (more := beyond(user.group, existing)):
            return error(403, f"The group {name} allows more than you may: {more}. Only someone who may do that too can change it.")
        if denied := too_much(user, wanted, f"the group {name}"):  # rule 3
            return denied
        if name == user.group_name and "superuser" not in wanted.can:
            return error(403, KEEP_SUPERUSER)  # rule 2, for someone who can do everything
        try:
            users.groups.put(name, kept)
        except ValueError as problem:
            return error(400, str(problem))
        log.add("group", "changed" if existing else "added", user.name, address(request), name=name, **asked)
        return JSONResponse({"name": name, **kept}, status_code=200 if existing else 201)

    @recorded
    async def group_remove(request: Request, user: User) -> Response:
        """Remove a group that nobody is in."""
        name = request.path_params["name"]
        if denied := lacks(user, "manage-groups"):
            return denied
        existing = users.groups.get(name)
        if existing is None:
            return error(404, f"No group named {name!r}.")
        if more := beyond(user.group, existing):
            return error(403, f"The group {name} allows more than you may: {more}. Only someone who may do that too can remove it.")
        if inside := users.members(name):  # which also covers one's own group
            return error(409, f"{len(inside)} user{'s are' if len(inside) != 1 else ' is'} in {name}: {', '.join(inside[:5])}. Move them to another group first.")
        users.groups.remove(name)
        log.add("group", "removed", user.name, address(request), name=name)
        return JSONResponse({"removed": name})

    @recorded
    async def group_move_members(request: Request, user: User) -> Response:
        """Move every member to another group after checking that every resulting account is within reach."""
        source = request.path_params["name"]
        if denied := lacks(user, "manage-users"):
            return denied
        asked = await read_json(request, {"group"})
        if isinstance(asked, Response):
            return asked
        target = asked.get("group")
        if not isinstance(target, str) or source == target:
            return error(400, "Choose a different group to move the members to.")
        if users.groups.get(source) is None:
            return error(404, f"No group named {source!r}.")
        destination = users.groups.get(target)
        if destination is None:
            return error(400, f"No group named {target!r}.")
        members = users.members(source)
        if user.name in members and "group" in own_closed(user):
            return error(403, ONES_OWN)
        for name in members:
            if denied := out_of_reach(user, name):
                return denied
            if denied := too_much(user, adjusted(destination, users.own(name)), name):
                return denied
        moved = users.move_members(source, target)
        log.add("group", "members-moved", user.name, address(request), name=source, group=target, members=moved)
        return JSONResponse({"from": source, "group": target, "moved": moved})

    # ---- keys -------------------------------------------------------------------------------

    @recorded
    async def key_add(request: Request, user: User) -> Response:
        """Create an API key for a currently manageable account and return it once."""
        name = request.path_params["name"]
        if denied := may_manage(user, name):
            return denied
        asked = await read_json(request, {"label",'days'})
        if isinstance(asked, Response):
            return asked
        if not users.exists(name):
            return error(404, f"No user named {name!r}.")
        label = str(asked.get("label", ""))
        try:
            key = users.new_key(name, label, days=asked.get('days'))
        except ValueError as problem:
            return error(400,str(problem))
        log.add("user", "key-added", user.name, address(request), name=name, label=label)
        return JSONResponse({"key":key}, status_code=201)

    @recorded
    async def key_remove(request: Request, user: User) -> Response:
        """Revoke the selected account key after ownership and permission checks."""
        name, key_id = request.path_params["name"], request.path_params["key_id"]
        if denied := may_manage(user, name):
            return denied
        if len(key_id) < 8 or not users.remove_key(name, key_id):
            return error(404, f"{name!r} has no key with id {key_id!r}.")
        log.add("user", "key-removed", user.name, address(request), name=name, key=key_id)
        return JSONResponse({"removed": key_id})

    def route(path: str, handler, method: str = "GET") -> Route:
        """Register the handler behind the service authentication wrapper."""
        return Route(path, signed_in_here(handler), methods=[method])

    return [
        Route("/loadcoach/sign-in", sign_in, methods=["POST"]),
        route("/loadcoach/sign-out", sign_out, "POST"),
        route("/loadcoach/me", me),
        route("/loadcoach/me", choose, "POST"),
        route('/loadcoach/sessions', sessions),
        route('/loadcoach/sessions/end-others', sessions, 'POST'),
        route('/loadcoach/sessions/{identifier}', sessions, 'DELETE'),
        route('/loadcoach/account-notices', personal_notices),
        route('/turnstile/notification-feed', notification_feed),
        route("/loadcoach/users", user_list),
        route("/loadcoach/users", user_add, "POST"),
        route("/loadcoach/users/{name}", user_one),
        route("/loadcoach/users/{name}", user_change, "POST"),
        route("/loadcoach/users/{name}", user_remove, "DELETE"),
        route("/loadcoach/users/{name}/rename", user_rename, "POST"),
        route("/loadcoach/users/{name}/keys", key_add, "POST"),
        route("/loadcoach/users/{name}/keys/{key_id}", key_remove, "DELETE"),
        route("/loadcoach/groups", group_list),
        route("/loadcoach/groups/{name}/members", group_move_members, "POST"),
        Route("/loadcoach/groups/{name}", signed_in_here(group_put), methods=["POST", "PATCH"]),
        route("/loadcoach/groups/{name}", group_remove, "DELETE"),
    ]
