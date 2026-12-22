"""ToolLocker's request shapes as Pydantic models (migration plan phase 7, step 2).

They describe what the handlers accept today and no more strictly: a body that does not fit gets the same
answer as before (a JSON-RPC parse error for /mcp, a 400 for the settings routes). Values are checked by the
code that always checked them (the setting catalogue, the search-key store); the models fix only the fields.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError


class McpMessage(BaseModel):
    """One JSON-RPC message to POST /mcp. Without `method` or `id` it is a notification (answered 202)."""

    model_config = ConfigDict(extra="allow")
    jsonrpc: Any = None
    id: Any = None
    method: Any = None
    params: Any = None


class CredentialChange(BaseModel):
    """POST /web-search-credential: an operation and an optional credential, nothing else."""

    model_config = ConfigDict(extra="forbid")
    operation: Any = None
    credential: Any = ""


class RemoteServerChange(BaseModel):
    """POST /remote-servers: save or remove a site-managed MCP server, or its key."""

    model_config = ConfigDict(extra="forbid")
    operation: Any = None
    name: Any = ""
    server: Any = None
    credential: Any = ""


def parsed(model: type[BaseModel], values: Any) -> BaseModel | None:
    """The values as `model`, or None when they do not fit (the handler answers as it did before)."""
    try:
        return model.model_validate(values)
    except ValidationError:
        return None
