import { useEffect, useState } from 'react';
import { api, type RunSummaryDto } from '../api';
import { Badge, Button, Card, Modal, Notice } from '../components/ui';

const TONE = { completed: 'green', failed: 'red', running: 'navy', cancelled: 'slate' } as const;

export function History({ onOpen }: { onOpen: (runId: string) => void }) {
  const [runs, setRuns] = useState<RunSummaryDto[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<RunSummaryDto | null>(null);
  const [deleteError, setDeleteError] = useState<string>();
  const load = () => api.runs.list().then(setRuns);
  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">History</h1>
        <p className="text-sm text-slate-600">Runs are kept on this computer, so a finished review can be inspected or saved again without new model calls.</p>
      </div>
      <Card>
        {runs.length === 0 ? (
          <p className="text-sm text-slate-500">No runs yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {runs.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-4 py-3">
                <button className="min-w-0 text-left" onClick={() => onOpen(r.id)}>
                  <div className="truncate text-sm font-medium text-slate-900 hover:text-navy-700">{r.title}</div>
                  <div className="text-xs text-slate-500">
                    {r.sample ? 'Bundled sample' : new Date(r.createdAt).toLocaleString()}
                    {r.provider && ` · ${r.provider}`}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-3">
                  <Badge tone={TONE[r.status]}>{r.status}</Badge>
                  {!r.sample && (
                    <button
                      className="text-xs text-slate-500 hover:text-red-700"
                      onClick={() => {
                        setDeleteError(undefined);
                        setConfirmDelete(r);
                      }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {confirmDelete && (
        <Modal title="Delete run record?" onClose={() => setConfirmDelete(null)}>
          <p className="text-sm text-slate-700">
            Delete <strong>{confirmDelete.title}</strong> from this computer? Any Excel workbooks you already saved will not be affected.
          </p>
          {deleteError && (
            <div className="mt-3">
              <Notice tone="error">{deleteError}</Notice>
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                try {
                  await api.runs.remove(confirmDelete.id);
                  setConfirmDelete(null);
                  await load();
                } catch (e) {
                  setDeleteError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
                }
              }}
            >
              Delete
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
