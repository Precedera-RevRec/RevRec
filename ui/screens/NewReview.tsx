import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import { api, type Disclosure, type DisclosureLine, type IntakeResult, type PrecederaStatusDto, type ProviderSummary, type Selection, type WorkflowDescriptor } from '../api';
import { ModelPicker } from '../components/ModelPicker';
import { Button, Card, ChatGPTMark, Field, Notice, Spinner, inputClass } from '../components/ui';

/** Today's date on this computer (not UTC), as YYYY-MM-DD. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const clean = (m: string) => m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function NewReview({
  onStarted,
  onSettings,
  onConnectionsChange,
  onSelectionChange,
}: {
  onStarted: (runId: string) => void;
  onSettings: () => void;
  onConnectionsChange?: () => void;
  /** Tells the app which providers are chosen, so the sidebar's ChatGPT plan note matches. */
  onSelectionChange?: (selection: Selection) => void;
}) {
  const [workflow, setWorkflow] = useState<WorkflowDescriptor>();
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [selection, setSelection] = useState<Selection>({});
  const [precedera, setPrecedera] = useState<PrecederaStatusDto>();
  const [useGuidance, setUseGuidance] = useState(false);
  const [intake, setIntake] = useState<IntakeResult>();
  const [busy, setBusy] = useState<'reading' | 'starting'>();
  const [fields, setFields] = useState<Record<string, string>>({ current_date: today() });
  const [disclosure, setDisclosure] = useState<Disclosure>();
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<{ name: string; data: Uint8Array }[]>([]);
  const [connectingPrecedera, setConnectingPrecedera] = useState(false);
  const [connectingChatgpt, setConnectingChatgpt] = useState(false);

  const loadProviders = useCallback(async () => {
    const [p, sel] = await Promise.all([api.providers.list(), api.providers.selection()]);
    setProviders(p);
    setSelection(sel);
  }, []);

  const loadPrecedera = useCallback(
    () =>
      api.precedera.status().then((s) => {
        setPrecedera(s);
        setUseGuidance(s.connected && s.guidanceEnabled);
      }),
    [],
  );

  useEffect(() => {
    void api.workflows.list().then((w) => setWorkflow(w[0]));
    void loadProviders();
    void loadPrecedera();
  }, [loadProviders, loadPrecedera]);

  useEffect(() => {
    void api.runs.disclose(selection, useGuidance).then(setDisclosure);
  }, [selection, useGuidance, precedera?.connected]);

  useEffect(() => {
    if (selection.analyze || selection.review) onSelectionChange?.(selection);
  }, [selection, onSelectionChange]);

  const connectPrecedera = async () => {
    setConnectingPrecedera(true);
    setError(undefined);
    try {
      const r = await api.precedera.connect();
      if (!r.ok) setError(`${r.message ?? 'Could not connect.'} You can also connect in Settings.`);
      await loadPrecedera();
      onConnectionsChange?.();
    } catch (e) {
      setError(clean((e as Error).message));
    } finally {
      setConnectingPrecedera(false);
    }
  };

  const signInChatgpt = async () => {
    setConnectingChatgpt(true);
    setError(undefined);
    try {
      const r = await api.chatgpt.signIn();
      if (!r.ok) setError(r.message ?? 'ChatGPT sign-in failed.');
      await loadProviders();
      onConnectionsChange?.();
    } catch (e) {
      setError(clean((e as Error).message));
    } finally {
      setConnectingChatgpt(false);
    }
  };

  const lineAction = async (action: NonNullable<DisclosureLine['link']>['action']) => {
    if (action === 'precedera-purchase') {
      void api.app.open('precedera-purchase');
      return;
    }
    await connectPrecedera();
  };

  const add = async (files: { name: string; data: Uint8Array }[]) => {
    if (!files.length) return;
    setBusy('reading');
    setError(undefined);
    try {
      setIntake(await api.runs.intake(files));
      setPending(files);
    } catch (e) {
      setError(clean((e as Error).message));
    } finally {
      setBusy(undefined);
    }
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    try {
      const dropped = await Promise.all([...e.dataTransfer.files].map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
      await add([...pending.filter((p) => !dropped.some((d) => d.name === p.name)), ...dropped]);
    } catch (err) {
      setError(clean((err as Error).message));
    }
  };

  const removeFile = (name: string) => {
    const rest = pending.filter((p) => p.name !== name);
    if (!rest.length) {
      setPending([]);
      setIntake(undefined);
      return;
    }
    void add(rest);
  };

  const canRun = useMemo(
    () => !!intake?.documents.length && !!disclosure?.ready && !busy && !!fields.current_date,
    [intake, disclosure, busy, fields.current_date],
  );

  const start = async () => {
    if (!intake || !workflow) return;
    setBusy('starting');
    setError(undefined);
    try {
      await api.providers.setSelection(selection);
      const { runId } = await api.runs.start({ intakeId: intake.intakeId, workflowId: workflow.id, fields, selection, useGuidance });
      onStarted(runId);
    } catch (e) {
      setError(clean((e as Error).message));
    } finally {
      setBusy(undefined);
    }
  };

  if (!workflow) return null;
  const noProviders = providers.filter((p) => p.available).length === 0;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">New contract review</h1>
          <p className="text-sm text-slate-600">{workflow.description}</p>
        </div>
        <Button variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => onStarted('sample-northwind')}>
          Open the sample
        </Button>
      </div>

      {noProviders && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="max-w-xl space-y-1">
            <div className="text-sm font-semibold text-slate-900">Run reviews on your ChatGPT plan, with no API key</div>
            <p className="text-xs leading-relaxed text-slate-600">
              Eligible requests use your ChatGPT plan&apos;s included usage and count toward its limits. Precedera does not charge for them. Prefer your own API key?{' '}
              <button className="font-medium text-navy-700 underline" onClick={onSettings}>
                Add a key in Settings
              </button>
              .
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="chatgpt" disabled={connectingChatgpt} onClick={() => void signInChatgpt()}>
              {connectingChatgpt ? <Spinner /> : <ChatGPTMark />} Continue with ChatGPT
            </Button>
            {connectingChatgpt && (
              <Button variant="ghost" onClick={() => void api.chatgpt.cancelSignIn()}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-7">
          <Card title={workflow.inputs.files.label}>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => void onDrop(e)}
              className={`flex flex-col items-center justify-center rounded-md border-2 border-dashed px-6 py-8 text-center ${dragging ? 'border-navy-600 bg-navy-50' : 'border-slate-300 bg-slate-50'}`}
            >
              <p className="text-sm font-medium text-slate-700">Drop PDF or Word files here</p>
              <p className="mt-1 text-xs text-slate-500">{workflow.inputs.files.help}</p>
              <Button
                variant="secondary"
                className="mt-3"
                onClick={async () => {
                  try {
                    const picked = await api.runs.pickFiles();
                    await add([...pending.filter((p) => !picked.some((d) => d.name === p.name)), ...picked]);
                  } catch (e) {
                    setError(clean((e as Error).message));
                  }
                }}
              >
                Browse…
              </Button>
            </div>
            {busy === 'reading' && (
              <p className="mt-3 flex items-center gap-2 text-sm text-slate-600">
                <Spinner /> Extracting text on this computer…
              </p>
            )}
            {intake && (
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                {intake.documents.map((d) => (
                  <li key={d.name} className="flex items-center justify-between py-2">
                    <span>
                      {d.name}
                      <span className="ml-2 text-xs text-slate-500">
                        {d.kind === 'pdf' ? `${d.pages} page${d.pages === 1 ? '' : 's'}` : 'Word'} · {d.characters.toLocaleString()} characters
                      </span>
                    </span>
                    <button className="text-xs text-slate-500 hover:text-red-700" onClick={() => removeFile(d.name)}>
                      Remove
                    </button>
                  </li>
                ))}
                {intake.errors.map((e) => (
                  <li key={e.name} className="flex items-center justify-between py-2 text-red-800">
                    <span>{e.message}</span>
                    <button className="text-xs text-slate-500 hover:text-red-700" onClick={() => removeFile(e.name)}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Details">
            <div className="space-y-4">
              {workflow.inputs.fields.map((f) => (
                <Field key={f.id} label={f.label} help={f.help}>
                  {f.kind === 'paragraph' ? (
                    <textarea className={`${inputClass} min-h-24`} placeholder={f.placeholder} value={fields[f.id] ?? ''} onChange={(e) => setFields({ ...fields, [f.id]: e.target.value })} />
                  ) : (
                    <input type={f.kind === 'date' ? 'date' : 'text'} className={`${inputClass} max-w-xs`} value={fields[f.id] ?? ''} onChange={(e) => setFields({ ...fields, [f.id]: e.target.value })} />
                  )}
                </Field>
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:col-span-5">
          <Card
            title="Models and guidance lookup"
            actions={
              <button className="text-xs font-medium text-navy-700 hover:underline" onClick={onSettings}>
                Edit keys
              </button>
            }
          >
            <div className="space-y-3">
              <ModelPicker label="Analyze" providers={providers} value={selection.analyze} onChange={(c) => setSelection({ ...selection, analyze: c })} showUntestedNote={false} stacked />
              <ModelPicker label="Review" providers={providers} value={selection.review} onChange={(c) => setSelection({ ...selection, review: c })} showUntestedNote={false} stacked />
              <p className="text-xs text-slate-500">The review step checks the draft against the contract. A different provider from Analyze gives a more independent check.</p>
            </div>

            <div className="mt-4 border-t border-slate-100 pt-3">
              {precedera?.connected ? (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5" checked={useGuidance} onChange={(e) => setUseGuidance(e.target.checked)} />
                  <span>Look up guidance in the Precedera Technical Library (up to eight searches, one more for an intellectual property indemnity where the contract has one, plus up to two the reviewer may ask for; each uses an inquiry unless the entries it lists are public)</span>
                </label>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-md border border-navy-100 bg-navy-50/70 p-3">
                  <div className="text-xs text-navy-900">
                    <div className="font-semibold">Precedera Technical Library</div>
                    <div className="mt-0.5 text-navy-700">
                      {connectingPrecedera ? 'Finish signing in in your browser.' : 'Interpretive US GAAP guidance. A new account includes ten inquiries at no charge.'}
                    </div>
                  </div>
                  <Button className="shrink-0 px-2.5 py-1.5 text-xs" disabled={connectingPrecedera} onClick={() => void connectPrecedera()}>
                    {connectingPrecedera && <Spinner />} Connect
                  </Button>
                </div>
              )}
            </div>

            {disclosure && (
              <div className="mt-4">
                <Notice tone={disclosure.ready ? 'info' : 'warn'}>
                  {disclosure.ready ? (
                    <ul className="list-disc space-y-1 pl-4 text-xs">
                      {disclosure.lines.map((l) => (
                        <li key={l.text} className={l.tone === 'warn' ? 'font-medium text-amber-900' : undefined}>
                          {l.text}
                          {l.link &&
                            (l.link.action === 'connect-precedera' && !precedera?.connected ? (
                              // The Connect button sits just above, so the sentence is plain text here.
                              <> {`${l.link.label}${l.link.rest}`}</>
                            ) : (
                              <>
                                {' '}
                                <button className="underline" disabled={connectingPrecedera} onClick={() => void lineAction(l.link!.action)}>
                                  {l.link.label}
                                </button>
                                {l.link.rest}
                              </>
                            ))}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-xs">{disclosure.problem}</span>
                  )}
                </Notice>
              </div>
            )}

            {error && (
              <div className="mt-3">
                <Notice tone="error">{error}</Notice>
              </div>
            )}

            <div className="mt-4">
              <Button className="w-full" disabled={!canRun} onClick={() => void start()}>
                {busy === 'starting' && <Spinner />} Run ASC 606 review
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
