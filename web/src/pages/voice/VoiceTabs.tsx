import { Pills } from '../../components/links';

const TABS = [
  { key: 'settings', label: 'Settings', href: '/system/voice' },
  { key: 'telephone', label: 'Telephone', href: '/system/voice/telephone' },
  { key: 'status', label: 'Status', href: '/system/voice/status' },
] as const;

/** The Voice administration pills (the Jinja `voice_tabs`): Settings, Telephone and Status. */
export function VoiceTabs({ current }: { current: (typeof TABS)[number]['key'] }) {
  return (
    <Pills label="Voice administration" items={TABS.map((tab) => ({
      label: tab.label, href: tab.href, current: tab.key === current, go: tab.key === current ? () => undefined : () => location.assign(tab.href),
    }))} />
  );
}
