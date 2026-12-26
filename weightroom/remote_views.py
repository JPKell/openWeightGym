"""Superuser-only remote MCP server saves and the web search credential, through the normal control node ToolLocker."""
import json
from urllib.parse import quote, urlencode

import asyncio

import httpx
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from loadcoach.setting_catalog import REMOTE_SERVER_FIELDS, get, validate


def fields():
    """Return the canonical remote-server editor contracts."""
    return REMOTE_SERVER_FIELDS


async def context(client,person):
    """Read sanitized server and web credential status only for a superuser."""
    if 'superuser' not in person.can:
        return {'remote_admin': False}

    async def status(path, fallback):
        """Read one signed ToolLocker status without returning private credentials."""
        try:
            answer = await client.get(path, headers={'authorization': 'Bearer '+person.key}, timeout=10)
            if answer.is_success:
                return answer.json()
        except (httpx.HTTPError, ValueError):
            pass
        return fallback

    remotes, credential = await asyncio.gather(
        status('/remote-servers', {'available': False, 'servers': []}),
        status('/web-search-credential', {'saved': False, 'changed': None, 'unavailable': True}))
    return {'remote_admin': True, 'remote_status': remotes, 'remote_fields': fields(),
            'remote_credential': get('toollocker', 'remote_server_key'),
            'remote_contract': get('toollocker', 'remote_servers'),
            'web_credentials': [get('toollocker', 'web_search_key')], 'web_key_status': {'web_search_key': credential}}


def routes(for_people, for_api, client, typed, go):
    """Register caller-authenticated remote-server and web search credential actions."""
    from loadcoach import suite_errors

    async def save(request, person):
        """`POST /api/v1/tools/remotes`: save or remove a site-managed remote MCP server, or remove its saved key.

        The body is `{"operation": "save" | "remove" | "remove-key", "name", "server": {field: value}, "credential"}`;
        a blank credential keeps the saved key. Superusers only (403); a refused server is 422 and its URL is never
        repeated, the tool service not answering is 503 and nothing is queued."""
        if 'superuser' not in person.can:
            return suite_errors.error_response(403, "forbidden", "Remote MCP management requires superuser.")
        try:
            body = json.loads(await request.body() or b'{}')
        except ValueError:
            body = None
        if not isinstance(body, dict) or body.get('operation', 'save') not in ('save', 'remove', 'remove-key') \
                or not isinstance(body.get('name', ''), str) or not isinstance(body.get('server', {}), dict) or not isinstance(body.get('credential', ''), str):
            return suite_errors.error_response(400, "bad_request", "Send operation, name, server and credential.")
        name, operation, typed_in = body.get('name', ''), body.get('operation', 'save'), body.get('server', {})
        server = {field.name: (typed_in.get(field.name) is True if field.kind == 'bool' else str(typed_in.get(field.name, field.default)))
                  for field in REMOTE_SERVER_FIELDS[1:]}
        try:
            REMOTE_SERVER_FIELDS[0].check(name)
            if operation == 'save':
                validate('toollocker', 'remote_servers', {name: server})
            answer = await client.post('/remote-servers', headers={'authorization': 'Bearer ' + person.key},
                                       json={'operation': operation, 'name': name, 'server': server, 'credential': body.get('credential', '')}, timeout=15)
        except ValueError as problem:
            return suite_errors.error_response(422, "validation_failed", str(problem))
        except httpx.HTTPError:
            return suite_errors.error_response(503, "dependency_unavailable", 'The control node tool service is unavailable. No change was queued.', {"dependency": "toollocker"})
        if not answer.is_success:
            try:
                message = answer.json()['error']['message']
            except (ValueError, KeyError, TypeError):
                message = 'The tool service did not answer as expected; nothing was changed.'
            status = 503 if answer.status_code >= 500 else 422 if answer.status_code == 400 else answer.status_code
            return suite_errors.error_response(status, "dependency_unavailable" if status == 503 else "validation_failed" if status == 422 else "forbidden" if status == 403 else "bad_request",
                                               message, {"dependency": "toollocker"} if status == 503 else None)
        return JSONResponse({'said': 'Remote server updated.' if operation in ('save', 'remove') else 'Remote credential removed.'})

    async def save_web_key(request, person):
        """Forward the shared write-only search form through the signed ToolLocker listener, and go back to Tools."""
        if 'superuser' not in person.can:
            return Response('Search credential management requires superuser.', status_code=403)
        form = await typed(request)
        refused = 'The tool service could not change the search credential.'
        try:
            answer = await client.post('/web-search-credential', headers={'authorization': 'Bearer '+person.key},
                                       json={'operation': form.get('operation'), 'credential': form.get('credential', '')},
                                       timeout=15)
            if not answer.is_success:
                refused = answer.json()['error']['message']
                raise LookupError
        except (httpx.HTTPError, KeyError, ValueError, LookupError):
            return go('/tools?' + urlencode({'said': refused, 'failed': '1', 'refused': 'web_search_key'}))
        return go('/tools?said='+quote('Search credential updated.'))

    return [Route('/tools/credentials/web_search_key', for_people(save_web_key), methods=['POST']),
            Route('/api/v1/tools/remotes', for_api(save), methods=['POST'])]
