"""Image extraction's React page and its bounded session-authenticated proxy to the control node's extraction APIs."""

import json
import re
from collections.abc import Callable
from typing import Any

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from loadcoach import suite_errors
from turnstile.extractions import bounded_body, PRIVATE
from weightroom.extraction import Problem


def routes(for_people: Callable[..., Any], web_page: Callable[..., Any], ask: Callable[..., Any], content_limits: Any = None) -> list[Route]:
    """Register the page (the React console's) and the allowlisted extraction proxy."""
    from loadcoach.content_limits import ContentLimits, body_bytes, value as limit_value
    content_limits = content_limits or ContentLimits()

    def refused(status: int, message: str) -> Response:
        """The proxy's own refusal, in the suite's shape and uncached."""
        answer = suite_errors.refusal(status, message)
        answer.headers.update(PRIVATE)
        return answer

    async def api(request: Request, person: Any) -> Response:
        """Proxy only allowlisted extraction operations under this session; the models list also says the upload limit."""
        path = request.path_params['path']
        first, _, suffix = path.partition('/')
        roots = {'models': '/owg/extraction-models', 'assets': '/owg/extraction-assets',
                 'jobs': '/owg/extractions', 'presets': '/owg/extraction-presets'}
        valid = not suffix
        if first == 'assets' and re.fullmatch(r'exa_[0-9a-f]{32}', suffix):
            valid = True
        if first == 'jobs' and re.fullmatch(r'ext_[0-9a-f]{32}(?:/(?:cancel|review|export))?', suffix):
            valid = True
        if first == 'presets' and re.fullmatch(r'exp_[0-9a-f]{32}', suffix):
            valid = True
        if first not in roots or not valid:
            return refused(404, 'Unknown extraction operation.')
        target = roots[first] + ('/' + suffix if suffix else '')
        limits = content_limits.for_user(person)
        try:
            body = await bounded_body(request, body_bytes(limits, "extraction_max_mib"))
        except Problem as error:
            return refused(error.status, str(error))
        answer = await ask(request.method, target, person.key, content=body,
            headers={key: value for key, value in request.headers.items() if key in ('content-type', 'idempotency-key')},
            params=list(request.query_params.multi_items()), timeout=30)
        content = answer.content
        if first == 'models' and request.method == 'GET' and answer.is_success:
            content = json.dumps({**answer.json(), 'max_mib': limit_value(limits, "extraction_max_mib")}).encode()
        # The extraction API's refusals already carry a code and a message, which the page shows as they are.
        return Response(content, answer.status_code,
                        headers={**PRIVATE, **{key: value for key, value in answer.headers.items() if key in ('content-type', 'content-disposition')}})

    return [Route('/chat/extraction', for_people(web_page)),
            Route('/chat/extraction/api/{path:path}', for_people(api), methods=['GET', 'POST', 'PATCH', 'DELETE'])]
