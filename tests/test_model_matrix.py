"""A model's settings page as a node matrix: one column per node holding a copy, edited and saved together."""
import httpx
import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from front_helpers import door, turnstile_to
from model_form import Form
from loadcoach.users import Users
from test_shared_model_settings import Fleet
from test_weightroom import GROUPS, change_model, model_view, sign_in
from weightroom.app import Settings, build_app, matrix_nodes, node_form


@pytest.fixture
def matrix(tmp_path):
    (tmp_path / 'data').mkdir()
    users = Users(str(tmp_path / 'data' / 'accounts.db'), GROUPS)
    for name, group in (('jordan', 'admin'), ('panel', 'front')):
        users.add(name, group)
    users.change('jordan', password='correct horse')
    two = Fleet(tmp_path)

    class Wires(dict):
        def __missing__(self, port):  # spotter and the rest are not part of this check
            return httpx.ASGITransport(app=Starlette(routes=[Route('/{path:path}', lambda request: JSONResponse(
                {'error': {'message': 'not here'}}, 503), methods=['GET', 'POST'])]))
    wires = Wires({8442: httpx.ASGITransport(app=two.worker('compute')), 9442: httpx.ASGITransport(app=two.worker('rig'))})
    front = turnstile_to(tmp_path, users, wires, machines={'rig': {'compute': 'http://compute:9442', 'spotter': 'http://compute:9444',
                                                                    'machine_key_file': two.keys['rig']}})
    settings = Settings(compute='http://compute', key=users.new_key('panel'), data=str(tmp_path / 'data'), spotter='http://spotter')
    with TestClient(build_app(settings, door(front, 8442), door(front, 8444))) as browser:
        sign_in(browser, 'jordan')
        yield browser, two


def test_node_form_gives_each_node_its_own_fields_and_the_shared_ones():
    form = {'ctx': ['8192'], 'flag': ['temp', 'threads'], 'value': ['0.3', '4'], 'projector': ['/a/p.gguf'], 'order': ['3'],
            'n:rig:ctx': ['4096'], 'n:rig:flag': ['threads', 'temp'], 'n:rig:value': ['8', '0.9'], 'n:a:b:ctx': ['1']}
    assert matrix_nodes(form) == ['rig', 'a:b']
    rig = node_form(form, 'rig')
    assert rig['ctx'] == ['4096'] and rig['projector'] == ['/a/p.gguf'] and rig['order'] == ['3']
    # Its own flags, then the shared generation flags, so a shared value wins; another node's own flags stay out.
    assert list(zip(rig['flag'], rig['value'])) == [('threads', '8'), ('temp', '0.9'), ('temp', '0.3')]


def test_the_page_has_a_column_for_each_copy_with_shared_settings_once(matrix):
    browser, _ = matrix
    assert 'id="root"' in browser.get('/models/qwen?node=compute').text  # the React page
    view = model_view(browser, '/models/qwen?node=compute')
    assert [(column['machine'], column['selected'], column['prefix']) for column in view['columns']] == [('compute', True, ''), ('rig', False, 'n:rig:')]
    form = Form(view)
    sent = dict((name, value) for name, value in form.fields)
    assert sent['ctx'] == '8192' and sent['n:rig:ctx'] == '4096' and sent['n:rig:cpu'] == 'yes' and 'cpu' not in sent
    assert [value for name, value in form.fields if name == 'flag'].count('temp') == 1  # a generation default appears once
    assert 'n:rig:flag' in sent and 'threads' in [value for name, value in form.fields if name == 'n:rig:flag']
    assert view['targets'] == []  # every compute node already has a copy of this model


def save(browser, form, **more):
    """Save the node matrix as the page's Save does."""
    return change_model(browser, '/models/qwen?node=compute', form.data(do='save-settings', **more))


def test_one_node_changed_is_saved_on_that_node(matrix):
    browser, two = matrix
    saved = save(browser, Form(model_view(browser, '/models/qwen?node=compute')).set('ctx', '16384'))
    assert saved.status_code == 200 and saved.json() == {'said': 'Saved.'}, saved.text
    assert two.models['compute']['qwen']['flags']['ctx-size'] == 16384 and two.models['rig']['qwen']['flags']['ctx-size'] == 4096


def test_another_nodes_column_is_saved_on_that_node_alone(matrix):
    browser, two = matrix
    saved = save(browser, Form(model_view(browser, '/models/qwen?node=compute')).set('n:rig:ctx', '2048'))
    assert saved.json()['said'] == 'Saved on rig.', saved.text
    assert two.models['rig']['qwen']['flags']['ctx-size'] == 2048 and two.models['rig']['qwen']['flags']['threads'] == 8
    assert two.models['compute']['qwen']['flags']['ctx-size'] == 8192


def test_a_shared_change_and_a_local_one_are_saved_on_every_copy_together(matrix):
    browser, two = matrix
    form = Form(model_view(browser, '/models/qwen?node=compute'))
    form.fields[form.value_of('flag', 'temp')][1] = '0.2'
    form.set('n:rig:ctx', '1024')
    saved = save(browser, form)
    assert saved.json()['said'] == 'Saved on compute and rig.', saved.text
    assert two.models['compute']['qwen']['flags']['temp'] == two.models['rig']['qwen']['flags']['temp'] == .2
    assert two.models['rig']['qwen']['flags']['ctx-size'] == 1024 and two.models['rig']['qwen']['gpus'] == 0


def test_nothing_changed_saves_nothing(matrix):
    browser, two = matrix
    before = {name: dict(models['qwen']) for name, models in two.models.items()}
    saved = save(browser, Form(model_view(browser, '/models/qwen?node=compute')))
    assert saved.json()['said'] == 'No changes to save.' and {name: models['qwen'] for name, models in two.models.items()} == before


def test_a_shared_file_another_node_lacks_is_refused_before_any_preview(matrix):
    browser, two = matrix
    two.files['rig'] = ('m.gguf',)
    refused = save(browser, Form(model_view(browser, '/models/qwen?node=compute')).set('projector', '/compute/cache/p.gguf'))
    assert refused.status_code == 422 and refused.json()['error']['message'] == 'rig has no copy of /compute/cache/p.gguf. Copy it there in Files first.'


def test_a_move_takes_one_destination(matrix):
    browser, _ = matrix
    refused = change_model(browser, '/models/qwen?node=compute', {'do': 'location-add', 'transfer': 'move', 'machine': ['rig', 'other']})
    assert refused.status_code == 422 and 'A move takes the model to one node.' in refused.json()['error']['message']
    nothing = change_model(browser, '/models/qwen?node=compute', {'do': 'location-add', 'transfer': 'copy'})
    assert nothing.status_code == 422 and nothing.json()['error']['message'] == 'Choose a node to copy the model to.'
