import type { ComponentType } from 'react';
import { EventLog } from './pages/EventLog';
import { Settings } from './pages/Settings';

/**
 * The pages that have moved to React, by address. The server answers these addresses with this app
 * (weightroom/web_console.py `MIGRATED`); the two lists move together.
 */
export const ROUTES: Record<string, ComponentType> = {
  '/log': EventLog,
  '/settings': Settings,
};

/** The page for an address, or null when it has not moved (the server would not have sent this app). */
export function pageFor(path: string): ComponentType | null {
  return ROUTES[path.replace(/\/+$/, '') || '/'] ?? null;
}
