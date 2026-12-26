"""The suite's error body, `{"error": {"code", "message", "details", "request_id"}}` (galaxy-standards docs/api.md).

For new console JSON (`/api/v1`, phase 11) and new `/owg/*` routes only. Existing `/v1/*` and `/owg/*`
answers, and the console's `/loadcoach/*` refusals, keep the shapes their callers already read
(decision 43); `tests/test_api_guide.py` holds them. `request_id` is this request's id, the one the
response header `x-request-id` carries and the log lines name.
"""

from __future__ import annotations

from typing import Any, Protocol

from starlette.responses import JSONResponse, Response

from loadcoach import observability


def error_body(code: str, message: str, details: object = None) -> dict[str, Any]:
    """The body alone, for a caller that builds its own response."""
    current = observability.CURRENT.get()
    return {"error": {"code": code, "message": message, "details": details, "request_id": current.root.request_id if current else None}}


def error_response(status: int, code: str, message: str, details: object = None, headers: dict[str, str] | None = None) -> JSONResponse:
    """A JSON refusal in the standard shape. `message` is for people; never put a secret or a stack in it."""
    return JSONResponse(error_body(code, message, details), status_code=status, headers=headers)


# The code a status takes when a page's own proxy refuses, or passes on a refusal, in the suite's shape.
STATUS_CODES = {
    400: "bad_request",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    413: "payload_too_large",
    422: "validation_failed",
    429: "rate_limited",
}


def refusal(status: int, message: str) -> JSONResponse:
    """A console proxy's refusal in the standard shape, its code taken from the status (`STATUS_CODES`)."""
    return error_response(status, STATUS_CODES.get(status, "dependency_unavailable" if status >= 500 else "bad_request"), message)


class Answer(Protocol):
    """The parts of an upstream answer (an `httpx.Response`) that `relayed` reads."""

    status_code: int
    content: bytes

    @property
    def is_success(self) -> bool:
        """Whether the status is 2xx."""
        ...

    def json(self) -> Any:
        """The body, parsed; raises ValueError when it is not JSON."""
        ...


def relayed(answer: Answer, fallback: str = "The compute node did not answer. Try again.") -> Response:
    """An upstream JSON answer, passed on uncached; a refusal in the standard shape with the upstream's own message."""
    if answer.is_success:
        return Response(answer.content, answer.status_code, media_type="application/json", headers={"cache-control": "no-store"})
    try:
        message = answer.json()["error"]["message"]
    except (ValueError, KeyError, TypeError):
        message = fallback
    return refusal(answer.status_code, message if isinstance(message, str) and message else fallback)
