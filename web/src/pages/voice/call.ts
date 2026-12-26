/**
 * A browser voice call: the microphone through the `voice-audio` worklet to the gateway's socket,
 * and replies played back on WebRTC's remote path so the browser's echo cancellation hears them.
 * The page gives what to start with and is told what happens; nothing here draws anything.
 * The gateway reserves the session and binds it to this browser with an HttpOnly cookie.
 */

/** Where the gateway's browser endpoints and the worklet live. */
export const BASE = '/voice';

/** What the page is told as a call goes. */
export interface CallEvents {
  status: (text: string) => void;
  notice: (text: string) => void;
  audioStatus: (text: string) => void;
  /** Recognised words (`partial` while still recognising) or a reply's words, for a turn. */
  message: (who: 'You' | 'Assistant', text: string, turn: number, partial?: boolean) => void;
  /** A reply was stopped, by the person or the gateway. */
  interrupted: (turn: number | null) => void;
  /** A new turn began: the next reply words start a new message. */
  turnStarted: (turn: number) => void;
  /** The gateway is listening: the call has begun. */
  ready: () => void;
  /** The call has ended (or never started) and its controls are free again. */
  closed: () => void;
  /** The microphones the browser lets this page name. */
  devices: () => void;
}

/** How a call starts: the session request and the local audio choices. */
export interface CallStart {
  request: Record<string, unknown>;
  echo: boolean;
  microphone: string;
  gain: number;
  volume: number;
}

/** What a gateway failure code means for the person. */
const FAILURES: Record<string, string> = {
  busy: 'The voice service is busy. Try again after the current call finishes.',
  unauthorized: 'Your account cannot use this voice or model.',
  unavailable: 'The speech service could not start. Check its status under System → Voice.',
  model_unavailable: 'A selected model is unavailable. Choose another model or check the voice profile.',
  speech_service_permissions: 'The speech service cannot load or hold its models. An administrator must restore its permissions.',
  invalid_options: 'Some voice settings are not supported by the selected speech engine.',
  invalid_voice: 'Choose a saved voice available to your account.',
  startup_timeout: 'The selected models did not become ready in time. Choose a smaller conversation model, or wait for active GPU work to finish.',
  mode_unavailable: 'This speech engine does not support that conversation mode.',
  invalid_profile: 'The selected speech engine is no longer configured.',
};

/** What went wrong at a stage of starting a call, and what to do about it, keeping the browser's own detail. */
export function startupFailure(stage: string, error: unknown): string {
  const failure = error as { name?: string; message?: string } | undefined;
  if (!(error instanceof DOMException) && failure?.name === 'Error') return failure.message ?? '';
  const detail = ` (Browser detail: ${failure?.name || 'Error'}${failure?.message ? `: ${failure.message}` : ''}.)`;
  const stages: Record<string, string> = {
    audio: 'This browser could not start audio processing for the call. Use a current Chrome, Edge, Firefox or Safari, close other tabs that use audio, and Start again.',
    server: 'The voice service could not be reached, or its answer could not be read. Check your connection, reload this page and Start again; if it persists, an administrator can check Voice status.',
    playback: 'This browser could not prepare call playback. Check that sound is allowed for this site and your output device is connected, then Start again.',
  };
  const microphone: Record<string, string> = {
    NotAllowedError: 'Microphone access was denied. Allow the microphone for this site from the browser\'s address bar or site settings, then Start again.',
    SecurityError: 'The browser blocked the microphone for this page. Allow the microphone for this site, then Start again.',
    NotFoundError: 'No microphone was found. Connect one, or choose another in Microphone, then Start again.',
    OverconstrainedError: 'The chosen microphone cannot provide the requested settings. Choose another microphone, or switch echo cancellation off and use headphones.',
    NotReadableError: 'The microphone could not be opened. Another application may be using it; close that application or choose another microphone.',
    NotSupportedError: 'This browser does not support the microphone settings the call needs. Try another browser, or switch echo cancellation off and use headphones.',
  };
  return (stage === 'microphone'
    ? microphone[failure?.name ?? ''] || 'The microphone could not be started. Check it is connected and allowed for this site, then Start again.'
    : stages[stage] || 'The call could not start. Please try again.') + detail;
}

/** Playback on WebRTC's remote path, which the browser's echo cancellation uses as its reference. */
interface Playback { close: () => void; setVolume: (value: number) => void }

/**
 * Keep speaker audio on WebRTC's remote playback path so it is an AEC reference. Both peers are in
 * this page: no STUN/TURN server and no external media connection.
 */
async function echoPlayback(context: AudioContext, node: AudioWorkletNode): Promise<Playback> {
  const outgoing = new RTCPeerConnection({ iceServers: [] });
  const incoming = new RTCPeerConnection({ iceServers: [] });
  const destination = context.createMediaStreamDestination();
  const player = document.createElement('audio');
  player.autoplay = true;
  player.setAttribute('playsinline', '');
  document.body.append(player);
  const close = () => {
    node.disconnect(destination);
    outgoing.close(); incoming.close();
    destination.stream.getTracks().forEach((track) => track.stop());
    player.pause(); player.srcObject = null; player.remove();
  };
  const gathered = async (peer: RTCPeerConnection) => {
    if (peer.iceGatheringState === 'complete') return;
    await new Promise<void>((resolve, reject) => {
      const changed = () => { if (peer.iceGatheringState === 'complete') { done(); resolve(); } };
      const done = () => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', changed); };
      const timer = setTimeout(() => { done(); reject(new Error('Local echo-cancellation audio connection timed out.')); }, 5000);
      peer.addEventListener('icegatheringstatechange', changed);
      changed();
    });
  };
  try {
    node.connect(destination);
    incoming.ontrack = (event) => { player.srcObject = event.streams[0] ?? null; };
    for (const track of destination.stream.getTracks()) outgoing.addTrack(track, destination.stream);
    await outgoing.setLocalDescription(await outgoing.createOffer());
    await gathered(outgoing);
    await incoming.setRemoteDescription(outgoing.localDescription!);
    await incoming.setLocalDescription(await incoming.createAnswer());
    await gathered(incoming);
    await outgoing.setRemoteDescription(incoming.localDescription!);
    await Promise.race([player.play(), new Promise((_, reject) => setTimeout(() => reject(new Error('Speaker playback could not start.')), 5000))]);
    return { close, setVolume: (value) => { player.volume = value; } };
  } catch (error) { close(); throw error; }
}

/** One voice call at a time; `start` again after `close` for another. */
export class Call {
  private socket: WebSocket | null = null;
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private microphone: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private playback: Playback | null = null;
  private muted = false;
  private live = false;
  private queueClearAck = false;
  private failure = '';
  private attempt = 0;
  private request: AbortController | null = null;
  private activeTurn: number | null = null;
  private readonly segments = new Map<number, { turn: number; samples: number; played: number }>();
  private readonly completed = new Set<number>();
  private readonly stopped = new Set<number>();
  private disposed = false;

  constructor(private readonly on: CallEvents) {}

  /** Whether the microphone is muted (silence keeps the recogniser's clock moving). */
  get isMuted() { return this.muted; }

  /** The microphones the browser lets this page name, after the first permission. */
  static async microphones(): Promise<{ id: string; name: string }[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === 'audioinput' && device.deviceId !== 'default')
      .map((device, index) => ({ id: device.deviceId, name: device.label || `Microphone ${index + 1}` }));
  }

  /** Send one control event while the socket is open. */
  private send(value: unknown) { if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(value)); }

  /** A reply's played samples; when the last segment of a finished turn has played, the call listens again. */
  private progress(event: { turn?: number; segment?: number; samples?: number }) {
    const segment = event.segment === undefined ? undefined : this.segments.get(event.segment);
    if (segment) segment.played = event.samples ?? 0;
    if (event.turn === this.activeTurn && event.turn !== undefined && this.completed.has(event.turn)
      && ![...this.segments.values()].some((one) => one.turn === event.turn && one.played < one.samples) && this.live) this.on.status('Listening');
  }

  private interrupt(turn: number | null) {
    if (turn !== null) this.stopped.add(turn);
    this.on.interrupted(turn);
  }

  /** Mute or unmute the microphone; replies keep playing. */
  toggleMute(): boolean { this.muted = !this.muted; return this.muted; }
  /** Say the person has finished speaking. */
  finish() { this.send({ type: 'input.end' }); }
  /** Stop the reply now and listen. */
  stopReply() {
    this.node?.port.postMessage({ type: 'clear' });
    this.interrupt(this.activeTurn);
    this.send({ type: 'session.cancel', interrupt: true });
    this.on.status('Listening');
  }
  setGain(value: number) { this.node?.port.postMessage({ type: 'input.gain', value }); }
  setVolume(value: number) { this.playback?.setVolume(value); }

  /** Stop microphone capture, playback and the connection. */
  async close() {
    this.attempt++;
    this.request?.abort();
    this.request = null;
    if (this.activeTurn !== null && !this.completed.has(this.activeTurn)) this.interrupt(this.activeTurn);
    this.live = false;
    this.queueClearAck = false;
    this.send({ type: 'session.cancel' });
    const socket = this.socket;
    this.socket = null;
    if (socket) { socket.onclose = socket.onerror = socket.onmessage = null; socket.close(); }
    this.microphone?.getTracks().forEach((track) => track.stop());
    this.microphone = null;
    this.playback?.close();
    this.playback = null;
    this.node?.disconnect(); this.source?.disconnect();
    this.node = null; this.source = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') await context.close();
    if (this.disposed) return;
    this.on.status('Disconnected');
    this.on.closed();
  }

  /** Leave the page: close without telling it anything more. */
  dispose() { this.disposed = true; void this.close(); }

  /** Start a call; a failure at any stage closes it and says what to do. */
  async start(choices: CallStart) {
    const attempt = ++this.attempt;
    this.request = new AbortController();
    this.failure = '';
    this.on.status('Connecting');
    this.on.notice('Preparing microphone…');
    const current = () => { if (attempt !== this.attempt || this.disposed) throw new DOMException('Call canceled', 'AbortError'); };
    let stage = 'audio';
    try {
      this.activeTurn = null; this.segments.clear(); this.completed.clear(); this.stopped.clear();
      if (!window.isSecureContext) throw new Error('Open this page over HTTPS, or on localhost. Browsers require a secure connection for the microphone.');
      const context = new AudioContext({ latencyHint: 'interactive' });
      this.context = context;
      await context.resume(); current();
      await context.audioWorklet.addModule(`${BASE}/static/audio.js`); current();
      const node = new AudioWorkletNode(context, 'voice-audio', { outputChannelCount: [1] });
      this.node = node;
      node.port.postMessage({ type: 'input.gain', value: choices.gain });
      stage = 'microphone';
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser offers no microphone access to web pages. Use a current Chrome, Edge, Firefox or Safari.');
      if (choices.echo && !navigator.mediaDevices.getSupportedConstraints().echoCancellation) {
        throw new Error('This browser does not support echo cancellation. Use a supported browser, or headphones with echo cancellation switched off.');
      }
      const captured = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: { exact: choices.echo }, noiseSuppression: choices.echo, autoGainControl: false,
        ...(choices.microphone ? { deviceId: { exact: choices.microphone } } : {}),
      } });
      if (attempt !== this.attempt || this.disposed) { captured.getTracks().forEach((track) => track.stop()); current(); }
      this.microphone = captured;
      this.on.devices();
      const actual = captured.getAudioTracks()[0]?.getSettings().echoCancellation;
      if (choices.echo && actual === false) throw new Error('The microphone did not enable echo cancellation. Try another browser or audio device.');
      this.on.audioStatus(choices.echo ? (actual ? 'Echo cancellation active · voice interruption enabled'
        : 'Echo cancellation requested; browser does not report its status · voice interruption enabled') : 'Echo cancellation off · use headphones');
      stage = 'playback';
      this.playback = await echoPlayback(context, node);
      current();
      this.playback.setVolume(choices.volume);
      this.source = context.createMediaStreamSource(captured);
      this.source.connect(node);
      node.port.onmessage = ({ data }) => {
        const m = data as { type: string; pcm?: ArrayBuffer; turn?: number; segment?: number; samples?: number };
        if (m.type === 'input' && this.live) {
          if ((this.socket?.bufferedAmount ?? 0) > 16000) { this.on.notice('Connection too slow. Reconnect and repeat your last sentence.'); void this.close(); return; }
          // Keep the recogniser's sample clock moving while muted without sending microphone samples.
          if (this.socket?.readyState === 1) this.socket.send(this.muted ? new ArrayBuffer(m.pcm!.byteLength) : m.pcm!);
        } else if (m.type === 'playback.progress' || (m.type === 'playback.cleared' && this.queueClearAck)) {
          this.send(m);
          if (m.type === 'playback.progress') this.progress(m);
        } else if (m.type === 'overload') { this.on.notice('Playback could not keep up. Please reconnect.'); void this.close(); }
      };
      stage = 'server';
      const response = await fetch(`${BASE}/browser/sessions`, {
        method: 'POST', signal: this.request.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(choices.request),
      });
      const result = await response.json() as { session_id?: string; error?: { message?: string } | string };
      current();
      if (!response.ok) {
        const reason = typeof result.error === 'string' ? result.error : result.error?.message;
        throw new Error(`The voice service could not start the call: ${reason || 'no reason was given'}. An administrator can check Voice status.`);
      }
      const connection = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${BASE}/browser/sessions/${result.session_id}/stream`);
      this.socket = connection;
      connection.binaryType = 'arraybuffer';
      this.muted = false;
      connection.onmessage = ({ data }) => {
        if (this.socket !== connection) return;
        if (data instanceof ArrayBuffer) { node.port.postMessage({ type: 'audio', pcm: data }, [data]); return; }
        const m = JSON.parse(String(data)) as { type: string; turn: number; segment: number; samples: number; text?: string; state?: string; code?: string; queue_clear_ack?: boolean };
        if (m.type === 'session.ready') {
          this.queueClearAck = m.queue_clear_ack === true;
          this.live = true;
          node.port.postMessage({ type: 'capture', on: true });
          this.on.status('Listening');
          this.on.notice('Speak naturally. You can interrupt an answer.');
          this.on.ready();
        }
        if (m.type === 'turn.started') {
          node.port.postMessage({ type: 'turn', turn: m.turn });
          if (m.turn >= 0) { this.activeTurn = m.turn; this.on.turnStarted(m.turn); this.on.status('Thinking'); }
        }
        if (m.type === 'playback.segment' && !this.stopped.has(m.turn) && !this.segments.has(m.segment)) {
          this.segments.set(m.segment, { turn: m.turn, samples: m.samples, played: 0 });
          node.port.postMessage({ ...m, type: 'segment' });
          this.on.status('Speaking');
          if (m.text && m.turn >= 0) this.on.message('Assistant', m.text, m.turn);
        }
        if (m.type === 'playback.clear') { node.port.postMessage({ type: 'clear', turn: m.turn }); this.interrupt(m.turn); this.on.status('Listening'); }
        if (m.type === 'transcript.partial') this.on.message('You', m.text ?? '', m.turn, true);
        if (m.type === 'transcript.final') this.on.message('You', m.text ?? '', m.turn);
        if (m.type === 'turn.completed' && this.live) { this.completed.add(m.turn); this.progress({ turn: m.turn }); }
        if (m.type === 'session.state') this.on.status((m.state ?? '').replaceAll('_', ' '));
        if (m.type === 'session.error') {
          this.failure = FAILURES[m.code ?? ''] || 'The turn could not finish. Please try again or reconnect.';
          this.on.notice(this.failure);
        }
      };
      connection.onclose = async (event) => {
        if (this.socket !== connection) return;
        const reason = this.failure || (event.code === 1008 ? 'The call was refused or its sign-in expired. Reload this page and try again.' : 'The voice connection ended. You can reconnect.');
        await this.close();
        this.on.notice(reason);
      };
      connection.onerror = () => { if (this.socket === connection) this.on.notice('The voice connection could not be opened. Please reconnect.'); };
    } catch (error) {
      if (attempt !== this.attempt || this.disposed) return;
      await this.close();
      this.on.notice(startupFailure(stage, error));
    }
  }
}
