import { describe, expect, it } from 'vitest';
import { apiAddress, bounded, marked, messageParts } from './api';

describe('docs helpers', () => {
  it('maps a page to its API address, leaving out empty values', () => {
    expect(apiAddress('/docs/web-app/chat')).toBe('/api/v1/docs/web-app/chat');
    expect(apiAddress('/docs', { q: 'a b', scope: '' })).toBe('/api/v1/docs?q=a+b');
  });

  it('marks every search term in an excerpt as text', () => {
    expect(marked('Press Shift+Enter for a line', 'shift+enter line')).toEqual([
      { text: 'Press ', match: false }, { text: 'Shift+Enter', match: true }, { text: ' for a ', match: false }, { text: 'line', match: true },
    ]);
    expect(marked('<b>x</b>', '')).toEqual([{ text: '<b>x</b>', match: false }]);
  });

  it('keeps only bounded text messages', () => {
    const rows = bounded([{ role: 'system', content: 'no' }, { role: 'user', content: 'x'.repeat(7000) }, { role: 'assistant', content: 3 }, null]);
    expect(rows).toEqual([{ role: 'user', content: 'x'.repeat(6000) }]);
    expect(bounded('nope')).toEqual([]);
    expect(bounded(Array.from({ length: 20 }, (_, index) => ({ role: 'user', content: String(index) })))).toHaveLength(12);
  });

  it('links only local documentation paths in a remembered answer', () => {
    expect(messageParts('See [Chat](/docs/web-app/chat#x), [/docs/api] and [bad](javascript:alert(1)).')).toEqual([
      { text: 'See ' }, { text: 'Chat', href: '/docs/web-app/chat#x' }, { text: ', ' }, { text: 'Source', href: '/docs/api' },
      { text: ' and [bad](javascript:alert(1)).' },
    ]);
  });
});
