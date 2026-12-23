"""Phase 7: services are FastAPI apps with the suite's error handlers, headers and body limit (loadcoach/suite_app.py)."""

from starlette.responses import JSONResponse, PlainTextResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from loadcoach import suite_app, suite_health


async def echo(request):
    return PlainTextResponse(str(len(await request.body())))


async def broken(request):
    raise RuntimeError("secret detail")


def client(**options) -> TestClient:
    app = suite_app.create(
        [
            Route("/small", echo, methods=["POST"]),
            Route("/files/{token}", echo, methods=["PUT"]),
            Route("/broken", broken),
            Route("/same", lambda request: JSONResponse({"kept": True})),
        ]
    )
    app.router.routes[:0] = suite_health.routes("example")
    suite_app.finish(app, "example", unlimited=("/files/",), **options)
    return TestClient(app, raise_server_exceptions=False)


def test_the_existing_routes_answer_as_they_did():
    with client() as c:
        assert c.get("/same").json() == {"kept": True}
        assert c.get("/health").json() == {"status": "ok"}
        assert c.get("/health/ready").json()["service"] == "example"


def test_an_unknown_path_answers_in_the_suite_error_shape_with_its_request_id():
    with client() as c:
        answer = c.get("/nowhere")
    assert answer.status_code == 404
    error = answer.json()["error"]
    assert error["code"] == "not_found" and error["details"] == {}
    assert error["request_id"] and error["request_id"] == answer.headers["x-request-id"]
    assert "detail" not in answer.json()  # FastAPI's default shape never leaks


def test_a_wrong_method_and_an_unhandled_failure_keep_the_shape_and_hide_the_text():
    with client() as c:
        wrong = c.get("/small")
        failed = c.get("/broken")
    assert wrong.status_code == 405 and wrong.json()["error"]["code"] == "bad_request"
    # OWG's observation answers an unhandled failure itself, as it did before FastAPI, never with the text.
    assert failed.status_code == 500 and failed.json() == {"error": {"message": "Internal server error."}}
    assert failed.headers["x-request-id"] and "secret detail" not in failed.text


def test_every_answer_carries_the_suite_security_headers_without_hsts():
    with client() as c:
        answer = c.get("/same")
    assert answer.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in answer.headers["content-security-policy"]
    assert answer.headers["permissions-policy"].startswith("camera=()")
    assert "strict-transport-security" not in answer.headers


def test_bodies_over_the_limit_are_refused_except_where_files_arrive():
    big = b"x" * (suite_app.BODY_LIMIT + 1)
    with client() as c:
        refused = c.post("/small", content=big)
        taken = c.put("/files/abc", content=big)
        fine = c.post("/small", content=b"x" * 10)
    assert refused.status_code == 413 and refused.json()["error"]["code"] == "payload_too_large"
    assert taken.status_code == 200 and taken.text == str(len(big))
    assert fine.text == "10"


def test_a_service_may_raise_its_limit():
    with client(max_body_bytes=4) as c:
        assert c.post("/small", content=b"12345").status_code == 413


def test_without_the_policy_the_other_headers_still_go_and_a_page_keeps_its_own():
    """Weight Room until phase 11: no suite Content-Security-Policy, every other header, the microphone allowed."""
    app = suite_app.create(
        [
            Route("/page", lambda request: PlainTextResponse("page")),
            Route("/framed", lambda request: PlainTextResponse("sign-in", headers={"content-security-policy": "frame-ancestors 'none'"})),
        ]
    )
    suite_app.finish(app, "example", max_body_bytes=None, policy=False, permissions={"microphone": "(self)"})
    with TestClient(app) as c:
        page, framed = c.get("/page"), c.get("/framed")
        big = c.post("/page", content=b"x" * (suite_app.BODY_LIMIT + 1))
    assert "content-security-policy" not in page.headers
    assert page.headers["x-content-type-options"] == "nosniff" and "microphone=(self)" in page.headers["permissions-policy"]
    assert framed.headers["content-security-policy"] == "frame-ancestors 'none'"
    assert big.status_code == 405  # no body limit: the route answers for itself


def test_starlette_routes_become_fastapi_routes_in_their_order():
    """`api_routes` keeps paths, methods, names and order; a sync handler still runs off the event loop."""
    import threading

    from fastapi.routing import APIRoute
    from starlette.routing import Mount

    loop_thread = []

    async def hello(request):
        return PlainTextResponse("async " + request.path_params.get("rest", ""))

    def blocking(request):
        loop_thread.append(threading.current_thread().name)
        return JSONResponse({"sync": True})

    mounted = Mount("/static", routes=[])
    converted = suite_app.api_routes([Route("/x/sync", blocking), Route("/x/{rest:path}", hello, methods=["GET", "POST"]), mounted])
    assert [type(route) for route in converted] == [APIRoute, APIRoute, Mount] and converted[2] is mounted
    assert converted[0].methods == {"GET", "HEAD"} and converted[1].methods == {"GET", "HEAD", "POST"}
    assert [route.name for route in converted[:2]] == ["blocking", "hello"]
    app = suite_app.create(routes=converted)
    assert suite_app.inferred_inputs(app) == []
    with TestClient(app) as c:
        assert c.get("/x/sync").json() == {"sync": True}  # matched before the catch-all, as declared
        assert c.post("/x/a/b").text == "async a/b" and c.head("/x/a").status_code == 200
        assert c.delete("/x/a").status_code == 405
    assert loop_thread[0].startswith("AnyIO worker thread")  # the thread pool, not the event loop
