"""Presentation and bookmarkable filters for the authorized batch inventory."""

import csv
import io
from typing import Any

from weightroom.request_views import instant


def workspace(batches: list[dict[str, Any]], person: Any, params: Any) -> dict[str, Any]:
    """Filter only the batches already authorized by the control node's API."""
    filters = {key: params.get(key, '') for key in ('q', 'status', 'owner', 'sort')}
    filters['sort'] = filters['sort'] if filters['sort'] in ('oldest', 'errors', 'progress') else 'newest'
    owners = sorted({batch['user'] for batch in batches})
    query = filters['q'].strip().casefold()
    def title(batch: dict[str, Any]) -> str:
        """Use a saved batch name when present, otherwise its stable identifier."""
        return str((batch.get('metadata') or {}).get('name') or batch['id'])
    def processed(batch: dict[str, Any]) -> int:
        """Count completed and failed requests as processed batch lines."""
        counts = batch['request_counts']
        return int(counts['completed']) + int(counts['failed'])
    selected = [batch for batch in batches if
                (not query or query in ' '.join((title(batch), batch['id'], batch['endpoint'], batch['user'])).casefold()) and
                (not filters['owner'] or batch['user'] == filters['owner']) and
                (not filters['status'] or batch['status'] == filters['status'] or
                 filters['status'] == 'errors' and batch['request_counts']['failed'] > 0)]
    order: dict[str, Any] = {'newest': lambda b: -b['created_at'], 'oldest': lambda b: b['created_at'],
             'errors': lambda b: (-b['request_counts']['failed'], -b['created_at']),
             'progress': lambda b: (-processed(b) / (b['request_counts']['total'] or 1), -b['created_at'])}
    selected.sort(key=order[filters['sort']])
    overview = dict(active=sum(b['status'] in ('in_progress', 'paused', 'cancelling') for b in batches),
                    processed=sum(processed(b) for b in batches), total=sum(b['request_counts']['total'] for b in batches),
                    errors=sum(b['request_counts']['failed'] > 0 for b in batches),
                    ready=sum(b['user'] == person.name and bool(b.get('output_file_id')) for b in batches))
    return dict(batches=selected, batch_filters=filters, batch_owners=owners, batch_overview=overview,
                batch_count=len(batches),
                batch_can_stop=any(b['status'] == 'in_progress' and (b['user'] == person.name or 'stop' in person.can) for b in batches))


def export_csv(batches: list[dict[str, Any]]) -> str:
    """Export all matching authorized rows, independent of the current page."""
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    writer.writerow(('id', 'name', 'user', 'status', 'endpoint', 'total', 'completed', 'failed', 'created_at'))
    for batch in batches:
        values = [batch['id'], (batch.get('metadata') or {}).get('name', ''), batch['user'], batch['status'],
                  batch['endpoint'], *(batch['request_counts'][key] for key in ('total', 'completed', 'failed')), batch['created_at']]
        writer.writerow("'" + value if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')) else value for value in values)
    return output.getvalue()


TIMES = ('created_at', 'in_progress_at', 'finalizing_at', 'completed_at', 'failed_at', 'expired_at', 'expires_at', 'cancelling_at', 'cancelled_at')


def row(batch: dict[str, Any], person: Any) -> dict[str, Any]:
    """One batch for the React page: its record with every instant in UTC, and what this person may do with it."""
    return {**batch, **{key: instant(batch[key]) for key in TIMES if key in batch},
            'may_cancel': batch['status'] == 'in_progress' and (batch['user'] == person.name or 'stop' in person.can),
            'may_download': batch['user'] == person.name,
            'may_history': 'see-log' in person.can or batch['user'] == person.name}
