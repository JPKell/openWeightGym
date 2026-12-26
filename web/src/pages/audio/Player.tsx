import { Badge, Button, Input } from '@jpkell/ui';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { NativeSelect } from '../../components/NativeSelect';
import { TwoClickButton } from '../../components/TwoClickButton';
import { audioURL } from './api';
import { takeInfo, type Take } from './studio';

const FORMATS = ['wav', 'flac', 'mp3', 'opus'].map((value) => ({ value, label: value === 'opus' ? 'Opus' : value.toUpperCase() }));

/** The loudest sample in each of 1000 slices of a recording's first channel. */
function peaksOf(channel: Float32Array): number[] {
  const buckets = 1000;
  const size = Math.max(1, Math.floor(channel.length / buckets));
  return Array.from({ length: buckets }, (_, index) => {
    let most = 0;
    for (let at = index * size, end = Math.min(channel.length, at + size); at < end; at += 16) most = Math.max(most, Math.abs(channel[at]!));
    return most;
  });
}

/** The selected take's title: its prompt, the start of its script, or its file name. */
const title = (take: Take) => take.metadata?.settings?.prompt
  || take.metadata?.settings?.lines?.map((line) => line.text).join(' ').slice(0, 120) || take.filename;

/** A theme token's colour as the canvas can use it. */
function token(near: HTMLElement, name: string, fallback: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${name}, ${fallback})`;
  near.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

/**
 * The selected take: its waveform (drag to choose a region, click to seek), playback that can loop
 * the whole recording or the region, and what can be done with it. Colours come from the theme's
 * tokens and are redrawn when the theme changes.
 */
export function Player({ take, audioRef, canRepaint, showEditRange, emptyTitle, emptyHelp, format, setFormat, heading, fail, actions }: {
  take: Take | null;
  audioRef: RefObject<HTMLAudioElement | null>;
  canRepaint: boolean;
  showEditRange: boolean;
  emptyTitle: string;
  emptyHelp: string;
  format: string;
  setFormat: (format: string) => void;
  heading: ReactNode;
  fail: (why: unknown) => void;
  actions: {
    reuse: (variation: boolean) => void; editRange: (region: [number, number]) => void; favourite: () => void;
    saveTags: (tags: string[]) => void; download: () => void; share: () => void; remove: () => void;
  };
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const peaks = useRef<number[] | null>(null);
  const regionRef = useRef<[number, number] | null>(null);
  const loopRef = useRef(false);
  const frame = useRef<number | null>(null);
  const drag = useRef<{ from: number; x: number } | null>(null);
  const [region, setRegion] = useState<[number, number] | null>(null);
  const [loop, setLoop] = useState(false);
  const [startText, setStartText] = useState('0');
  const [endText, setEndText] = useState('0');
  const [tags, setTags] = useState('');
  const takeRef = useRef(take);
  takeRef.current = take;

  const duration = () => {
    const length = audioRef.current?.duration;
    return length !== undefined && Number.isFinite(length) && length > 0 ? length : takeRef.current?.seconds || 0;
  };

  function draw() {
    const wave = canvas.current;
    const context = wave?.getContext('2d');
    if (!wave || !context) return;
    wave.width = wave.clientWidth * devicePixelRatio;
    wave.height = 150 * devicePixelRatio;
    const tokens = getComputedStyle(wave);
    const length = audioRef.current?.duration || takeRef.current?.seconds || 1;
    context.fillStyle = tokens.backgroundColor;
    context.fillRect(0, 0, wave.width, wave.height);
    const chosen = regionRef.current;
    if (chosen) {
      context.fillStyle = token(wave.parentElement!, '--highlight-soft', 'rgba(13,110,253,.18)');
      context.fillRect((chosen[0] / length) * wave.width, 0, ((chosen[1] - chosen[0]) / length) * wave.width, wave.height);
    }
    if (peaks.current) {
      context.fillStyle = tokens.color;
      const middle = wave.height / 2;
      const step = wave.width / peaks.current.length;
      peaks.current.forEach((value, index) => {
        const height = Math.max(1, value * middle);
        context.fillRect(index * step, middle - height, Math.max(1, step - 0.5), height * 2);
      });
    }
    context.fillStyle = token(wave.parentElement!, '--danger', '#dc3545');
    context.fillRect(((audioRef.current?.currentTime ?? 0) / length) * wave.width, 0, Math.max(1, devicePixelRatio), wave.height);
  }

  // A new take starts with no region and the whole length; its waveform is decoded from the file.
  useLayoutEffect(() => {
    regionRef.current = null;
    setRegion(null);
    setStartText('0');
    setEndText(String(take?.seconds || 0));
    setTags((take?.tags ?? []).join(', '));
    peaks.current = null;
    const player = audioRef.current;
    if (player) { player.pause(); player.loop = loopRef.current; }
    draw();
    if (!take) return undefined;
    let current = true;
    (async () => {
      try {
        const data = await (await fetch(audioURL(take.id), { cache: 'no-store' })).arrayBuffer();
        if (!current) return;
        const context = new AudioContext();
        const decoded = await context.decodeAudioData(data);
        void context.close();
        if (current) peaks.current = peaksOf(decoded.getChannelData(0));
      } catch {
        peaks.current = null;
      }
      if (current) draw();
    })();
    return () => { current = false; };
  }, [take?.id]);
  useEffect(() => setTags((take?.tags ?? []).join(', ')), [JSON.stringify(take?.tags ?? [])]);

  // The waveform follows the window's width and the theme.
  useEffect(() => {
    const observer = new MutationObserver(() => draw());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode', 'class', 'style'] });
    addEventListener('resize', draw);
    document.addEventListener('weightroom:theme', draw);
    return () => { observer.disconnect(); removeEventListener('resize', draw); document.removeEventListener('weightroom:theme', draw); };
  }, []);

  /** Choose a region (or none), keeping the fields, looping and the waveform in step with it. */
  function choose(next: [number, number] | null) {
    regionRef.current = next;
    setRegion(next);
    setStartText(next ? next[0].toFixed(2) : '0');
    setEndText((next ? next[1] : duration()).toFixed(2));
    const player = audioRef.current;
    if (player) {
      player.loop = loopRef.current && !next;
      if (next && loopRef.current && (player.currentTime < next[0] || player.currentTime >= next[1])) player.currentTime = next[0];
    }
    draw();
  }
  function keepLooping() {
    const player = audioRef.current;
    const chosen = regionRef.current;
    if (player && !player.ended && chosen && loopRef.current && (player.currentTime >= chosen[1] || player.currentTime < chosen[0] - 0.01)) player.currentTime = chosen[0];
    draw();
  }
  function playing() {
    keepLooping();
    frame.current = audioRef.current && !audioRef.current.paused ? requestAnimationFrame(playing) : null;
  }
  const position = (clientX: number) => {
    const box = canvas.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * duration();
  };
  function typed() {
    const start = Number(startText);
    const end = Number(endText);
    const length = duration();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > length + 0.01) {
      fail(new Error('Choose a region whose end is after its start, within this recording.'));
      choose(regionRef.current);
      return;
    }
    choose([start, Math.min(end, length)]);
  }
  const owned = Boolean(take?.mine && !take.temporary);

  return (
    <>
      {heading}
      <div id="sr-empty" hidden={Boolean(take)}
        className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border p-6 text-center">
        <span id="sr-empty-title" className="font-semibold">{emptyTitle}</span>
        <span id="sr-empty-help" className="text-sm text-text-muted">{emptyHelp}</span>
      </div>
      <div id="sr-selected" hidden={!take} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-2">
          <strong id="sr-title" className="w-full text-lg">{take ? title(take) : ''}</strong>
          <span id="sr-info" className="text-sm text-text-muted">{take ? takeInfo(take) : ''}</span>
          <span id="sr-nc" hidden={take?.metadata?.commercial !== 'no'}><Badge tone="warning">Non-commercial licence</Badge></span>
        </div>
        <canvas ref={canvas} id="sr-wave" height={150} aria-label="Waveform; drag to select a region"
          className="block h-[150px] w-full cursor-crosshair touch-none rounded-sm bg-surface-sunken text-highlight"
          onPointerDown={(event) => {
            if (!take || event.button !== 0 || !duration()) return;
            drag.current = { from: position(event.clientX), x: event.clientX };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            const to = position(event.clientX);
            regionRef.current = [Math.min(drag.current.from, to), Math.max(drag.current.from, to)];
            draw();
          }}
          onPointerUp={(event) => {
            if (!drag.current) return;
            const to = position(event.clientX);
            const { from, x } = drag.current;
            drag.current = null;
            if (Math.abs(event.clientX - x) < 3) {
              if (audioRef.current) audioRef.current.currentTime = to;
              choose(null);
            } else choose([Math.min(from, to), Math.max(from, to)]);
          }}
          onPointerCancel={() => { drag.current = null; choose(regionRef.current); }} />
        <audio ref={audioRef} id="sr-audio" controls preload="metadata" className="w-full" src={take ? audioURL(take.id) : undefined}
          onTimeUpdate={keepLooping}
          onPlay={() => { if (frame.current === null) playing(); }}
          onPause={() => { if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null; }}
          onEnded={() => {
            const chosen = regionRef.current;
            if (!chosen || !loopRef.current || !audioRef.current) return;
            audioRef.current.currentTime = chosen[0];
            audioRef.current.play().catch(fail);
          }}
          onLoadedMetadata={() => choose(regionRef.current)} />
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm font-semibold">Region start (s)
            <Input id="sr-region-start" type="number" min={0} step={0.01} className="w-32" value={startText}
              onChange={(event) => setStartText(event.target.value)} onBlur={typed}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); typed(); } }} />
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold">Region end (s)
            <Input id="sr-region-end" type="number" min={0} step={0.01} className="w-32" value={endText}
              onChange={(event) => setEndText(event.target.value)} onBlur={typed}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); typed(); } }} />
          </label>
          <Button id="sr-clear-region" variant="secondary" onClick={() => choose(null)}>Clear region</Button>
          <span className="basis-full text-xs text-text-muted">Drag the waveform or enter times. With no region, Loop repeats the whole recording.</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input id="sr-loop-region" type="checkbox" className="size-4 accent-highlight" checked={loop}
              onChange={(event) => { loopRef.current = event.target.checked; setLoop(event.target.checked); choose(regionRef.current); }} />
            <span>Loop region</span>
          </label>
          <span id="sr-region" className="mr-auto text-sm text-text-muted">{region ? `Region ${region[0].toFixed(2)}–${region[1].toFixed(2)} s` : ''}</span>
          {showEditRange && (
            <Button id="sr-edit-range" variant="secondary" disabled={!region || !take?.mine || !canRepaint}
              onClick={() => { if (region) actions.editRange(region); }}>Edit this range</Button>
          )}
          <Button id="sr-reuse" variant="secondary" onClick={() => actions.reuse(false)}>Reuse settings</Button>
          <Button id="sr-variation" variant="secondary" onClick={() => actions.reuse(true)}>New variation</Button>
          <Button id="sr-favourite" variant="secondary" aria-pressed={Boolean(take?.favourite)} disabled={!owned} onClick={actions.favourite}>
            {take?.favourite ? '★ Favourite' : '☆ Favourite'}
          </Button>
          <div className="flex items-center gap-1">
            <NativeSelect id="sr-format" aria-label="Download format" className="w-24" value={format} onChange={(event) => setFormat(event.target.value)} choices={FORMATS} />
            <Button id="sr-download" variant="secondary" onClick={actions.download}>Download</Button>
          </div>
          <Button id="sr-share" variant="secondary" disabled={!owned} onClick={actions.share}>Share</Button>
          <TwoClickButton id="sr-delete" label="Delete" confirm="Delete permanently" variant="secondary" disabled={!owned} reset={take?.id} onConfirm={actions.remove} />
        </div>
        <div className="flex gap-2">
          <Input id="sr-tags" aria-label="Tags" placeholder="Tags, separated by commas" value={tags} onChange={(event) => setTags(event.target.value)} />
          <Button id="sr-save-tags" variant="secondary" disabled={!owned}
            onClick={() => actions.saveTags(tags.split(',').map((tag) => tag.trim()).filter(Boolean))}>Save tags</Button>
        </div>
        <details>
          <summary className="cursor-pointer text-sm">Settings used</summary>
          <pre id="sr-details" className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(take?.metadata?.settings ?? {}, null, 2)}</pre>
        </details>
      </div>
    </>
  );
}
