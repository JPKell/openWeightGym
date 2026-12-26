import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Button, ProgressBar } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { size } from '../format';
import { usePolling } from '../hooks/polling';
import { Table, Td, Tr } from './Table';
import { TwoClickButton } from './TwoClickButton';

/** One download as LoadCoach keeps it (`GET /api/v1/downloads`). */
export interface Download { path: string; repository: string; file: string; place: string; state: string; done: number; of?: number; speed?: number; why?: string }

/**
 * The downloads from Hugging Face, as the Jinja `downloads.html` drew them on Files and Hub: coming, waiting,
 * being checked, failed, or stopped and left half done. It asks again every two seconds; Stop takes two clicks.
 */
export function Downloads() {
  const queryClient = useQueryClient();
  const [told, setTold] = useState('');
  const found = useQuery({ queryKey: ['downloads'], queryFn: () => apiFetch<{ downloads: Download[] }>('/api/v1/downloads'), refetchInterval: usePolling(2000) });
  const act = async (one: Download, what: 'stop' | 'continue' | 'discard') => {
    try {
      const answer = await apiFetch<{ downloads: Download[] }>('/api/v1/downloads', { method: 'POST', json: { do: what, path: one.path, repository: one.repository, file: one.file, place: one.place } });
      setTold('');
      queryClient.setQueryData(['downloads'], answer);
    } catch (error) {
      setTold(error instanceof ApiError ? error.message : 'The download could not be changed. Try again.');
    }
  };
  const downloads = found.data?.downloads ?? [];
  return (
    <div id="downloads" className="mb-4">
      {told && <Alert tone="danger" title={told} />}
      {downloads.length > 0 && (
        <Table label="Downloads" head={['Coming down', 'To', 'So far', '', '']} empty="">
          {downloads.map((one) => (
            <Tr key={one.path}>
              <Td className="break-all">{one.file}<small className="block text-text-muted">{one.repository}</small></Td>
              <Td>{one.place}</Td>
              <Td className="min-w-40">
                {one.of ? <ProgressBar value={Math.floor((100 * one.done) / one.of)} label={`how much of ${one.file} has come`} tone={one.state === 'coming' ? 'highlight' : 'neutral'} /> : null}
                <small className="text-text-muted">{size(one.done)}{one.of ? ` of ${size(one.of)}` : ''}</small>
              </Td>
              <Td>
                {one.state === 'coming' ? `${size(one.speed ?? 0)} a second${one.speed && one.of ? `, ${Math.ceil((one.of - one.done) / one.speed / 60)} min left` : ''}`
                  : one.state === 'queued' ? 'Waiting for a download slot'
                    : one.state === 'checking' ? 'being checked'
                      : one.state === 'failed' ? <span className="text-danger">{one.why}</span> : 'stopped'}
              </Td>
              <Td className="whitespace-nowrap text-right">
                {['coming', 'queued'].includes(one.state) ? <TwoClickButton label="Stop" confirm="Stop this download?" variant="danger" onConfirm={() => void act(one, 'stop')} />
                  : one.state !== 'checking' ? (
                    <span className="inline-flex gap-2">
                      <Button type="button" onClick={() => void act(one, 'continue')}>Continue</Button>
                      <Button type="button" variant="danger" onClick={() => void act(one, 'discard')}>Discard</Button>
                    </span>
                  ) : null}
              </Td>
            </Tr>
          ))}
        </Table>
      )}
    </div>
  );
}
