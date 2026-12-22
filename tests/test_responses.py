"""Responses protocol parity, real recorded streams and upstream lifetime checks."""

import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from starlette.applications import Starlette

from loadcoach.groups import Group
from turnstile.responses import chat_request, response_body, routes


def frame(delta=None, finish=None, **fields):
    return 'data: ' + json.dumps({'choices': [{'index': 0, 'delta': delta or {}, 'finish_reason': finish}], **fields}) + '\n\n'


def events(text):
    return [json.loads(block.split('data: ', 1)[1]) for block in text.strip().split('\n\n')]


class Source(httpx.AsyncByteStream):
    def __init__(self, parts, fail=False):
        self.parts, self.fail, self.closed = parts, fail, False

    async def __aiter__(self):
        for part in self.parts:
            yield part.encode()
        if self.fail:
            raise httpx.ReadError('connection lost')

    async def aclose(self):
        self.closed = True


@asynccontextmanager
async def response_app(source, *, status=200, store=None):
    calls = []

    async def upstream(request):
        calls.append((json.loads(request.content), dict(request.headers)))
        return httpx.Response(status, stream=source, headers={'x-loadcoach-request-id': '42', 'x-suite-node': 'test'})

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream), base_url='http://gateway') as door:
        app = Starlette(routes=routes(lambda key: SimpleNamespace(name='alice', identity='alice', group=Group(max_sensitivity='restricted')) if key == 'key' else None,
                                     SimpleNamespace(door=door, responses=store)))
        yield app, calls


def request_stream(source, status=200):
    async def run():
        async with response_app(source, status=status) as (app, calls):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url='http://test') as client:
                answer = await client.post('/v1/responses', json={'model': 'test', 'input': 'Hi', 'store': False, 'stream': True},
                                           headers={'authorization': 'Bearer key', 'x-loadcoach-trace': 'trace'})
                return answer, calls
    return asyncio.run(run())


def test_text_stream_sequence_identity_final_usage_and_headers():
    source = Source([frame({'role': 'assistant'}), frame({'content': 'Hel'}), frame({'content': 'lo'}),
                     frame(finish='stop'), 'data: ' + json.dumps({'choices': [], 'usage': {
                         'prompt_tokens': 2, 'completion_tokens': 3, 'total_tokens': 5}}) + '\n\n', 'data: [DONE]\n\n'])
    answer, calls = request_stream(source)
    data = events(answer.text)
    assert [e['type'] for e in data] == ['response.created', 'response.in_progress', 'response.output_item.added',
        'response.content_part.added', 'response.output_text.delta', 'response.output_text.delta',
        'response.output_text.done', 'response.content_part.done', 'response.output_item.done', 'response.completed']
    assert [e['sequence_number'] for e in data] == list(range(len(data)))
    assert data[0]['response']['output'] == []
    assert data[2]['item']['content'] == []
    result = data[-1]['response']
    assert result['id'] == data[0]['response']['id']
    assert result['output'][0]['id'] == data[2]['item']['id']
    assert result['output'][0]['content'][0]['text'] == 'Hello'
    assert result['usage']['total_tokens'] == 5
    assert calls[0][0]['stream_options'] == {'include_usage': True}
    assert calls[0][1]['x-loadcoach-trace'] == 'trace'
    assert answer.headers['x-loadcoach-request-id'] == '42'
    assert answer.headers['x-suite-node'] == 'test'
    assert source.closed


@pytest.mark.parametrize('delta,event', [({'reasoning_content': 'Think'}, 'response.reasoning_summary_text.delta'),
                                        ({'refusal': 'No'}, 'response.refusal.delta')])
def test_reasoning_and_refusal_stream_and_nonstream_parity(delta, event):
    usage = {'completion_tokens': 8, 'completion_tokens_details': {'reasoning_tokens': 6}}
    answer, _ = request_stream(Source([frame(delta), frame({'content': 'Answer'}) if 'reasoning_content' in delta else '',
                                      frame(finish='stop', usage=usage), 'data: [DONE]\n\n']))
    data = events(answer.text)
    assert event in [e['type'] for e in data]
    result = data[-1]['response']
    message = {**delta, **({'content': 'Answer'} if 'reasoning_content' in delta else {})}
    ordinary = response_body({'choices': [{'message': message, 'finish_reason': 'stop'}], 'usage': usage}, {'model': 'test'})
    for item in result['output'] + ordinary['output']:
        item.pop('id')
    assert result['output'] == ordinary['output']
    assert result['usage']['output_tokens_details']['reasoning_tokens'] == 6


def test_length_and_error_boundaries():
    answer, _ = request_stream(Source([frame({'content': 'partial'}), frame(finish='length')]))
    result = events(answer.text)[-1]
    assert result['type'] == 'response.incomplete'
    assert result['response']['incomplete_details'] == {'reason': 'max_output_tokens'}
    source = Source(['{"error":{"message":"busy","type":"overloaded","code":"busy"}}'])
    answer, _ = request_stream(source, status=429)
    assert answer.status_code == 429 and answer.json()['error']['code'] == 'busy' and source.closed
    for source, code in [(Source([frame({'content': 'partial'})], fail=True), 'upstream_disconnected'),
                         (Source([frame({'tool_calls': [{'id': 'call'}]})]), 'invalid_upstream_response'),
                         (Source([frame({'content': 'partial'}), 'data: bad\n\n']), 'invalid_upstream_response'),
                         (Source([frame({'content': 'partial'})]), 'upstream_disconnected')]:
        answer, _ = request_stream(source)
        data = events(answer.text)
        assert [e['type'] for e in data][-2:] == ['error', 'response.failed']
        assert data[-1]['response']['error']['code'] == code
        assert source.closed
    source = Source([], fail=True)
    answer, _ = request_stream(source)
    assert answer.status_code == 503 and answer.json()['error']['code'] == 'gateway_unavailable'
    assert source.closed


def test_client_disconnect_closes_upstream():
    async def run():
        source = Source([frame({'content': 'Hello'}), frame(finish='stop')])
        async with response_app(source) as (app, _):
            sent = False
            received = asyncio.Event()

            async def receive():
                nonlocal sent
                if not sent:
                    sent = True
                    return {'type': 'http.request', 'body': json.dumps({'model': 'test', 'input': 'Hi', 'stream': True, 'store': False}).encode()}
                await received.wait()
                return {'type': 'http.disconnect'}

            async def send(message):
                if message['type'] == 'http.response.body':
                    received.set()
                    await asyncio.sleep(1)

            await app({'type': 'http', 'asgi': {'spec_version': '2.0'}, 'method': 'POST', 'path': '/v1/responses',
                       'headers': [(b'authorization', b'Bearer key')], 'query_string': b''}, receive, send)
            assert source.closed
    asyncio.run(run())


def test_stored_stream_finishes_after_disconnect(tmp_path):
    from weightroom.response_store import Responses

    async def run():
        resume, sent_event, closed = asyncio.Event(), asyncio.Event(), asyncio.Event()
        class PausedSource(Source):
            async def __aiter__(self):
                yield frame({'content': 'First '}).encode()
                await resume.wait()
                yield frame({'content': 'second'}).encode()
                yield frame(finish='stop').encode()

            async def aclose(self):
                closed.set()

        store = Responses(tmp_path/'accounts.db')
        try:
            async with response_app(PausedSource([]), store=store) as (app, _):
                sent = False

                async def receive():
                    nonlocal sent
                    if not sent:
                        sent = True
                        return {'type': 'http.request', 'body': b'{"model":"test","input":"Hi","stream":true}'}
                    await sent_event.wait()
                    return {'type': 'http.disconnect'}

                async def send(message):
                    if message['type'] == 'http.response.body':
                        sent_event.set()
                        await asyncio.sleep(10)

                async with asyncio.timeout(3):
                    await app({'type': 'http', 'asgi': {'spec_version': '2.0'}, 'method': 'POST', 'path': '/v1/responses',
                               'headers': [(b'authorization', b'Bearer key')], 'query_string': b''}, receive, send)
                    assert not closed.is_set()
                    resume.set()
                    await closed.wait()
                owner = SimpleNamespace(name='alice', identity='alice', group=Group())
                records, count = store.listing(owner, {})
                assert count == 1 and records[0]['status'] == 'completed'
                assert records[0]['response']['output'][0]['content'][0]['text'] == 'First second'
        finally:
            store.db.close()

    asyncio.run(run())


@pytest.mark.parametrize('cancel', [False, True])
def test_background_poll_replay_and_cancel(tmp_path, cancel):
    from weightroom.response_store import Responses

    async def run():
        waiting, release = asyncio.Event(), asyncio.Event()

        class PausedSource(Source):
            async def __aiter__(self):
                yield frame({'content': 'Partial'}).encode()
                waiting.set()
                await release.wait()
                yield frame({'content': ' answer'}).encode()
                yield frame(finish='stop').encode()

        store = Responses(tmp_path/'accounts.db')
        try:
            async with response_app(PausedSource([]), store=store) as (app, _):
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url='http://test',
                                             headers={'Authorization': 'Bearer key'}) as client:
                    body = {'model': 'test', 'input': 'Hi', 'background': True}
                    refused = await client.post('/v1/responses', json={**body, 'store': False})
                    assert refused.status_code == 400
                    queued = (await client.post('/v1/responses', json=body)).json()
                    assert queued['status'] == 'queued'
                    path = '/v1/responses/' + queued['id']
                    async with asyncio.timeout(3):
                        await waiting.wait()
                        assert (await client.get(path)).json()['status'] == 'in_progress'
                        assert (await client.delete(path)).status_code == 409
                        follow = asyncio.create_task(client.get(path, params={'stream': 'true', 'starting_after': 1}))
                        await asyncio.sleep(0)
                        if cancel:
                            stopped = (await client.post(path+'/cancel')).json()
                            assert stopped['status'] == 'cancelled'
                            assert stopped['output'][0]['content'][0]['text'] == 'Partial'
                            assert (await client.post(path+'/cancel')).json() == stopped
                        else:
                            release.set()
                        received = events((await follow).text)
                    assert received[0]['sequence_number'] == 2
                    status = 'cancelled' if cancel else 'completed'
                    assert received[-1]['type'] == 'response.' + status
                    assert sum(event['type'] == 'response.' + status for event in received) == 1
                    saved = (await client.get(path)).json()
                    assert saved['status'] == status and saved['id'] == queued['id']
                    assert saved['owg']['completed'] is not None
                    assert (await client.get(path, params={'stream': 'true'})).json() == saved
                    if not cancel:
                        assert saved['output'][0]['content'][0]['text'] == 'Partial answer'
        finally:
            store.db.close()

    asyncio.run(run())


def test_recorded_qwen_reasoning_stream():
    raw = (Path(__file__).parent / 'fixtures/responses/qwen3.6-35b-a3b-q4.sse').read_text()
    answer, _ = request_stream(Source([raw]))
    data = events(answer.text)
    assert [e['sequence_number'] for e in data] == list(range(len(data)))
    kinds = [e['type'] for e in data]
    deltas = [json.loads(line[6:]) for line in raw.splitlines() if line.startswith('data: ') and line[6:] != '[DONE]']
    reasoning = ''.join(ch['delta'].get('reasoning_content') or '' for c in deltas for ch in c.get('choices', []))
    text = ''.join(ch['delta'].get('content') or '' for c in deltas for ch in c.get('choices', []))
    result = data[-1]['response']
    assert result['output'][0]['summary'][0]['text'] == reasoning and reasoning
    assert result['output'][1]['content'][0]['text'] == text
    reasoning_done = kinds.index('response.reasoning_summary_part.done')
    assert kinds[reasoning_done + 1:reasoning_done + 4] == [
        'response.output_item.done', 'response.output_item.added', 'response.content_part.added']
    usage = next(c['usage'] for c in reversed(deltas) if c.get('usage'))
    assert result['usage']['input_tokens'] == usage['prompt_tokens']
    assert result['usage']['output_tokens'] == usage['completion_tokens']


def test_official_sdk_parses_stream_when_installed():
    openai = pytest.importorskip('openai', reason='Official openai SDK is not installed in the test venv.')
    from openai import _base_client as sdk_base
    sdk_httpx = getattr(sdk_base, 'httpx2', httpx)

    async def run():
        async with response_app(Source([frame({'content': 'Hi'}), frame(finish='stop')])) as (app, _):
            async with sdk_httpx.AsyncClient(transport=sdk_httpx.ASGITransport(app)) as http:
                client = openai.AsyncOpenAI(api_key='key', base_url='http://test/v1', http_client=http)
                stream = await client.responses.create(model='test', input='Hi', stream=True, store=False)
                data = [event async for event in stream]
                assert data[-1].response.output[0].content[0].text == 'Hi'
    asyncio.run(run())


def test_responses_streams_reasoning_while_its_chat_completion_is_still_open():
    """Through Turnstile's in-process door, thinking reaches the caller before the answer is written."""
    from starlette.responses import StreamingResponse
    from starlette.routing import Route
    from turnstile.asgi_stream import StreamingASGITransport

    async def run():
        release = asyncio.Event()

        async def chat_stream(_request):
            async def body():
                yield frame({'reasoning_content': 'Step 1. '}).encode()
                await release.wait()
                yield frame({'content': 'Done.'}).encode()
                yield frame(finish='stop').encode()
                yield b'data: [DONE]\n\n'
            return StreamingResponse(body(), media_type='text/event-stream')

        upstream = Starlette(routes=[Route('/v1/chat/completions', chat_stream, methods=['POST'])])
        async with httpx.AsyncClient(transport=StreamingASGITransport(upstream), base_url='http://gateway') as door:
            app = Starlette(routes=routes(
                lambda key: SimpleNamespace(name='alice', identity='alice', group=Group(max_sensitivity='restricted')) if key == 'key' else None,
                SimpleNamespace(door=door, responses=None),
            ))
            async with httpx.AsyncClient(transport=StreamingASGITransport(app), base_url='http://test') as client:
                async with client.stream('POST', '/v1/responses', json={'model': 'test', 'input': 'Hi', 'store': False, 'stream': True},
                                         headers={'authorization': 'Bearer key'}) as answer:
                    assert answer.status_code == 200
                    seen = []
                    async for line in answer.aiter_lines():
                        if line.startswith('data: '):
                            event = json.loads(line[6:])
                            seen.append(event['type'])
                            if event['type'] == 'response.reasoning_summary_text.delta':
                                assert event['delta'] == 'Step 1. ' and not release.is_set()
                                release.set()
        assert 'response.output_text.delta' in seen and seen[-1] == 'response.completed'

    # A buffering door would wait for `release` forever; fail instead of hanging.
    asyncio.run(asyncio.wait_for(run(), 10))


def test_hosted_models_reasoning_field_is_read_like_reasoning_content():
    """OpenRouter and other hosted providers call the thinking `reasoning`, streamed or not."""
    answer, _ = request_stream(Source([frame({'reasoning': 'Hosted thought'}), frame({'content': 'Answer'}), frame(finish='stop'), 'data: [DONE]\n\n']))
    data = events(answer.text)
    assert [e['delta'] for e in data if e['type'] == 'response.reasoning_summary_text.delta'] == ['Hosted thought']
    result = data[-1]['response']
    assert result['output'][0]['summary'][0]['text'] == 'Hosted thought'
    assert result['output'][1]['content'][0]['text'] == 'Answer'
    ordinary = response_body({'choices': [{'message': {'reasoning': 'Hosted thought', 'content': 'Answer'}, 'finish_reason': 'stop'}]}, {'model': 'test'})
    assert ordinary['output'][0]['summary'][0]['text'] == 'Hosted thought'
