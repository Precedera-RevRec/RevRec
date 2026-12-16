import { useCallback, useEffect, useState } from 'react';
import { api, type AppInfo, type ChatGPTStatusDto, type PrecederaStatusDto, type Selection } from './api';
import revrecMark from './assets/revrec-mark.svg';
import { Button, ChatGPTMark, Modal } from './components/ui';
import { About } from './screens/About';
import { FirstRun } from './screens/FirstRun';
import { History } from './screens/History';
import { NewReview } from './screens/NewReview';
import { RunView } from './screens/RunView';
import { Settings } from './screens/Settings';

export type Route = { name: 'new' } | { name: 'run'; runId: string } | { name: 'history' } | { name: 'settings' } | { name: 'about' };

const PLAN_SOURCE = 'chatgpt-plan';

/** What the sidebar says about the ChatGPT plan, given the models chosen for Analyze and Review. */
function planBadge(sel: Selection): { title: string; detail?: string } {
  const analyze = sel.analyze?.source === PLAN_SOURCE;
  const review = sel.review?.source === PLAN_SOURCE;
  if (analyze && review) return { title: 'Using ChatGPT plan' };
  if (analyze) return { title: 'Using ChatGPT plan', detail: sel.review?.source ? 'For Analyze. Review uses another provider.' : 'For Analyze.' };
  if (review) return { title: 'Using ChatGPT plan', detail: sel.analyze?.source ? 'For Review. Analyze uses another provider.' : 'For Review.' };
  return { title: 'ChatGPT plan connected', detail: 'Not selected for reviews.' };
}

export function App() {
  const [info, setInfo] = useState<AppInfo>();
  const [route, setRoute] = useState<Route>({ name: 'new' });
  const [chatgpt, setChatgpt] = useState<ChatGPTStatusDto>();
  const [precedera, setPrecedera] = useState<PrecederaStatusDto>();
  const [providerCount, setProviderCount] = useState(0);
  const [selection, setSelection] = useState<Selection>({});

  const refreshStatus = useCallback(async () => {
    const [cg, pr, provs, sel] = await Promise.allSettled([api.chatgpt.status(), api.precedera.status(), api.providers.list(), api.providers.selection()]);
    if (cg.status === 'fulfilled') setChatgpt(cg.value);
    if (pr.status === 'fulfilled') setPrecedera(pr.value);
    if (provs.status === 'fulfilled') setProviderCount(provs.value.filter((p) => p.available).length);
    if (sel.status === 'fulfilled') setSelection(sel.value);
  }, []);

  useEffect(() => {
    void api.app.info().then(setInfo);
    void refreshStatus();
  }, [refreshStatus]);

  // Leaving a screen can discard an unsaved choice, so the sidebar goes back to the saved one.
  useEffect(() => {
    void api.providers.selection().then(setSelection, () => {});
  }, [route.name]);

  if (!info) return null;
  if (!info.firstRunDone) {
    return (
      <FirstRun
        onDone={async (openSample) => {
          await api.app.completeFirstRun();
          setInfo({ ...info, firstRunDone: true });
          if (openSample) setRoute({ name: 'run', runId: 'sample-northwind' });
        }}
      />
    );
  }

  const plan = planBadge(selection);
  const nav: [Route['name'], string][] = [
    ['new', 'New review'],
    ['history', 'History'],
    ['settings', 'Settings'],
    ['about', 'About'],
  ];

  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-5 pb-4 pt-5">
          <div className="flex items-center gap-2.5">
            <img src={revrecMark} alt="" className="h-8 w-8 shrink-0" />
            <div>
              <div className="text-[15px] font-semibold leading-tight text-navy-800">Precedera RevRec</div>
              <div className="text-xs text-slate-500">ASC 606 contract review</div>
            </div>
          </div>
        </div>
        <nav className="flex flex-col gap-0.5 px-2.5 py-3">
          {nav.map(([name, label]) => (
            <button
              key={name}
              onClick={() => setRoute({ name } as Route)}
              className={`rounded-md px-3 py-2 text-left text-sm transition-colors ${route.name === name || (name === 'history' && route.name === 'run') ? 'bg-navy-50 font-medium text-navy-800' : 'text-slate-700 hover:bg-slate-50'}`}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="mt-auto space-y-2.5 border-t border-slate-100 p-3.5 text-xs text-slate-500">
          {chatgpt?.signedIn && chatgpt.planEnabled && (
            <div className="rounded-lg border border-slate-200/80 bg-slate-50 p-2.5">
              <div className="flex items-center gap-1.5 font-medium text-slate-700">
                <ChatGPTMark tone="black" size={14} /> {plan.title}
              </div>
              {plan.detail && <div className="mt-0.5 leading-snug">{plan.detail}</div>}
              <button className="mt-1 text-navy-700 underline" onClick={() => void api.app.open('chatgpt-usage')}>
                Manage usage
              </button>
            </div>
          )}
          <div className="rounded-lg border border-slate-200/80 bg-slate-50 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Connections</span>
              <button className="text-[11px] font-medium text-navy-700 hover:underline" onClick={() => setRoute({ name: 'settings' })}>
                Manage
              </button>
            </div>
            <div className="flex items-center justify-between text-slate-700">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <span className={`h-2 w-2 rounded-full ${providerCount > 0 ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                Models
              </span>
              <span className="text-slate-500">{providerCount > 0 ? `${providerCount} ready` : 'Not set'}</span>
            </div>
            <div className="flex items-center justify-between text-slate-700">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <span className={`h-2 w-2 rounded-full ${precedera?.connected && precedera.guidanceEnabled ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                Guidance lookup
              </span>
              <span className="whitespace-nowrap text-slate-500">{precedera?.connected && precedera.guidanceEnabled ? 'On' : 'Off'}</span>
            </div>
          </div>
          <p className="px-0.5 leading-relaxed">Documents stay on this computer and go only to the model provider or providers you choose.</p>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-8 py-7">
          {route.name === 'new' && (
            <NewReview
              onStarted={(runId) => setRoute({ name: 'run', runId })}
              onSettings={() => setRoute({ name: 'settings' })}
              onConnectionsChange={refreshStatus}
              onSelectionChange={setSelection}
            />
          )}
          {route.name === 'run' && (
            <RunView
              runId={route.runId}
              onSettings={() => setRoute({ name: 'settings' })}
              onBack={() => setRoute({ name: 'history' })}
              onConnectionsChange={refreshStatus}
            />
          )}
          {route.name === 'history' && <History onOpen={(runId) => setRoute({ name: 'run', runId })} />}
          {route.name === 'settings' && <Settings onChatgptChange={refreshStatus} onSelectionChange={setSelection} />}
          {route.name === 'about' && <About info={info} />}
        </div>
      </main>
      {chatgpt?.showWelcome && (
        <Modal title="You're using your ChatGPT plan">
          <p className="text-sm text-slate-700">
            Eligible AI requests in Precedera RevRec will use your ChatGPT plan. You can review and manage this app's usage in ChatGPT settings at any time. Using your plan here costs nothing extra from us.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => void api.app.open('chatgpt-usage')}>
              Manage usage
            </Button>
            <Button
              onClick={async () => {
                await api.chatgpt.welcomeShown();
                await refreshStatus();
              }}
            >
              Got it
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
