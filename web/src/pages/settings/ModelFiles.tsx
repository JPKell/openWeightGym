import { ApiError } from '@jpkell/auth-client';
import { Alert, Button, Card, Input } from '@jpkell/ui';
import { useState } from 'react';
import { Labelled } from '../../components/Labelled';
import { NativeSelect } from '../../components/NativeSelect';
import { saveModelFiles, type ModelFiles as Found } from './api';

/**
 * Model file locations: one node's model storage path, chosen by node. The node is kept in the
 * address (`file_machine`), so Files and Hub links to `/settings#model-files` open the same card.
 * Keyed by node by its caller, so a draft never carries over to another node.
 */
export function ModelFiles({ found, choose, saved }: { found: Found; choose: (node: string) => void; saved: () => Promise<unknown> }) {
  const front = found.node === 'front';
  const [folder, setFolder] = useState(found.locations.models_folder);
  const [former, setFormer] = useState(found.locations.models_storage_folder);
  const [status, setStatus] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const showFormer = former !== '' || found.locations.models_storage_folder !== '';
  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const answer = await saveModelFiles({ node: found.node, models_folder: folder, ...(showFormer ? { models_storage_folder: former } : {}) });
      await saved();
      setStatus({ tone: 'success', text: answer.said });
    } catch (error) {
      setStatus({ tone: 'danger', text: error instanceof ApiError ? error.message : 'The locations could not be saved. Try again.' });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div id="model-files" className="scroll-mt-36">
      <Card title="Model file locations">
        <Labelled id="file-machine" label="Node" className="mb-3 max-w-sm">
          <NativeSelect id="file-machine" name="file_machine" value={found.node} onChange={(event) => choose(event.target.value)}
            choices={found.nodes.map((node) => ({ value: node.name, label: `${node.label} · ${node.state}` }))} />
        </Labelled>
        {found.error ? <p className="text-warning">{found.error}</p> : (
          <form className="grid gap-3 md:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            {found.delivery_error && <div className="md:col-span-2"><Alert tone="warning" title={`${found.node} could not apply the saved locations`}>{found.delivery_error} Check the paths and save again.</Alert></div>}
            {!found.delivery_error && found.pending && <div className="md:col-span-2"><Alert tone="info" title="Waiting for the node">Locations saved on the control node. They will be sent to {found.node} when it reconnects, and apply after its compute service restarts.</Alert></div>}
            {!found.delivery_error && !found.pending && found.offline && <div className="md:col-span-2"><Alert tone="info" title={`${found.node} is offline`}>You can save its model storage location now.</Alert></div>}
            <Labelled id="models-folder" label="Model storage path">
              <Input id="models-folder" name="models_folder" className="font-mono" value={folder} onChange={(event) => setFolder(event.target.value)} />
              <p className="text-sm text-text-muted">Every model file this node keeps, in llm, encoders, adapters, projectors, image, audio and classifier folders. Downloads go here and models load from here. {front ? 'Optional on the control node; empty disables it.' : 'A restart applies changes.'}</p>
            </Labelled>
            {showFormer && (
              <Labelled id="models-storage-folder" label="Former second model folder">
                <Input id="models-storage-folder" name="models_storage_folder" className="font-mono" value={former} onChange={(event) => setFormer(event.target.value)} />
                <p className="text-sm text-text-muted">Retired: nodes no longer keep a separate cache and library. Its folders stay usable until you clear this. Move their files into model storage on Files first.</p>
              </Labelled>
            )}
            <div className="flex flex-wrap items-center gap-3 md:col-span-2">
              <Button type="submit" variant="primary" disabled={saving}>Save file locations</Button>
              <span role="status" className={status?.tone === 'danger' ? 'text-sm text-danger' : 'text-sm text-text-muted'}>{saving ? 'Saving…' : status?.text}</span>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
