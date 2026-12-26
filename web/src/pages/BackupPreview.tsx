import { apiFetch, ApiError } from '@jpkell/auth-client';
import { Alert, Card, PageHeader, Skeleton } from '@jpkell/ui';
import { useQuery } from '@tanstack/react-query';
import { shellQuery } from '../api';
import { Table, Td, Tr } from '../components/Table';
import { isoOf, size } from '../format';
import { formatInstant } from '../time';
import { More } from './settings/SettingField';

/** One backup's manifest as its owning node recorded it (`GET /api/v1/backups/{id}?node=`, `backup_preview_api`). */
export interface BackupPart {
  protection?: { encrypted?: boolean };
  verification?: { state?: string; verified_at?: number | string; counts?: Record<string, number> };
  services_to_stop?: string[];
  files?: { source: string; kind: string; size?: number; sha256: string; contains_protected_identity?: boolean }[];
  stores?: { name: string; engine: string; owning_services: string[]; server_version: string; schema_versions: unknown[]; method: string; tools: Record<string, string> }[];
  models?: { name: string; model_id: string; path: string; recovery_source?: string; present: boolean }[];
}

/** Restore preview (`/backups/{id}?node=`): what restoring this backup on its owning node would replace, from its recorded metadata. */
export function BackupPreview() {
  const identifier = decodeURIComponent(location.pathname.split('/').pop() ?? '');
  const node = new URLSearchParams(location.search).get('node') || 'front';
  const preferences = useQuery(shellQuery(location.pathname)).data?.preferences ?? {};
  const found = useQuery({
    queryKey: ['backup', identifier, node],
    queryFn: () => apiFetch<BackupPart>(`/api/v1/backups/${encodeURIComponent(identifier)}?node=${encodeURIComponent(node)}`),
  });
  const part = found.data;
  const verified = part?.verification?.verified_at;
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader title="Restore preview" description="Review the selected backup before restoring data." />
      <p className="m-0"><a href="/backups">← Backups</a> · <code>{identifier}</code></p>
      {found.isError && <Alert tone="danger" title={found.error instanceof ApiError ? found.error.message : 'The backup could not be loaded. Try again.'} />}
      {found.isPending && <Skeleton lines={6} />}
      {part && (
        <Card title={node === 'front' ? 'Control node' : node}>
          {!part.protection?.encrypted ? (
            <Alert tone="warning" title="This is a legacy unencrypted archive.">It is not counted as a protected recovery point. Protect or retire the plaintext copy after testing an encrypted replacement.</Alert>
          ) : <p className="mt-0 text-sm text-text-muted">Encrypted with age. The recorded check used a temporary key; test your offline recovery key before relying on this set.</p>}
          <div className="my-3 grid grid-cols-1 gap-3 md:grid-cols-[1fr_2fr]">
            <div><span className="text-sm text-text-muted">Verification</span><br />
              {typeof verified === 'number' ? formatInstant(isoOf(verified), preferences) : verified ?? part.verification?.state ?? 'unknown'}</div>
            <div className="min-w-0"><span className="text-sm text-text-muted">Services that must be stopped</span>
              <div className="flex flex-wrap gap-x-2">{part.services_to_stop?.length ? part.services_to_stop.map((service) => <code key={service} className="break-all">{service}</code>)
                : <span className="text-text-muted">Unavailable from this manifest.</span>}</div></div>
          </div>
          <p className="mb-1 text-sm text-text-muted">A restore would replace these files with the exact versions in the archive:</p>
          <Table label="Files a restore would replace" empty="The file list is unavailable." head={['Destination', 'Contents', 'Size', 'SHA-256']}>
            {(part.files ?? []).map((file) => (
              <Tr key={file.source}>
                <Td><code>{file.source}</code></Td>
                <Td>{file.kind}{file.contains_protected_identity && <div className="text-sm text-warning">Contains protected account recovery data</div>}</Td>
                <Td>{size(file.size)}</Td>
                <Td><code title={file.sha256}>{file.sha256.slice(0, 12)}…</code></Td>
              </Tr>
            ))}
          </Table>
          {part.verification?.counts && (
            <More summary="Isolated restore checks">
              {Object.entries(part.verification.counts).map(([name, count]) => <div key={name}>{name.replace(/_/g, ' ')} <strong>{count}</strong></div>)}
            </More>
          )}
          {part.stores?.length ? (
            <>
              <h3 className="mt-4 mb-2 text-base font-semibold">Verified database stores</h3>
              <Table label="Verified database stores" empty="No stores." head={['Store', 'Engine', 'Owners', 'Server', 'Schema streams', 'Method']}>
                {part.stores.map((store) => (
                  <Tr key={store.name}>
                    <Td><code>{store.name}</code></Td><Td>{store.engine}</Td><Td>{store.owning_services.join(', ')}</Td><Td>{store.server_version}</Td>
                    <Td>{store.schema_versions.length}</Td>
                    <Td>{store.method}<div className="text-sm text-text-muted">{Object.values(store.tools).map((version) => <div key={version}>{version}</div>)}</div></Td>
                  </Tr>
                ))}
              </Table>
            </>
          ) : null}
          {part.models?.length ? (
            <>
              <h3 className="mt-4 mb-2 text-base font-semibold">Model weights to recover separately</h3>
              <Table label="Model weights to recover separately" empty="No models." head={['Model', 'Stable ID', 'Path', 'Source', 'Present']}>
                {part.models.map((model) => (
                  <Tr key={model.model_id}>
                    <Td>{model.name}</Td><Td><code>{model.model_id}</code></Td><Td><code>{model.path}</code></Td><Td>{model.recovery_source || 'not recorded'}</Td><Td>{model.present ? 'yes' : 'no'}</Td>
                  </Tr>
                ))}
              </Table>
            </>
          ) : null}
        </Card>
      )}
      <Alert tone="info" title="This page is a preview of recorded metadata.">
        On a trusted recovery machine, authenticate and verify the encrypted archive with your offline key before staging it. Stop all affected services before replacing data; recover raw keys separately and test the restored application. <a href="/docs/data/backups#restore">Restore procedure</a>
      </Alert>
    </div>
  );
}
