import { useCallback, useEffect, useState } from 'react';
import { api, type ChatGPTStatusDto, type PrecederaStatusDto, type ProviderKindName, type ProviderSummary, type Selection } from '../api';
import { ModelPicker } from '../components/ModelPicker';
import { Badge, Button, Card, ChatGPTMark, Field, Notice, Spinner, inputClass } from '../components/ui';

const clean = (m: string) => m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const KINDS: { kind: ProviderKindName; label: string; help: string }[] = [
  { kind: 'openai-api-key', label: 'OpenAI', help: 'An API key from platform.openai.com.' },
  { kind: 'anthropic', label: 'Anthropic', help: 'An API key from the Claude Console.' },
  { kind: 'gemini', label: 'Google Gemini', help: 'An API key from Google AI Studio.' },
  { kind: 'openai-compatible', label: 'xAI or another OpenAI-compatible service', help: 'A base URL and key. Local model servers on 127.0.0.1 or localhost need no key.' },
];

export function Settings({ onChatgptChange, onSelectionChange }: { onChatgptChange: () => void; onSelectionChange?: (selection: Selection) => void }) {
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const refreshProviders = useCallback(() => {
    void api.providers.list().then(setProviders);
    onChatgptChange();
  }, [onChatgptChange]);
  useEffect(() => {
    void api.providers.list().then(setProviders);
  }, []);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Settings</h1>
        <p className="text-sm text-slate-600">Power the reviews with your ChatGPT plan, your own API keys, or both. Keys and sign-ins are stored encrypted on this computer.</p>
      </div>
      <ChatGPTSection onChange={refreshProviders} />
      <KeysSection providers={providers.filter((x) => x.kind !== 'chatgpt-plan')} onChange={refreshProviders} />
      <DefaultsSection providers={providers} onChange={onSelectionChange} />
      <PrecederaSection onChange={onChatgptChange} />
    </div>
  );
}

function ChatGPTSection({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState<ChatGPTStatusDto>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string }>();
  const load = useCallback(() => api.chatgpt.status().then(setStatus), []);
  useEffect(() => {
    void load();
  }, [load]);

  const signIn = async (opts?: { addAccount?: boolean; reconsent?: boolean }) => {
    setBusy(true);
    setMsg(undefined);
    const r = await api.chatgpt.signIn(opts);
    setBusy(false);
    if (!r.ok) setMsg({ tone: 'error', text: r.message ?? 'Sign-in failed.' });
    else if (r.message) setMsg({ tone: 'warn', text: r.message });
    await load();
    onChange();
  };

  return (
    <Card title="ChatGPT plan" actions={status?.signedIn && status.planEnabled ? <Badge tone="green">Using ChatGPT plan</Badge> : undefined}>
      <p className="text-sm text-slate-700">
        You can use your ChatGPT plan in this app. Eligible requests use your plan's included usage; there is no charge from Precedera for this, and the app works
        fully with an API key instead.
      </p>
      {status?.signedIn ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm">
            Signed in as <strong>{status.email ?? 'your ChatGPT account'}</strong>
            {!status.planEnabled && <span className="ml-2 text-amber-800">· plan permission not granted. Continue with ChatGPT to grant it.</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            {!status.planEnabled && (
              <Button variant="chatgpt" disabled={busy} onClick={() => void signIn({ reconsent: true })}>
                <ChatGPTMark /> Continue with ChatGPT
              </Button>
            )}
            <Button variant="secondary" onClick={() => void api.app.open('chatgpt-usage')}>
              Manage usage
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void signIn({ addAccount: true })}>
              Add another account
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                const r = await api.chatgpt.signOut();
                setMsg({
                  tone: r.revoked ? 'ok' : 'warn',
                  text: r.revoked
                    ? 'Signed out and removed from this computer. You can also disconnect Precedera RevRec in ChatGPT settings.'
                    : 'Signed out on this computer, but ChatGPT did not confirm the sign-in was revoked. Disconnect Precedera RevRec in ChatGPT settings to be sure.',
                });
                await load();
                onChange();
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex items-center gap-3">
          <Button variant="chatgpt" disabled={busy} onClick={() => void signIn()}>
            {busy ? <Spinner /> : <ChatGPTMark />} Continue with ChatGPT
          </Button>
          {busy && (
            <>
              <span className="text-xs text-slate-500">Finish signing in in your browser.</span>
              <Button variant="ghost" onClick={() => void api.chatgpt.cancelSignIn()}>
                Cancel
              </Button>
            </>
          )}
        </div>
      )}
      {msg && (
        <div className="mt-3">
          <Notice tone={msg.tone === 'ok' ? 'ok' : msg.tone === 'warn' ? 'warn' : 'error'}>
            {msg.text}{' '}
            {msg.tone !== 'error' && /ChatGPT settings/.test(msg.text) && (
              <button className="underline" onClick={() => void api.app.open('chatgpt-settings')}>
                Open ChatGPT settings
              </button>
            )}
          </Notice>
        </div>
      )}
    </Card>
  );
}

function KeysSection({ providers, onChange }: { providers: ProviderSummary[]; onChange: () => void }) {
  const [kind, setKind] = useState<ProviderKindName>('openai-api-key');
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.x.ai/v1');
  const [msg, setMsg] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [error, setError] = useState<string>();
  const load = async () => onChange();

  const add = async () => {
    setError(undefined);
    try {
      const p = await api.providers.add({ kind, key, label: label || (kind === 'openai-compatible' && baseUrl.includes('x.ai') ? 'xAI' : undefined), baseUrl: kind === 'openai-compatible' ? baseUrl : undefined });
      setKey('');
      setLabel('');
      await load();
      setMsg((m) => ({ ...m, [p.instanceId]: { ok: true, message: 'Checking…' } }));
      const t = await api.providers.test(p.instanceId);
      setMsg((m) => ({ ...m, [p.instanceId]: t }));
    } catch (e) {
      setError(clean((e as Error).message));
    }
  };

  return (
    <Card title="API keys">
      {providers.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100">
          {providers.map((p) => (
            <li key={p.instanceId} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <div>
                <div className="font-medium">
                  {p.label} <span className="font-mono text-xs text-slate-500">{p.keyHint}</span>
                </div>
                {p.baseUrl && <div className="text-xs text-slate-500">{p.baseUrl}</div>}
                {msg[p.instanceId] && <div className={`text-xs ${msg[p.instanceId]!.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg[p.instanceId]!.message}</div>}
              </div>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={async () => setMsg({ ...msg, [p.instanceId]: await api.providers.test(p.instanceId) })}>
                  Test
                </Button>
                <Button
                  variant="danger"
                  onClick={async () => {
                    await api.providers.remove(p.instanceId);
                    await load();
                  }}
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Provider" help={KINDS.find((k) => k.kind === kind)?.help}>
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as ProviderKindName)}>
            {KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Name (optional)">
          <input className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example: Firm OpenAI key" />
        </Field>
        {kind === 'openai-compatible' && (
          <Field label="Base URL" help="xAI: https://api.x.ai/v1. Local servers: http://127.0.0.1:<port>/v1.">
            <input className={inputClass} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
        )}
        <Field label="API key" help="Stored encrypted on this computer. Only the last four characters are shown afterwards.">
          <input className={inputClass} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
        </Field>
      </div>
      {error && (
        <div className="mt-3">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className="mt-3">
        <Button disabled={!key && kind !== 'openai-compatible'} onClick={() => void add()}>
          Save key
        </Button>
      </div>
    </Card>
  );
}

function DefaultsSection({ providers, onChange }: { providers: ProviderSummary[]; onChange?: (selection: Selection) => void }) {
  const [sel, setSel] = useState<Selection>({});
  useEffect(() => {
    void api.providers.selection().then(setSel);
  }, [providers]);
  const update = (next: Selection) => {
    setSel(next);
    onChange?.(next);
    void api.providers.setSelection(next);
  };
  if (!providers.length) return null;
  return (
    <Card title="Default models">
      <div className="space-y-3">
        <ModelPicker label="Analyze" providers={providers} value={sel.analyze} onChange={(c) => update({ ...sel, analyze: c })} />
        <ModelPicker label="Review" providers={providers} value={sel.review} onChange={(c) => update({ ...sel, review: c })} />
      </div>
    </Card>
  );
}

function PrecederaSection({ onChange }: { onChange: () => void }) {
  const [s, setS] = useState<PrecederaStatusDto>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string }>();
  const [pasted, setPasted] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [account, setAccount] = useState<{ ok: boolean; account?: string; message?: string }>();
  const load = useCallback(() => api.precedera.status().then(setS), []);
  useEffect(() => {
    void load();
  }, [load]);
  // Once connected, ask the library for the balance line. It is a free call, and it shows the
  // sign-in or key actually works.
  useEffect(() => {
    setAccount(undefined);
    if (s?.connected) void api.precedera.account().then(setAccount);
  }, [s?.connected, s?.mode, s?.email]);

  const connect = async () => {
    setBusy(true);
    setMsg(undefined);
    const r = await api.precedera.connect();
    setBusy(false);
    setMsg(r.ok ? { tone: 'ok', text: 'Connected. Guidance lookup is on.' } : { tone: 'error', text: r.message ?? 'Could not connect.' });
    await load();
    onChange();
  };

  return (
    <Card title="Guidance lookup (recommended)" actions={s?.connected ? <Badge tone="green">Connected{s.email ? ` · ${s.email}` : ''}</Badge> : undefined}>
      <p className="text-sm text-slate-700">
        Connect a Precedera account to add interpretive US GAAP guidance from the Precedera Technical Library (citing relevant codification references), rather than relying on the model&apos;s training data alone. Only short search queries (at most five per review) and entry IDs are sent, never contract text. A new account includes{' '}
        <strong>ten inquiries at no charge</strong>, enough for at least one review with guidance. Without it, reviews still run using the model&apos;s general knowledge.
      </p>
      {s?.connected ? (
        <div className="mt-4 space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={s.guidanceEnabled}
              onChange={async (e) => {
                await api.precedera.setGuidanceEnabled(e.target.checked);
                await load();
                onChange();
              }}
            />
            Use guidance lookup in new reviews
          </label>
          <p className={`text-xs ${account && !account.ok ? 'text-red-700' : 'text-slate-500'}`}>
            {!account ? 'Checking your Precedera account…' : account.ok ? (account.account ?? 'Connected to the Precedera library.') : account.message}
          </p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => void api.app.open('precedera-account')}>
              Account and balance
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                const r = await api.precedera.disconnect();
                setMsg({ tone: r.authServerRevoked && r.serverRevoked ? 'ok' : 'warn', text: r.authServerRevoked && r.serverRevoked ? 'Disconnected and removed from this computer.' : 'Removed from this computer. Revocation was not confirmed by the server; you can revoke access from your Precedera account page.' });
                await load();
                onChange();
              }}
            >
              Disconnect
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-3">
            <Button disabled={busy} onClick={() => void connect()}>
              {busy && <Spinner />} Connect Precedera account
            </Button>
            {busy && (
              <Button variant="ghost" onClick={() => void api.precedera.cancel()}>
                Cancel
              </Button>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Finish signing in in a browser on this computer. If you open the verification email on your phone and finish there, the app will not hear back: paste
            the address the browser ends on below instead.
          </p>
          {busy && (
            <div className="flex gap-2">
              <input className={inputClass} placeholder="Paste the address from the browser (http://127.0.0.1:…/callback?code=…)" value={pasted} onChange={(e) => setPasted(e.target.value)} />
              <Button
                variant="secondary"
                disabled={!pasted}
                onClick={async () => {
                  const r = await api.precedera.completeWithUrl(pasted);
                  setMsg(r.ok ? { tone: 'ok', text: 'Connected. Guidance lookup is on.' } : { tone: 'error', text: r.message ?? 'Could not connect.' });
                  setBusy(false);
                  setPasted('');
                  await load();
                  onChange();
                }}
              >
                Finish
              </Button>
            </div>
          )}
          <button className="text-xs text-navy-700 underline" onClick={() => setAdvanced(!advanced)}>
            Advanced: use a Precedera API key instead
          </button>
          {advanced && (
            <div className="flex gap-2">
              <input className={inputClass} type="password" autoComplete="off" placeholder="Precedera API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              <Button
                variant="secondary"
                disabled={!apiKey}
                onClick={async () => {
                  try {
                    await api.precedera.setApiKey(apiKey);
                    setApiKey('');
                    await load();
                    onChange();
                  } catch (e) {
                    setMsg({ tone: 'error', text: clean((e as Error).message) });
                  }
                }}
              >
                Save
              </Button>
            </div>
          )}
        </div>
      )}
      {msg && (
        <div className="mt-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
    </Card>
  );
}
