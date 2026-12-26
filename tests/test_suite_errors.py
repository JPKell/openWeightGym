"""The suite's error shape for console proxies: `refusal` and `relayed` (loadcoach/suite_errors.py)."""

import json

import httpx

from loadcoach import suite_errors


def body(response):
    return json.loads(response.body)["error"]


def test_refusal_takes_its_code_from_the_status():
    assert (body(suite_errors.refusal(403, "No.")) | {"request_id": None}) == {
        "code": "forbidden",
        "message": "No.",
        "details": None,
        "request_id": None,
    }
    assert body(suite_errors.refusal(503, "Down."))["code"] == "dependency_unavailable"
    assert body(suite_errors.refusal(418, "Odd."))["code"] == "bad_request"


def test_relayed_passes_success_on_and_reshapes_a_refusal_with_its_message():
    passed = suite_errors.relayed(httpx.Response(200, json={"models": []}))
    assert passed.status_code == 200 and json.loads(passed.body) == {"models": []} and passed.headers["cache-control"] == "no-store"
    refused = suite_errors.relayed(httpx.Response(409, json={"error": {"message": "Changed elsewhere."}}))
    assert refused.status_code == 409 and body(refused)["code"] == "conflict" and body(refused)["message"] == "Changed elsewhere."
    # An answer without a readable message gets the fallback, never an empty or non-text message.
    for strange in (
        httpx.Response(502, text="<html>"),
        httpx.Response(400, json={"error": {"message": ""}}),
        httpx.Response(400, json=[1]),
    ):
        assert body(suite_errors.relayed(strange, "Try again."))["message"] == "Try again."
