"""Shared settings destinations and catalogue-based presentation, independent of services."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from loadcoach.setting_catalog import get
from loadcoach.settings import written

PAGES = {
    'general': ('General settings', '/settings'),
    'requests': ('Requests and queue', '/settings/requests'),
    'retention': ('Retention and privacy', '/settings/retention'),
    'alerts': ('Alerts and notifications', '/settings/alerts'),
    'security': ('Security and sign-in', '/settings/security'),
    'limits': ('Uploads and limits', '/settings/limits'),
    'video': ('Video settings', '/settings/video'),
    'downloads': ('Downloads and credentials', '/settings/downloads'),
    'machine': ('Machine configuration', '/settings/machine'),
    'history': ('Settings history', '/settings/history'),
}
SURFACES = {'voice_admin.html':'/system/voice',
            'soundroom_system.html':'/system/audio',
            'tools.html':'/tools', 'allowances.html':'/allowances'}
RETURNS = {url for _, url in PAGES.values()} | {'/tools', '/allowances'}


def filtered(programs: list[dict[str, Any]], page: str) -> list[dict[str, Any]]:
    """Keep program ownership and POST names while selecting one logical settings page."""
    result = []
    for program in programs:
        rows = [row for row in program['settings']
                if row.get('when') != 'file' and
                (entry.page if (entry := get(program['program'], row['name'])) else 'general') == page]
        if rows:
            result.append({**program, 'settings': rows})
    return result


def surface(path: str) -> bool:
    """Identify pages using the shared settings workspace and navigation."""
    return path.startswith('/settings') or path in ('/compute-nodes', '/system/voice', '/system/audio', '/tools', '/allowances')


def node_rows(node: str, programs: list[dict[str, Any]], page: str) -> list[dict[str, Any]]:
    """Node settings are evidence and links here; editing stays with the selected node."""
    return [{'node': node, 'program': program['program'], 'setting': row,
             'label': entry.label if (entry := get(program['program'], row['name'])) else row['name'],
             'value_text': written(row['changed']['value'] if row.get('changed') else row['value'])}
            for program in filtered(programs, page) for row in program['settings']]


# ---- General settings for the React console (phase 11): what setting_row.html and settings_sections.html worked out.

NODE_STATES = {'ready': 'available', 'unknown': 'status not reported', 'offline': 'not reachable',
               'unavailable': 'not reachable', 'sleeping': 'asleep'}
CONTROL_RESTARTS = ('weightroom', 'turnstile', 'toollocker', 'voice-gateway')  # restarted by OWG on the control node
GENERAL_LINKS = [{'label': PAGES[key][0], 'href': PAGES[key][1]} for key in ('requests', 'retention', 'alerts')]
REFERENCE_LINKS = [{'label': PAGES[key][0], 'href': PAGES[key][1]} for key in ('machine', 'history')]


class BadSetting(ValueError):
    """A typed value a setting cannot take: `field` names the setting, and the message reads `name: why`."""

    def __init__(self, field: str, why: str) -> None:
        """Name the setting and say why it cannot take the value."""
        super().__init__(f'{field}: {why}')
        self.field, self.why = field, why


def node_state(state: str) -> str:
    """A node's state in words, as the Jinja `node_state` macro says it."""
    return NODE_STATES.get(state, state.replace('_', ' '))


def instant(recorded: Any) -> str | None:
    """A recorded time as an ISO instant, or None, for the console to show in the account's time zone."""
    from weightroom.display import moment
    found = moment(recorded) if recorded else None
    return found.isoformat() if found else None


def row_view(setting: dict[str, Any], program: str, third_party_services: tuple[tuple[str, str], ...] = ()) -> dict[str, Any]:
    """One editable setting as the console draws it: the control, its typed value, limits, help and history."""
    from weightroom.setting_labels import describe
    meta = describe(setting, program)
    holds = setting['changed']['value'] if setting.get('changed') else setting['value']
    typed = '' if setting.get('inherit') and holds == '' else (holds if meta['editor'] == 'text' else written(holds))
    choices = setting.get('choices') or meta.get('choices') or []
    if meta['control'] == 'services':
        control = 'services'
    elif choices or setting.get('select'):
        control = 'select'
    elif meta['control'] == 'switch' or isinstance(holds, bool):
        control = 'switch'
    elif isinstance(holds, dict | list | tuple):
        control = 'structured'
    elif setting.get('multiline'):
        control = 'multiline'
    else:
        control = 'number' if meta['control'] == 'number' else 'text'
    view = {'name': setting['name'], 'program': program, 'id': setting.get('id') or f"setting-{program}-{setting['name']}",
            'label': meta['label'], 'show_key': setting.get('show_key', True), 'when': setting['when'], 'control': control,
            'value': str(typed), 'help': meta['help'] or '', 'unit': meta['unit'] or '', 'placeholder': setting.get('placeholder', ''),
            'disabled': setting['when'] == 'file' or bool(setting.get('disabled')),
            'changed': {'by': setting['changed'].get('by') or '', 'at': instant(setting['changed'].get('at'))} if setting.get('changed') else None,
            'refused': setting.get('refused') or '', 'pending_since': instant(setting.get('pending_since'))}
    if control == 'select':
        offered = [{'value': str(value), 'label': str(label)} for value, label in choices]
        if view['value'] not in {choice['value'] for choice in offered}:
            empty = holds in ('', None)  # nothing chosen: the service's own default, not a missing choice
            offered.insert(0, {'value': view['value'], 'label': 'Not set · the default' if empty else f"{view['value']} · current, unavailable"})
        view['choices'] = offered
    if control == 'services':
        view['services'] = [{'name': name, 'label': label, 'checked': name in (holds or [])} for name, label in third_party_services]
    if control == 'number':
        ceiling = None if setting.get('ceiling_exempt') else (meta['max'] if meta['max'] is not None else meta['ceiling'])
        view.update(min=meta['min'] if meta['min'] is not None else 0, max=ceiling,
                    step='1' if meta['kind'] == 'int' or not meta['kind'] and isinstance(holds, int) else 'any')
    return view


def sections_view(programs: list[dict[str, Any]], third_party_services: tuple[tuple[str, str], ...] = (), *,
                  compute_node: bool = False) -> list[dict[str, Any]]:
    """General's purpose sections, each saving its programs one after another, as settings_sections.html grouped them.
    `compute_node` groups one node's own settings as Compute nodes shows them."""
    from weightroom.setting_labels import sections
    shown = []
    for number, group in enumerate(sections(programs, compute_node=compute_node)):
        rows = [setting for program in group['programs'] for setting in program['settings']]
        shown.append({'key': group['title'].lower().replace(' ', '-'), 'title': group['title'],
                      'open': group.get('open', number == 0) is not False,
                      'needs_restart': any(row['when'] == 'restart' for row in rows),
                      'programs': [{'program': program['program'],
                                    'restart_control': program['program'] in CONTROL_RESTARTS,
                                    'pending_since': min((when for row in program['settings'] if (when := instant(row.get('pending_since')))), default=None),
                                    'settings': [row_view(row, program['program'], third_party_services) for row in program['settings']]}
                                   for program in group['programs']]})
    return shown


# ---- The other settings groups (phase 11): Requests and queue … Video settings share the General page.

GROUPS = ('general', 'requests', 'retention', 'alerts', 'security', 'limits', 'video', 'downloads')
SECURITY_NAMES = ('secure', 'origins', 'trusted_proxies')
TIERS = {'now': 'Live', 'restart': 'Needs restart', 'file': 'File only'}


def machine_values_view(programs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Read-only file evidence as the Jinja machine inspection drew it: each setting's file value and source, its
    site override, its default and whether it differs, and its retired/derived/deprecated/pending marks."""
    from weightroom.setting_labels import describe
    return [{'program': program['program'], 'seen': instant(program.get('seen')),
             'settings': [{'name': row['name'], 'label': describe(row, program['program'])['label'],
                           'tier': TIERS.get(row.get('when', ''), 'File only'),
                           'file': written(row.get('file', row.get('value'))), 'source': row.get('source') or '',
                           'override': written(row['changed']['value']) if row.get('changed') else None,
                           'default': written(row['default']) if 'default' in row else None, 'differs': bool(row.get('differs')),
                           'retired': bool(row.get('retired')), 'derived': bool(row.get('derived')), 'deprecated': bool(row.get('deprecated')),
                           'pending_since': instant(row.get('pending_since')), 'changed': bool(row.get('differs') or row.get('changed'))}
                          for row in sorted(program['settings'], key=lambda one: one['name'])]}
            for program in sorted(programs, key=lambda one: one['program'])]


def credentials_view(entries: list[Any], status: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Write-only credentials as `credential_forms` drew them: never the value, only whether one is saved and when."""
    return [{'name': entry.name, 'label': entry.label, 'tier': TIERS.get(entry.tier, 'File only'),
             'saved': bool(status.get(entry.name, {}).get('saved')), 'changed': instant(status.get(entry.name, {}).get('changed')),
             'unavailable': bool(status.get(entry.name, {}).get('unavailable'))} for entry in entries]


def deliveries_view(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Episode deliveries for Test and delivery status, each with where its episode is read."""
    return [{**row, 'at': instant(row.get('at')), 'personal': bool(row.get('personal')),
             'href': '/account/privacy' if row.get('phase') == 'notice' else '/alerts?scope=all&selected=' + quote(str(row.get('episode', '')), safe=''),
             'result': row.get('error') or ('Delivered' if row.get('state') == 'sent' else 'Waiting' if row.get('state') in ('pending', 'sending') else '—')}
            for row in rows]
