"""Build the app API inventory from the installed route declarations and validators."""

import ast
from functools import lru_cache
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]

# Declared routes deliberately left out of the brief, each with the reason. A stale entry fails.
NOT_FOR_APPS = {
    ('POST', '/owg/classifier-tools/classify'): 'delegated ToolLocker tool dispatch, not a client API',
    ('POST', '/owg/extraction-tools/{id}'): 'delegated ToolLocker tool dispatch, not a client API',
    ('GET', '/owg/docs/abilities'): 'administrator-only generated reference',
    ('GET', '/owg/docs/endpoints'): 'administrator-only generated reference',
    ('GET', '/owg/docs/settings'): 'administrator-only generated reference',
    ('GET', '/owg/docs/source'): 'administrator-only source reference',
    ('GET', '/owg/sso/config'): 'single sign-on: the issuer (weightroom) reads its settings',
    ('POST', '/owg/sso/authorize'): 'single sign-on: the issuer (weightroom) passes on a browser\'s authorization request',
    ('POST', '/owg/sso/resume'): 'single sign-on: the issuer (weightroom) carries on after the sign-in page',
    ('POST', '/owg/sso/consent'): 'single sign-on: the issuer (weightroom) passes on the consent page\'s answer',
    ('POST', '/owg/sso/end-session'): 'single sign-on: the issuer (weightroom) passes on a sign-out; apps use /oauth/end-session',
    ('POST', '/owg/sso/adopt'): 'single sign-on: the issuer (weightroom) takes over a console sign-in',
    ('POST', '/owg/sso/console'): 'single sign-on: the console\'s silent sign-in, between weightroom\'s two hosts',
    ('POST', '/owg/sso/console/redeem'): 'single sign-on: the console\'s silent sign-in, between weightroom\'s two hosts',
    ('GET', '/owg/sso/apps'): 'single sign-on: administrators register apps on the Users page',
    ('GET', '/owg/sso/apps/{id}'): 'single sign-on: administrators register apps on the Users page',
    ('POST', '/owg/sso/apps/{id}'): 'single sign-on: administrators register apps on the Users page',
    ('DELETE', '/owg/sso/apps/{id}'): 'single sign-on: administrators register apps on the Users page',
    ('POST', '/owg/sso/apps/{id}/secret'): 'single sign-on: administrators register apps on the Users page',
    ('GET', '/owg/sso/access/accounts/{id}'): 'single sign-on: administrators choose an account\'s apps on the Users page',
    ('POST', '/owg/sso/access/accounts/{id}'): 'single sign-on: administrators choose an account\'s apps on the Users page',
    ('GET', '/owg/sso/access/groups/{id}'): 'single sign-on: administrators choose a group\'s apps on the Groups page',
    ('POST', '/owg/sso/access/groups/{id}'): 'single sign-on: administrators choose a group\'s apps on the Groups page',
    ('GET', '/owg/sso/sessions'): 'single sign-on: people see their shared sign-ins in My account',
    ('DELETE', '/owg/sso/sessions/{id}'): 'single sign-on: people end their shared sign-ins in My account',
}


def normal(path):
    """Compare paths independently of each handler's parameter names and converters."""
    return re.sub(r'\{[^}]+\}', '{id}', path)


@lru_cache(maxsize=128)
def source_tree(relative):
    """Read the installed source once for the lifetime of the process."""
    return ast.parse((ROOT / relative).read_text(encoding='utf-8'))


def function(relative, name):
    """Find a validator or handler by name in the installed source."""
    tree = source_tree(relative)
    return next(node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name)


def literal_set(node, contains=None, kind=ast.Set):
    """The first string set (or `kind`) literal under `node`, optionally one that holds `contains`."""
    for one in ast.walk(node):
        if isinstance(one, kind) and one.elts and all(isinstance(e, ast.Constant) for e in one.elts):
            values = {e.value for e in one.elts}
            if contains is None or contains in values:
                return values
    raise AssertionError('no literal set found')


def constant(relative, name):
    """Read an allowlist declared as a literal module constant."""
    tree = source_tree(relative)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise AssertionError(f'{name} is not a constant in {relative}')


def subscripts(node, name):
    """String keys read as `name["key"]` under `node`: the fields of a parsed form."""
    return {one.slice.value for one in ast.walk(node) if isinstance(one, ast.Subscript) and isinstance(one.value, ast.Name)
            and one.value.id == name and isinstance(one.slice, ast.Constant)}


def realtime_fields():
    """The realtime configuration's sections and fields, from the protocol's own defaults."""
    from turnstile import realtime
    fields = {'Realtime session': set(realtime.SESSION_FIELDS),
              'Realtime function tool': literal_set(function('turnstile/realtime.py', 'checked_tools'), 'filler')}
    fields |= {f'Realtime {name}': set(values) for name, values in realtime.SECTION_FIELDS.items()}
    return fields


def code_fields():
    """Each field list in the brief, read from its validator's allowlist."""
    soundroom = 'soundroom/requests.py'
    responses, images = 'turnstile/responses.py', 'mirrorwall/requests.py'
    inputs = function(responses, 'append_input')
    advanced = function(images, 'checked_advanced')
    classifier, shim = function('loadcoach/classifier.py', 'validate'), function('loadcoach/classifier.py', 'shim_request')
    return {
        'Strata chat': literal_set(function('engines/strata/runtime.py', 'checked_request'), 'min_p'),
        'Agent chat': literal_set(function('plugins/_runtime.py', 'chat'), 'reasoning_effort', ast.Tuple),
        'Responses': literal_set(function(responses, 'chat_request'), 'previous_response_id'),
        'Responses message item': literal_set(inputs, 'role'),
        'Responses image part': literal_set(inputs, 'image_url'),
        'Responses function_call item': literal_set(inputs, 'arguments'),
        'Responses function_call_output item': literal_set(inputs, 'output'),
        'Responses mcp_approval_response item': literal_set(function('turnstile/response_tools.py', 'prepare'), 'approval_request_id'),
        'Responses text format': literal_set(function(responses, 'chat_request'), 'schema'),
        'Responses function tool': literal_set(function(responses, 'function_tools'), 'parameters'),
        'Responses MCP tool': literal_set(function('turnstile/tool_loop.py', 'configuration'), 'server_label'),
        'JSON Schema keywords': literal_set(function('weightroom/extraction.py', 'schema_checked'), 'pattern'),
        'Classifier question': literal_set(classifier, 'criteria'),
        'Classifier noul criteria': literal_set(classifier, 'true'),
        'Classifier chat': literal_set(shim, 'top_logprobs'),
        'Classifier schema': literal_set(shim, 'additionalProperties'),
        'Classifier property': literal_set(shim, 'x-levels'),
        'Image advanced': literal_set(advanced, 'clip_skip'),
        'Image slg': literal_set(advanced, 'layer_start'),
        'Image hires': literal_set(advanced, 'denoising_strength'),
        'Image control': literal_set(function(images, 'checked_control'), 'edges'),
        'Image upscale_with': literal_set(function(images, 'checked_upscale_with'), 'tile'),
        'Workflow call': set(constant('mirrorwall/graph_run.py', 'CALLER_FIELDS')),
        'Script line': set(constant(soundroom, 'LINE_FIELDS')),
        'Video poster': literal_set(function('mirrorwall/video_api.py', 'poster'), 'b64_json'),
        'File upload form': subscripts(function('turnstile/batches.py', 'file_upload'), 'form'),
        'Extraction preset': literal_set(function('turnstile/extractions.py', 'presets'), 'spec'),
        'Extraction review': literal_set(function('turnstile/extractions.py', 'review'), 'reviewed'),
        'Image': literal_set(function('mirrorwall/requests.py', 'checked_request'), 'prompt') | set(constant('turnstile/media_jobs.py', 'BACKGROUND_FIELDS')),
        'Video': literal_set(function('mirrorwall/video.py', 'checked_request'), 'prompt'),
        'Speech': set(constant(soundroom, 'SPEECH_FIELDS')),
        'Transcription': set(constant(soundroom, 'TRANSCRIPTION_FIELDS')),
        'Music and sound': set(constant(soundroom, 'GENERATION_FIELDS')) | set(constant('turnstile/media_jobs.py', 'BACKGROUND_FIELDS')),
        'Script': set(constant(soundroom, 'SCRIPT_FIELDS')) | set(constant('turnstile/media_jobs.py', 'BACKGROUND_FIELDS')),
        'Voice': set(constant('soundroom/front.py', 'VOICE_FIELDS')),
        'Hold': set(constant('turnstile/app.py', 'HOLD_FIELDS')),
        'Transcription job': set(constant('soundroom/longform.py', 'JOB_FIELDS')),
        **realtime_fields(),
        'Voice consent': set(constant('soundroom/front.py', 'CONSENT_FIELDS')),
        'Rerank': literal_set(function('loadcoach/rerank.py', 'checked'), 'query'),
        'Classifier': literal_set(function('loadcoach/classifier.py', 'validate'), 'questions'),
        'Batch': literal_set(function('turnstile/batches.py', 'batch_start'), 'input_file_id'),
        'Extraction': literal_set(function('weightroom/extraction.py', 'specification'), 'asset_id'),
        'Batch endpoints': set(constant('loadcoach/batches.py', 'ENDPOINTS')),
        'Sign-in page sign-in': set(constant('turnstile/sso_routes.py', 'SIGN_IN_FIELDS')),
        'Own password': set(constant('turnstile/sso_routes.py', 'PASSWORD_FIELDS')),
        'Own authenticator': set(constant('turnstile/sso_routes.py', 'SECOND_STEP_FIELDS')),
        'Token request': set(constant('turnstile/sso_routes.py', 'TOKEN_FIELDS')),
    }


def code_routes():
    """Client-facing routes: declared /v1 and /owg routes, plus paths the gateways dispatch by hand."""
    from weightroom import system_docs
    declared = {(row['method'], normal(row['path']))
                for group in system_docs.api_reference(system_docs.source_files('api')) for row in group['rows']
                if row['path'].startswith(('/v1/', '/owg/'))}
    # Dispatched inside Turnstile's pass_on or LoadCoach's /v1/{path:path} proxy, so absent from declarations.
    turnstile = (ROOT / 'turnstile/app.py').read_text(encoding='utf-8')
    loadcoach = (ROOT / 'loadcoach/app.py').read_text(encoding='utf-8')
    assert 'path == "/v1/workflows"' in turnstile and "'/v1/audio/translations'" in turnstile
    assert "request.url.path == '/v1/rerank'" in loadcoach
    dispatched = {('GET', '/v1/workflows'), ('POST', '/v1/audio/translations')}
    assert "path == '/v1/holds'" in turnstile
    dispatched |= {('POST', '/v1/holds'), ('GET', '/v1/holds'), ('GET', '/v1/holds/{id}'), ('POST', '/v1/holds/{id}'), ('DELETE', '/v1/holds/{id}')}
    dispatched |= {('POST', path) for path in constant('loadcoach/batches.py', 'ENDPOINTS')}
    dispatched |= {('POST', path) for path in constant('loadcoach/classifier.py', 'NATIVE_PATHS')}
    return declared, declared | dispatched


def handler(row, files):
    """The function that serves one declared route."""
    owner = next(path for path in files if row['id'].startswith('endpoint-' + re.sub(r'[^a-z0-9]+', '-', path.lower()) + '-'))
    *container, name = row['handler'].split('.')
    candidates = [ROOT / owner] if not container else sorted((ROOT / owner.split('/')[0]).rglob('*.py'))
    for path in candidates:
        for node in ast.walk(source_tree(path.relative_to(ROOT).as_posix())):
            if container and not (isinstance(node, ast.ClassDef) and node.name == container[-1]):
                continue
            for one in ast.walk(node):
                if isinstance(one, (ast.FunctionDef, ast.AsyncFunctionDef)) and one.name == name:
                    return one
    raise AssertionError(f'no handler {row["handler"]} for {row["method"]} {row["path"]}')


def query_reads(node):
    """Query parameter names read as `….query_params.get('name')` or `….query_params['name']`."""
    names = set()
    for one in ast.walk(node):
        call = one.func if isinstance(one, ast.Call) and isinstance(one.func, ast.Attribute) and one.func.attr in ('get', 'getlist') else None
        target, key = (call.value, one.args[0] if one.args else None) if call else (one.value, one.slice) if isinstance(one, ast.Subscript) else (None, None)
        if isinstance(target, ast.Attribute) and target.attr == 'query_params' and isinstance(key, ast.Constant):
            names.add(key.value)
    return names


BODY_CONTRACTS = {
    '/v1/responses': ('Responses',),
    '/v1/rerank': ('Rerank',),
    '/v1/classifier': ('Classifier',),
    '/v1/systemone': ('Classifier',),
    '/v1/images/generations': ('Image', 'Workflow call'),
    '/v1/images/edits': ('Image',),
    '/v1/videos': ('Video',),
    '/v1/videos/generations': ('Video',),
    '/v1/videos/{id}/poster': ('Video poster',),
    '/v1/audio/speech': ('Speech',),
    '/v1/audio/generations': ('Music and sound', 'Script'),
    '/v1/audio/transcriptions': ('Transcription',),
    '/v1/audio/translations': ('Transcription',),
    '/v1/audio/transcriptions/jobs': ('Transcription job',),
    '/v1/batches': ('Batch',),
    '/v1/holds': ('Hold',),
    '/v1/holds/{id}': ('Hold',),
    '/owg/extractions': ('Extraction',),
    '/owg/extractions/{id}/review': ('Extraction review',),
    '/owg/account/password': ('Own password',),
    '/owg/account/second-step': ('Own authenticator',),
}


def contract_schema(label):
    """Return a stable OpenAPI component name for one validator's field set."""
    return re.sub(r'[^A-Za-z0-9]+', '.', label)


@lru_cache(maxsize=1)
def openapi_document():
    """Generate the public OpenAPI index and closed request-field schemas from installed code."""
    from weightroom import system_docs
    files = system_docs.source_files('api')
    declarations = {(row['method'], normal(row['path'])): row
                    for group in system_docs.api_reference(files) for row in group['rows']}
    _, routes = code_routes()
    fields = code_fields()
    schemas = {contract_schema(label): {'type': 'object', 'additionalProperties': False,
                                         'properties': {field: {} for field in sorted(options)}}
               for label, options in sorted(fields.items()) if label != 'Batch endpoints'}
    paths, sockets = {}, {}
    for method, path in sorted(routes - NOT_FOR_APPS.keys()):
        row = declarations.get((method, path))
        parameters = []
        if '{id}' in path:
            parameters.append({'name': 'id', 'in': 'path', 'required': True, 'schema': {'type': 'string'}})
        if row:
            parameters.extend({'name': name, 'in': 'query', 'schema': {}}
                              for name in sorted(query_reads(handler(row, files))))
            parameters.extend({'name': name, 'in': 'header', 'schema': {'type': 'string'}}
                              for name in row['headers'] if ' ' not in name)
        operation = {'responses': {'default': {'description': 'See the app-builder brief for response shapes and errors.'}}}
        if row and row['summary']:
            operation['summary'] = row['summary']
        if parameters:
            operation['parameters'] = parameters
        if method == 'POST' and (labels := BODY_CONTRACTS.get(path)):
            alternatives = [{'$ref': '#/components/schemas/' + contract_schema(label)} for label in labels]
            schema = alternatives[0] if len(alternatives) == 1 else {'anyOf': alternatives}
            content = {'application/json': {'schema': schema}}
            if path in ('/v1/images/edits', '/v1/audio/transcriptions', '/v1/audio/translations'):
                content['multipart/form-data'] = {'schema': schema}
            operation['requestBody'] = {'required': True, 'content': content}
        if method == 'WS':
            sockets[path] = operation
        else:
            paths.setdefault(path, {})[method.lower()] = operation
    return {
        'openapi': '3.1.0',
        'info': {'title': 'openWeightGym app API', 'version': '1', 'description': 'Endpoint and request field inventory.'},
        'paths': paths, 'x-websocket-paths': sockets,
        'x-batch-endpoints': sorted(fields['Batch endpoints']),
        'components': {'schemas': schemas, 'securitySchemes': {'bearer': {'type': 'http', 'scheme': 'bearer'}}},
        'security': [{'bearer': []}],
    }
