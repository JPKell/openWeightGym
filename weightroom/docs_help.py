"""Docs Ask and Gaps for the React console: streamed answers over caller-key Responses requests."""

import json
from typing import Any
import re
from urllib.parse import urlsplit

from starlette.responses import StreamingResponse
from starlette.routing import Route

from turnstile.docs_help import MARKER, answer_text
from turnstile.responses import ClosingStream
from weightroom import system_docs
from weightroom.doc_markdown import render


def history_items(value):
    """Accept only bounded tab-supplied user/assistant text, never instructions or tool results."""
    try:
        if len(value) > 40000:
            raise ValueError
        rows = json.loads(value or '[]')
        if not isinstance(rows, list) or len(rows) > 12 or any(
                not isinstance(row, dict) or row.keys() != {'role', 'content'} or
                row['role'] not in ('user', 'assistant') or not isinstance(row['content'], str) or
                len(row['content']) > 6000 for row in rows):
            raise ValueError
        while sum(len(row['content']) for row in rows) > 16000:
            rows.pop(0)
        return rows
    except (ValueError, TypeError, KeyError):
        raise ValueError('The tab conversation is invalid. Clear the conversation and try again.') from None


def presentation(text, person):
    """Render escaped Markdown and reuse library result rows for permitted local citations."""
    visible = {item['url']: item for section in system_docs.visible(person.can) for item in (section, *section['topics'])}
    def link(url):
        """Keep only visible canonical local docs links; never turn model text into an external action."""
        parsed = urlsplit(url)
        return url if not parsed.scheme and not parsed.netloc and parsed.path in visible else None
    text = text.replace(MARKER, '').strip()[:20000]
    # Some local models emit bracketed source URLs even when asked for Markdown.
    # Normalize only catalogue-backed links under the same caller visibility rules.
    text = re.sub(r'【(/docs/[^\s【】]+)】',
                  lambda match: f'[Source]({match[1]})' if link(match[1]) else match[0], text)
    # Others write a bare bracketed path, or a footnote whose definition is a path (QA-083).
    text = re.sub(r'(?<![\]\w])\[(/docs/[^\s\[\]()]+)\](?![(:])',
                  lambda match: f'[Source]({match[1]})' if link(match[1]) else match[0], text)
    notes = {}
    def note(match):
        """Keep a footnote whose source is a visible guide as a link at its marker, and drop its definition line."""
        if not link(match[2]):
            return match[0]
        notes[match[1]] = match[2]
        return ''
    text = re.sub(r'^\[\^([^\]]+)\]:\s*<?(/docs/[^\s>]+)>?[ \t]*$\n?', note, text, flags=re.M)
    text = re.sub(r'\[\^([^\]]+)\](?!:)', lambda match: f'[{match[1]}]({notes[match[1]]})' if match[1] in notes else match[0], text).strip()
    sources, seen = [], set()
    for url in re.findall(r'\]\(([^\s)]+)\)', text):
        if link(url) and url not in seen:
            seen.add(url)
            item = visible[urlsplit(url).path]
            sources.append({'url': url, 'title': item['title'], 'category': 'Source', 'summary': item['summary'], 'excerpt': ''})
    return render(text, 'docs-answer', links=link), sources


def error_message(answer):
    """Explain expected help failures without exposing provider diagnostics or private source data."""
    try:
        error = answer.json().get('error') or {}
    except (ValueError, AttributeError):
        error = {}
    code = error.get('code') if isinstance(error, dict) else ''
    if code == 'docs_role_missing':
        return 'The docs-help role is not configured. Ask an administrator to set it in Roles.'
    if code in ('toollocker_unavailable', 'invalid_tool_response'):
        return 'ToolLocker is not answering. Use Search while it is unavailable.'
    if code in ('docs_tools_unavailable', 'tools_not_allowed'):
        return 'This account cannot use the required documentation tools. Use Search or ask an administrator.'
    if answer.status_code == 429 or 'allowance' in str(code) or 'spending' in str(code):
        return 'The request was refused by allowance or capacity policy. Check your usage or ask an administrator, then retry.'
    if answer.status_code == 403:
        return 'The help model is unavailable to this account. Ask an administrator to check its model access and allowance.'
    return 'The help model could not finish the answer. Use Search or try again.'


def routes(for_api: Any, ask: Any, http: Any, unavailable: type[Exception]) -> list[Route]:
    """`/api/v1/docs/ask` and `/api/v1/docs/gaps`, registered before the documentation page routes."""
    from starlette.responses import JSONResponse
    from loadcoach import suite_errors
    no_store = {'cache-control': 'no-store'}

    def answer_body(person, text='', error='', history=()):
        """One answer as the page shows it: escaped Markdown `html`, its visible `sources`, any `error`, and the tab's
        `history` to send with the next question."""
        html, sources = presentation(text, person)
        return {'html': str(html), 'sources': sources, 'error': error, 'text': text.replace(MARKER, '').strip(),
                'history': list(history)}

    def event(name, body):
        """One server-sent event."""
        return 'event: ' + name + '\ndata: ' + json.dumps(body) + '\n\n'

    async def ask_status_api(request, person):
        """`GET /api/v1/docs/ask`: whether the `docs-help` role is configured (`configured`), or why that is unknown
        (`error`), and whether this account may review the questions it could not answer (`gaps`). Needs `use-tools`."""
        if 'use-tools' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Ask needs tool access. Search is available to this account.')
        gaps = 'manage-settings' in person.can
        try:
            status = await ask('GET', '/turnstile/docs/status', person.key, timeout=10)
            if status.is_success:
                return JSONResponse({'configured': bool(status.json().get('configured')), 'error': '', 'gaps': gaps}, headers=no_store)
        except (http_error_types() + (unavailable, ValueError)):
            pass
        return JSONResponse({'configured': None, 'error': 'Help readiness is unavailable. You can still use Search.', 'gaps': gaps}, headers=no_store)

    async def ask_api(request, person):
        """`POST /api/v1/docs/ask` `{"question", "history"}`: answer a Docs question under this account, as server-sent
        events: `progress` `{text}` while the model writes, then one `answer` (`html`, `sources`, `error`, `text`,
        `history`). The history is the tab's own (at most 12 user/assistant texts); nothing is kept but an unanswered
        question's text, anonymously. 400 for an empty or overlong question or an invalid history."""
        if 'use-tools' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Ask needs tool access. Search is available to this account.')
        try:
            body = await request.json()
            question = str(body.get('question', '')).strip()
            history = history_items(json.dumps(body.get('history', [])))
            if not question or len(question) > 2000:
                raise ValueError('Enter a question of at most 2,000 characters.')
        except ValueError as error:
            message = str(error) if str(error) and not str(error).startswith(('Expecting', 'Extra', 'Invalid')) else 'Send a question as JSON.'
            return suite_errors.error_response(400, 'bad_request', message)
        except (TypeError, AttributeError):
            return suite_errors.error_response(400, 'bad_request', 'Send a question as JSON.')
        request_body = {'model': 'docs-help', 'input': [*history, {'role': 'user', 'content': question}], 'store': False,
                        'max_output_tokens': 2048, 'stream': True}
        upstream = http.stream('POST', '/v1/responses', json=request_body, timeout=None,
                               headers={'authorization': 'Bearer ' + person.key, 'x-turnstile-no-wake': '1'})

        async def failed(error):
            """A stream holding only the failure, so the page reads every outcome the same way."""
            yield event('answer', answer_body(person, error=error, history=history))
        try:
            answer = await upstream.__aenter__()
        except http_error_types():
            return StreamingResponse(failed('The model gateway is unavailable. Use Search.'), media_type='text/event-stream', headers=no_store)
        if not answer.is_success:
            await answer.aread()
            await upstream.__aexit__(None, None, None)
            return StreamingResponse(failed(error_message(answer)), media_type='text/event-stream', headers=no_store)

        async def content():
            """Progress text as it arrives, then the finished answer."""
            buffer, text, result = '', '', None
            try:
                async for line in answer.aiter_lines():
                    if line.startswith('data: '):
                        buffer += line[6:]
                        if len(buffer) > 2**20:
                            raise ValueError('Oversized model event.')
                    elif not line and buffer:
                        item, buffer = json.loads(buffer), ''
                        if item.get('type') == 'response.output_text.delta':
                            text = (text + item.get('delta', ''))[:20000]
                            yield event('progress', {'text': text.replace(MARKER, '')[:20000]})
                        elif item.get('type') in ('response.completed', 'response.incomplete', 'response.failed'):
                            result = item['response']
                completed = result is not None and result.get('status') == 'completed'
                text = answer_text(result) if result else ''
                error = '' if completed and text.strip() else (
                    'The model returned an empty answer. Use Search or try again.' if completed else
                    'The help model could not finish the answer. Use Search or try again.')
                rows = [*history, {'role': 'user', 'content': question}, {'role': 'assistant', 'content': text[:6000]}] if not error else history
                yield event('answer', answer_body(person, text, error, rows[-12:]))
            except (http_error_types() + (ValueError, KeyError, TypeError)):
                yield event('answer', answer_body(person, error='The answer stream was interrupted. Use Search or retry.', history=history))
        return ClosingStream(content(), upstream, media_type='text/event-stream', headers={**no_store, 'x-accel-buffering': 'no'})

    async def gaps_api(request, person):
        """`GET /api/v1/docs/gaps`: unanswered documentation questions (`id`, `question`, `count`, `last_asked` in
        seconds), newest first. `POST` `{"dismiss": id}` removes one and answers the list. Needs `manage-settings`."""
        if 'manage-settings' not in person.can:
            return suite_errors.error_response(403, 'forbidden', 'Your account may not review documentation gaps.')
        try:
            if request.method == 'POST':
                body = await request.json()
                answer = await ask('POST', '/turnstile/docs/gaps', person.key, json={'dismiss': str(body.get('dismiss', ''))})
            else:
                answer = await ask('GET', '/turnstile/docs/gaps', person.key)
            if answer.is_success:
                return JSONResponse({'gaps': answer.json()['gaps'], 'error': ''}, headers=no_store)
        except (http_error_types() + (unavailable, ValueError, KeyError, AttributeError)):
            pass
        return JSONResponse({'gaps': [], 'error': 'Documentation gaps are temporarily unavailable.'}, headers=no_store)
    return [Route('/api/v1/docs/ask', for_api(ask_status_api)),
            Route('/api/v1/docs/ask', for_api(ask_api), methods=['POST']),
            Route('/api/v1/docs/gaps', for_api(gaps_api), methods=['GET', 'POST'])]


def http_error_types():
    """Keep httpx transport failures within the existing console fallback presentation."""
    import httpx
    return (httpx.HTTPError,)
