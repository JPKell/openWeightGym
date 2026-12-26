import { Button, cn } from '@jpkell/ui';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { NativeSelect } from '../../components/NativeSelect';
import * as G from './graph';
import type { Catalogue, Field, Graph, Model, Node, Problem, Upscaler } from './graph';

/** A reference image a Load image step may name. */
export interface Asset { id: string; label: string }
export type View = 'lanes' | 'canvas' | 'outline';

// The colour each port type carries, on its dot and on the links it makes.
const TYPE_STROKE: Record<string, string> = { text: 'stroke-info', model: 'stroke-highlight', image: 'stroke-success', mask: 'stroke-warning',
  seed: 'stroke-text', size: 'stroke-text-muted', control: 'stroke-danger' };
const TYPE_DOT: Record<string, string> = { text: 'bg-info', model: 'bg-highlight', image: 'bg-success', mask: 'bg-warning', seed: 'bg-text',
  size: 'bg-text-muted', control: 'bg-danger' };
const STAGE_TOP: Record<string, string> = { sampler: 'border-t-success', upscale: 'border-t-success', tiled_detail: 'border-t-success', detail: 'border-t-success',
  output: 'border-t-highlight', compare: 'border-t-highlight' };
const LANE = { pad: 16, width: 280, gap: 70, space: 16 };
const overline = 'block text-[10px] font-semibold uppercase tracking-[.12em] text-text-muted';
const fieldBox = 'w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-focus';
const escape = (id: string) => CSS.escape(id);

/**
 * The image workflow editor: Lanes and Canvas draw the graph (cards placed from their measured heights,
 * links drawn from the rendered ports), Outline lists it in run order; the palette adds components,
 * the inspector edits the selected one (settings, Use from, Send to, Add after, Duplicate, Remove), and
 * problems list what blocks a run. `graph` is the workflow on screen; each change goes to `onChange`
 * (`layout` when only a tidy moved cards). A new `loaded` key starts a fresh Undo history.
 */
export function Editor({ graph, loaded, catalogue, models, assets, upscalers, onChange, initialView }: {
  graph: Graph; loaded: string; catalogue: Catalogue; models: Model[]; assets: Asset[]; upscalers: Upscaler[] | null;
  onChange: (graph: Graph, how?: { layout?: boolean }) => void; initialView: View;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setViewValue] = useState<View>(initialView);
  const [layout, setLayout] = useState<'lanes' | 'canvas'>('lanes');
  const [zoom, setZoomValue] = useState(1);
  const [status, setStatus] = useState({ text: '', level: 'info' });
  const [revision, setRevision] = useState(0);  // remounts the inspector's fields after a change made elsewhere (Undo, a link)
  const [advanced, setAdvanced] = useState({ node: '', open: false });
  const undo = useRef<string[]>([]), redo = useRef<string[]>([]), typed = useRef<string | null>(null);
  const [, setHistory] = useState(0);  // Undo and Redo enable themselves as their stacks change
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const surface = useRef<HTMLDivElement>(null), nodesBox = useRef<HTMLDivElement>(null), links = useRef<SVGSVGElement>(null);
  const sizer = useRef<HTMLDivElement>(null), marker = useRef<HTMLDivElement>(null), inspector = useRef<HTMLElement>(null);
  const laneBox = useRef({ width: 600, height: 400 });
  const drag = useRef<{ id: string; x: number; y: number; at: [number, number]; before: string; card: HTMLElement; lanes: boolean; moved: boolean;
    target?: ReturnType<typeof laneTarget> } | null>(null);
  const focusAfter = useRef<string | null>(null);

  const isLanes = layout === 'lanes';
  const scale = isLanes ? 1 : zoom;
  const issues = G.validate(graph, catalogue, models, upscalers);
  const title = (id: string) => G.find(graph, id)?.title ?? id;
  const upscalerLabel = (id: string) => (upscalers ?? []).find((one) => one.id === id)?.label as string | undefined ?? id;
  const announce = (text: string, level = 'info') => setStatus({ text, level });

  // A fresh workflow: no selection, no history, the original zoom.
  useEffect(() => {
    setSelected(null); undo.current = []; redo.current = []; typed.current = null; setZoomValue(1); setRevision((value) => value + 1); setHistory((value) => value + 1);
    requestAnimationFrame(() => { tidyIfNeeded(); fit(); });
  }, [loaded]);  // eslint-disable-line react-hooks/exhaustive-deps -- a new workflow only

  /** Apply a change to a copy of the workflow; one Undo step returns to `from`, or to the workflow before it. */
  const commit = (change: (draft: Graph) => void, { from = null, remount = true }: { from?: string | null; remount?: boolean } = {}) => {
    const draft = G.clone(graphRef.current);
    try { change(draft); } catch (error) { announce((error as Error).message, 'danger'); return false; }
    undo.current.push(from ?? JSON.stringify(graphRef.current)); redo.current = [];
    if (undo.current.length > 100) undo.current.shift();
    graphRef.current = draft;
    onChange(draft);
    if (remount) setRevision((value) => value + 1);
    setHistory((value) => value + 1);
    return true;
  };
  const step = (back: boolean) => {
    const from = back ? undo.current : redo.current, to = back ? redo.current : undo.current;
    if (!from.length) return;
    to.push(JSON.stringify(graphRef.current));
    const next = JSON.parse(from.pop()!) as Graph;
    graphRef.current = next;
    if (selected && !G.find(next, selected)) setSelected(null);
    onChange(next); setRevision((value) => value + 1); setHistory((value) => value + 1);
  };

  /** One line describing a node's most important values. */
  const summary = (node: Node) => {
    const v = node.values as Record<string, any>;  // eslint-disable-line @typescript-eslint/no-explicit-any -- a component's values as the catalogue defines them
    if (node.type === 'prompt' || node.type === 'negative' || node.type === 'note') return String(v.text || 'Empty').slice(0, 90);
    if (node.type === 'model') return String(models.find((model) => model.id === v.model)?.label ?? 'Choose a model');
    if (node.type === 'seed') return v.mode === 'random' ? 'Random each run' : `${v.mode} · ${v.value}`;
    if (node.type === 'size' || node.type === 'resize') return `${v.width} × ${v.height}` + (node.type === 'resize' ? ` · ${v.mode}` : '');
    if (node.type === 'sampler') {
      return [`${v.steps} steps`, `${v.sampler} / ${v.scheduler}`, `CFG ${v.cfg_scale}`,
        G.linksInto(graph, node.id, 'init').length ? `strength ${v.strength}` : '', v.hires ? `hires ×${v.hires_scale}` : ''].filter(Boolean).join(' · ');
    }
    if (node.type === 'upscale') return `×${v.factor} · ` + (v.upscaler ? upscalerLabel(v.upscaler) : 'Choose an upscaler');
    if (node.type === 'load_image') return assets.find((asset) => asset.id === v.asset)?.label ?? 'Supplied when run';
    if (node.type === 'output' || node.type === 'compare') return `Saved as “${v.label}”`;
    if (node.type === 'control_image') return `${v.kind} · strength ${v.strength}`;
    if (node.type === 'tiled_detail') return `strength ${v.strength} · ${v.tile} px tiles`;
    return G.spec(catalogue, node.type).help ?? '';
  };

  // ---- Layout: lanes stack measured cards per lane; the canvas scales; links are drawn from the rendered ports. ----
  const placeLanes = () => {
    const box = nodesBox.current;
    if (!box) return;
    const placed = G.lanes(graphRef.current), tops: Record<number, number> = {};
    const cards = [...box.querySelectorAll<HTMLElement>('[data-node]')].filter((card) => placed[card.dataset.node!])
      .sort((a, b) => placed[a.dataset.node!][0] - placed[b.dataset.node!][0] || placed[a.dataset.node!][1] - placed[b.dataset.node!][1]);
    for (const card of cards) {
      const [lane] = placed[card.dataset.node!], top = tops[lane] ?? LANE.pad;
      card.style.left = `${LANE.pad + lane * (LANE.width + LANE.gap)}px`; card.style.top = `${top}px`;
      tops[lane] = top + card.offsetHeight + LANE.space;
    }
    const used = Object.keys(tops).map(Number);
    laneBox.current = { width: LANE.pad * 2 + (Math.max(0, ...used) + 1) * (LANE.width + LANE.gap) - LANE.gap, height: Math.max(LANE.pad, ...Object.values(tops)) + 120 };
  };
  const size = (lanes = isLanes, factor = scale) => {
    const box = nodesBox.current, nodes = graphRef.current.nodes;
    if (!box) return;
    const width = lanes ? laneBox.current.width : Math.max(...nodes.map((node) => node.at[0] + 320), 600);
    const height = lanes ? laneBox.current.height : Math.max(...nodes.map((node) => node.at[1] + 300), 400);
    box.style.width = `${width}px`; box.style.height = `${height}px`;
    box.style.transform = factor === 1 ? '' : `scale(${factor})`;
    if (sizer.current) { sizer.current.style.width = `${width * factor}px`; sizer.current.style.height = `${height * factor}px`; }
  };
  const drawLinks = (factor = scale) => {
    const svg = links.current, box = nodesBox.current;
    if (!svg || !box || !surface.current?.offsetParent) return;
    const frame = box.getBoundingClientRect(), current = graphRef.current;
    svg.setAttribute('width', String(box.scrollWidth)); svg.setAttribute('height', String(box.scrollHeight));
    svg.replaceChildren();
    const point = (id: string, port: string) => {
      const dot = box.querySelector(`[data-node="${escape(id)}"] [data-port="${port}"] [data-dot]`);
      if (!dot) return null;
      const rect = dot.getBoundingClientRect();
      return [(rect.left + rect.width / 2 - frame.left) / factor, (rect.top + rect.height / 2 - frame.top) / factor];
    };
    for (const link of current.links) {
      const a = point(link.from[0], 'out:' + link.from[1]), b = point(link.to[0], 'in:' + link.to[1]);
      if (!a || !b) continue;
      const bend = Math.max(40, Math.abs(b[0] - a[0]) / 2);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${a[0]},${a[1]} C${a[0] + bend},${a[1]} ${b[0] - bend},${b[1]} ${b[0]},${b[1]}`);
      const port = G.inputs(catalogue, G.find(current, link.to[0])).find((one) => one.name === link.to[1]);
      const active = selected && (link.from[0] === selected || link.to[0] === selected);
      path.setAttribute('class', cn('wf-link fill-none', TYPE_STROKE[port?.type ?? 'text'] ?? 'stroke-text-muted', active ? 'stroke-[3] opacity-100' : 'stroke-2 opacity-75'));
      if (link.auto) path.setAttribute('stroke-dasharray', '6 4');
      svg.append(path);
    }
  };
  useLayoutEffect(() => {
    if (view === 'outline') return;
    if (isLanes) placeLanes();
    size();
    const frame = requestAnimationFrame(() => drawLinks());
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => {
    const redraw = () => requestAnimationFrame(() => drawLinks());
    window.addEventListener('resize', redraw);
    const observer = new MutationObserver(redraw);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode'] });
    return () => { window.removeEventListener('resize', redraw); observer.disconnect(); };
  });

  const setZoom = (value: number) => setZoomValue(Math.min(1.5, Math.max(0.4, Math.round(value * 100) / 100)));
  const fit = () => {
    const nodes = graphRef.current.nodes, box = surface.current;
    if (!box || !nodes.length) return;
    const width = Math.max(...nodes.map((node) => node.at[0] + 300), 300), height = Math.max(...nodes.map((node) => node.at[1] + 300), 300);
    setZoom(Math.min(1, (box.clientWidth - 20) / width, Math.max(0.6, (box.clientHeight - 20) / height)));
  };
  /** Arrange nodes in columns by run depth, stacked by their rendered heights. */
  const arrange = (draft: Graph) => {
    const depth = G.depths(draft), next: Record<number, number> = {};
    for (const id of G.order(draft)) {
      const card = nodesBox.current?.querySelector<HTMLElement>(`[data-node="${escape(id)}"]`), column = depth[id];
      next[column] ??= 20;
      G.find(draft, id)!.at = [20 + column * 340, next[column]];
      next[column] += (card ? card.offsetHeight : 200) + 24;
    }
  };
  const overlapping = () => {
    const cards = [...(nodesBox.current?.querySelectorAll<HTMLElement>('[data-node]') ?? [])].map((card) => [card.offsetLeft, card.offsetTop, card.offsetWidth, card.offsetHeight]);
    return cards.some((a, i) => cards.some((b, j) => j > i && a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]));
  };
  /** Tidy: lanes return to run order; the canvas re-arranges positions by depth. */
  const tidy = () => {
    if (isLanes) { if (commit((draft) => { G.clearLanes(draft); }, { remount: false })) announce('Lanes follow the run order again.'); return; }
    if (commit(arrange, { remount: false })) requestAnimationFrame(fit);
  };
  const tidyIfNeeded = () => {
    if (layoutRef.current === 'lanes' || !surface.current?.offsetParent || !overlapping()) return;
    const draft = G.clone(graphRef.current);
    arrange(draft); graphRef.current = draft; onChange(draft, { layout: true });
  };
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /** Canvas draws the graph; Outline lists it in run order for keyboards, screen readers and narrow screens. */
  const setView = (name: View) => {
    if (name !== 'outline') { setLayout(name); layoutRef.current = name; }
    setViewValue(name);
    requestAnimationFrame(() => { if (name !== 'outline') { tidyIfNeeded(); fit(); } });
  };

  const select = (id: string, focus = false) => {
    setSelected(id);
    if (focus) focusAfter.current = id;
  };
  useEffect(() => {
    const id = focusAfter.current;
    if (!id) return;
    focusAfter.current = null;
    const card = nodesBox.current?.querySelector<HTMLElement>(`[data-node="${escape(id)}"]`);
    if (card?.offsetParent) { card.focus({ preventScroll: true }); card.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    else document.querySelector<HTMLElement>(`.wf-outline [data-node="${escape(id)}"]`)?.focus();
  });

  /** Move a card to a lane and row; a lane before one of its sources is refused with the reason. */
  const moveLane = (id: string, lane: number, row: number) => {
    let used = lane;
    const before = JSON.stringify(graphRef.current);
    commit((draft) => { used = G.moveToLane(draft, id, lane, row); }, { remount: false });
    if (JSON.stringify(graphRef.current) === before) undo.current.pop();
    const placed = G.lanes(graphRef.current);
    if (used > lane) {
      const source = graphRef.current.links.filter((link) => link.to[0] === id).map((link) => link.from[0]).sort((a, b) => placed[b][0] - placed[a][0])[0];
      announce(`${title(id)} uses ${title(source)}, so it stays in lane ${used + 1} or later.`);
    } else announce(`${title(id)} is in lane ${used + 1}, position ${placed[id][1] + 1}.`);
  };
  /** Where a lane drag would land: the lane under the pointer (never before a source) and the row between cards. */
  function laneTarget(event: { clientX: number; clientY: number }, id: string) {
    const box = nodesBox.current!, frame = box.getBoundingClientRect(), placed = G.lanes(graphRef.current);
    const lastLane = Math.max(0, ...Object.values(placed).map((one) => one[0])) + 1;
    const pointed = Math.min(lastLane, Math.max(0, Math.floor((event.clientX - frame.left - LANE.pad + LANE.gap / 2) / (LANE.width + LANE.gap))));
    const lane = Math.max(pointed, G.earliestLane(graphRef.current, id, placed));
    const members = Object.keys(placed).filter((one) => one !== id && placed[one][0] === lane).sort((a, b) => placed[a][1] - placed[b][1])
      .map((one) => box.querySelector<HTMLElement>(`[data-node="${escape(one)}"]`)).filter((card): card is HTMLElement => Boolean(card));
    const row = members.filter((card) => { const rect = card.getBoundingClientRect(); return rect.top + rect.height / 2 < event.clientY; }).length;
    const next = members[row], last = members[members.length - 1];
    const top = next ? next.offsetTop - 10 : last ? last.offsetTop + last.offsetHeight + 6 : LANE.pad;
    return { lane, pointed, row, refused: lane > pointed, left: LANE.pad + lane * (LANE.width + LANE.gap), top };
  }
  const showMarker = (target: ReturnType<typeof laneTarget> | null) => {
    const box = marker.current;
    if (!box) return;
    box.hidden = !target;
    if (!target) return;
    box.style.left = `${target.left}px`; box.style.top = `${target.top}px`;
    box.textContent = `Lane ${target.lane + 1}` + (target.refused ? ' · earliest after its sources' : '');
  };

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const handle = (event.target as Element).closest<HTMLElement>('[data-drag]'), card = handle?.closest<HTMLElement>('[data-node]');
    if (!handle || !card || event.button !== 0) return;
    const node = G.find(graphRef.current, card.dataset.node!)!;
    drag.current = { id: node.id, x: event.clientX, y: event.clientY, at: [...node.at], before: JSON.stringify(graphRef.current), card, lanes: isLanes, moved: false };
    handle.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const one = drag.current;
    if (!one) return;
    const dx = event.clientX - one.x, dy = event.clientY - one.y;
    if (!one.moved && Math.hypot(dx, dy) < 4) return;
    one.moved = true;
    if (one.lanes) {
      one.card.dataset.dragging = ''; one.card.style.transform = `translate(${dx}px, ${dy}px)`;
      one.target = laneTarget(event, one.id); showMarker(one.target);
    } else {
      const node = G.find(graphRef.current, one.id)!;
      node.at = [Math.max(0, Math.round((one.at[0] + dx / zoom) / 10) * 10), Math.max(0, Math.round((one.at[1] + dy / zoom) / 10) * 10)];
      one.card.style.left = `${node.at[0]}px`; one.card.style.top = `${node.at[1]}px`;
    }
    drawLinks();
  };
  const endDrag = () => {
    const one = drag.current;
    if (!one) return;
    drag.current = null;
    showMarker(null); delete one.card.dataset.dragging; one.card.style.transform = '';
    if (one.lanes && one.moved && one.target) moveLane(one.id, one.target.pointed, one.target.row);
    else if (one.before !== JSON.stringify(graphRef.current)) {
      undo.current.push(one.before); redo.current = [];
      const draft = G.clone(graphRef.current); graphRef.current = draft; onChange(draft); setHistory((value) => value + 1);
    }
    select(one.id);
  };
  const cardKeys = (event: KeyboardEvent<HTMLElement>, id: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); select(id);
      requestAnimationFrame(() => inspector.current?.querySelector<HTMLElement>('input,select,textarea')?.focus());
    }
    const moves: Record<string, [number, number]> = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] };
    if (event.altKey && moves[event.key]) {
      event.preventDefault();
      if (isLanes) {
        const [lane, row] = G.lanes(graphRef.current)[id], [dx, dy] = moves[event.key].map(Math.sign);
        moveLane(id, lane + dx, row + dy);
      } else {
        commit((draft) => { const node = G.find(draft, id)!; node.at = [Math.max(0, node.at[0] + moves[event.key][0]), Math.max(0, node.at[1] + moves[event.key][1])]; }, { remount: false });
      }
      focusAfter.current = id;
    }
  };
  const rootKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey) || (event.target as Element).matches('input,textarea,select')) return;
    const key = event.key.toLowerCase();
    if (key === 'z') { event.preventDefault(); step(!event.shiftKey); }
    if (key === 'y') { event.preventDefault(); step(false); }
  };

  const placed = G.lanes(graph);
  const ordered = G.order(graph);
  const types = catalogue.order ?? Object.keys(catalogue.components);
  const groups: Record<string, string[]> = {};
  types.forEach((type) => { (groups[catalogue.components[type].group ?? 'Other'] ||= []).push(type); });
  const errors = issues.filter((issue) => issue.level === 'error');
  const node = selected ? G.find(graph, selected) : undefined;

  return (
    <div className="contents" onKeyDown={rootKeys}>
      <div className="wf-area-toolbar [grid-area:toolbar]">
        <div className="flex flex-wrap items-center gap-2.5">
          <div role="group" aria-label="Editor view" className="flex gap-1">
            {(['lanes', 'canvas', 'outline'] as View[]).map((name) => (
              <button key={name} type="button" data-wf-view={name} aria-pressed={view === name} onClick={() => setView(name)}
                className={cn('rounded-full border px-3 py-1 text-sm font-semibold', view === name ? 'border-transparent bg-highlight-soft text-highlight' : 'border-border text-text-muted')}>
                {name === 'lanes' ? 'Lanes' : name === 'canvas' ? 'Canvas' : 'Outline'}
              </button>
            ))}
          </div>
          {view === 'canvas' && (
            <div className="flex items-center gap-1" data-wf-zoom-controls>
              <Button variant="secondary" aria-label="Zoom out" onClick={() => setZoom(zoom - 0.1)}>−</Button>
              <span className="min-w-[3.2em] text-center text-sm text-text-muted" data-wf-zoom-level aria-live="polite">{Math.round(zoom * 100)}%</span>
              <Button variant="secondary" aria-label="Zoom in" onClick={() => setZoom(zoom + 0.1)}>+</Button>
              <Button variant="secondary" onClick={fit}>Fit</Button>
            </div>
          )}
          <Button variant="secondary" data-wf-tidy title="Lanes: return every card to run order. Canvas: arrange by depth." onClick={tidy}>Tidy layout</Button>
          <div className="flex gap-1">
            <Button variant="secondary" data-wf-undo disabled={!undo.current.length} aria-keyshortcuts="Control+Z" onClick={() => step(true)}>Undo</Button>
            <Button variant="secondary" data-wf-redo disabled={!redo.current.length} aria-keyshortcuts="Control+Shift+Z" onClick={() => step(false)}>Redo</Button>
          </div>
          <span data-wf-status data-level={status.level} role="status" aria-live="polite" className={cn('min-h-[1.4em] text-sm', status.level === 'danger' ? 'text-danger' : 'text-text-muted')}>{status.text}</span>
        </div>
      </div>

      <nav className="wf-area-palette rounded-lg border border-border bg-surface p-3.5 [grid-area:palette]" aria-label="Components">
        <h3 className="m-0 mb-2 text-base font-semibold">Add a component</h3>
        <p className="mb-2 mt-0 text-sm text-text-muted">New components connect to the obvious sources automatically.</p>
        <div data-wf-palette className="flex flex-wrap gap-x-4.5 gap-y-1.5">
          {Object.entries(groups).map(([group, members]) => (
            <div key={group} className="flex flex-wrap items-center gap-1">
              <span className={overline}>{group}</span>
              {members.map((type) => {
                const one = catalogue.components[type];
                return (
                  <button key={type} type="button" data-add={type} title={one.help}
                    className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-left text-[13px] hover:border-highlight focus-visible:border-highlight"
                    onClick={() => commit((draft) => { const added = G.add(draft, catalogue, type, { near: selected, models }); setSelected(added.id); })}>
                    {one.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      <div className="wf-area-surface min-w-0 [grid-area:surface]">
        <div ref={surface} data-wf-surface tabIndex={-1} hidden={view === 'outline'}
          className="relative max-h-[76vh] min-h-[460px] overflow-auto rounded-lg border border-border bg-surface-sunken bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-[length:20px_20px] max-[700px]:max-h-[60vh] max-[700px]:min-h-[360px]">
          <div ref={sizer} data-wf-sizer className="relative min-w-full">
            <div ref={nodesBox} data-wf-nodes className="wf-nodes relative origin-top-left" role="group"
              aria-label="Workflow components. Select one to edit; drag its title, or press Alt and an arrow key, to move it."
              onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
              <svg ref={links} className="wf-links pointer-events-none absolute inset-0 overflow-visible" aria-hidden="true" />
              {view !== 'outline' && graph.nodes.map((one) => {
                const definition = G.spec(catalogue, one.type), mine = issues.filter((issue) => issue.node === one.id);
                const failing = mine.some((issue) => issue.level === 'error');
                const spare = G.inputs(catalogue, one).filter((input) => !input.required && !G.linksInto(graph, one.id, input.name).length).length;
                return (
                  <article key={one.id} data-node={one.id} data-type={one.type} data-lane={placed[one.id]?.[0]} data-row={placed[one.id]?.[1]} tabIndex={0}
                    role="group" aria-label={`${one.title}, ${definition.label}`} onClick={() => select(one.id)} onKeyDown={(event) => cardKeys(event, one.id)}
                    style={isLanes ? undefined : { left: one.at[0], top: one.at[1] }}
                    className={cn('wf-node absolute w-[280px] rounded-lg border bg-surface text-xs shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                      'data-[dragging]:z-[5] data-[dragging]:opacity-90 data-[dragging]:shadow-lg', STAGE_TOP[one.type] && cn('border-t-[3px]', STAGE_TOP[one.type]),
                      one.id === selected ? 'border-highlight ring-2 ring-highlight-soft' : 'border-border')}>
                    <div data-drag className="flex cursor-grab touch-none justify-between gap-2 px-2.5 pb-0.5 pt-2 active:cursor-grabbing">
                      <span className="wf-node-title truncate text-[13px] font-semibold" data-title>{one.title}</span>
                      <span className="whitespace-nowrap text-text-muted" data-kind>{one.title === definition.label ? '' : definition.label}</span>
                    </div>
                    <div className="flex items-center gap-1.5 px-2.5">
                      <code className="text-[11px] text-text-muted" data-label>{one.id}</code>
                      {(definition.phase ?? 0) > 4 && <span data-phase className="rounded bg-warning-soft px-1.5 text-[11px] text-warning">Phase {definition.phase}</span>}
                      {mine.length > 0 && (
                        <span data-issues data-level={failing ? 'error' : 'warning'} className={cn('text-[11px] font-semibold', failing ? 'text-danger' : 'text-warning')}>
                          {mine.length + (failing ? ' to fix' : ' note' + (mine.length > 1 ? 's' : ''))}
                        </span>
                      )}
                    </div>
                    <p data-summary className="mx-2.5 mb-1.5 mt-1 [overflow-wrap:anywhere]">{summary(one)}</p>
                    <div data-ports className="border-t border-border py-1">
                      {G.inputs(catalogue, one).map((input) => {
                        const from = G.linksInto(graph, one.id, input.name).map((link) => title(link.from[0]));
                        if (!input.required && !from.length) return null;
                        return (
                          <div key={input.name} data-port={`in:${input.name}`} data-type={input.type} className="-ml-[5px] grid min-h-5 grid-cols-[10px_auto_minmax(0,1fr)] items-center gap-1.5 py-0.5 pr-2.5">
                            <span data-dot className={cn('size-2.5 rounded-full border-2 border-surface', TYPE_DOT[input.type] ?? 'bg-text-muted')} />
                            <span>{input.label}</span>
                            <span className={cn('truncate', !from.length && input.required ? 'text-danger' : 'text-text-muted')}>{from.length ? '← ' + from.join(', ') : 'needs a source'}</span>
                          </div>
                        );
                      })}
                      {spare > 0 && <div className="px-2.5 py-0.5 text-[11px] text-text-muted">{spare} optional input{spare === 1 ? '' : 's'} · Use from in settings</div>}
                      {G.outputs(catalogue, one).map((output) => {
                        const count = G.linksFrom(graph, one.id, output.name).length;
                        return (
                          <div key={output.name} data-port={`out:${output.name}`} data-type={output.type} className="-mr-[5px] grid min-h-5 grid-cols-[minmax(0,1fr)_auto_10px] items-center gap-1.5 py-0.5 pl-2.5 text-right">
                            <span className="truncate text-text-muted">{count ? `→ ${count} destination${count === 1 ? '' : 's'}` : 'not used yet'}</span>
                            <span>{output.label}</span>
                            <span data-dot className={cn('size-2.5 rounded-full border-2 border-surface', TYPE_DOT[output.type] ?? 'bg-text-muted')} />
                          </div>
                        );
                      })}
                    </div>
                  </article>
                );
              })}
              <div ref={marker} hidden aria-hidden="true" className="pointer-events-none absolute z-[4] w-[280px] rounded-sm border-t-4 border-highlight pt-1 text-[11px] font-semibold text-highlight" />
            </div>
          </div>
        </div>
        <ol className="wf-outline m-0 grid list-none gap-1.5 p-0" data-wf-outline aria-label="Workflow components in run order" hidden={view !== 'outline'}>
          {ordered.map((id) => {
            const one = G.find(graph, id)!, count = issues.filter((issue) => issue.node === id).length;
            const label = (target: Node | undefined, name: string) => G.inputs(catalogue, target).find((port) => port.name === name)?.label ?? name;
            const into = graph.links.filter((link) => link.to[0] === id).map((link) => `${title(link.from[0])} → ${label(one, link.to[1])}`);
            const out = graph.links.filter((link) => link.from[0] === id && G.find(graph, link.to[0])).map((link) => `${title(link.to[0])} · ${label(G.find(graph, link.to[0]), link.to[1])}`);
            return (
              <li key={id}>
                <button type="button" data-node={id} aria-current={id === selected ? 'true' : 'false'} onClick={() => select(id)}
                  className={cn('block w-full rounded-lg border bg-surface px-3 py-2 text-left', id === selected ? 'border-highlight ring-2 ring-highlight-soft' : 'border-border')}>
                  <span><strong>{one.title}</strong> <span className="text-sm text-text-muted">{G.spec(catalogue, one.type).label}</span> {count > 0 && <span className="text-[11px] font-semibold text-warning">{count} to review</span>}</span>
                  <span className="block text-sm">{summary(one)}</span>
                  {into.length > 0 && <span className="block text-sm text-text-muted">From: {into.join('; ')}</span>}
                  {out.length > 0 && <span className="block text-sm text-text-muted">To: {out.join('; ')}</span>}
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <aside ref={inspector} className="wf-inspector wf-area-inspector min-w-0 overflow-auto [grid-area:inspector] min-[801px]:max-h-[86vh]" aria-label="Component settings">
        {node ? (
          <Inspector key={`${node.id}:${revision}`} node={node} graph={graph} catalogue={catalogue} models={models} assets={assets} upscalers={upscalers}
            commit={commit} typed={typed} onType={(next) => { graphRef.current = next; onChange(next); }} announce={announce}
            onSelect={(id) => setSelected(id)} advanced={advanced.node === node.id && advanced.open} onAdvanced={(open) => setAdvanced({ node: node.id, open })}
            finishTyping={() => { if (typed.current) { undo.current.push(typed.current); redo.current = []; typed.current = null; setHistory((value) => value + 1); } }} />
        ) : (
          <div className="rounded-lg border border-border bg-surface p-3.5">
            <p className="mb-1 mt-0"><strong>Select a component</strong></p>
            <p className="m-0 text-sm text-text-muted">Its settings appear here, with Use from for each input and Send to for each output. Add components from the palette; they connect to the obvious sources.</p>
          </div>
        )}
      </aside>

      <div data-wf-problems aria-live="polite" data-state={errors.length ? 'error' : issues.length ? 'warning' : 'ready'}
        className={cn('wf-area-problems rounded-lg border border-l-4 border-border bg-surface px-3 py-2.5 text-[13px] [grid-area:problems]',
          errors.length ? 'border-l-danger' : issues.length ? 'border-l-warning' : 'border-l-success')}>
        <strong>{errors.length ? `${errors.length} to fix before running` : issues.length ? 'Ready, with notes' : 'Ready to run'}</strong>
        {issues.length > 0 && (
          <ul className="mb-0 mt-1.5 pl-4.5">
            {issues.map((issue: Problem, index) => (
              <li key={index} data-level={issue.level} className={issue.level === 'error' ? 'marker:text-danger' : undefined}>
                {issue.node && <><button type="button" className="text-highlight" onClick={() => select(issue.node!, true)}>{title(issue.node)}</button>: </>}
                <span data-problem-text>{issue.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** One setting of the selected step, with Callers set this and Callers may override where they apply. */
function FieldControl({ node, field, graph, catalogue, models, assets, upscalers, commit, typed, onType, finishTyping }: {
  node: Node; field: Field; graph: Graph; catalogue: Catalogue; models: Model[]; assets: Asset[]; upscalers: Upscaler[] | null;
  commit: (change: (draft: Graph) => void, options?: { from?: string | null; remount?: boolean }) => boolean;
  typed: { current: string | null }; onType: (graph: Graph) => void; finishTyping: () => void;
}) {
  const id = `wf-field-${node.id}-${field.name}`, value = node.values[field.name];
  const read = (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => field.kind === 'toggle' ? (element as HTMLInputElement).checked
    : field.kind === 'number' ? (element.value === '' ? null : Number(element.value)) : element.value;
  const set = (next: unknown, remount = ['hires', 'model'].includes(field.name) || field.kind === 'model') =>
    commit((draft) => { G.find(draft, node.id)!.values[field.name] = next; }, { remount });
  // Typing shows at once; the change it makes is one Undo step back to before the typing began (QA-081).
  const type = (element: HTMLInputElement | HTMLTextAreaElement) => {
    typed.current ??= JSON.stringify(graph);
    const draft = G.clone(graph); G.find(draft, node.id)!.values[field.name] = read(element); onType(draft);
  };
  let control: ReactNode;
  if (field.kind === 'textarea') {
    control = <textarea id={id} data-field={field.name} rows={3} maxLength={Number(field.max) || 24000} defaultValue={String(value ?? '')} className={fieldBox}
      onChange={(event) => type(event.target)} onBlur={finishTyping} />;
  } else if (['choice', 'model', 'asset', 'upscaler'].includes(field.kind)) {
    const installed = (upscalers ?? []).map((one) => ({ value: one.id, label: String(one.label ?? one.id) + ((one.nodes as string[] | undefined)?.length ? ' · ' + (one.nodes as string[]).join(', ') : '') }));
    const base = field.kind === 'model' ? [{ value: '', label: 'Choose a model' }, ...models.map((model) => ({ value: model.id, label: `${String(model.label ?? model.id)} · ${catalogue.families[model.family ?? '']?.label ?? model.family}` }))]
      : field.kind === 'asset' ? [{ value: '', label: 'Supplied when run' }, ...assets.map((asset) => ({ value: asset.id, label: asset.label }))]
        : field.kind === 'upscaler' ? [{ value: '', label: installed.length ? 'Choose an upscaler' : 'No upscaler files installed' }, ...installed]
          : (field.choices ?? []).map((choice) => ({ value: choice, label: choice }));
    const offered = [...base.map((one) => one.value), ...(field.upscalers ? installed.map((one) => one.value) : [])];
    // A saved value that is no longer offered stays visible, so saving never changes it silently.
    const missing = value && !offered.includes(String(value)) ? [{ value: String(value), label: `${String(value)} (not installed)` }] : [];
    control = <NativeSelect id={id} data-field={field.name} value={String(value ?? '')} onChange={(event) => set(event.target.value)}
      choices={[...base, ...(field.upscalers && installed.length ? [{ group: 'Installed upscalers', choices: installed }] : []), ...missing]} />;
  } else if (field.kind === 'toggle') {
    control = <input id={id} data-field={field.name} type="checkbox" className="size-4 accent-highlight" checked={Boolean(value)} onChange={(event) => set(event.target.checked)} />;
  } else {
    control = <input id={id} data-field={field.name} type={field.kind === 'number' ? 'number' : 'text'} className={fieldBox} defaultValue={value === null || value === undefined ? '' : String(value)}
      {...(field.kind === 'number' ? { min: field.min, max: field.max, step: field.step ?? 'any' } : field.max ? { maxLength: Number(field.max) } : {})}
      onChange={(event) => type(event.target)} onBlur={finishTyping} />;
  }
  const exposable = G.spec(catalogue, node.type).exposed !== undefined || ['prompt', 'negative', 'seed', 'size', 'load_image', 'combine'].includes(node.type);
  const range = (node.overridable ?? {})[field.name];
  return (
    <div className={cn('min-w-0', (field.kind === 'textarea' || field.kind === 'toggle') && 'col-span-full')}>
      {field.kind === 'toggle' ? (
        <label htmlFor={id} className="flex items-center gap-2 text-sm">{control}<span>{field.label}</span></label>
      ) : (<><label htmlFor={id} className="mb-1 block text-sm font-semibold">{field.label}</label>{control}</>)}
      {exposable && (
        <label className="mt-1 flex items-center gap-1.5 text-xs">
          <input type="checkbox" className="size-3.5 accent-highlight" checked={(node.exposed ?? []).includes(field.name)}
            onChange={(event) => commit((draft) => {
              const one = G.find(draft, node.id)!;
              one.exposed = event.target.checked ? [...new Set([...(one.exposed ?? []), field.name])] : (one.exposed ?? []).filter((name) => name !== field.name);
            }, { remount: false })} />
          <span>Callers set this</span>
        </label>
      )}
      {field.overridable && (
        <>
          <label className="mt-1 flex items-center gap-1.5 text-xs">
            <input type="checkbox" className="size-3.5 accent-highlight" checked={Boolean(range)} onChange={(event) => commit((draft) => {
              const one = G.find(draft, node.id)!; one.overridable = { ...(one.overridable ?? {}) };
              if (event.target.checked) one.overridable[field.name] = field.kind === 'number' ? [field.min, field.max] : field.choices ?? [];
              else delete one.overridable[field.name];
            })} />
            <span>Callers may override</span>
          </label>
          {range && field.kind === 'number' && (
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {['From', 'To'].map((word, index) => (
                <input key={word} type="number" className={fieldBox} min={field.min} max={field.max} step={field.step ?? 'any'} defaultValue={String(range[index])}
                  aria-label={`${field.label} override ${word.toLowerCase()}`}
                  onBlur={(event) => commit((draft) => { G.find(draft, node.id)!.overridable![field.name][index] = Number(event.target.value); }, { remount: false })} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The selected step's settings and connections. */
function Inspector({ node, graph, catalogue, models, assets, upscalers, commit, typed, onType, finishTyping, announce, onSelect, advanced, onAdvanced }: {
  node: Node; graph: Graph; catalogue: Catalogue; models: Model[]; assets: Asset[]; upscalers: Upscaler[] | null;
  commit: (change: (draft: Graph) => void, options?: { from?: string | null; remount?: boolean }) => boolean;
  typed: { current: string | null }; onType: (graph: Graph) => void; finishTyping: () => void; announce: (text: string, level?: string) => void;
  onSelect: (id: string | null) => void; advanced: boolean; onAdvanced: (open: boolean) => void;
}) {
  const definition = G.spec(catalogue, node.type), title = (id: string) => G.find(graph, id)?.title ?? id;
  const types = catalogue.order ?? Object.keys(catalogue.components);
  const [after, setAfter] = useState(types.find((type) => (catalogue.components[type].inputs ?? []).length) ?? '');
  const visible = (field: Field) => {
    if (field.needs === 'init' && !G.linksInto(graph, node.id, 'init').length) return false;
    if (field.needs === 'hires' && !node.values.hires) return false;
    if (field.family) {
      const model = G.modelOf(graph, node.id, models), family = model ? catalogue.families[model.family ?? ''] : undefined;
      if (!family || !(family as unknown as Record<string, unknown>)[field.family]) return false;
    }
    return true;
  };
  const fields = (definition.fields ?? []).filter(visible);
  const control = (field: Field) => (
    <FieldControl key={field.name} node={node} field={field} graph={graph} catalogue={catalogue} models={models} assets={assets} upscalers={upscalers}
      commit={commit} typed={typed} onType={onType} finishTyping={finishTyping} />
  );
  const plain = fields.filter((field) => !field.advanced), extra = fields.filter((field) => field.advanced);
  const ins = G.inputs(catalogue, node), outs = G.outputs(catalogue, node);
  return (
    <div className="rounded-lg border border-border bg-surface p-3.5">
      <span className={overline}>{definition.label + ((definition.phase ?? 0) > 4 ? ` · Phase ${definition.phase}` : '')}</span>
      <p className="mt-1 text-sm text-text-muted">{definition.help ?? ''}</p>
      <div className="mb-2.5 grid grid-cols-2 gap-x-3 gap-y-2.5 max-[700px]:grid-cols-1">
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="wf-node-title">Name</label>
          <input id="wf-node-title" data-node-title maxLength={60} className={fieldBox} defaultValue={node.title}
            onBlur={(event) => { const next = event.target.value.trim().slice(0, 60) || definition.label; if (next !== node.title) commit((draft) => { G.find(draft, node.id)!.title = next; }, { remount: false }); }} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="wf-node-label">Step label <small className="font-normal text-text-muted">used by API overrides</small></label>
          <input id="wf-node-label" data-node-label maxLength={40} className={cn(fieldBox, 'font-mono')} defaultValue={node.id}
            onBlur={(event) => {
              const input = event.target, next = input.value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40);
              if (!next || next === node.id) { input.value = node.id; return; }
              if (G.find(graph, next)) { announce(`Another component already uses the label ${next}.`, 'danger'); input.value = node.id; return; }
              if (commit((draft) => { G.rename(draft, node.id, next); })) onSelect(next);
            }} />
        </div>
      </div>
      <div className="mb-2.5 grid grid-cols-2 gap-x-3 gap-y-2.5 max-[700px]:grid-cols-1" data-fields>{plain.map(control)}</div>
      {extra.length > 0 && (
        <details data-advanced className="mb-3" open={advanced} onToggle={(event) => onAdvanced((event.target as HTMLDetailsElement).open)}>
          <summary className="mb-2 cursor-pointer font-semibold">Advanced settings</summary>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 max-[700px]:grid-cols-1" data-advanced-fields>{extra.map(control)}</div>
        </details>
      )}
      {ins.length > 0 && (
        <section className="mt-2.5 border-t border-border pt-2.5" data-inputs-section>
          <span className={overline}>USE FROM</span>
          {ins.map((input) => {
            const current = G.linksInto(graph, node.id, input.name), id = `wf-from-${node.id}-${input.name}`;
            const linked = (one: { node: Node; output: { name: string } }) => current.some((link) => link.from[0] === one.node.id && link.from[1] === one.output.name);
            const options = G.sources(graph, catalogue, node.id, input.name);
            const chosen = input.multiple ? '' : (() => { const one = options.find(linked); return one ? `${one.node.id}.${one.output.name}` : ''; })();
            return (
              <div key={input.name} className="my-2">
                <label htmlFor={id} className="mb-1 block text-sm font-semibold">{input.label + (input.required ? ' (required)' : '')}</label>
                <NativeSelect id={id} value={chosen} onChange={(event) => {
                  const picked = event.target.value;
                  commit((draft) => {
                    if (!input.multiple) draft.links = draft.links.filter((link) => !(link.to[0] === node.id && link.to[1] === input.name));
                    if (picked) G.connect(draft, catalogue, picked.split('.') as [string, string], [node.id, input.name]);
                  });
                }} choices={[{ value: '', label: input.multiple ? 'Add a source…' : 'No source' },
                  ...options.map((one) => ({ value: `${one.node.id}.${one.output.name}`, label: `${one.node.title} · ${one.output.label}`, disabled: input.multiple && linked(one) }))]} />
                {input.multiple && current.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {current.map((link, index) => (
                      <Button key={link.from.join('.')} variant="secondary" aria-label={`Remove ${title(link.from[0])} from ${input.label}`}
                        onClick={() => commit((draft) => { G.disconnect(draft, link.from, link.to); })}>{`${index + 1}. ${title(link.from[0])} ×`}</Button>
                    ))}
                  </div>
                )}
                {current.some((link) => link.auto) && <small className="text-xs text-text-muted" data-auto>Connected automatically; change it here.</small>}
              </div>
            );
          })}
        </section>
      )}
      {outs.length > 0 && (
        <section className="mt-2.5 border-t border-border pt-2.5" data-outputs-section>
          <span className={overline}>SEND TO</span>
          {outs.map((output) => {
            const rows = G.destinations(graph, catalogue, node.id, output.name);
            return (
              <fieldset key={output.name} className="my-2 border-0 p-0">
                <legend className="mb-1 text-sm font-semibold" data-output>{`Send ${output.label.toLowerCase()} to`}</legend>
                <div data-destinations>
                  {!rows.length && <p className="m-0 text-sm text-text-muted">No component has a matching input yet. Add one from the palette or with Add after.</p>}
                  {rows.map((row) => (
                    <label key={`${row.node.id}.${row.input.name}`} className="my-0.5 flex items-start gap-1.5 text-sm">
                      <input type="checkbox" className="mt-0.5 size-4 accent-highlight" checked={row.linked} disabled={Boolean(row.disabled)} data-destination={`${row.node.id}.${row.input.name}`}
                        onChange={(event) => commit((draft) => { if (event.target.checked) G.connect(draft, catalogue, [node.id, output.name], [row.node.id, row.input.name]); else G.disconnect(draft, [node.id, output.name], [row.node.id, row.input.name]); })} />
                      <span><strong>{row.node.title}</strong> · {row.input.label}
                        {row.disabled ? <small className="text-text-muted"> — {row.disabled}</small> : row.replaces ? <small className="text-text-muted"> — replaces {row.replaces}</small> : null}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </section>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-3">
        <label className="sr-only" htmlFor="wf-add-after-type">Component to add after this one</label>
        <NativeSelect id="wf-add-after-type" className="w-auto max-w-full" value={after} onChange={(event) => setAfter(event.target.value)}
          choices={types.filter((type) => (catalogue.components[type].inputs ?? []).length).map((type) => ({ value: type, label: catalogue.components[type].label }))} />
        <Button variant="secondary" data-add-after onClick={() => { let added = ''; if (commit((draft) => { added = G.insertAfter(draft, catalogue, node.id, after, models).id; })) onSelect(added); }}>Add after</Button>
        <Button variant="secondary" data-duplicate onClick={() => {
          let copy = '';
          if (commit((draft) => {
            const made = G.add(draft, catalogue, node.type, { at: [node.at[0] + 30, node.at[1] + 30], values: G.clone(node.values), models });
            draft.links.filter((link) => link.to[0] === node.id).forEach((link) => G.connect(draft, catalogue, link.from, [made.id, link.to[1]]));
            copy = made.id;
          })) onSelect(copy);
        }}>Duplicate</Button>
        <Button variant="danger" data-remove onClick={() => { const gone = node.title; if (commit((draft) => { G.remove(draft, node.id); })) { onSelect(null); announce(`${gone} removed. Undo restores it.`); } }}>Remove</Button>
      </div>
    </div>
  );
}
