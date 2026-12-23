"""Control-node-owned Responses records, current-clearance access and optional retention."""

import copy
import json
import secrets
import time
from typing import Any

from db import database, migrate
from db.migrations import uuid7_at
from loadcoach import suite_events
from loadcoach.content_limits import ContentLimits
from db.schemas import RESPONSES
from loadcoach.groups import LEVELS
from loadcoach.observability import LABEL
from loadcoach.setting_catalog import default_for
from weightroom.extraction import Problem
from weightroom.extraction_store import encoded

COLUMNS = ('id,owner,owner_name,level,created,expires,status,model,previous,request_id,'
           'request,response,preview,stored_size,application,application_declared,project,conversation,operation,completed,trace')


def response_object(record):
    """Add the public OWG context to the stored response without changing the inference payload."""
    details = {key: record[key] for key in ('application', 'project', 'conversation', 'operation',
                                            'request_id', 'created', 'owner_name', 'level')}
    details['completed'] = (None if record['status'] in ('queued', 'in_progress') else
                            record['completed'] or record['created'])
    return {**record['response'], 'owg': details}


def owner_of(user: Any) -> str:
    """Use the stable identity resolved from this request's bearer key."""
    return user.identity or user.name


def normalized_input(value):
    """Give saved input items stable IDs without changing the caller's objects."""
    items = [{'role': 'user', 'content': value}] if isinstance(value, str) else copy.deepcopy(value)
    for item in items:
        item.setdefault('type', 'message')
        item.setdefault('id', 'msg_' + secrets.token_hex(16))
    return items


def input_preview(items):
    """Extract bounded plain text for filtering without parsing response JSON in SQL."""
    for item in items:
        content = item.get('content', '')
        if isinstance(content, str) and content:
            return content[:1000]
        if isinstance(content, list):
            text = ' '.join(part.get('text', '') for part in content if part.get('type') in ('input_text', 'output_text'))
            if text:
                return text[:1000]
    return ''


class Responses:
    """Store lifecycle data beside control node accounts, included in existing backups and transfers."""
    def __init__(self, source, keep_days=lambda: default_for('turnstile', 'response_keep_days'), content_limits=None):
        """Open the shared accounts database and migrate the owning Turnstile stream."""
        source = database(source)
        self.db = source.connect(check_same_thread=False)
        migrate(source, self.db, 'turnstile.responses', RESPONSES)
        suite_events.prepare(source, self.db)
        self.keep_days = keep_days
        self.limits = content_limits or ContentLimits()

    def prune(self):
        """Apply current retention, clearing earlier deadlines when retention is unlimited."""
        condition, values = self.retained()
        with self.db:
            if values:
                gone = self.db.execute('SELECT id, suite_id, level FROM responses WHERE NOT (' + condition + ')', values).fetchall()
                self.db.execute('DELETE FROM responses WHERE NOT (' + condition + ')', values)
                for identifier, suite_id, level in gone:  # retention: no person deleted them
                    self.deleted(identifier, suite_id, None, level)
            else:
                self.db.execute('UPDATE responses SET expires=NULL WHERE expires IS NOT NULL')

    def deleted(self, identifier: str, suite_id: str | None, actor: str | None, level: str | None) -> None:
        """Tell the suite a stored response is gone (response.deleted), in the deleting transaction."""
        suite_events.emit(self.db, 'response.deleted', suite_id, actor, suite_events.stored_sensitivity(level), {'owg_id': identifier})

    def retained(self):
        """Use the same retention policy to read, count and prune records."""
        days = self.keep_days()
        if not days:
            return '1=1', ()
        now = time.time()
        return "((expires IS NULL OR expires>?) AND created>? OR status IN ('queued','in_progress'))", (now, now - days*86400)

    def capacity(self, owner, extra=0, user=None, *, replacing=None):
        """Refuse new stored state before inference when the per-account quota is full."""
        limits = self.limits.for_user(user)
        record_limit, mib_limit = limits["responses_max_records"], limits["responses_max_mib"]
        if not (record_limit or mib_limit):
            return
        condition, values = self.retained()
        count, size = self.db.execute('SELECT COUNT(*),COALESCE(SUM(stored_size),0) FROM responses WHERE owner=? AND ' + condition,
                                      (owner, *values)).fetchone()
        if replacing is not None:
            size -= replacing
        if replacing is None and record_limit and count >= record_limit:
            limit = f'{record_limit:,} records'
        elif mib_limit and size + extra > mib_limit * 2**20:
            limit = f'{mib_limit:,} MiB'
        else:
            return
        raise Problem(f'Stored Responses limit reached ({limit}). Delete older responses or send store:false.', 409, 'storage_limit')

    def save(self, user, request, response, level, request_id=None, *, application_label='', trace=None):
        """Save final objects, preferring the authenticated key's app to a caller-supplied label."""
        asked, result = encoded(request), encoded(response)
        size = len(asked.encode()) + len(result.encode())
        now = time.time()
        days = self.keep_days()
        via = getattr(user, 'via', None)
        declared = not via and bool(LABEL.fullmatch(application_label))
        application = application_label if declared else via
        with self.db:
            self.capacity(owner_of(user), size, user)
            self.db.execute('INSERT INTO responses (' + COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                (response['id'], owner_of(user), user.name, level, now, now + days*86400 if days else None,
                 response['status'], response['model'], request.get('previous_response_id'), str(request_id) if request_id else None,
                 asked, result, input_preview(request['input']), size, application, int(declared),
                 request.get('project'), request.get('conversation'), request.get('operation'),
                 None if response['status'] in ('queued', 'in_progress') else now,
                 trace if trace and LABEL.fullmatch(trace) else None))
            suite_id = uuid7_at(now)
            self.db.execute('UPDATE responses SET suite_id=? WHERE id=?', (suite_id, response['id']))
            suite_events.emit(self.db, 'response.created', suite_id, owner_of(user), suite_events.stored_sensitivity(level),
                              {'owg_id': response['id'], 'model': response['model'], 'status': response['status']})

    def update_background(self, response, *, user=None, level=None, request_id=None):
        """Advance an active record, ignoring completions that lost a race with cancellation."""
        now = time.time()
        active = response['status'] in ('queued', 'in_progress')
        encoded_response = encoded(response)
        with self.db:
            row = self.db.execute("SELECT owner,request,stored_size FROM responses WHERE id=? AND status IN ('queued','in_progress')",
                                  (response['id'],)).fetchone()
            if row is None:
                return
            owner, asked, previous_size = row
            size = len(asked.encode()) + len(encoded_response.encode())
            if user is not None:
                self.capacity(owner, size, user, replacing=previous_size)
            self.db.execute("UPDATE responses SET status=?, response=?, stored_size=?, completed=?, "
                            "level=COALESCE(?,level),request_id=COALESCE(?,request_id) "
                            "WHERE id=? AND status IN ('queued','in_progress')",
                            (response['status'], encoded_response, size, None if active else now, level,
                             str(request_id) if request_id else None, response['id']))

    def interrupt_background(self):
        """Finish work that was still active when the control node stopped."""
        rows = self.db.execute("SELECT response FROM responses WHERE status IN ('queued','in_progress')").fetchall()
        for (result,) in rows:
            response = json.loads(result)
            response.update(status='failed', error={'code': 'interrupted', 'message': 'The control node restarted.'})
            self.update_background(response)

    def one(self, user, identifier, *, delete=False, own=False):
        """Return the same 404 for absent, foreign, expired or above-clearance records."""
        condition, values = self.retained()
        row = self.db.execute('SELECT ' + COLUMNS + ' FROM responses WHERE id=? AND ' + condition,
                              (identifier, *values)).fetchone()
        found = dict(zip(COLUMNS.split(','), row)) if row else None
        ability = 'manage-users' if delete else 'see-log'
        if (not found or LEVELS.index(found['level']) > LEVELS.index(user.group.max_sensitivity)
                or (found['owner'] != owner_of(user) and (own or ability not in user.group.can))):
            raise Problem('Response not found.', 404, 'response_not_found')
        for key in ('request', 'response'):
            found[key] = json.loads(found[key])
        return found

    def remove(self, user, identifier):
        """Delete an authorized record without broadening read access."""
        record = self.one(user, identifier, delete=True)
        if record['status'] in ('queued', 'in_progress'):
            raise Problem('Cancel this response before deleting it.', 409, 'response_running')
        with self.db:
            row = self.db.execute('SELECT suite_id FROM responses WHERE id=?', (identifier,)).fetchone()
            self.db.execute('DELETE FROM responses WHERE id=?', (identifier,))
            self.deleted(identifier, row[0] if row else None, owner_of(user), record['level'])

    def forget(self, owner):
        """Erase responses when an account's stable identity is deleted."""
        with self.db:
            gone = self.db.execute('SELECT id, suite_id, level FROM responses WHERE owner=?', (owner,)).fetchall()
            self.db.execute('DELETE FROM responses WHERE owner=?', (owner,))
            for identifier, suite_id, level in gone:
                self.deleted(identifier, suite_id, None, level)

    def chain(self, user, identifier):
        """Read at most fifty same-owner ancestors under current clearance."""
        records, visited = [], set()
        while identifier:
            if identifier in visited or len(records) >= 50:
                raise Problem('A Responses chain may contain at most 50 prior responses.', 400, 'chain_limit')
            visited.add(identifier)
            record = self.one(user, identifier, own=True)
            if record['status'] in ('queued', 'in_progress'):
                raise Problem('Wait for the previous response to finish.', 409, 'response_running')
            records.append(record)
            identifier = record['previous']
        return list(reversed(records))

    def pending_approvals(self, user, identifier):
        """Resolve outstanding approval IDs only from the authorized previous-response chain."""
        pending, resolved = {}, set()
        for record in self.chain(user, identifier):
            for item in record['request']['input']:
                if item['type'] == 'mcp_approval_response':
                    resolved.add(item['approval_request_id'])
                    pending.pop(item['approval_request_id'], None)
            for item in record['response']['output']:
                if item['type'] == 'mcp_approval_request' and item['id'] not in resolved:
                    pending[item['id']] = item
        return pending

    def history(self, user, identifier):
        """Rebuild text, function and MCP history without carrying old instructions."""
        items, known_calls, level = [], set(), 'normal'
        from turnstile.responses import append_input
        from turnstile.tool_loop import model_result
        for record in self.chain(user, identifier):
            level = max(level, record['level'], key=LEVELS.index)
            for item in record['request']['input']:
                if item['type'] != 'mcp_approval_response':
                    append_input(items, item)
            results = []
            for item in record['response']['output']:
                if item['type'] == 'message':
                    items.extend(results); results = []
                    content = ''.join(part.get('text', part.get('refusal', '')) for part in item['content'])
                    append_input(items, {'type': 'message', 'role': 'assistant', 'content': content})
                elif item['type'] == 'function_call':
                    append_input(items, item)
                elif item['type'] in ('mcp_call', 'mcp_approval_request'):
                    call_id = item['call_id']
                    if call_id not in known_calls:
                        append_input(items, {'type': 'function_call', 'call_id': call_id,
                            'name': item['name'], 'arguments': item['arguments']})
                        known_calls.add(call_id)
                    if item['type'] == 'mcp_call':
                        result = (json.loads(item['output']) if item.get('output') is not None else
                                  item['error']['content'] if (item.get('error') or {}).get('type') == 'mcp_tool_execution_error' else
                                  {'isError': True, 'error': item.get('error')})
                        results.append({'role': 'tool', 'tool_call_id': call_id, 'content': model_result(result)})
            items.extend(results)
        return items, level

    def listing(self, user, filters, *, limit=25, offset=0, order='desc', after=None):
        """Page scoped previews in SQL, sharing the exact predicate with the total count."""
        levels = LEVELS[:LEVELS.index(user.group.max_sensitivity)+1]
        condition, retained = self.retained()
        where = [condition, 'level IN (' + ','.join('?' for _ in levels) + ')']
        values = [*retained, *levels]
        if 'see-log' not in user.group.can or filters.get('scope', 'own') != 'all':
            where.append('owner=?'); values.append(owner_of(user))
        for key in ('model', 'status', 'project', 'conversation', 'operation', 'application'):
            if filters.get(key):
                where.append(key+'=?'); values.append(filters[key])
        if 'see-log' in user.group.can and filters.get('user'):
            where.append('owner_name=?'); values.append(filters['user'])
        if filters.get('owners') is not None:
            owners = filters['owners']
            where.append('owner_name IN (' + ','.join('?' for _ in owners) + ')' if owners else '1=0')
            values.extend(owners)
        for key, op in (('since', '>='), ('until', '<=')):
            if filters.get(key) is not None and filters.get(key) != '':
                where.append('created'+op+'?'); values.append(filters[key])
        if filters.get('q'):
            where.append("LOWER(preview) LIKE ? ESCAPE '!' ")
            text = filters['q'].lower().replace('!', '!!').replace('%', '!%').replace('_', '!_')
            values.append('%'+text+'%')
        clause = ' AND '.join(where)
        total = int(self.db.execute('SELECT COUNT(*) FROM responses WHERE '+clause, values).fetchone()[0])
        direction, comparison = ('ASC', '>') if order == 'asc' else ('DESC', '<')
        if after:
            clause += f' AND (created,id){comparison}(?,?)'
            values.extend((after['created'], after['id']))
        rows = self.db.execute(f'SELECT {COLUMNS} FROM responses WHERE {clause} ORDER BY created {direction},id {direction} LIMIT ? OFFSET ?',
                               (*values, limit, offset)).fetchall()
        records = []
        for row in rows:
            record = dict(zip(COLUMNS.split(','), row))
            record['response'] = json.loads(record['response'])
            records.append(record)
        return records, total

    def next(self, user, identifier):
        """Link only to visible continuations of this response."""
        rows = self.db.execute('SELECT id FROM responses WHERE previous=? ORDER BY created,id LIMIT 100', (identifier,)).fetchall()
        answer = []
        for row in rows:
            try:
                answer.append(self.one(user, row[0]))
            except Problem:
                pass
        return answer
