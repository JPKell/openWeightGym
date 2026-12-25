"""Stored Responses for the React console (phase 11): the ledger and one record as JSON, the pages, export and delete."""

from datetime import datetime, UTC
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs

from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response
from starlette.routing import Route

from loadcoach.suite_errors import error_response
from weightroom import web_console
from weightroom.request_views import instant

from turnstile.extractions import PRIVATE
from weightroom.extraction import Problem
from weightroom.pagination import controls, pagination


def reader(person: Any) -> SimpleNamespace:
    """Use current session identity and effective account permissions for store access."""
    return SimpleNamespace(name=person.name, identity=person.me.get('identity') or person.name,
                           group=SimpleNamespace(can=frozenset(person.can), max_sensitivity=person.me.get('max_sensitivity', 'normal')))


FILTERS = ('user', 'group', 'model', 'status', 'q', 'since', 'until', 'project', 'conversation', 'operation', 'application')
SHOWN = ('id', 'owner_name', 'application', 'application_declared', 'project', 'conversation', 'operation', 'model', 'status',
         'level', 'request_id', 'trace')


def when(value: Any) -> float:
    """A `since`/`until` filter as epoch seconds: an ISO instant, or a date and time without a zone, which is UTC."""
    date = datetime.fromisoformat(value)
    return date.replace(tzinfo=date.tzinfo or UTC).timestamp()


def usage(record: dict[str, Any]) -> dict[str, Any]:
    """A record's token counts; a response that never finished may have none."""
    return record['response'].get('usage') or {}


def ledger_row(record: dict[str, Any]) -> dict[str, Any]:
    """One stored response in the ledger: its labels, outcome, token counts and a short input preview, instants in UTC."""
    return {**{key: record.get(key) for key in SHOWN}, 'created': instant(record['created']),
            'input_tokens': usage(record).get('input_tokens', 0), 'output_tokens': usage(record).get('output_tokens', 0),
            'preview': (record.get('preview') or '')[:240], 'chained': bool(record.get('previous'))}


def routes(for_people: Any, for_api: Any, web_page: Any, page: Any, store: Any) -> list[Route]:
    """Register the React pages, their JSON, the JSON export and confirmed delete."""
    async def listing_api(request: Request, person: Any) -> Response:
        """`GET /api/v1/responses`: the stored responses this person may read, filtered and paged in SQL.

        Filters: `scope` (`own`, or `all` with `see-log`), `user`, `group`, `model`, `status`, `application`,
        `project`, `conversation`, `operation`, `q` (input text), `since` and `until` (ISO instants; without
        a zone they are UTC), with `limit` and `page`. Instants in the answer are ISO instants in UTC."""
        user = reader(person)
        filters: dict[str, Any] = {key: request.query_params.get(key, '')[:1000] for key in FILTERS}
        filters['scope'] = 'all' if request.query_params.get('scope') == 'all' else 'own'
        displayed = dict(filters)
        groups: list[str] = []
        user_groups: dict[str, str] = {}
        try:
            if 'see-log' in user.group.can:
                memberships = store.db.execute('SELECT name,grp FROM users ORDER BY name').fetchall()
                user_groups = dict(memberships)
                groups = sorted(set(user_groups.values()))
                if filters['group']:
                    filters['owners'] = [name for name, group in memberships if group == filters['group']]
            for key in ('since', 'until'):
                if filters[key]:
                    try:
                        filters[key] = when(filters[key])
                    except ValueError:
                        raise Problem('Choose a valid date and time.', 400, 'invalid_request') from None
            limit, current = controls(request.query_params)
            records, total = store.listing(user, filters, limit=limit, offset=(current-1)*limit)
            last = max(1, (total + limit - 1) // limit)
            if current > last:  # a bookmark past the end opens the last page there is (QA-070)
                current = last
                records, total = store.listing(user, filters, limit=limit, offset=(current-1)*limit)
        except Problem as error:
            return error_response(error.status, error.code, str(error))
        paging = pagination('/responses', request.query_params, total, limit, current)
        return JSONResponse({
            'rows': [ledger_row(record) for record in records], 'total': total, 'page': current, 'pages': paging['pages'],
            'limit': limit, 'sizes': paging['sizes'], 'filters': displayed, 'groups': groups, 'user_groups': user_groups,
            'see_all': 'see-log' in user.group.can,
            'input_tokens': sum(usage(record).get('input_tokens', 0) for record in records),
            'output_tokens': sum(usage(record).get('output_tokens', 0) for record in records),
        }, headers={'cache-control': 'no-store'})

    async def record_api(request: Request, person: Any) -> Response:
        """`GET /api/v1/responses/ID`: one stored response with what was sent, what came back, its place in a chain
        (`previous` and `following`, only those this person may read) and whether they may delete it."""
        user, identifier = reader(person), request.path_params['identifier']
        try:
            record = store.one(user, identifier)
        except Problem as error:
            return error_response(error.status, error.code, str(error))
        previous = None
        if record['previous']:
            try:
                previous = store.one(user, record['previous'])['id']
            except Problem:
                pass
        return JSONResponse({
            **{key: record.get(key) for key in SHOWN}, 'created': instant(record['created']), 'completed': instant(record.get('completed')),
            'request': record['request'], 'response': record['response'], 'previous': previous,
            'following': [item['id'] for item in store.next(user, identifier)],
            'can_delete': record['owner'] == (user.identity or user.name) or 'manage-users' in user.group.can,
        }, headers={'cache-control': 'no-store'})

    async def detail(request: Request, person: Any) -> Response:
        """A stored response's own address: the React page once it is known to be readable; `format=json` downloads it;
        a POST with `do=delete` removes it and returns to the ledger."""
        user, identifier = reader(person), request.path_params['identifier']
        try:
            if request.method == 'POST':
                fields = parse_qs((await request.body()).decode())
                if fields.get('do') != ['delete']:
                    raise Problem('Choose Delete to remove this response.')
                store.remove(user, identifier)
                return RedirectResponse('/responses?said=Response+deleted.', status_code=303)
            record = store.one(user, identifier)
            if request.query_params.get('format') == 'json':
                return JSONResponse(record['response'], headers={**PRIVATE,
                    'content-disposition': 'attachment; filename="response.json"'})
            return web_console.index(request)
        except Problem as error:
            return page(request, 'refused.html', person, status=error.status, why=str(error))

    return [Route('/responses', for_people(web_page)),
            Route('/responses/{identifier}', for_people(detail), methods=['GET', 'POST']),
            Route('/api/v1/responses', for_api(listing_api)),
            Route('/api/v1/responses/{identifier}', for_api(record_api))]
