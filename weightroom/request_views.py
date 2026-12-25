"""Presentation for the Requests ledger; measurements retain their recorded scope and basis."""

import json
import math
from typing import Any

from loadcoach.diagnostics import number


def listing(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Summarize only this visible page, without presenting a sample as a fleet aggregate."""
    sample = [row for row in rows if not row.get('benchmark')]
    ended = [row for row in sample if row.get('outcome')]
    values = sorted(value for row in ended if (value := number(row.get('compute_total'))) is not None)
    errors = sum(bool(row.get('server_error')) for row in ended)
    return dict(shown=len(rows), sample=len(sample), endings=len(ended), errors=errors,
                unfinished=sum(not row.get('outcome') for row in sample), measured=len(values),
                error_percent=round(errors * 100 / len(ended), 1) if ended else None,
                p95=values[math.ceil(len(values) * .95) - 1] if values else None)


def metadata(facts: dict[str, Any]) -> dict[str, Any]:
    """Export the same authorized diagnostic metadata, excluding retained text and tool arguments."""
    asked, ended = facts.get('asked') or {}, facts.get('ended') or {}
    return dict(id=facts['id'], state=facts.get('state'), live_available=facts.get('live_available', False),
                asked={key: asked[key] for key in ('at', 'user', 'caller', 'model', 'level', 'path', 'machine',
                       'trace', 'request_id', 'role', 'picked', 'because', 'hosted', 'instead_of') if key in asked},
                ended={key: ended[key] for key in ('at', 'what', 'status', 'waited', 'ran', 'fingerprint', 'build',
                       'prompt_tokens', 'answer_tokens', 'tokens_per_second', 'cost', 'why') if key in ended},
                diagnostics=facts.get('diagnostics') or {})


def detail(facts: dict[str, Any]) -> dict[str, Any]:
    """Highlight the outcome and measured timing without inventing missing or overlapping stages."""
    asked, ended = facts.get('asked') or {}, facts.get('ended') or {}
    diagnostic = facts.get('diagnostics') or {}
    metrics = {metric['label']: metric for metric in diagnostic.get('metrics', [])}
    total = metrics.get('Total request', {})
    phases = diagnostic.get('phases', [])
    queue = [phase for phase in phases if phase.get('stage') == 'queue']
    queue_seconds = sum(phase['seconds'] for phase in queue) if queue else None
    error = ((number(ended.get('status')) or 0) >= 500 or ended.get('what') == 'failed'
             or ended.get('reliability_outcome') in ('error', 'timeout', 'restart'))
    active = bool(facts.get('state')) and facts.get('live_available', True)
    if not ended:
        title = 'Request is ' + facts['state'] + '.' if active else 'No ending is recorded.'
        note = 'Measurements are partial while this request is under way.' if active else 'Live progress is unknown. Retained metadata remains available.'
    elif error:
        title = 'The request ended with an error.'
        note = ended.get('why') or f"Recorded outcome: {ended.get('what')}; HTTP status {ended.get('status', 'unavailable')}."
    elif ended.get('what') == 'done':
        title = 'The request completed successfully.'
        note = f"Answered by {asked.get('model') or 'the selected model'}. Inspect the recorded stages and trace for timing evidence."
    else:
        title = f"The request ended: {ended.get('what', 'unknown')}."
        note = ended.get('why') or 'The recorded outcome is separate from a server failure.'
    return dict(title=title, note=note, error=error, active=active,
                total=total.get('seconds'), total_basis=total.get('basis', 'Unavailable'),
                queue=queue_seconds, first_output=metrics.get('First generated output', {}).get('seconds'),
                rate=number(ended.get('tokens_per_second')), metadata=metadata(facts))


# ---- the React pages' JSON (`/api/v1/requests`, `/api/v1/requests/N`, `/api/v1/log/N`) ----------------

# What every log entry holds; the rest of an entry is shown as it is kept (`entry_rest`).
EVERY_ENTRY = {'machine', 'id', 'at', 'kind', 'what', 'user', 'caller', 'model', 'trace', 'level', 'of', 'text'}
# How much of each part of an answer still under way is shown: its end, where the newest is.
LIVE_TAIL = 3000


def instant(item: Any) -> str | None:
    """A recorded epoch or ISO date as an ISO instant in UTC; None when there is none."""
    from weightroom.display import moment

    date = moment(item) if item not in (None, '') else None
    return date.isoformat(timespec='seconds') if date else None


def shown(value: Any, indent: int | None = None) -> str:
    """A value as it is read on a page: text as it is, anything else as JSON, such as true or [1, 1]."""
    return value if isinstance(value, str) else json.dumps(value, indent=indent, ensure_ascii=False)


def spoken(content: Any) -> str:
    """What a message says, as text; a part that is not text is named, such as a picture."""
    if isinstance(content, list):
        return '\n'.join(part.get('text') or f"[{part.get('type', 'a part')}, not shown]" if isinstance(part, dict) else str(part)
                         for part in content)
    return content if isinstance(content, str) else '' if content is None else json.dumps(content)


def ledger_row(row: dict[str, Any]) -> dict[str, Any]:
    """One retained request for the ledger, with its asked-at time as a UTC instant."""
    return {**{key: value for key, value in row.items() if key != 'timestamp'},
            'at': instant(row.get('timestamp', row.get('at'))), 'can_open': row.get('can_open', True)}


def sent_view(asked: dict[str, Any]) -> dict[str, Any]:
    """What a kept request sent: the settings the caller chose, the tools offered and each message as text."""
    if asked.get('too_big'):
        return {'too_big': asked['too_big'], 'settings': [], 'tools': [], 'messages': []}
    return {'too_big': None,
            'settings': [[name, shown(value)] for name, value in asked.items() if name not in ('messages', 'tools')],
            'tools': [(tool.get('function') or tool).get('name', '') for tool in asked.get('tools') or [] if isinstance(tool, dict)],
            'messages': [{'role': message.get('role', ''), 'name': message.get('name') or '', 'content': spoken(message.get('content')),
                          'tool_calls': [{'name': (call.get('function') or call).get('name', ''),
                                          'arguments': shown((call.get('function') or call).get('arguments', ''))}
                                         for call in message.get('tool_calls') or []]}
                         for message in asked.get('messages') or [] if isinstance(message, dict)]}


def said_view(said: dict[str, Any]) -> dict[str, Any]:
    """What a finished request was answered, whole: thinking, answer, tool calls and anything else as it came."""
    return {'reasoning': said.get('reasoning') or '', 'content': said.get('content') or '', 'raw': said.get('raw') or '',
            'calls': [{'tool': call.get('tool', ''), 'arguments': shown(call.get('arguments', ''), 2)} for call in said.get('calls') or []]}


def live_view(so_far: dict[str, Any]) -> dict[str, Any]:
    """What a request under way has been answered so far: the end of each part, and how long each is."""
    return {key: {'tail': (so_far.get(key) or '')[-LIVE_TAIL:], 'length': len(so_far.get(key) or '')}
            for key in ('reasoning', 'content', 'raw')}


def request_payload(facts: dict[str, Any], so_far: dict[str, Any], unreadable: str, feedback: dict[str, Any]) -> dict[str, Any]:
    """`GET /api/v1/requests/N`: one request's record with every instant in UTC, its text as text and its outcome."""
    asked, ended = dict(facts.get('asked') or {}), dict(facts.get('ended') or {}) if facts.get('ended') else None
    asked['at'] = instant(asked.get('at'))
    if ended is not None:
        ended['at'] = instant(ended.get('at'))
    text = facts.get('text')
    related = facts.get('related') or {}
    return {
        'id': facts['id'], 'state': facts.get('state'), 'live_available': facts.get('live_available', False),
        'may_stop': bool(facts.get('may_stop')), 'asked': asked, 'ended': ended,
        'text_kept': bool(facts.get('text_kept')),
        'sent': sent_view(text['asked']) if text and isinstance(text.get('asked'), dict) else None,
        'said': said_view(text['said']) if text and isinstance(text.get('said'), dict) else None,
        'has_text': bool(text),
        'so_far': live_view(so_far) if facts.get('state') else None, 'unreadable': unreadable,
        'looked_at': [{'user': look.get('user', ''), 'at': instant(look.get('at'))} for look in facts.get('looked_at') or []],
        'tools': [{'at': instant(tool.get('at')), 'what': tool.get('what', ''), 'tool': tool.get('tool') or ''} for tool in facts.get('tools') or []],
        'diagnostics': facts.get('diagnostics') or {},
        'related': {'truncated': bool(related.get('truncated')),
                    'events': [{**event, 'at': instant(event.get('at')),
                                'href': f"/requests/{event.get('of') or event.get('source') or event['id']}" if event.get('kind') == 'request' else f"/log/{event['id']}"}
                               for event in related.get('events') or []]},
        'distribution': facts.get('distribution'),
        'observation': facts.get('observation'),
        'feedback': feedback,
        'view': detail(facts),
    }


def entry_rest(entry: dict[str, Any]) -> list[list[str]]:
    """Whatever else a log entry holds, as it is kept: one name and value each, in the entry's order."""
    return [[name, shown(value)] for name, value in entry.items() if name not in EVERY_ENTRY and value not in (None, '')]
