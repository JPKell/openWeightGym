import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, EmptyState, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { shellQuery } from '../api';
import { More } from './settings/SettingField';
import type { SettingsSection } from './settings/api';
import { SectionCard, useSectionSaves } from './settings/Sections';

interface AudioFound {
  section: SettingsSection | null;
  nodes: { name: string; label: string; available: boolean; why: string }[];
  may_restart: boolean;
}

/**
 * Audio settings (System → Audio): the default models offered on the music, sound and speech pages, each chosen
 * from the installed models of its kind (or the first available), and whether each node's audio runtime is there.
 * Saved through the shared settings sections; personal choices stay under My account → Audio.
 */
export function AudioSettings() {
  const queryClient = useQueryClient();
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({ queryKey: ['audio-settings'], queryFn: () => apiFetch<AudioFound>('/api/v1/system/audio') });
  const saves = useSectionSaves({ refetch: () => queryClient.invalidateQueries({ queryKey: ['audio-settings'] }) });
  const data = found.data;
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <PageHeader title="Audio settings" description="Choose the default models offered on music, sound and speech pages." />
      {found.isError && <Alert tone="danger" title="Audio settings could not be loaded">{found.error instanceof ApiError ? found.error.message : 'Try again in a moment.'}</Alert>}
      {found.isPending && <Skeleton lines={5} />}
      {data && (
        <>
          {data.section ? (
            <>
              <SectionCard section={data.section} saves={saves} mayRestart={data.may_restart} preferences={preferences} />
              <p className="m-0 text-sm text-text-muted">Applies immediately to new requests. Personal choices remain available under My account → Audio.</p>
            </>
          ) : <EmptyState title="No audio services" description="Turn on music, sounds or speech in Platform services to choose their default models." />}
          <More summary="Runtime availability">
            <ul className="m-0">
              {data.nodes.length ? data.nodes.map((node) => (
                <li key={node.name}>{node.label}: {node.available ? 'audio.cpp available' : node.why}</li>
              )) : <li>No node answered.</li>}
            </ul>
          </More>
        </>
      )}
    </div>
  );
}
