"""A refused form comes back with each repeated field's own value, so a corrected retry saves what was typed (QA-061)."""

from test_model_matrix import Form, matrix  # noqa: F401


def test_a_refused_preset_keeps_each_flag_beside_its_own_value(matrix):
    """A refused preset save returns the form with every flag still beside what was typed for it."""
    browser, _ = matrix
    form = Form(browser.get('/models/qwen?node=compute').text, 'data-model-settings')
    flags = [value for name, value in form.fields if name == 'flag']
    assert len(flags) > 2 and 'temp' in flags
    form.fields[form.value_of('flag', 'temp')][1] = '0.3'
    sent = form.data(do='save-preset', preset=' ')
    refused = browser.post('/models/qwen?node=compute', data=sent)
    assert refused.status_code == 400 and 'Give the preset a name.' in refused.text
    back = Form(refused.text, 'data-model-settings')
    assert [value for name, value in back.fields if name == 'flag'] == flags
    assert back.fields[back.value_of('flag', 'temp')][1] == '0.3'
    assert [value for name, value in back.fields if name == 'value'] == sent['value']
