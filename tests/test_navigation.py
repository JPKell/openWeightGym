"""Task groups and access rules stay consistent across desktop and mobile menus."""

import pytest

from test_weightroom import desk, sign_in  # noqa: F401
from weightroom.navigation import navigation

MODEL_LINKS = ['Models', 'Images', 'Video', 'Audio', 'Cloud APIs', 'Sampler comparison', 'Roles', 'Dry fit', 'Files', 'Fingerprints', 'Hugging Face', 'Civitai']
MODEL_HEADINGS = {'/models':'Catalogue', '/models/images/samplers':'Image setup', '/roles':'Routing & capacity', '/files':'Files & provenance', '/hub':'Downloads'}


def test_node_measurements_are_under_run_benchmarks():
    nav = navigation('/benchmarks/node-measurements', ['manage-settings'], True)
    assert nav['links'][:3] == [('Runs', '/benchmarks/runs'), ('Node measurements', '/benchmarks/node-measurements'), ('Results', '/benchmarks/results')]
    assert nav['headings']['/benchmarks/runs'] == 'Run benchmarks'
    assert '/benchmarks/node-measurements' not in nav['headings']
    assert nav['headings']['/benchmarks/results'] == 'Results'
    assert nav['active'] == '/benchmarks/node-measurements'


@pytest.mark.parametrize('can', [[], ['manage-hosted'], ['manage-models'], ['manage-models', 'manage-hosted']])
def test_model_navigation_order_headings_and_permissions(can):
    nav = navigation('/models', can, True)
    group = next((group for group in nav['groups'] if group['name'] == 'Models'), None)
    if not can:
        assert group is None
        return
    expected = MODEL_LINKS if 'manage-models' in can else ['Cloud APIs']
    if 'manage-hosted' not in can:
        expected = [label for label in expected if label != 'Cloud APIs']
    assert [label for label, _ in group['links']] == expected
    assert group['headings'] == (MODEL_HEADINGS if 'manage-models' in can else {'/cloud-apis':'Catalogue'})


@pytest.mark.parametrize('path,active', [('/models/qwen', '/models'), ('/models/images', '/models/images'),
    ('/models/audio', '/models/audio'), ('/fingerprints', '/fingerprints'), ('/hub', '/hub'), ('/civitai', '/civitai')])
def test_model_and_download_routes_keep_their_category(path, active):
    nav = navigation(path, ['manage-models', 'manage-hosted'], True)
    assert nav['section'] == 'Models' and nav['active'] == active
    assert nav['headings'] == MODEL_HEADINGS

