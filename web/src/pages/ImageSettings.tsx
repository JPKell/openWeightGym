import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Badge, Button, Card, PageHeader, Skeleton, Switch } from '@jpkell/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

/** `GET /api/v1/settings/image` (weightroom/app.py `image_settings_api`). */
export interface ImagePolicy { downloads: boolean; allowed: boolean; changed: boolean }

export const imageSettingsQuery = {
  queryKey: ['settings', 'image'] as const,
  queryFn: () => apiFetch<ImagePolicy>('/api/v1/settings/image'),
};

/**
 * Image settings (Settings → Media → Image settings): the platform preview policy, whether people may opt in to
 * adult Civitai previews. It applies at once; each person must still turn on their own preference on Civitai.
 */
export function ImageSettings() {
  const queryClient = useQueryClient();
  const found = useQuery(imageSettingsQuery);
  const [allowed, setAllowed] = useState(false);
  useEffect(() => { if (found.data) setAllowed(found.data.allowed); }, [found.data]);
  const save = useMutation({
    mutationFn: () => apiFetch<{ said: string }>('/api/v1/settings/image', { method: 'POST', json: { adult_previews: allowed } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['settings', 'image'] }),
  });
  const data = found.data;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <PageHeader title="Image settings" description="Manage preview policy for everyone using the console." />
      {save.isSuccess && <Alert tone="success" title={save.data.said} />}
      {save.isError && <Alert tone="danger" title={save.error instanceof ApiError ? save.error.message : 'The policy could not be saved. Try again.'} />}
      {found.isError && <Alert tone="danger" title={found.error instanceof ApiError ? found.error.message : 'Image settings could not be loaded.'} />}
      {found.isPending && <Skeleton lines={3} />}
      {data?.downloads && (
        <Card title="Preview policy" actions={data.changed ? <Badge tone="info">Changed</Badge> : undefined}>
          <form className="flex flex-col gap-3" data-setting-changed={data.changed ? 'true' : 'false'}
            onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
            <Switch id="adult-previews" label="Allow personal adult-preview opt-in" checked={allowed}
              onCheckedChange={(on) => { setAllowed(on); save.reset(); }} />
            <p className="m-0 text-sm text-text-muted">Applies immediately to Civitai previews. Each user must also enable their own preference on <a href="/civitai">Civitai</a>; both controls default off.</p>
            <div><Button type="submit" variant="primary" disabled={save.isPending}>Save image settings</Button></div>
          </form>
        </Card>
      )}
      <p className="m-0 text-text-muted">Manage model setup, workflow defaults, reference preparation, LoRAs and output limits together on <a href="/models/images">Images</a>. GPU placement and loading belong to each model's compute location.</p>
    </div>
  );
}
