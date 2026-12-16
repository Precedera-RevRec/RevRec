import { useCallback, useEffect, useState } from 'react';
import { api, type PrecederaStatusDto, type ProviderSummary, type RunDetailDto, type RunStepStatus, type Selection, type WorkflowDescriptor } from '../api';
import { ModelPicker } from '../components/ModelPicker';
import { Badge, Button, Card, Notice, Spinner, inputClass } from '../components/ui';

const STATUS_ICON: Record<RunStepStatus, string> = { pending: '○', running: '', done: '✓', skipped: '–', failed: '✕' };
type TabId = 'overview' | 'pos' | 'price' | 'quotes' | 'open' | 'guidance';

/** Whole dollars, negatives in parentheses, the same format as the workbook. */
const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencySign: 'accounting', maximumFractionDigits: 0 }).format(n);
const orDash = (v: string | null | undefined) => (v && v.trim() ? v : '—');

/** Conclusion status badge colors: the same four statuses the workbook shows. */
const STATUS_TONE: Record<string, 'green' | 'amber' | 'red' | 'slate'> = { Supported: 'green', Conditional: 'amber', Unresolved: 'red', 'Not applicable': 'slate' };
const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status] ?? 'slate'}>{status}</Badge>;

/** What the guidance KPI says for each lookup outcome. */
function guidanceKpi(g: { status: string; entries: number }): { text: string; good: boolean } {
  switch (g.status) {
    case 'used':
      return { text: `${g.entries} library entr${g.entries === 1 ? 'y' : 'ies'}`, good: true };
    case 'partial':
      return { text: `${g.entries} entr${g.entries === 1 ? 'y' : 'ies'} (partial)`, good: false };
    case 'none_needed':
      return { text: 'No search needed', good: true };
    case 'no_results':
      return { text: 'No matching entries', good: false };
    case 'failed':
      return { text: 'Lookup failed', good: false };
    default:
      return { text: 'Not used', good: false };
  }
}

/** How an excluded transaction price component is labeled, by why it is excluded. */
function excludedLabel(constraint: string): string {
  if (constraint.startsWith('Allocated to distinct periods')) return 'By period';
  if (constraint === 'Fully constrained') return 'Constrained';
  return 'Excluded';
}

export function RunView({
  runId,
  onSettings,
  onBack,
  onConnectionsChange,
}: {
  runId: string;
  onSettings: () => void;
  onBack: () => void;
  onConnectionsChange?: () => void;
}) {
  const [run, setRun] = useState<RunDetailDto>();
  const [workflow, setWorkflow] = useState<WorkflowDescriptor>();
  const [live, setLive] = useState<Record<string, { status?: RunStepStatus; note?: string }>>({});
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ tone: 'ok' | 'error'; text: string }>();
  const [switching, setSwitching] = useState(false);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [selection, setSelection] = useState<Selection>({});
  const [tab, setTab] = useState<TabId>('overview');
  const [quoteDoc, setQuoteDoc] = useState('all');
  const [quoteQuery, setQuoteQuery] = useState('');
  const [connectingPrecedera, setConnectingPrecedera] = useState(false);
  const [precedera, setPrecedera] = useState<PrecederaStatusDto>();
  const [actionError, setActionError] = useState<string>();

  const load = useCallback(() => api.runs.get(runId).then(setRun), [runId]);

  useEffect(() => {
    setLive({});
    setSaveMsg(undefined);
    setActionError(undefined);
    setTab('overview');
    void load();
    void api.workflows.list().then((w) => setWorkflow(w[0]));
    void api.precedera.status().then(setPrecedera);
    return api.runs.onProgress((e) => {
      if (e.runId !== runId) return;
      if (e.stepId === '*') void load();
      else setLive((m) => ({ ...m, [e.stepId]: { status: e.status ?? m[e.stepId]?.status, note: e.note ?? m[e.stepId]?.note } }));
    });
  }, [runId, load]);

  if (!run || !workflow) return null;

  const stepStatus = (id: string): RunStepStatus => live[id]?.status ?? run.steps[id]?.status ?? (run.status === 'completed' ? 'skipped' : 'pending');
  const buildStatus: RunStepStatus = live.build?.status ?? (run.status === 'completed' ? 'done' : run.error?.stepId === 'build' ? 'failed' : 'pending');
  const steps = workflow.steps;
  const running = run.status === 'running';
  const preview = run.result?.preview;

  const save = async () => {
    setSaving(true);
    setSaveMsg(undefined);
    try {
      const r = await api.runs.saveWorkbook(runId);
      if (r.saved) setSaveMsg({ tone: 'ok', text: `Saved to ${r.path}` });
      else if (r.message) setSaveMsg({ tone: 'error', text: r.message });
    } catch (e) {
      setSaveMsg({ tone: 'error', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const resume = async (sel?: Selection) => {
    setActionError(undefined);
    try {
      setLive({});
      await api.runs.resume(runId, sel);
      setSwitching(false);
      await load();
    } catch (e) {
      setActionError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  const connectPrecedera = async () => {
    setConnectingPrecedera(true);
    setActionError(undefined);
    try {
      const r = await api.precedera.connect();
      if (!r.ok) setActionError(`${r.message ?? 'Could not connect.'} You can also connect in Settings.`);
      setPrecedera(await api.precedera.status());
      onConnectionsChange?.();
    } catch (e) {
      setActionError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setConnectingPrecedera(false);
    }
  };

  const tp = preview?.transactionPrice;
  const countedPos = preview?.performanceObligations.filter((po) => po.counted).length ?? 0;
  const PRIORITY_TONE: Record<string, 'red' | 'amber' | 'navy' | 'slate'> = { Blocking: 'red', 'Material judgment': 'amber', Confirmation: 'navy', Administrative: 'slate' };
  const PRIORITY_ORDER = ['Blocking', 'Material judgment', 'Confirmation', 'Administrative'];
  const openItems = [...(preview?.openItems ?? [])].sort((x, y) => PRIORITY_ORDER.indexOf(x.priority) - PRIORITY_ORDER.indexOf(y.priority));
  const stepNotes = steps.filter((s) => stepStatus(s.id) !== 'skipped' && (live[s.id]?.note ?? run.steps[s.id]?.notes?.at(-1))).length;

  const stepList = (
    <ol className="space-y-1.5 text-sm">
      {steps.map((s) => {
        const st = stepStatus(s.id);
        const note = live[s.id]?.note ?? run.steps[s.id]?.notes?.at(-1) ?? run.steps[s.id]?.error;
        return (
          <li key={s.id} className="flex items-start gap-2.5">
            <span className={`mt-0.5 w-4 text-center ${st === 'failed' ? 'text-red-600' : st === 'done' ? 'text-emerald-600' : 'text-slate-400'}`}>
              {st === 'running' ? <Spinner /> : STATUS_ICON[st]}
            </span>
            <span className={st === 'skipped' ? 'text-slate-400' : ''}>
              {s.label}
              {s.requires === 'guidance' && st === 'skipped' && <span className="ml-1 text-xs">(guidance lookup not used)</span>}
              {note && st !== 'skipped' && <span className="block text-xs text-slate-500">{note}</span>}
            </span>
          </li>
        );
      })}
      <li className="flex items-start gap-2.5">
        <span className={`mt-0.5 w-4 text-center ${buildStatus === 'failed' ? 'text-red-600' : buildStatus === 'done' ? 'text-emerald-600' : 'text-slate-400'}`}>
          {buildStatus === 'running' ? <Spinner /> : STATUS_ICON[buildStatus]}
        </span>
        <span>Building workbook</span>
      </li>
    </ol>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-1 flex items-center gap-2">
            <button className="text-xs font-medium text-navy-700 hover:underline" onClick={onBack}>
              ← History
            </button>
            {run.sample && <Badge tone="navy">Sample · fictional contract · no model calls</Badge>}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{run.result?.customer || run.title}</h1>
          <p className="text-sm text-slate-600">
            {run.documents.join(' · ')}
            {run.provider && !run.sample && <span className="ml-2 text-slate-400">({run.provider})</span>}
          </p>
        </div>
        {run.result && (
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <Button disabled={saving} onClick={() => void save()}>
              {saving && <Spinner />} Save Excel workbook…
            </Button>
            <span className="max-w-[17rem] text-right text-xs text-slate-500">A first draft for professional review. Reviewer columns are left blank for you.</span>
          </div>
        )}
      </div>

      {saveMsg && <Notice tone={saveMsg.tone === 'ok' ? 'ok' : 'error'}>{saveMsg.text}</Notice>}
      {actionError && <Notice tone="error">{actionError}</Notice>}

      {!run.sample && run.status !== 'completed' && (
        <Card title="Progress">
          {stepList}
          {running && (
            <div className="mt-4">
              <Button variant="secondary" onClick={() => void api.runs.cancel(runId)}>
                Cancel
              </Button>
            </div>
          )}
        </Card>
      )}

      {run.error && !running && (
        <Notice tone="error">
          <p className="font-medium">{run.error.message}</p>
          <p className="mt-1 text-xs">Completed steps are kept. Resuming repeats only what did not finish.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void resume()}>Resume</Button>
            {run.error.suggestSwitch && (
              <Button
                variant="secondary"
                onClick={async () => {
                  setProviders(await api.providers.list());
                  setSelection(await api.providers.selection());
                  setSwitching(true);
                }}
              >
                Switch provider and resume
              </Button>
            )}
            {run.error.kind === 'usage_limit' && (
              <Button variant="secondary" onClick={() => void api.app.open('chatgpt-usage')}>
                Manage usage
              </Button>
            )}
            {['bad_key', 'missing_scope', 'sign_in_required'].includes(run.error.kind) && (
              <Button variant="ghost" onClick={onSettings}>
                Open Settings
              </Button>
            )}
          </div>
        </Notice>
      )}

      {switching && (
        <Card title="Resume with another provider">
          <div className="space-y-3">
            <ModelPicker label="Analyze" providers={providers} value={selection.analyze} onChange={(c) => setSelection({ ...selection, analyze: c })} />
            <ModelPicker label="Review" providers={providers} value={selection.review} onChange={(c) => setSelection({ ...selection, review: c })} />
            <p className="text-xs text-slate-500">The remaining steps send the contract text to the provider you choose here.</p>
            <div className="flex gap-2">
              <Button disabled={!selection.analyze?.model || !selection.review?.model} onClick={() => void resume(selection)}>
                Resume
              </Button>
              <Button variant="ghost" onClick={() => setSwitching(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </Card>
      )}

      {run.formatWarning && <Notice tone="warn">{run.formatWarning}</Notice>}

      {run.result && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-xs text-slate-500">Transaction price</div>
              {tp && tp.total !== null ? (
                <div className="mt-0.5 text-lg font-semibold text-slate-900">{money(tp.total)}</div>
              ) : (
                <div className="mt-0.5 text-sm font-semibold text-slate-900">{tp ? tp.status : '—'}</div>
              )}
              {tp && tp.total !== null && tp.status !== 'Determined' && <div className="text-xs text-slate-500">{tp.pendingSplit ? 'Whole arrangement; ASC 606 share pending' : tp.status}</div>}
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-xs text-slate-500">Performance obligations</div>
              <div className="mt-0.5 text-lg font-semibold text-slate-900">{run.result.performanceObligations}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-xs text-slate-500">Source quotes verified</div>
              <div className={`mt-0.5 text-lg font-semibold ${run.result.quotesVerified === run.result.quotesTotal ? 'text-emerald-700' : 'text-amber-700'}`}>
                {run.result.quotesVerified} of {run.result.quotesTotal}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-xs text-slate-500">Review</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-900">
                {{ no_findings: 'No findings', findings: 'Corrections applied', review_failed: 'Not reviewed' }[run.result.reviewStatus] ?? run.result.reviewStatus}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-xs text-slate-500">Guidance lookup</div>
              <div className={`mt-0.5 text-sm font-semibold ${guidanceKpi(run.result.guidance).good ? 'text-emerald-700' : 'text-amber-700'}`}>{guidanceKpi(run.result.guidance).text}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
              <div className="text-xs text-slate-500">Conclusions</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-900">
                {preview ? (
                  <>
                    {preview.statusCounts.Supported ?? 0} supported
                    {(preview.statusCounts.Conditional ?? 0) > 0 && <span className="text-amber-700"> · {preview.statusCounts.Conditional} conditional</span>}
                    {(preview.statusCounts.Unresolved ?? 0) > 0 && <span className="text-red-700"> · {preview.statusCounts.Unresolved} unresolved</span>}
                  </>
                ) : (
                  '—'
                )}
              </div>
            </div>
          </div>

          {run.usage && (
            <p className="text-xs text-slate-500">
              Precedera library: this run used {run.usage.inquiriesUsed} inquir{run.usage.inquiriesUsed === 1 ? 'y' : 'ies'}.{' '}
              {run.usage.account?.replace(/^Account:\s*/, 'Balance: ')}
            </p>
          )}

          {run.result.quotesVerified < run.result.quotesTotal && (
            <Notice tone="warn">
              {run.result.quotesTotal - run.result.quotesVerified} quote(s) could not be found word for word in the documents. The workbook keeps those conclusions, marks them Not found on the Source Quotes tab and lists them under open items.
            </Notice>
          )}
          {preview && preview.checks.some((c) => c.severity === 'error') && (
            <Notice tone="warn">
              {preview.checks.filter((c) => c.severity === 'error').length} item(s) in this draft contradict each other and need correcting before you rely on it. They are listed under
              Assumptions &amp; open items on this screen; they are not in the workbook.
            </Notice>
          )}
          {run.result.guidance.notice && (
            <Notice tone="warn">
              {run.result.guidance.notice}
              {/no inquiries/.test(run.result.guidance.notice) && (
                <button className="ml-1 underline" onClick={() => void api.app.open('precedera-purchase')}>
                  Buy inquiries
                </button>
              )}
            </Notice>
          )}

          {preview && (
            <>
              <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200">
                {(
                  [
                    ['overview', 'Summary'],
                    ['pos', `Obligations (${countedPos})`],
                    ['price', 'Transaction price'],
                    ['quotes', `Quotes (${run.result.quotesVerified}/${run.result.quotesTotal})`],
                    ['open', `Assumptions & open items (${preview.assumptions.length + preview.openItems.length + preview.checks.length})`],
                    ['guidance', 'Guidance notes'],
                  ] as [TabId, string][]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setTab(id)}
                    className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${tab === id ? 'border-navy-800 text-navy-800' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === 'overview' && (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                  <div className="space-y-5 lg:col-span-2">
                    <Card title="Executive summary">
                      <p className="text-sm leading-relaxed text-slate-700">{preview.executiveSummary || 'No executive summary returned.'}</p>
                    </Card>
                    <Card title="Scope (ASC 606-10-15)">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <Badge tone={preview.scope.conclusion === 'Within ASC 606' ? 'navy' : 'amber'}>{preview.scope.conclusion}</Badge>
                        <StatusBadge status={preview.scope.status} />
                      </div>
                      <p className="text-sm text-slate-700">{preview.scope.basis}</p>
                      {preview.scope.customerBasis && <p className="mt-2 text-xs text-slate-500">Customer: {preview.scope.customerBasis}</p>}
                      {preview.scope.otherGuidance.length > 0 && (
                        <ul className="mt-3 space-y-2 text-xs">
                          {preview.scope.otherGuidance.map((g) => (
                            <li key={g.component} className="rounded-md bg-amber-50/60 p-3">
                              <div className="font-semibold text-slate-900">
                                {g.component} · <span className="font-medium text-amber-800">{g.guidance}</span>
                              </div>
                              <p className="mt-1 text-slate-700">{g.basis}</p>
                              <p className="mt-1 text-slate-600">Separation: {g.separation}</p>
                              <p className="mt-1 text-slate-600">Not covered by this review: {g.remainingWork}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Card>
                  </div>
                  <Card title="Key contract terms">
                    <dl className="space-y-3 text-xs">
                      <div>
                        <dt className="text-slate-500">Vendor</dt>
                        <dd className="mt-0.5 font-medium text-slate-900">{orDash(preview.vendor)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Arrangement ID</dt>
                        <dd className="mt-0.5 font-mono font-medium text-slate-900">{orDash(preview.arrangementId)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Stated term</dt>
                        <dd className="mt-0.5 font-medium text-slate-900">{orDash(preview.statedTerm)}</dd>
                        {preview.enforceableTerm && preview.enforceableTerm !== preview.statedTerm && (
                          <dd className="mt-1 text-xs text-slate-600">Enforceable term (25-3): {preview.enforceableTerm}</dd>
                        )}
                      </div>
                      <div>
                        <dt className="text-slate-500">Payment terms</dt>
                        <dd className="mt-0.5 text-slate-700">{orDash(preview.paymentTerms)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Renewal</dt>
                        <dd className="mt-0.5 text-slate-700">{orDash(preview.renewalTerms)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Termination</dt>
                        <dd className="mt-0.5 text-slate-700">{orDash(preview.terminationTerms)}</dd>
                      </div>
                    </dl>
                  </Card>
                </div>
              )}

              {tab === 'pos' && (
                <Card>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <tr>
                          <th className="py-2 pr-4">PO</th>
                          <th className="py-2 pr-4">Obligation &amp; measure</th>
                          <th className="py-2 pr-4">Pattern</th>
                          <th className="py-2 pr-4">Status</th>
                          <th className="py-2 pr-4">Period</th>
                          <th className="py-2 pr-4 text-right">Allocated{preview.transactionPrice.allocation.provisional ? ' (provisional)' : ''}</th>
                          <th className="py-2">Citation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.performanceObligations.map((po) => (
                          <tr key={po.poNumber} className="align-top">
                            <td className="whitespace-nowrap py-3 pr-4 font-semibold text-navy-800">PO {po.poNumber}</td>
                            <td className="py-3 pr-4">
                              <div className={po.counted ? 'font-medium text-slate-900' : 'font-medium text-slate-500'}>
                                {po.name}
                                {po.occurrences !== 1 && (
                                  <span className="ml-1.5 font-normal text-slate-500">
                                    {po.occurrences === null ? 'per delivery; count to be entered' : `× ${po.occurrences}`}
                                    {po.occurrenceNote ? ` (${po.occurrenceNote})` : ''}
                                  </span>
                                )}
                              </div>
                              {po.classification !== 'Identified' && (
                                <div className="mt-1">
                                  <Badge tone={po.counted ? 'amber' : 'slate'}>{po.counted ? po.classification : `${po.classification}: not counted`}</Badge>
                                </div>
                              )}
                              <div className="mt-0.5 text-xs text-slate-500">{po.measureOfProgress}</div>
                            </td>
                            <td className="py-3 pr-4">
                              <Badge tone={po.pattern === 'Over time' ? 'navy' : po.pattern === 'Point in time' ? 'amber' : 'slate'}>{po.pattern}</Badge>
                              {po.pattern === 'Over time' && <div className="mt-1 text-xs text-slate-500">{po.progressMethod}</div>}
                            </td>
                            <td className="py-3 pr-4">
                              <StatusBadge status={po.status} />
                            </td>
                            <td className="py-3 pr-4 font-mono text-xs text-slate-700">
                              {po.pattern === 'Material right' && !po.periodStart && !po.periodEnd ? (
                                <span className="font-sans">On transfer or expiry</span>
                              ) : (
                                <>
                                  {orDash(po.periodStart)} → {orDash(po.periodEnd)}
                                </>
                              )}
                            </td>
                            <td className="whitespace-nowrap py-3 pr-4 text-right font-mono text-xs text-slate-700">{po.allocated !== null ? money(po.allocated) : po.counted ? '—' : ''}</td>
                            <td className="py-3 text-xs text-slate-600">{po.sourceCitation}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              )}

              {tab === 'price' && (
                <Card title={`Transaction price (${preview.transactionPrice.totalNote})`}>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <tr>
                          <th className="py-2 pr-4">Component</th>
                          <th className="py-2 pr-4 text-right">Amount</th>
                          <th className="py-2">Basis</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.transactionPrice.components.map((c) => (
                          <tr key={c.component}>
                            <td className="py-2.5 pr-4">
                              <div className="font-medium text-slate-900">{c.component}</div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                                {c.constraint !== 'n/a' && <span>{c.constraint}</span>}
                                {c.status !== 'Supported' && <StatusBadge status={c.status} />}
                              </div>
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono">
                              {c.includedInTotal ? (c.amount === null ? <span className="font-sans text-xs text-slate-500">{c.rate ?? 'Not quantified'}</span> : money(c.amount)) : <span className="text-slate-400">
                                  {c.amount !== null ? `${money(c.amount)} · ` : c.rate ? `${c.rate} · ` : ''}
                                  <span className="font-sans text-xs">{excludedLabel(c.constraint)}</span>
                                </span>}
                            </td>
                            <td className="py-2.5 text-xs text-slate-600">{c.basis}</td>
                          </tr>
                        ))}
                        <tr>
                          <td className="py-2.5 pr-4 font-semibold text-slate-900">Transaction price</td>
                          <td className="py-2.5 pr-4 text-right font-mono font-semibold">
                            {preview.transactionPrice.total !== null ? money(preview.transactionPrice.total) : <span className="font-sans text-sm">{preview.transactionPrice.status === 'Unit pricing only' ? 'Rates only' : 'Not determined'}</span>}
                          </td>
                          <td className="py-2.5 text-xs text-slate-500">
                            {preview.transactionPrice.status}
                            {preview.transactionPrice.total !== null
                              ? preview.transactionPrice.pendingSplit
                                ? ': arrangement consideration; the ASC 606 share is not yet separated'
                                : preview.transactionPrice.status === 'Partially quantified'
                                ? ': amounts quantified to date'
                                : ': sum of the components included in the total'
                              : preview.transactionPrice.quantified !== 0
                                ? `: components quantified so far ${money(preview.transactionPrice.quantified)} (not a total)`
                                : ''}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 text-xs lg:grid-cols-2">
                    <div>
                      <div className="font-semibold text-slate-900">Allocation: {preview.transactionPrice.allocation.approach}</div>
                      <p className="mt-1 text-slate-600">{preview.transactionPrice.allocation.basis}</p>
                    </div>
                    <div>
                      <div className="flex items-center gap-2 font-semibold text-slate-900">
                        Significant financing component <StatusBadge status={preview.financing.status} />
                      </div>
                      <p className="mt-1 text-slate-700">{preview.financing.conclusion}</p>
                      <p className="mt-1 text-slate-600">{preview.financing.basis}</p>
                    </div>
                  </div>
                </Card>
              )}

              {tab === 'quotes' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <select className={`${inputClass} max-w-xs`} value={quoteDoc} onChange={(e) => setQuoteDoc(e.target.value)}>
                      <option value="all">All documents ({preview.quoteChecks.length})</option>
                      {run.documents.map((doc) => (
                        <option key={doc} value={doc}>
                          {doc}
                        </option>
                      ))}
                    </select>
                    <input className={`${inputClass} max-w-xs`} placeholder="Filter quotes or refs…" value={quoteQuery} onChange={(e) => setQuoteQuery(e.target.value)} />
                  </div>
                  <div className="space-y-2.5">
                    {preview.quoteChecks
                      .filter((q) => (quoteDoc === 'all' || (q.matchedDocument ?? q.document) === quoteDoc) && (!quoteQuery || q.quote.toLowerCase().includes(quoteQuery.toLowerCase()) || q.ref.toLowerCase().includes(quoteQuery.toLowerCase())))
                      .map((q, idx) => (
                        <div key={`${q.ref}-${idx}`} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-700">
                              <Badge tone="navy">{q.ref}</Badge> <span className="ml-1.5">{q.matchedDocument ?? q.document}</span> {q.location && <span className="text-slate-400">· {q.location}</span>}
                            </span>
                            <Badge tone={q.status === 'verified' ? 'green' : 'amber'}>{q.status === 'verified' ? 'Verified' : 'Not found'}</Badge>
                          </div>
                          <blockquote className="border-l-2 border-navy-100 pl-3 text-sm italic text-slate-700">&ldquo;{q.quote}&rdquo;</blockquote>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {tab === 'open' && (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  {preview.checks.length > 0 && (
                    <div className="lg:col-span-2">
                      <Card title={`To correct before relying on this draft (${preview.checks.length})`}>
                        <p className="mb-3 text-xs text-slate-500">Two parts of the draft say different things. The app found these by checking the draft against itself and could not settle them; they are shown here only, not in the workbook.</p>
                        <ul className="space-y-2 text-xs">
                          {preview.checks.map((c, i) => (
                            <li key={`${c.code}-${i}`} className="flex items-start gap-2 rounded-md bg-slate-50 p-3">
                              <span className="text-slate-700">
                                <span className="font-semibold text-slate-900">{c.where}.</span> {c.message}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </Card>
                    </div>
                  )}
                  <Card title={`Open items (${preview.openItems.length})`}>
                    <ul className="space-y-3 text-xs">
                      {openItems.map((o) => (
                        <li key={o.ref} className="rounded-md bg-slate-50 p-3">
                          <div className="mb-1 flex items-center justify-between font-semibold text-navy-800">
                            <span>
                              {o.ref} · {o.affects}
                            </span>
                            <Badge tone={PRIORITY_TONE[o.priority] ?? 'slate'}>{o.priority}</Badge>
                          </div>
                          <p className="text-slate-700">{o.text}</p>
                          {o.missingDocument && <p className="mt-1 text-slate-700">Missing document: {o.missingDocument}</p>}
                          {o.alternativeOutcome && <p className="mt-1 text-slate-700">If it goes the other way: {o.alternativeOutcome}</p>}
                          <p className="mt-1 font-medium text-navy-700">Action: {o.action}</p>
                        </li>
                      ))}
                    </ul>
                  </Card>
                  <Card title={`Assumptions (${preview.assumptions.length})`}>
                    <ul className="space-y-3 text-xs">
                      {preview.assumptions.map((a) => (
                        <li key={a.ref} className="rounded-md bg-slate-50 p-3">
                          <div className="mb-1 font-semibold text-navy-800">
                            {a.ref} · {a.affects}
                          </div>
                          <p className="text-slate-700">{a.text}</p>
                          <p className="mt-1 text-slate-500">Resolve by: {a.resolveBy}</p>
                        </li>
                      ))}
                    </ul>
                  </Card>
                </div>
              )}

              {tab === 'guidance' && (
                <div className="space-y-4">
                  <Card>
                    {run.result.guidance.used ? (
                      <p className="text-sm text-slate-700">
                        This review drew on {run.result.guidance.entries} Precedera Technical Library entr{run.result.guidance.entries === 1 ? 'y' : 'ies'} from{' '}
                        {run.result.guidance.searches} search{run.result.guidance.searches === 1 ? '' : 'es'}
                        {run.result.guidance.searchesFailed > 0 && ` (${run.result.guidance.searchesFailed} more failed)`}. The notes below are interpretive US GAAP guidance with ASC 606
                        references, for a first draft. The workbook shows the same notes beside each conclusion.
                      </p>
                    ) : run.result.guidance.status === 'none_needed' ? (
                      <p className="text-sm text-slate-700">
                        No issue in this contract needed a library search, so no inquiries were used. The notes below are the model&apos;s own, from its general knowledge of ASC 606.
                      </p>
                    ) : run.result.guidance.status === 'no_results' || run.result.guidance.status === 'failed' ? (
                      <p className="text-sm text-slate-700">
                        {run.result.guidance.status === 'no_results'
                          ? 'The library searches found no entries to use for this contract.'
                          : 'The guidance lookup did not complete for this review.'}{' '}
                        The notes below are the model&apos;s own, from its general knowledge of ASC 606.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <p className="text-sm text-slate-700">
                          This review used the model&apos;s general knowledge of ASC 606. No Precedera Technical Library entries were looked up, so the notes below are the model&apos;s own.
                        </p>
                        {precedera?.connected ? (
                          <p className="text-sm text-slate-700">
                            Your Precedera account is connected. Keep &ldquo;Look up guidance in the Precedera Technical Library&rdquo; ticked on New review to add guidance to the next review.
                          </p>
                        ) : (
                          <div className="space-y-3 rounded-md border border-navy-100 bg-navy-50/70 p-4">
                            <p className="text-sm text-navy-900">
                              Connect a Precedera account to add interpretive US GAAP guidance from the Precedera Technical Library to future reviews. A new account includes{' '}
                              <strong>ten inquiries at no charge</strong>, enough for at least one review with guidance. Only short search queries (at most ten per review) and entry IDs are sent, never contract text.
                            </p>
                            <div className="flex items-center gap-3">
                              <Button disabled={connectingPrecedera} onClick={() => void connectPrecedera()}>
                                {connectingPrecedera && <Spinner />} Connect a Precedera account
                              </Button>
                              {connectingPrecedera && <span className="text-xs text-slate-600">Finish signing in in your browser.</span>}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </Card>
                  {run.result.guidance.queries.length > 0 && (
                    <Card title={`Library searches (${run.result.guidance.queries.length})`}>
                      <ul className="divide-y divide-slate-100 text-xs">
                        {run.result.guidance.queries.map((q, i) => (
                          <li key={`${q.query}-${i}`} className="py-2.5 first:pt-0 last:pb-0">
                            <div className="flex items-start justify-between gap-3">
                              <span className="font-medium text-slate-800">
                                {q.issue}
                                {q.family !== 'REV' && <span className="ml-1.5 font-normal text-slate-500">({q.family})</span>}
                                {q.byReviewer && <span className="ml-1.5 font-normal text-slate-500">(asked for by the reviewer)</span>}
                              </span>
                              {q.ok ? (
                                <span className="shrink-0 text-slate-500">
                                  {q.selected.length} of {q.candidates} used
                                </span>
                              ) : (
                                <Badge tone="amber">Failed</Badge>
                              )}
                            </div>
                            <div className="mt-0.5 text-slate-500">&ldquo;{q.query}&rdquo;</div>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  )}
                  {preview.guidanceNotes.length > 0 && (
                    <Card title="Notes in this draft">
                      <ul className="divide-y divide-slate-100">
                        {preview.guidanceNotes.map((n, i) => (
                          <li key={`${n.topic}-${i}`} className="py-3 first:pt-0 last:pb-0">
                            <div className="text-xs font-medium text-slate-500">
                              {n.area} · <span className="text-slate-800">{n.topic}</span>
                            </div>
                            <p className="mt-1 text-sm text-slate-700">{n.note}</p>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}

      {!run.sample && run.status === 'completed' && (
        <details className="rounded-lg border border-slate-200 bg-white px-5 py-3 shadow-sm">
          <summary className="cursor-pointer text-sm font-medium text-slate-700">
            Run steps{stepNotes > 0 && <span className="ml-1 font-normal text-slate-500">· {stepNotes} note{stepNotes === 1 ? '' : 's'}</span>}
          </summary>
          <div className="mt-3">{stepList}</div>
        </details>
      )}
    </div>
  );
}
