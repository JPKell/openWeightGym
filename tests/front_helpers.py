"""Turnstile in front of a program on compute, in one process, as the real path is.

A test asks turnstile with a key. Turnstile checks it against its accounts and sends the request
on with a signed statement; the program on compute checks the statement and answers with its
proof. Both lifespans run, so the program starts and stops as it would.
"""

import asyncio
import json
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from starlette.testclient import TestClient

from db import is_memory
from loadcoach.users import Users
from turnstile.app import Settings, build_app

KEY = "the machine key the tests share"


def issuer_state(html: str) -> dict:
    """What an issuer page (sign-in, consent, a sign-in problem, signed out) was given to draw: its `#owg-issuer` data block."""
    start = html.index('<script type="application/json" id="owg-issuer">') + len('<script type="application/json" id="owg-issuer">')
    return json.loads(html[start:html.index("</script>", start)])


def serve_browser_request(client, origin, route):
    """Bridge finite browser requests; use one real strip snapshot for unrelated SSE.

    TestClient buffers responses until they end, so forwarding the perpetual telemetry
    stream would deadlock a synchronous Playwright route handler.
    """
    request=route.request
    path=request.url.removeprefix(origin)
    headers={'HX-Request':request.headers.get('hx-request','false')}
    if path.split('?',1)[0]=='/api/v1/strip/stream':  # the React console's strip: its one-frame form
        response=client.get('/api/v1/strip/stream?once=1')
        route.fulfill(status=response.status_code,content_type='text/event-stream',body=response.content)
        return
    if path.split('?',1)[0]=='/strip/stream':
        response=client.get('/strip',headers=headers)
        route.fulfill(status=response.status_code,content_type='text/event-stream',
                      body='data: '+json.dumps(response.text)+'\n\n')
        return
    response=client.request(request.method,path,content=request.post_data_buffer,headers=headers)
    route.fulfill(status=response.status_code,
                  content_type=response.headers.get('content-type','text/html'),body=response.content)

# Compute asks control node for the accounts at every turn in tests, not once in ten seconds, so that a
# check made just after a change sees it. The ten seconds are a limit on the real machines only.
import loadcoach.front  # noqa: E402
import turnstile.roles  # noqa: E402

loadcoach.front.FRESH_FOR = 0
turnstile.roles.FACTS_FOR = 0  # what compute says of its models, asked afresh for every request, as the checks expect


def machine_key(folder: Path) -> str:
    """Write the machine key into `folder` and give its path."""
    path = folder / "machine.key"
    path.write_text(KEY)
    return str(path)


class Streamed(httpx.AsyncBaseTransport):
    """Like httpx.ASGITransport, but the answer is handed on as the app sends it, as over a real connection.

    httpx's own reads the whole answer first, which would hide a stream turnstile passes on as it comes.
    Closing the answer early tells the app the caller has hung up.
    """

    def __init__(self, app, client=("127.0.0.1", 123)) -> None:
        self.app, self.client = app, client

    async def handle_async_request(self, request):
        body, url = await request.aread(), request.url
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": request.method, "scheme": url.scheme,
                 "headers": [(name.lower(), value) for name, value in request.headers.raw], "path": url.path,
                 "raw_path": url.raw_path.split(b"?")[0], "query_string": url.query, "root_path": "",
                 "server": (url.host, url.port), "client": self.client}
        started, pieces, gone, given, head = asyncio.Event(), asyncio.Queue(), asyncio.Event(), [], {}

        async def receive():
            if not given:
                given.append(True)
                return {"type": "http.request", "body": body, "more_body": False}
            await gone.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                head.update(message)
                started.set()
            elif message["type"] == "http.response.body":
                await pieces.put(message.get("body", b""))
                if not message.get("more_body"):
                    await pieces.put(None)

        running = asyncio.create_task(self.app(scope, receive, send))
        running.add_done_callback(lambda _: (started.set(), pieces.put_nowait(None)))
        await started.wait()
        if not head:
            raise running.exception() or RuntimeError("the app sent no answer")

        class Body(httpx.AsyncByteStream):
            async def __aiter__(self):
                while (piece := await pieces.get()) is not None:
                    yield piece

            async def aclose(self):
                gone.set()

        return httpx.Response(head["status"], headers=head.get("headers", []), stream=Body())


def own_copy(users: Users) -> Users:
    """The same accounts on a connection of turnstile's own, as it has in its own process. A test's thread and the app's must not share one."""
    source = users.db.database
    return users if is_memory(source) else Users(source, {})


class Later:
    """An app given its app afterwards: compute and turnstile each need a way to the other."""

    app = None

    async def __call__(self, scope, receive, send):
        await self.app(scope, receive, send)


def naming(scope: dict, node: str | None) -> dict:
    """`scope` with the x-suite-node header naming `node`, for a request outside /v1/ that names none itself.

    Turnstile has no default node: tests of a node's own program, rather than of routing, name it
    once. Model requests under /v1/ are still routed by model.
    """
    headers = scope.get("headers") or []
    if (node and scope["type"] in ("http", "websocket") and not scope["path"].startswith("/v1/")
            and b"node=" not in scope.get("query_string", b"") and not any(key == b"x-suite-node" for key, _ in headers)):
        return {**scope, "headers": [*headers, (b"x-suite-node", node.encode())]}
    return scope


def with_node(app, node: str):
    """`app`, with every request outside /v1/ naming `node` unless it names one itself."""
    async def named(scope, receive, send):
        """Pass the request on, naming the node."""
        await app(naming(scope, node), receive, send)
    named.state = app.state
    return named


def front_of(build_compute, users: Users, folder: Path, port: int = 8442, address: str = "testclient",
             node: str | None = None, **settings) -> TestClient:
    """A client for turnstile in front of the app `build_compute(front)` makes. `front` is how that app reaches turnstile.

    `address` is where the test's requests seem to come from: "127.0.0.1" for turnstile's own machine.
    `node` names the node each request outside /v1/ is for; see `naming`.
    """
    turnstile = Later()
    compute = build_compute(httpx.AsyncClient(transport=httpx.ASGITransport(app=turnstile)))
    front = build_app(Settings(compute="compute", data=str(folder), machine_key_file=machine_key(folder), ports=(port,), **settings),
                      client=httpx.AsyncClient(transport=Streamed(compute)), users=own_copy(users))
    turnstile.app = front
    own = front.router.lifespan_context

    @asynccontextmanager
    async def both(app):
        async with compute.router.lifespan_context(compute), own(app):
            yield

    front.router.lifespan_context = both

    async def on_port(scope, receive, send):
        """Every request comes in on `port`, whatever address a test asked at, as a harness pointed at turnstile's port does."""
        if scope["type"] in ("http", "websocket"):
            scope = naming({**scope, "server": ((scope.get("server") or ("front", None))[0], port)}, node)
        await front(scope, receive, send)

    client = TestClient(on_port, base_url=f"http://front:{port}", client=(address, 50000))
    client.users, client.compute, client.front, client.door, client.log = users, compute, front, on_port, front.state.log  # the log of what was done to the accounts is the control node's
    return client


class OnCompute:
    """Requests straight to the program on compute, not through turnstile: as the `loadcoach` command on that machine makes them.

    `client` is a front_of client inside its `with`, so that these run beside its requests, in the same loop.
    """

    def __init__(self, client: TestClient) -> None:
        self.client, self.headers = client, {}

    def request(self, method: str, path: str, **more) -> httpx.Response:
        async def asked():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.client.compute), base_url="http://compute") as straight:
                return await straight.request(method, path, headers={**self.headers, **more.pop("headers", {})}, **more)

        return self.client.portal.call(asked)

    def get(self, path: str, **more) -> httpx.Response:
        return self.request("GET", path, **more)

    def post(self, path: str, **more) -> httpx.Response:
        return self.request("POST", path, **more)


class Ports(httpx.AsyncBaseTransport):
    """The wires from turnstile to compute, one for each port, as LoadCoach, the ToolLocker and spotter each listen on their own."""

    def __init__(self, wires: dict) -> None:
        self.wires = wires

    async def handle_async_request(self, request):
        return await self.wires[request.url.port].handle_async_request(request)


def turnstile_to(folder: Path, users: Users, wires: dict, **settings):
    """Turnstile on the control node, with `users` as its accounts and `wires` to compute's ports. Its lifespan is not run.

    It shares weightroom's data folder, `folder`/data, where the accounts are kept.
    """
    (folder / "data").mkdir(exist_ok=True)
    return build_app(Settings(compute="compute", data=str(folder / "data"), machine_key_file=machine_key(folder), ports=(8442, 8443, 8444), **settings),
                     client=httpx.AsyncClient(transport=Ports(wires)), users=own_copy(users))


def door(turnstile, port: int) -> httpx.AsyncClient:
    """How weightroom reaches turnstile on its own machine, at one port."""
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=turnstile, client=("127.0.0.1", 1)), base_url=f"http://front:{port}")


def loadcoach_through(folder: Path, users: Users, web=None, **config) -> TestClient:
    """LoadCoach behind turnstile, with `users` as the accounts, as on the two machines. `config` is LoadCoach's."""
    from loadcoach.app import build_app as build_loadcoach
    from loadcoach.config import Config

    outside = {'hosted_keys': config.pop('keys')} if 'keys' in config else {}
    settings = Config(**{"nvidia_smi": "no-such-program", "machine_key_file": str(folder / "machine.key"), "front": "http://front:8442", **config})
    return front_of(lambda front: build_loadcoach(settings, web, front), users, folder, node="compute", **outside)


class Signed(httpx.Auth):
    """Signs each request with a statement of `caller`, as turnstile does, for a test that asks a program on compute itself."""

    requires_request_body = True

    def __init__(self, caller: dict) -> None:
        self.caller = caller

    def auth_flow(self, request):
        from loadcoach import statement

        where = statement.address(request.url.raw_path.split(b"?")[0].decode(), request.url.query)
        request.headers[statement.HEADER] = statement.make(KEY, request.method, where, request.content, self.caller)[0]
        yield request


def caller(name: str, can=(), models=None) -> dict:
    """A caller as a statement carries them: `can` their abilities, `models` the ones they may use, or every one."""
    from dataclasses import replace

    from loadcoach import statement
    from loadcoach.groups import Group
    from loadcoach.users import User

    group = replace(Group(), can=frozenset(can), models=None if models is None else tuple(models))
    return statement.caller_of(User(name, "group", group, identity=name + "-id"))


def general_settings(browser, file_machine: str = "", page: str = "") -> dict:
    """General settings, or another settings group (`page`), as the React page reads them (`GET /api/v1/settings`)."""
    from urllib.parse import urlencode

    asked = {name: value for name, value in (("file_machine", file_machine), ("page", page)) if value}
    found = browser.get("/api/v1/settings" + (f"?{urlencode(asked)}" if asked else ""))
    assert found.status_code == 200, found.text
    return found.json()


def setting_rows(found: dict) -> dict:
    """General's rows by setting name."""
    return {row["name"]: row for section in found["sections"] for program in section["programs"] for row in program["settings"]}


def compute_node(browser, machine: str = "compute") -> dict:
    """One node on Compute nodes, as the React page reads it (`GET /api/v1/compute-nodes`)."""
    found = browser.get("/api/v1/compute-nodes?machine=" + machine)
    assert found.status_code == 200, found.text
    return found.json()


def node_rows(found: dict) -> dict:
    """A Compute nodes node's setting rows by name: its sections, GPU & RAM policy and model defaults."""
    node = found["node"]
    return {**setting_rows(node), **{row["name"]: row for row in node.get("resources", []) + node.get("llama", [])}}


def said(response) -> str:
    """What a form handler said, from the address it sent the browser to (`?said=`), as the React pages show it."""
    from urllib.parse import parse_qs, urlsplit

    return parse_qs(urlsplit(str(response.url)).query).get("said", [""])[0]


def account(browser, name: str = "", **params) -> dict:
    """The Users page as the React page reads it (`GET /api/v1/users`): the directory and the chosen account."""
    found = browser.get("/api/v1/users", params={**({"name": name} if name else {}), **params})
    assert found.status_code == 200, found.text
    return found.json()


def change_account(browser, who: str, /, **body):
    """One change to an account, as its page sends it (`POST /api/v1/users/NAME`)."""
    return browser.post(f"/api/v1/users/{who}", json=body)


def group_view(browser, name: str = "") -> dict:
    """The Groups page as the React page reads it (`GET /api/v1/groups`): the directory and the chosen group."""
    found = browser.get("/api/v1/groups", params={"name": name} if name else {})
    assert found.status_code == 200, found.text
    return found.json()


def change_group(browser, who: str, /, **body):
    """One change to a group, as its page sends it (`POST /api/v1/groups/NAME`)."""
    return browser.post(f"/api/v1/groups/{who}", json=body)


def ticks(found: dict) -> dict:
    """An account's or a group's ability ticks by name."""
    rows = found["ticks"] if "ticks" in found else found["group"]["ticks"]
    return {row["name"]: row for row in rows}


def account_save(found: dict, **changed) -> dict:
    """The Save body an account's page sends with nothing changed (web/src/pages/users/Policy.tsx `policyOf`), with `changed` over it."""
    own, sso = found["user"]["own"], found["sso"]
    body = {"do": "save", "can": [row["name"] for row in found["ticks"] if row["ticked"]], "fewer": "models" in own, "model": own.get("models", []),
            "max_requests": str(own.get("max_requests", "")), "max_sensitivity": own.get("max_sensitivity", ""), "priority": own.get("priority", ""),
            "add_tools": "\n".join(own.get("add_tools", [])), "remove_tools": "\n".join(own.get("remove_tools", []))}
    if sso.get("on") and sso.get("access") is not None:
        body |= {"apps_listed": True, "app": [app["client_id"] for app in sso["access"] if app["allowed"]]}
    return body | changed


def group_save(found: dict, **changed) -> dict:
    """The Save body a group's page sends with nothing changed (web/src/pages/Groups.tsx `policyOf`), with `changed` over it."""
    group = found["group"]
    numbers = ("max_requests", "max_hosted_spend", "max_lock", "max_hold", "session_hours", "offline_days")
    body = {"do": "save", "revision": group["revision"], "can": [row["name"] for row in group["ticks"] if row["ticked"]],
            "every": group["models"] == "*", "model": group["models"] if isinstance(group["models"], list) else [],
            "priority": group.get("priority") or "normal", "max_sensitivity": group.get("max_sensitivity", ""), "second_step": bool(group.get("second_step")),
            **{key: "" if group.get(key) is None else str(group[key]) for key in numbers},
            "every_tool": group.get("tools", "*") == "*", "tools": "\n".join(group["tools"]) if isinstance(group.get("tools"), list) else "",
            "limits": {row["name"]: row["value"] for row in group["limits_rows"]}}
    if group["apps"] is not None:
        body |= {"apps_listed": True, "app": [app["client_id"] for app in group["apps"] if app["allowed"]]}
    return body | changed
