"""Demand-driven residency and score-bounded reuse, using isolated fake inference only."""
import time

import pytest

from loadcoach.config import Config
from loadcoach.models import Models
from loadcoach.roles import check_role, fast_preference_seconds, pick, seconds_to_answer
from loadcoach.runner import Runner, Server, Ticket
from test_app import add_user, alive, ask, fake_cards, fake_llama_server, gateway, in_an_empty_folder, model


def candidate(name, score, loaded=False, bonus=25):
    return dict(name=name, score=score, resident=loaded, warm=loaded, load=20, speed=20,
                loaded_factor=1+bonus/100 if loaded else 1, fast_loaded_factor=2 if loaded else 1)


def test_loaded_reuse_has_a_score_boundary_and_does_not_depend_on_rank():
    best = candidate('best', 100)
    assert pick(None, [best, candidate('resident', 80, True)])[0] == 'resident'
    assert pick(None, [best, candidate('resident', 79.9, True)])[0] == 'best'
    assert pick(None, [best, candidate('second', 95), candidate('third', 90, True)])[0] == 'third'
    assert pick(None, [best, candidate('resident', 90, True, bonus=0)])[0] == 'best'
    assert pick('best', [best, candidate('resident', 90, True)])[0] == 'best'
    assert pick('available', [best, candidate('resident', 1, True)])[0] == 'resident'
    assert pick(None, [best, candidate('hosted', 90)])[0] == 'best'


def test_fast_reuse_is_stronger_without_falsifying_timing_estimates():
    loaded = candidate('loaded', 90, True)
    loaded['speed'] = 5  # 80 s generation, compared with a cold model's 60 s load+generation
    cold = candidate('cold', 100)
    cold['load'] = 40
    assert seconds_to_answer(loaded) == 80 and seconds_to_answer(cold) == 60
    assert fast_preference_seconds(loaded) == 40
    assert pick('fast', [cold, loaded])[0] == 'loaded'
    loaded['fast_loaded_factor'] = 1
    assert pick('fast', [cold, loaded])[0] == 'cold'
    loaded['fast_loaded_factor'] = 2
    loaded['speed'] = 1  # resident preference cannot overcome arbitrarily slow generation
    assert pick('fast', [cold, loaded])[0] == 'cold'
    loaded['warm'] = False  # resident but all slots busy: there is no reload cost
    assert seconds_to_answer(loaded) == 400


@pytest.mark.parametrize('bonus', [-1, 101, True, '25', float('nan'), float('inf')])
def test_invalid_loaded_bonus_is_rejected(bonus):
    with pytest.raises(ValueError, match='Loaded-model bonus'):
        check_role('code', {'models': {'local': 1}, 'loaded_bonus': bonus}, {'local'})


@pytest.mark.parametrize('bonus', [-1, 501, True, '100', float('nan'), float('inf')])
def test_invalid_fast_loaded_bonus_is_rejected(bonus):
    with pytest.raises(ValueError, match='Fast loaded-model bonus'):
        check_role('code', {'models': {'local': 1}, 'fast_loaded_bonus': bonus}, {'local'})


def test_default_replacement_protects_active_held_locked_and_loading_models():
    models = Models(':memory:')
    old_settings = model('old.gguf', ['GPU0'])
    models.put('old', old_settings)
    runner = Runner(Config(gpus=('GPU0',)), None, models=models)
    assert runner.config.model_idle_minutes == 0
    runner.seen = {'cards':{0:{'total':16000, 'used':0}}, 'pids':{}}
    old = Server('old', ('GPU0',), old_settings, ready=True, mib=[13000])
    runner.servers['old'] = old
    assert runner.make_room('GPU0', 14000, []) == [old]
    ticket = Ticket('old', 'user', 'here', 'normal', server=old)
    runner.running.append(ticket)
    assert runner.make_room('GPU0', 14000, []) is None
    runner.release(ticket)
    assert runner.make_room('GPU0', 14000, []) == [old]  # no cooldown after finishing
    runner.holds['old', 'voice'] = time.monotonic()+60
    assert runner.make_room('GPU0', 14000, []) is None
    runner.holds.clear()
    models.set_locked('old', True)
    assert runner.make_room('GPU0', 14000, []) is None
    models.set_locked('old', False)
    old.ready = False
    assert runner.make_room('GPU0', 14000, []) is None
    models.db.close()


def test_last_model_stays_resident_and_is_replaced_on_demand_without_idle_wait(fake_llama_server, fake_cards):
    # Use Config's production default rather than gateway's test-specific override.
    models = {name:model(name+'.gguf', ['GPU0'], mib=13000) for name in ('first', 'next')}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], model_idle_minutes=Config().model_idle_minutes, max_wait=5) as client:
        first = ask(client, 'first').json()
        assert ask(client, 'first').json()['pid'] == first['pid']
        assert alive(first['pid'])  # retained for reuse, no automatic unload
        next_answer = ask(client, 'next')
        assert next_answer.status_code == 200
        assert not alive(first['pid']) and alive(next_answer.json()['pid'])


def test_role_residency_bonus_selects_capable_loaded_model_and_preserves_explicit_choice(fake_llama_server):
    models = {name:model(name+'.gguf', 1) for name in ('best', 'middle', 'loaded', 'weak')}
    with gateway(fake_llama_server, models) as client:
        owner = add_user(client, 'owner', 'admin')
        weights = {'best':100, 'middle':95, 'loaded':90, 'weak':10}
        assert client.post('/loadcoach/roles/code', headers=owner, json={'models':weights}).status_code == 201
        assert client.post('/v1/chat/completions', headers=owner, json={'model':'loaded'}).status_code == 200
        preview = client.get('/loadcoach/pick?model=code', headers=owner).json()
        assert preview['picked'] == 'loaded' and '25%' in preview['because']
        chosen = next(row for row in preview['models'] if row['name']=='loaded')
        assert chosen['resident'] and chosen['loaded_factor'] == 1.25 and chosen['routing_score'] > preview['models'][0]['score']
        routed = client.post('/v1/chat/completions', headers=owner, json={'model':'code'})
        assert routed.headers['x-loadcoach-picked'] == 'loaded'
        assert client.get('/loadcoach/pick?model=code:best', headers=owner).json()['picked'] == 'best'
        explicit = client.post('/v1/chat/completions', headers=owner, json={'model':'best'})
        assert explicit.status_code == 200 and 'x-loadcoach-role' not in explicit.headers
        assert client.post('/loadcoach/roles/code', headers=owner, json={'models':weights, 'loaded_bonus':0}).status_code == 200
        assert client.get('/loadcoach/pick?model=code', headers=owner).json()['picked'] == 'best'


def test_chat_returns_after_audio_models_whose_card_memory_nvidia_smi_does_not_list(fake_llama_server, fake_cards):
    """Problem 1 of 2026-12-01: transcription and cloning, then chat, waited 600 s with the cards nearly empty.

    Two small one-card models (as audio.cpp's are) each take far more of their card than
    nvidia-smi lists against their pids. That memory was counted as another program's, so
    evicting them freed nothing in the plan, and the measured chat model never fitted again.
    """
    hidden = {'mib': 200, 'hidden-mib': 1800}
    models = {'chat': model('chat.gguf', ['GPU0', 'GPU1'], mib=13600),
              'hear': model('hear.gguf', ['GPU0'], **hidden), 'say': model('say.gguf', ['GPU1'], **hidden)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], max_wait=8) as client:
        for _ in range(2):
            assert ask(client, 'chat').status_code == 200  # measured on both cards the first time
            assert ask(client, 'hear').status_code == 200
            assert ask(client, 'say').status_code == 200
        began = time.monotonic()
        again = ask(client, 'chat')
        assert again.status_code == 200, again.text
        assert time.monotonic() - began < 5


def test_card_memory_an_audio_engine_takes_unlisted_on_its_first_request_is_kept_in_its_measure(fake_llama_server, fake_cards):
    """audio.cpp lists about 250 MiB against its pid but takes about 2.6 GB of pools on its first request.

    The measure kept only the listed part, so plans made before it loaded (a set hold beside a
    large chat model) left it no room. The growth is now its own, and its measure keeps it.
    """
    models = {'say': model('say.gguf', ['GPU1'], mib=200)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], max_wait=8) as client:
        (fake_cards[1] / '0.json').write_text('{"1": 500}')  # a desktop's share of the card stays its own
        assert ask(client, 'say', grow_hidden=1800).status_code == 200
        assert client.post('/loadcoach/unload').status_code == 200  # measured once more as it goes
        measured = {one['name']: one['measured'] and one['measured']['mib'] for one in client.get('/loadcoach/models').json()['models']}
        assert measured == {'say': [2000]}
        assert ask(client, 'say').status_code == 200  # loads again without the pool yet: the plan keeps its peak
        loaded = {one['model']: one['mib'] for one in client.get('/loadcoach/status').json()['loaded']}
        assert loaded == {'say': [2000]}


def test_unlisted_growth_on_a_shared_card_is_credited_once_and_never_to_foreign_memory():
    runner = Runner(Config(gpus=('GPU0',)), None, models=Models(':memory:'))
    look = lambda used, **pids: setattr(runner, 'seen', {'cards': {0: {'total': 16000, 'used': used}},  # noqa: E731
                                                       'pids': {int(pid[1:]): {0: mib} for pid, mib in pids.items()}})
    hear = Server('hear', ('GPU0',), {}, ready=True)
    hear.process = type('P', (), {'pid': 1})()
    runner.servers['hear'] = hear
    look(700, p1=200)  # 500 unlisted before `say` starts: hear holds none of it, so it is foreign
    say = Server('say', ('GPU0',), {})
    say.process = type('P', (), {'pid': 2})()
    runner.servers['say'] = say
    runner.baseline(say)
    assert runner.foreign == {'GPU0': 500}
    say.ready = True
    look(3200, p1=200, p2=300)  # say's first request took 2200 unlisted
    runner.attribute(say)
    runner.attribute(hear)
    assert say.unseen == [2200] and hear.unseen is None
    assert runner.uses(say) == [2500] and runner.others('GPU0') == 500
    look(4200, p1=200, p2=300)  # now hear's took 1000
    runner.attribute(hear)
    runner.attribute(say)
    assert (say.unseen, hear.unseen) == ([2200], [1000])
    look(2700, p1=200, p2=300)  # a pool given back: the peak stays the room the model needs
    runner.attribute(say)
    assert say.unseen == [2200]
    runner.models.db.close()


def test_a_quiet_node_refuses_at_once_with_the_reason_and_held_models_give_an_estimated_wait():
    models = Models(':memory:')
    for name in ('big', 'small'):
        models.put(name, model(name + '.gguf', ['GPU0']))
    runner = Runner(Config(gpus=('GPU0',), model_idle_minutes=0), None, models=models)
    runner.seen = {'cards': {0: {'total': 16000, 'used': 4000}}, 'pids': {}}
    runner.seen_at = time.monotonic() + 3600  # no nvidia-smi here: keep this reading
    settings = {**models.get('big'), 'gpus': ['GPU0']}
    ticket = Ticket('big', 'user', 'here', 'normal')
    assert runner.stuck(ticket, settings, set()) is None  # first sight: look again before deciding
    runner.seen_at = time.monotonic() + 3600
    ticket.stuck_since -= 5
    refusal = runner.stuck(ticket, settings, set())
    assert refusal.status == 503 and 'does not fit on this node' in str(refusal) and '4000 MiB used by other programs' in str(refusal)
    small = Server('small', ('GPU0',), models.get('small'), ready=True, mib=[3000])
    runner.servers['small'] = small
    runner.holds['small', 'voice'] = time.monotonic() + 40
    refusal = runner.stuck(ticket, settings, set())
    assert 'small is held' in str(refusal) and 35 <= refusal.retry_after <= 40
    ticket.stuck_since = None
    runner.running.append(Ticket('small', 'user', 'here', 'normal', server=small))
    assert runner.stuck(ticket, settings, set()) is None and ticket.stuck_since is None  # work in progress may free room
    models.db.close()


def test_a_set_hold_keeps_models_resident_together_or_refuses_at_once(fake_llama_server, fake_cards):
    """Realtime voice needs chat, hearing and speaking resident at once: held whole, renewed, released, or refused with why."""
    models = {'chat': model('chat.gguf', ['GPU0'], mib=9000), 'other': model('other.gguf', ['GPU0'], mib=9000),
              'say': model('say.gguf', ['GPU1'], mib=3000)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], max_wait=8) as client:
        for name in models:  # measured as they load
            assert ask(client, name).status_code == 200
        owner = add_user(client, 'owner', 'admin')
        plain = add_user(client, 'plain', 'plain', by=owner)
        assert client.post('/loadcoach/holds', headers=plain, json={'models': ['chat']}).status_code == 403
        assert client.post('/loadcoach/holds', headers=owner, json={'models': ['chat', 'chat']}).status_code == 400
        assert client.post('/loadcoach/holds', headers=owner, json={'models': ['nope']}).status_code == 404
        held = client.post('/loadcoach/holds', headers=owner, json={'models': ['say', 'chat'], 'seconds': 60})
        assert held.status_code == 201, held.text
        hold = held.json()
        assert hold['id'].startswith('hold_') and hold['models'] == ['chat', 'say'] and 55 < hold['seconds_left'] <= 60
        status = client.get('/loadcoach/status', headers=owner).json()
        assert {one['model'] for one in status['holds']} == {'chat', 'say'}
        began = time.monotonic()
        refused = client.post('/loadcoach/holds', headers=owner, json={'models': ['other', 'chat']})
        assert refused.status_code == 503 and 'Not admitted' in refused.json()['error']['message']
        assert int(refused.headers['retry-after']) > 0 and time.monotonic() - began < 3
        # A model the set needs room from is held: asking for it alone is refused quickly too, with the wait.
        alone = client.post('/v1/chat/completions', headers=owner, json={'model': 'other'})
        assert alone.status_code == 503 and 'held' in alone.json()['error']['message']
        assert [one['id'] for one in client.get('/loadcoach/holds', headers=owner).json()['data']] == [hold['id']]
        renewed = client.post(f"/loadcoach/holds/{hold['id']}", headers=owner, json={'seconds': 100})
        assert renewed.status_code == 200 and renewed.json()['seconds_left'] > 95
        assert client.post(f"/loadcoach/holds/{hold['id']}", headers=owner, json={'seconds': 10**6}).status_code == 400
        assert client.delete(f"/loadcoach/holds/{hold['id']}", headers=owner).json()['released'] is True
        assert client.get(f"/loadcoach/holds/{hold['id']}", headers=owner).status_code == 404
        assert client.get('/loadcoach/status', headers=owner).json()['holds'] == []
        assert client.post('/v1/chat/completions', headers=owner, json={'model': 'other'}).status_code == 200


def test_the_public_door_offers_set_holds(fake_llama_server, fake_cards):
    models = {'chat': model('chat.gguf', ['GPU0'], mib=9000), 'say': model('say.gguf', ['GPU1'], mib=3000)}
    with gateway(fake_llama_server, models, nvidia_smi=fake_cards[0], max_wait=8) as client:
        owner = add_user(client, 'owner', 'admin')
        assert client.post('/v1/holds', json={'models': ['chat']}).status_code == 401
        assert client.post('/v1/holds', headers=owner, json={'models': ['chat'], 'extra': 1}).status_code == 400
        assert client.post('/v1/holds', headers=owner, json={'models': ['nope']}).status_code == 404
        held = client.post('/v1/holds', headers=owner, json={'models': ['chat', 'say'], 'seconds': 30})
        assert held.status_code == 201, held.text
        hold = held.json()
        assert [one['id'] for one in client.get('/v1/holds', headers=owner).json()['data']] == [hold['id']]
        assert client.get(f"/v1/holds/{hold['id']}", headers=owner).json()['models'] == hold['models']
        assert client.post(f"/v1/holds/{hold['id']}", headers=owner, json={'seconds': 60}).json()['seconds'] == 60
        assert client.delete(f"/v1/holds/{hold['id']}", headers=owner).json()['released'] is True
        assert client.get(f"/v1/holds/{hold['id']}", headers=owner).status_code == 404
        assert client.get('/v1/holds/whatever', headers=owner).status_code == 404
