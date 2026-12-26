import { describe, expect, it } from 'vitest';
import * as G from './graph';
import type { Catalogue, Graph } from './graph';

const port = (name: string, type: string, more: Partial<G.Port> = {}) => ({ name, label: name[0].toUpperCase() + name.slice(1), type, ...more });
const catalogue: Catalogue = {
  components: {
    prompt: { label: 'Prompt', group: 'Inputs', outputs: [port('text', 'text')], fields: [{ name: 'text', label: 'Text', kind: 'textarea', default: '' }], exposed: ['text'] },
    model: { label: 'Model', group: 'Inputs', outputs: [port('model', 'model')], fields: [{ name: 'model', label: 'Model', kind: 'model', default: '' }] },
    sampler: { label: 'Sampler', group: 'Steps', stage: true, inputs: [port('prompt', 'text', { required: true }), port('model', 'model', { required: true })],
      outputs: [port('image', 'image')], fields: [{ name: 'steps', label: 'Steps', kind: 'number', default: 20, min: 1, max: 100 }] },
    output: { label: 'Output', group: 'Outputs', inputs: [port('image', 'image', { required: true })], fields: [{ name: 'label', label: 'Label', kind: 'text', default: 'Final' }] },
  },
  families: { sdxl: { label: 'SDXL', init: true, references: 1, negative: true, alignment: 8 } },
  defaults: {}, limits: { nodes: 20, links: 40, stages: 4 }, samplers: ['euler'], schedulers: ['karras'],
};
const models = [{ id: 'base', family: 'sdxl' }];
const blank = (): Graph => ({ schema: 1, name: 'Test', nodes: [], links: [] });

describe('image workflow graphs', () => {
  it('binds new steps to the obvious sources and validates what a run needs', () => {
    const graph = blank();
    G.add(graph, catalogue, 'prompt', { models });
    G.add(graph, catalogue, 'model', { values: { model: 'base' }, models });
    const sampler = G.add(graph, catalogue, 'sampler', { models });
    expect(G.linksInto(graph, sampler.id, 'prompt')[0].from).toEqual(['prompt1', 'text']);
    expect(G.validate(graph, catalogue, models).map((one) => one.text)).toEqual(['Add an Output so the run saves something.']);
    G.add(graph, catalogue, 'output', { near: sampler.id, models });
    expect(G.validate(graph, catalogue, models)).toEqual([]);
    expect(G.stages(graph, catalogue, models).map((stage) => [stage.id, stage.load])).toEqual([['sampler1', true]]);
    graph.nodes.find((one) => one.id === 'sampler1')!.values.steps = 500;
    expect(G.validate(graph, catalogue, models)[0].text).toBe('Steps must be a number from 1 to 100.');
  });

  it('refuses loops and mismatched ports, and a rename carries the links', () => {
    const graph = blank();
    G.add(graph, catalogue, 'prompt', { models });
    G.add(graph, catalogue, 'model', { values: { model: 'base' }, models });
    G.add(graph, catalogue, 'sampler', { models });
    expect(() => G.connect(graph, catalogue, ['sampler1', 'image'], ['sampler1', 'prompt'])).toThrow(/different kinds|loop/);
    G.rename(graph, 'prompt1', 'subject');
    expect(G.linksInto(graph, 'sampler1', 'prompt')[0].from).toEqual(['subject', 'text']);
  });

  it('keeps a moved card after its sources and returns lanes to run order', () => {
    const graph = blank();
    G.add(graph, catalogue, 'prompt', { models });
    G.add(graph, catalogue, 'model', { values: { model: 'base' }, models });
    G.add(graph, catalogue, 'sampler', { models });
    expect(G.lanes(graph).sampler1[0]).toBe(1);
    expect(G.moveToLane(graph, 'sampler1', 0, 0)).toBe(1);  // never before the prompt it uses
    expect(G.moveToLane(graph, 'prompt1', 2, 0)).toBe(2);
    expect(G.lanes(graph).sampler1[0]).toBe(3);
    G.clearLanes(graph);
    expect(G.lanes(graph).prompt1[0]).toBe(0);
  });

  it('writes the API call for exposed inputs under the saved name', () => {
    const graph = blank();
    G.add(graph, catalogue, 'prompt', { values: { text: 'A heron' }, models });
    const call = G.examples(graph, { name: 'Daily Heron!', base: 'https://example.test' });
    expect(call.body).toEqual({ model: 'workflow:daily-heron', prompt: 'A heron', n: 1 });
    expect(call.curl).toContain('https://example.test/v1/images/generations');
    expect(call.python).toContain('"workflow:daily-heron"');
  });
});
