"""Read-only Voice status presentation and documented latency references."""

from typing import Any

TARGETS = {'end_to_audio_seconds': (2500, 3000), 'clear_ack_seconds': (None, 350)}
NAMES = {'browser': 'Browser', 'desktop': 'Desktop', 'telephone': 'Phone', 'hermes': 'Hermes'}


def normalized(status: Any) -> dict[str, Any]:
    """Normalize gateway status into the supported empty-safe presentation shape."""
    shown: dict[str, Any] = dict(status) if isinstance(status, dict) else {}
    defaults: dict[str, dict[str, Any]] = {'entries': {}, 'telephone': {'numbers': []}, 'readiness': {'profiles': {}},
                                           'version': {}, 'recordings': {}, 'latency': {}}
    for name, default in defaults.items():
        shown[name] = {**default, **(shown.get(name) or {})}
    return shown


def workspace(status: dict[str, Any], problem: str = '') -> dict[str, Any]:
    """Present each voice entry's readiness and explicit unavailable reason."""
    entries: list[dict[str, Any]] = []
    for key, name in NAMES.items():
        entry = dict(status.get('entries', {}).get(key, {}))
        reason = entry.get('reason') or ('Ready' if entry.get('can_start') else
            'Gateway is not answering.' if problem else 'The gateway has not reported this entry’s readiness.')
        target = '/system/voice/telephone' if key == 'telephone' else '/system/voice'
        if key != 'telephone' and any(word in reason.lower() for word in ('model', 'speech', 'compute')):
            target = '/system/components'
        if any(word in reason.lower() for word in ('account', 'permission')):
            target = '/users'
        entries.append({**entry, 'key': key, 'name': name, 'can_start': bool(entry.get('can_start')), 'reason': reason, 'fix': target})
    timings: list[dict[str, Any]] = []
    for row in status.get('latency', {}).get('summaries', []):
        cells: list[dict[str, Any]] = []
        for value, goal in zip((row.get('p50_ms'), row.get('p95_ms')), TARGETS.get(row.get('metric'), (None, None))):
            cells.append({'value': value, 'target': goal, 'within': value <= goal if goal is not None and value is not None else None})
        timings.append({**row, 'cells': cells})
    return {'entries': entries, 'timings': timings}


def instant(item: object) -> str | None:
    """A recorded instant (epoch seconds or ISO) as ISO 8601 UTC, or None when it is missing or unreadable."""
    from weightroom.display import moment

    date = moment(item) if item not in (None, '') else None
    return date.isoformat(timespec='seconds').replace('+00:00', 'Z') if date else None


def api_view(status: Any, problem: str = '') -> dict[str, Any]:
    """`GET /api/v1/voice/status`: the normalized gateway status and its workspace, with every instant in UTC.

    Nothing else is added: the gateway already leaves out utterance text, audio, PINs, credentials and full numbers.
    """
    status = normalized(status)
    shown = workspace(status, problem)
    for entry in shown['entries']:
        entry['last_success_at'] = instant(entry.get('last_success_at'))
        if isinstance(entry.get('last_rejection'), dict):
            entry['last_rejection'] = {**entry['last_rejection'], 'at': instant(entry['last_rejection'].get('at'))}
    latency = dict(status['latency'])
    latency['recent'] = [{**row, 'at': instant(row.get('at'))} for row in latency.get('recent') or [] if isinstance(row, dict)]
    return {
        'problem': problem,
        'entries': shown['entries'],
        'timings': shown['timings'],
        'calls': [call for call in status.get('calls') or [] if isinstance(call, dict)],
        'numbers': [number for number in status['telephone'].get('numbers') or [] if isinstance(number, dict)],
        'profiles': status['readiness'].get('profiles') or {},
        'latency': {'count': latency.get('count', 0), 'recent': latency['recent'][:20]},
        'version': status['version'],
        'recordings': status['recordings'],
    }
