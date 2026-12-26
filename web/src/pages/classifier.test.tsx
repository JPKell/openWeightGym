import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serve, show } from '../test/serve';
import { pageFor } from '../routes';
import { Classifier, developer, disagreements, exported, readQuestions, requestFor, STARTERS, type Catalogue, type Run } from './Classifier';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });

const catalogue = (more: Partial<Catalogue> = {}): Catalogue => ({
  models: ['first', 'second'].map((id) => ({ id, capabilities: { classifier: 'kev', limits: { choices: 255 } } })),
  nodes: [{ name: 'compute', cards: [{}] }], downloads: true, manage: true, api_base: 'http://owg.test:8442', uncalibrated: 'Probabilities are uncalibrated.', ...more,
});
const run = (model: string, answers: Run['response']['answers'], error?: string): Run => ({ at: 'now', request: { model, state: 's', questions: {} }, response: { answers }, latency: 0.5, ...(error ? { error } : {}) });

describe('Classifier', () => {
  it('is the page for its address and reads its questions', () => {
    expect(pageFor('/chat/classifier')).toBe(Classifier);
    const [route, angry] = STARTERS.support.questions();
    expect(readQuestions([route, angry])).toEqual({
      route: { type: 'choice', instructions: 'Which team should handle this?', criteria: { billing: 'Payments, charges and refunds', shipping: 'Deliveries and orders', technical: 'Product and technical issues' } },
      angry: { type: 'noul', instructions: 'Is the customer angry?', criteria: { false: null, true: null } },
    });
    expect(readQuestions(STARTERS.urgency.questions()).urgency.criteria).toEqual(['1 · can wait', '2 · this month', '3 · this week', '4 · today', '5 · right now']);
    expect(() => readQuestions([route, { ...route, key: 99 }])).toThrow('Each question needs a unique ID.');
    expect(() => readQuestions([{ ...route, options: [{ label: '', description: '' }] }])).toThrow('Option labels must be nonempty and unique.');
    const draft = { state: '[{"role":"user","content":"hi"}]', mode: 'chat' as const, questions: [angry], node: 'compute' };
    expect(requestFor('first', draft, null)).toMatchObject({ model: 'first', state: [{ role: 'user', content: 'hi' }], node: 'compute' });
    expect(() => requestFor('first', { ...draft, state: '{}' }, null)).toThrow('Chat state must be a JSON message array.');
    expect(() => requestFor('first', { ...draft, mode: 'json', state: 'nope' }, null)).toThrow('Enter valid JSON for Chat or JSON state.');
  });

  it('writes the developer examples and the history exports', () => {
    const body = { model: 'first', state: "it's", questions: readQuestions(STARTERS.spam.questions()) };
    expect(developer('curl', 'http://owg.test:8442/v1/systemone', body, null)).toContain("--data '{\n  \"model\": \"first\",\n  \"state\": \"it'\\''s\"");
    expect(developer('openai', 'http://owg.test:8442/v1/systemone', body, null)).toContain('base_url="http://owg.test:8442/v1"');
    expect(developer('response', '', body, { answers: {} })).toBe('{\n  "answers": {}\n}');
    const history = [run('first', { spam: { noul: 0.8, probabilities: {} } }), run('second', undefined, 'Refused.')];
    expect(exported(history, 'csv').split('\r\n')).toEqual([
      '"at","model","latency_seconds","input_tokens","question","answer","probabilities","error"',
      '"now","first","0.5","","spam","0.8","{}",""', '"now","second","0.5","","","","","Refused."']);
    expect([...disagreements([run('a', { q: { noul: 0.8 } }), run('b', { q: { noul: 0.2 } }), run('c', { r: {} }, 'x')], ['q'])]).toEqual(['q']);
  });

  it('classifies with each chosen model in turn and marks where they disagree', async () => {
    const asked = serve({
      '/api/v1/chat/classifier/models': catalogue(),
      'POST /api/v1/chat/classifier/run': () => ({ answers: { route: { choice: 'billing', probabilities: { billing: 0.8, shipping: 0.1, technical: 0.1 }, confidence: 0.7 }, angry: { noul: asked.filter((one) => one.startsWith('POST')).length === 1 ? 0.9 : 0.1 } }, usage: { input_tokens: 125 } }),
    }, '/chat/classifier');
    show(Classifier);
    expect(await screen.findByText('2 permitted classifier models.')).toBeTruthy();
    const compare = document.getElementById('classifier-compare') as HTMLSelectElement;
    compare.options[1].selected = true;
    fireEvent.change(compare);
    fireEvent.click(screen.getByRole('button', { name: 'Classify' }));
    expect(await screen.findByText('Classification complete.')).toBeTruthy();
    expect(asked.filter((one) => one.startsWith('POST'))).toHaveLength(2);
    expect(document.querySelectorAll('[data-result]')).toHaveLength(4);
    expect(document.querySelectorAll('[data-disagreement]')).toHaveLength(2);
    expect(screen.getAllByText('Choice: billing')).toHaveLength(2);
    expect(screen.getByText('125')).toBeTruthy();
    expect(screen.getAllByText('billing · winner')).toHaveLength(2);
  });

  it('keeps each model its own draft', async () => {
    serve({ '/api/v1/chat/classifier/models': catalogue() }, '/chat/classifier');
    show(Classifier);
    const state = await screen.findByLabelText('State to classify') as HTMLTextAreaElement;
    await waitFor(() => expect((document.getElementById('classifier-model') as HTMLSelectElement).value).toBe('first'));
    fireEvent.change(state, { target: { value: 'Draft on first' } });
    fireEvent.change(document.getElementById('classifier-model')!, { target: { value: 'second' } });
    expect(state.value).toBe('Draft on first');
    fireEvent.change(state, { target: { value: 'Draft on second' } });
    fireEvent.change(document.getElementById('classifier-model')!, { target: { value: 'first' } });
    expect(state.value).toBe('Draft on first');
    fireEvent.change(document.getElementById('classifier-starter')!, { target: { value: 'urgency' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use starter' }));
    expect(document.querySelectorAll('[data-criterion]')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Add level' })).toBeTruthy();
  });

  it('says when there is no classifier and when the catalogue cannot be read', async () => {
    serve({ '/api/v1/chat/classifier/models': catalogue({ models: [], manage: false }) }, '/chat/classifier');
    show(Classifier);
    expect(await screen.findByText('No permitted classifier is installed.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Classify' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Download starter set · 13 GB' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    serve({ '/api/v1/chat/classifier/models': 503 }, '/chat/classifier');
    show(Classifier);
    expect(await screen.findByText('Refused.')).toBeTruthy();
    expect(screen.getByText('Model catalogue unavailable.')).toBeTruthy();
  });
});
