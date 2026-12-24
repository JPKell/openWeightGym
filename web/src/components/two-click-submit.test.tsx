import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TwoClickSubmit } from './TwoClickSubmit';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('TwoClickSubmit', () => {
  it('sends nothing on the first click, and the form on the second', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ csrf_token: 't', user: {} }), { status: 200, headers: { 'content-type': 'application/json' } })));
    render(<TwoClickSubmit action="/control" fields={{ do: 'clear' }} label="Clear queue" confirm="Confirm clear" />);
    const form = screen.getByRole('button', { name: 'Clear queue' }).closest('form')!;
    const sent = vi.fn((event: Event) => event.preventDefault());
    form.addEventListener('submit', sent);
    fireEvent.click(screen.getByRole('button', { name: 'Clear queue' }));
    expect(sent).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('button', { name: 'Confirm clear' });
    await vi.waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
