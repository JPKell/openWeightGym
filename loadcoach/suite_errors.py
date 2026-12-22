"""The suite's error body, `{"error": {"code", "message", "details", "request_id"}}` (galaxy-standards docs/api.md).

For new console JSON (`/api/v1`, phase 11) and new `/owg/*` routes only. Existing `/v1/*` and `/owg/*`
answers, and the console's `/loadcoach/*` refusals, keep the shapes their callers already read
(decision 43); `tests/test_api_guide.py` holds them. `request_id` is this request's id, the one the
response header `x-request-id` carries and the log lines name.
"""

from __future__ import annotations

from typing import Any

from starlette.responses import JSONResponse

from loadcoach import observability


def error_body(code: str, message: str, details: object = None) -> dict[str, Any]:
    """The body alone, for a caller that builds its own response."""
    current = observability.CURRENT.get()
    return {"error": {"code": code, "message": message, "details": details, "request_id": current.root.request_id if current else None}}


def error_response(status: int, code: str, message: str, details: object = None, headers: dict[str, str] | None = None) -> JSONResponse:
    """A JSON refusal in the standard shape. `message` is for people; never put a secret or a stack in it."""
    return JSONResponse(error_body(code, message, details), status_code=status, headers=headers)
