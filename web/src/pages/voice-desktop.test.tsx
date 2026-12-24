import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VoiceDesktop } from './VoiceDesktop';

afterEach(cleanup);

describe('Voice desktop app', () => {
  it('offers the download and shows one platform at a time, Windows first', () => {
    render(<VoiceDesktop />);
    const download = screen.getByRole('link', { name: 'Download Voice app' });
    expect(download.getAttribute('href')).toBe('/static/LoadCoach-Voice.zip');
    expect(download.hasAttribute('download')).toBe(true);
    expect(screen.getByRole('region', { name: 'Windows setup' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Linux setup' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Windows' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Linux' }));
    expect(screen.getByRole('region', { name: 'Linux setup' }).textContent).toContain('sh Voice.command');
    expect(screen.getByText('Ubuntu dependency command')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Windows' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('says how to connect and what Hermes mode sends', () => {
    render(<VoiceDesktop />);
    expect(screen.getByRole('link', { name: 'My account' }).getAttribute('href')).toBe('/account');
    expect(screen.getByText(/the transcript is sent to Hermes/)).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Setup steps' }).querySelectorAll('a')).toHaveLength(3);
  });
});
