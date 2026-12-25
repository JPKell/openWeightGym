import type { ComponentType } from 'react';
import { Alerts } from './pages/Alerts';
import { Apps } from './pages/Apps';
import { Chat } from './pages/Chat';
import { Components } from './pages/Components';
import { EventLog } from './pages/EventLog';
import { Fingerprints } from './pages/Fingerprints';
import { PluginLogs } from './pages/PluginLogs';
import { Reliability } from './pages/Reliability';
import { Settings } from './pages/Settings';
import { Status } from './pages/Status';
import { Telemetry } from './pages/Telemetry';
import { Usage } from './pages/Usage';
import { VoiceDesktop } from './pages/VoiceDesktop';
import { VoiceStatus } from './pages/VoiceStatus';

/**
 * The pages that have moved to React, by address. The server answers these addresses with this app
 * (weightroom/web_console.py `MIGRATED`, and `/chat/NUMBER` in weightroom/app.py); the lists move together.
 */
export const ROUTES: Record<string, ComponentType> = {
  '/alerts': Alerts,
  '/apps': Apps,
  '/chat': Chat,
  '/fingerprints': Fingerprints,
  '/log': EventLog,
  '/plugins/activity': PluginLogs,
  '/reliability': Reliability,
  '/settings': Settings,
  '/status': Status,
  '/system/components': Components,
  '/system/voice/status': VoiceStatus,
  '/telemetry': Telemetry,
  '/usage': Usage,
  '/voice/desktop': VoiceDesktop,
};

/** A conversation's own address: its number, or a temporary one's after "t". The other /chat/… pages are studios. */
export const CONVERSATION = /^\/chat\/(t?\d{1,18})$/;

/** A physical host's Telemetry page: its machine fingerprint (weightroom/web_console.py `TELEMETRY_HOST`). */
export const TELEMETRY_HOST = /^\/telemetry\/[0-9a-f]{64}$/;

/** The page for an address, or null when it has not moved (the server would not have sent this app). */
export function pageFor(path: string): ComponentType | null {
  const plain = path.replace(/\/+$/, '') || '/';
  return ROUTES[plain] ?? (CONVERSATION.test(plain) ? Chat : TELEMETRY_HOST.test(plain) ? Telemetry : null);
}
