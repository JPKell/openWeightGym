import { CodeBlock, PageHeader } from '@jpkell/ui';
import { useState } from 'react';
import { ButtonLink, ChoicePills } from '../components/links';

/** Each desktop platform the Voice app runs on, with what it needs and how to start it. */
export const PLATFORMS = [
  { id: 'windows', name: 'Windows', mark: '⊞', requirements: 'Python 3.13 with Tcl/Tk and the Python launcher', launcher: 'Voice.cmd',
    verb: 'Double-click', note: 'Include Tcl/Tk and the Python launcher when installing Python.' },
  { id: 'macos', name: 'macOS', mark: '⌘', requirements: 'Python 3.13 · universal installer', launcher: 'Voice.command',
    verb: 'Open', note: 'Allow microphone access when macOS asks.' },
  { id: 'linux', name: 'Linux', mark: '>_', requirements: 'Python 3.13 or newer, Tk, venv and PortAudio', launcher: 'sh Voice.command',
    verb: 'Run', note: 'Install the desktop dependencies using your distribution’s packages.' },
] as const;

type PlatformId = (typeof PLATFORMS)[number]['id'];

const STEPS = [
  ['01', 'Download', 'Get the app', 'vdl-guide-download'],
  ['02', 'Set up', 'Choose your platform', 'vdl-guide-install'],
  ['03', 'Connect', 'Start a conversation', 'vdl-guide-connect'],
] as const;

const step = 'scroll-mt-4 rounded-lg border border-border bg-surface-raised p-5';

/**
 * Voice desktop app (Interact → Desktop apps): the download and a three-step guide (download,
 * platform setup, connection). The app is the microphone and speakers; speech and language models
 * run on the server. The platform choice only changes which setup is shown.
 */
export function VoiceDesktop() {
  const [platform, setPlatform] = useState<PlatformId>('windows');
  return (
    <div data-voice-download data-voice-platform={platform}>
      <PageHeader title="Voice desktop app" />
      <p className="mb-5 text-text-muted">
        A short setup guide for your desktop. Prefer to get straight to it? <a href="/voice">Open Voice in your browser.</a>
      </p>
      <div className="grid items-start gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label="Setup steps" className="flex flex-col gap-2 lg:sticky lg:top-4">
          <span className="text-xs font-semibold tracking-wide text-text-muted">GETTING STARTED</span>
          {STEPS.map(([number, title, note, target]) => (
            <a key={target} href={`#${target}`} className="flex gap-3 rounded-md p-2 no-underline hover:bg-surface-sunken">
              <span className="tabular text-text-muted">{number}</span>
              <strong className="text-text">{title}<small className="block font-normal text-text-muted">{note}</small></strong>
            </a>
          ))}
          <p className="text-sm text-text-muted">Speech and language models run on your server. The desktop app is your microphone and speakers.</p>
        </nav>
        <div className="flex min-w-0 flex-col gap-5">
          <section id="vdl-guide-download" className={step} aria-labelledby="vdl-download-title">
            <h2 id="vdl-download-title" className="mb-3 text-lg font-semibold">Download &amp; extract</h2>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <strong>Voice desktop app</strong>
                <span className="mt-1 block text-sm text-text-muted">Windows · macOS · Linux / ZIP archive</span>
              </div>
              <ButtonLink primary href="/static/LoadCoach-Voice.zip" download>Download Voice app</ButtonLink>
            </div>
            <p className="text-sm text-text-muted">
              Extract the entire ZIP before opening a launcher. The included README has setup and troubleshooting instructions.
            </p>
          </section>
          <section id="vdl-guide-install" className={step} aria-labelledby="vdl-install-title">
            <h2 id="vdl-install-title" className="mb-3 text-lg font-semibold">Set up your platform</h2>
            <div className="mb-4">
              <ChoicePills label="Operating system" value={platform} onChange={setPlatform}
                items={PLATFORMS.map((one) => ({ label: one.name, value: one.id, controls: `vdl-install-${one.id}` }))} />
            </div>
            {PLATFORMS.map((one) => (
              <section key={one.id} id={`vdl-install-${one.id}`} data-platform-panel={one.id} aria-label={`${one.name} setup`} hidden={one.id !== platform}>
                <div className="mb-3 flex items-center gap-3">
                  <span aria-hidden="true" className="grid size-10 place-items-center rounded-md bg-surface-sunken font-mono">{one.mark}</span>
                  <div>
                    <h3 className="font-semibold">{one.name} setup</h3>
                    <span className="text-sm text-text-muted">Python 3.13{one.id === 'linux' ? ' or newer' : ''}</span>
                  </div>
                </div>
                <ol className="mb-3 list-decimal space-y-2 pl-6">
                  <li><strong>Install the requirements</strong><p>{one.requirements}.</p></li>
                  <li><strong>Open the extracted folder</strong><p>Keep the entire extracted package together.</p></li>
                  <li><strong>{one.verb} the launcher</strong><p><code>{one.launcher}</code></p></li>
                </ol>
                <p className="text-sm text-text-muted">{one.note}</p>
                {one.id === 'linux' && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm">Ubuntu dependency command</summary>
                    <p className="my-2 text-sm text-text-muted">For Ubuntu with Python 3.13 or newer already available:</p>
                    <CodeBlock language="sh" code="sudo apt install python3-tk python3-venv libportaudio2" />
                  </details>
                )}
              </section>
            ))}
          </section>
          <section id="vdl-guide-connect" className={step} aria-labelledby="vdl-connect-title">
            <h2 id="vdl-connect-title" className="mb-3 text-lg font-semibold">Connect to your server</h2>
            <ol className="mb-3 list-decimal space-y-2 pl-6">
              <li><strong>Server address</strong> <span>Open the app's Settings tab and enter the desktop server address provided by your administrator.</span></li>
              <li><strong>API key</strong> <span>Copy your API key from <a href="/account">My account</a>, or import its existing key file.</span></li>
              <li><strong>Start talking</strong> <span>Choose Direct or Hermes, select your microphone and speakers, save, then press Start.</span></li>
            </ol>
            <details>
              <summary className="cursor-pointer text-sm font-semibold">Account access &amp; Hermes</summary>
              <p className="mt-2 text-sm">
                Your account needs Voice access, access to the selected model and permission to load it when needed. In Hermes mode, your
                speech is transcribed, the transcript is sent to Hermes, and Hermes's text reply is synthesized back to you.
              </p>
            </details>
          </section>
        </div>
      </div>
    </div>
  );
}
