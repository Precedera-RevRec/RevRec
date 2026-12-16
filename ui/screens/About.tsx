import { api, type AppInfo } from '../api';
import { Card } from '../components/ui';

export function About({ info }: { info: AppInfo }) {
  const link = (label: string, to: Parameters<typeof api.app.open>[0]) => (
    <button className="text-navy-700 underline" onClick={() => void api.app.open(to)}>
      {label}
    </button>
  );
  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold text-slate-900">About</h1>
      <Card>
        <p className="text-sm">
          <strong>{info.name}</strong> {info.version} · {info.license} · open source ({link('source code', 'source')})
        </p>
        <p className="mt-3 text-sm text-slate-700">
          Precedera RevRec uses generative AI models from the provider you choose to draft an ASC 606 revenue recognition checklist. The workbook is a first draft
          for professional review, not a substitute for it.
        </p>
      </Card>
      <Card title="Privacy">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-700">
          <li>Your documents and sign-in tokens stay on this computer. Keys and tokens are encrypted with Windows data protection.</li>
          <li>Contract text goes only to the model provider or providers you choose, named before each run.</li>
          <li>When guidance lookup is on, only search queries and entry IDs go to the Precedera library. Never contract text.</li>
          <li>The app sends no telemetry.</li>
        </ul>
        <p className="mt-3 text-sm">{link('Privacy policy', 'privacy')}</p>
      </Card>
      <Card title="Help">
        <p className="text-sm text-slate-700">
          {link('Report a problem', 'report-problem')} · {link('Support', 'support')}
        </p>
      </Card>
    </div>
  );
}
