"""Presentation and metadata exports for the authorized AI event log."""

import csv
import io
import json
from typing import Any
from urllib.parse import urlencode

from weightroom.display import moment, node_label
from loadcoach.event_filters import SEARCH_FIELDS
from loadcoach.log import public_number

FILTERS = ('q', 'q_field', 'kind', 'what', 'user', 'group', 'model', 'trace', 'start', 'end', 'node')
CORE = {'id', 'at', 'kind', 'what', 'user', 'caller', 'machine', 'model', 'trace', 'level', 'text'}


def metadata(event: dict[str, Any]) -> dict[str, Any]:
    """Keep captured request/response bodies on their existing protected record pages."""
    return {key: value for key, value in event.items() if key != 'text'}


def context_trace(event: dict[str, Any]) -> Any:
    """Associate retained batch/task references without altering recorded traces."""
    return event.get('trace') or (event.get('batch') if event.get('kind') == 'batch' else
                                 event.get('task') if event.get('kind') == 'task' else None)


def seconds(recorded: Any) -> float:
    """A recorded time as seconds since 1970, for ordering; 0 when it cannot be read."""
    instant = moment(recorded)
    return instant.timestamp() if instant else 0


def iso(recorded: Any) -> str | None:
    """A recorded time as an ISO instant in UTC, or None."""
    instant = moment(recorded)
    return instant.isoformat() if instant else None


def event_view(event: dict[str, Any], query: dict[str, Any]) -> dict[str, Any]:
    """Add links and labels without rewriting recorded evidence."""
    event = metadata(event)
    what = event.get('what', '')
    failed, denied = what == 'failed', what in ('denied', 'refused')
    complete = what in ('done', 'completed', 'created', 'loaded', 'signed-in')
    outcome = 'Failed' if failed else 'Denied' if denied else 'Completed' if complete else 'Activity'
    summary = next((event[key] for key in ('error', 'why', 'reason', 'message') if event.get(key)), '')
    if not isinstance(summary, str):
        summary = json.dumps(summary, ensure_ascii=False)
    request_id = event.get('of') or event.get('source') or event['id']
    if event.get('kind') == 'request' and not event.get('of') and not event.get('source') and event.get('machine') in (None, 'front'):
        request_id = public_number(None, event['id'])
    if not summary and event.get('kind') == 'batch_request':
        summary = f"Request {event.get('custom_id', '')} · HTTP {event.get('status', '—')}"
    if not summary and event.get('kind') in ('batch', 'task') and what in ('completed', 'cancelled'):
        summary = f"{event.get('completed', 0)} successful · {event.get('failed', 0)} failed · {event.get('total', 0)} total"
    recorded = moment(event.get('at'))
    return dict(event, raw=event, outcome=outcome, context_trace=context_trace(event),
                instant=recorded.isoformat(timespec='seconds').replace('+00:00', 'Z') if recorded else None,
                node=node_label(event.get('machine') or 'front'),
                badge='red' if failed else 'orange' if denied else 'green' if complete else 'secondary',
                title=f"{event.get('kind', '')} / {what}",
                summary=summary or (f"Request #{request_id}" if event.get('kind') == 'request' else f"Event #{event['id']}"),
                href='/log?' + urlencode({**query, 'view': 'traces', 'selected': event['id']}),
                record_url=f'/requests/{request_id}' if event.get('kind') == 'request' else f"/log/{event['id']}",
                record_label='Open request' if event.get('kind') == 'request' else 'Open log record',
                details={key: json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else '—' if value is None else str(value)
                         for key, value in event.items() if key not in CORE},
                request_id=request_id if event.get('kind') == 'request' or event.get('of') else None)


def workspace(events: list[dict[str, Any]], query: dict[str, Any], selected: dict[str, Any] | None = None,
              context: list[dict[str, Any]] | None = None, context_error: bool = False) -> dict[str, Any]:
    """Group exact trace IDs and retained batch references; other events stay separate."""
    views = [event_view(event, query) for event in events]
    selected = event_view(selected, query) if selected else None
    groups: dict[tuple[str, Any], list[dict[str, Any]]] = {}
    for event in views:
        key = ('trace', event['context_trace']) if event['context_trace'] else ('event', event['id'])
        groups.setdefault(key, []).append(event)
    choices = []
    for (kind, key), group in groups.items():
        representative = next((event for event in group if event['outcome'] == 'Failed'),
                              next((event for event in group if event['outcome'] == 'Denied'), group[0]))
        active = bool(selected and (selected['context_trace'] == key if kind == 'trace' else selected['id'] == key))
        choices.append(dict(event=representative, label=str(key) if kind == 'trace' else f'Event #{key}',
                            count=len(group), active=active))
    chain = [event_view(event, query) for event in (context or ([selected['raw']] if selected else []))]
    chain.sort(key=lambda event: (seconds(event.get('at')), event['id']))
    ids = {event['id'] for event in events}
    quick_views = [dict(label=label, href='/log?' + urlencode({**{key: value for key, value in query.items() if key not in ('kind', 'what', 'before')}, **filters}))
                   for label, filters in [('All activity', {}), ('Failures', {'what': 'failed'}), ('Denied', {'what': 'denied'}), ('Model requests', {'kind': 'request'}), ('Model lifecycle', {'kind': 'model'})]]
    return dict(events=views, choices=choices, selected=selected, timeline=chain, quick_views=quick_views,
                context_error=context_error, context_capped=len(chain) >= 1000,
                context_matches=sum(event['id'] in ids for event in chain),
                trace_count=sum(kind == 'trace' for kind, _ in groups),
                untraced_count=sum(kind == 'event' for kind, _ in groups),
                failed=sum(event['outcome'] == 'Failed' for event in views),
                denied=sum(event['outcome'] == 'Denied' for event in views))


def export_csv(events: list[dict[str, Any]]) -> str:
    """Export precisely the fetched, authorized result window and neutralize formulas."""
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    columns = ('id', 'at', 'machine', 'kind', 'what', 'user', 'model', 'trace', 'details')
    writer.writerow(columns)
    for event in events:
        row = {**event, 'details': json.dumps({key: value for key, value in metadata(event).items() if key not in CORE}, ensure_ascii=False)}
        writer.writerow("'" + value if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')) else value
                        for value in (row.get(key, '') for key in columns))
    return output.getvalue()


SIZES = (10, 25, 50, 100, 250, 500, 1000)
QUICK_VIEWS: tuple[tuple[str, dict[str, str]], ...] = (('All activity', {}), ('Failures', {'what': 'failed'}), ('Denied', {'what': 'denied'}),
               ('Model requests', {'kind': 'request'}), ('Model lifecycle', {'kind': 'model'}))


def payload(events: list[dict[str, Any]], query: dict[str, Any], selected: dict[str, Any] | None, context: list[dict[str, Any]] | None,
            context_error: bool, *, layout: str, period: str, wanted: dict[str, str], limit: int, going_back: bool,
            batch: dict[str, Any] | None, instants: dict[str, str]) -> dict[str, Any]:
    """`GET /api/v1/log`: the workspace above, with what the React page needs to page, refresh and export it."""
    view = workspace(events, query, selected, context, context_error)
    selection = {**query, **({'selected': view['selected']['id']} if view['selected'] else {})}
    return dict(
        view=layout, period=period, filters=wanted, limit=limit, sizes=sorted({*SIZES, limit}),
        going_back=going_back, older=events[-1]['id'] if len(events) == limit and events else None,
        instants=instants, batch=batch,
        events=view['events'], traces=view['choices'], selected=view['selected'], timeline=view['timeline'],
        context_error=view['context_error'], context_capped=view['context_capped'], context_matches=view['context_matches'],
        counts=dict(events=len(view['events']), failed=view['failed'], denied=view['denied'],
                    traces=view['trace_count'], untraced=view['untraced_count']),
        quick_views=[dict(label=label, filters=filters) for label, filters in QUICK_VIEWS],
        export=dict(csv='/api/v1/log?' + urlencode({**query, 'export': 'csv'}),
                    json='/api/v1/log?' + urlencode({**selection, 'export': 'json'})))


BATCH_STATES = {'in_progress': 'Running', 'completed': 'Completed', 'cancelled': 'Cancelled', 'cancelling': 'Cancelling', 'paused': 'Paused'}


def batch_summary(batch: dict[str, Any], viewer: str, may_stop: bool) -> dict[str, Any]:
    """A retained batch with no event history: its saved state, and the files only its owner may open."""
    counts = batch.get('request_counts') or {}
    owner = batch.get('user') == viewer
    status = str(batch.get('status') or '')
    return dict(id=batch['id'], name=(batch.get('metadata') or {}).get('name') or batch['id'],
                status=status, state=BATCH_STATES.get(status, status),
                node=batch.get('node') or '', owner=owner,
                counts=dict(completed=counts.get('completed', 0), failed=counts.get('failed', 0), total=counts.get('total', 0)),
                submitted=iso(batch.get('created_at')), finished=iso(batch.get('completed_at') or batch.get('cancelled_at')),
                output_file=batch.get('output_file_id') if owner else None,
                error_file=batch.get('error_file_id') if owner else None,
                may_cancel=batch.get('status') == 'in_progress' and (owner or may_stop))
