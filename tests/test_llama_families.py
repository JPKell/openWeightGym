"""Built-in architecture settings: Qwen4 (qwen4exp) loads without setup, and split files travel whole."""

import pytest

from engines.llama_cpp.adapter import command_line
from engines.llama_cpp.families import PLE_ON_PROCESSOR, summary
from engines.llama_cpp.model import effective, files_of
from loadcoach.files import SPARE
from loadcoach.models import Models
from test_app import model
from test_model_install import node
from test_weightroom import gguf
from turnstile.model_install import plan


def qwen4(tmp_path, filename='Qwen4-35B-A3B-Q4_K_M.gguf', mtp=1, architecture='qwen4exp'):
    """A header-only file that says what a Qwen4 GGUF says about itself."""
    extra = {architecture + '__nextn_predict_layers': mtp} if mtp else {}
    return str(gguf(tmp_path / filename, general__name='Qwen4-35B-A3B', general__size_label='256x1.6B',
                    general__architecture=architecture, **{architecture + '__context_length': 1048576}, **extra))


def test_a_qwen4_file_keeps_its_ngram_table_on_the_processor_without_setup(tmp_path):
    settings = model(qwen4(tmp_path), 'any')
    flags = effective(settings, {'gpu-layers': 'all'})['flags']
    assert flags['override-tensor'] == PLE_ON_PROCESSOR and flags['lazy-mode'] == 'on' and flags['gpu-layers'] == 'all'
    command = command_line('llama-server', 9000, flags, ('CUDA0', 'CUDA1'))
    assert command[command.index('--override-tensor') + 1] == 'per_layer_token_embd=CPU'
    assert command[command.index('--lazy-mode') + 1] == 'on'
    assert settings['flags'].keys() == {'model', 'ctx-size'}  # nothing is written into the stored settings
    other = model(qwen4(tmp_path, 'other.gguf', architecture='qwen3'), 'any')
    assert 'override-tensor' not in effective(other, {})['flags'] and summary(other) is None


def test_the_owners_own_flags_win_and_their_tensor_placements_are_kept(tmp_path):
    file = qwen4(tmp_path)
    experts = model(file, 'any', **{'override-tensor': 'blk\\..*\\.ffn_.*_exps=CPU', 'lazy-mode': 'off'})
    flags = effective(experts, {})['flags']
    assert flags['override-tensor'] == [PLE_ON_PROCESSOR, 'blk\\..*\\.ffn_.*_exps=CPU'] and flags['lazy-mode'] == 'off'
    placed = model(file, 'any', **{'override-tensor': ['per_layer_token_embd=CUDA1']})
    assert effective(placed, {})['flags']['override-tensor'] == ['per_layer_token_embd=CUDA1']  # the owner placed it already
    removed = model(file, 'any', **{'override-tensor': None, 'lazy-mode': None})
    assert {'override-tensor', 'lazy-mode'}.isdisjoint(effective(removed, {})['flags'])  # null still removes
    shown = summary(experts)
    assert shown['architecture'] == 'qwen4exp' and shown['flags'] == {'override-tensor': [PLE_ON_PROCESSOR, 'blk\\..*\\.ffn_.*_exps=CPU']}


def test_a_missing_file_adds_nothing():
    assert effective(model('/nowhere/Qwen4.gguf', 'any'), {})['flags'] == {'model': '/nowhere/Qwen4.gguf', 'ctx-size': 2048}


def test_every_part_of_a_split_model_is_one_of_its_files():
    first = '/m/llm/Qwen3.8-Flash-Next-IQ3_XXS-00001-of-00003.gguf'
    assert files_of(model(first, 'any', mmproj='/m/llm/p.gguf')) == {
        'model': first, 'mmproj': '/m/llm/p.gguf',
        'model part 2': '/m/llm/Qwen3.8-Flash-Next-IQ3_XXS-00002-of-00003.gguf',
        'model part 3': '/m/llm/Qwen3.8-Flash-Next-IQ3_XXS-00003-of-00003.gguf'}
    assert files_of(model('/m/llm/whole.gguf', 'any')) == {'model': '/m/llm/whole.gguf'}


def test_installing_a_split_model_copies_every_part_beside_the_first():
    names = [f'Qwen4-35B-A3B-UD-Q4_K_XL-0000{part}-of-00002.gguf' for part in (1, 2)]
    files = [{'path': '/front/models/llm/' + name, 'size': SPARE, 'place': 'llm'} for name in names]
    prepared = plan(model(files[0]['path'], 'any'), [node('front', files), node('gpu')], 'gpu', 'front')
    assert [step['path'] for step in prepared['steps']] == ['/gpu/models/llm/' + name for name in names]
    assert prepared['settings']['flags']['model'] == '/gpu/models/llm/' + names[0]
    with pytest.raises(ValueError, match='00002-of-00002.gguf is not in model storage'):
        plan(model(files[0]['path'], 'any'), [node('front', files[:1]), node('gpu')], 'gpu', 'front')


def test_qwen4_files_offer_built_in_presets_that_only_change_their_own_flags(tmp_path):
    library = Models(tmp_path / 'models.db')
    library.put('qwen4', model(qwen4(tmp_path), 'any', **{'ctx-size': 65536, 'parallel': 2}))
    library.put('no-mtp', model(qwen4(tmp_path, 'Qwen4-35B-A3B-Q2_K.gguf', mtp=0), 'any'))
    offered = {preset['name']: preset for preset in library.presets('qwen4')}
    assert list(offered) == ['Qwen · Thinking', 'Qwen · Instant', 'Qwen · Faster decoding (MTP)']
    assert all(preset['builtin'] and preset['scope'] == 'builtin:qwen4exp' for preset in offered.values())
    instant = offered['Qwen · Instant']['configuration']['settings']['flags']
    assert instant['reasoning'] == 'off' and instant['presence-penalty'] == 1.5
    assert instant['ctx-size'] == 65536 and instant['parallel'] == 2  # the model's other settings are kept
    assert offered['Qwen · Faster decoding (MTP)']['configuration']['settings']['flags']['spec-type'] == 'draft-mtp'
    assert [preset['name'] for preset in library.presets('no-mtp')] == ['Qwen · Thinking', 'Qwen · Instant']  # no MTP head
    with pytest.raises(ValueError, match='cannot be deleted'):
        library.delete_preset('qwen4', 'Qwen · Thinking')
    mine = {'settings': model(qwen4(tmp_path), 'any', temp=0.6), 'order': 10}
    library.save_preset('qwen4', 'Qwen · Thinking', mine)
    replaced = [preset for preset in library.presets('qwen4') if preset['name'] == 'Qwen · Thinking']
    assert len(replaced) == 1 and not replaced[0].get('builtin')
    assert replaced[0]['configuration']['settings']['flags']['temp'] == 0.6
    assert library.delete_preset('qwen4', 'Qwen · Thinking')
    assert library.presets('qwen4')[0].get('builtin')  # the built-in one is offered again
