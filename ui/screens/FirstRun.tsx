import { api } from '../api';
import revrecMark from '../assets/revrec-mark.svg';
import { Button, Card } from '../components/ui';

/** First-run screen: what the app does, generative AI disclosure, and the no-account sample. */
export function FirstRun({ onDone }: { onDone: (openSample: boolean) => void }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 p-8">
      <div className="w-full max-w-2xl space-y-5">
        <div>
          <img src={revrecMark} alt="" className="mb-4 h-14 w-14" />
          <h1 className="text-2xl font-semibold text-navy-800">Welcome to Precedera RevRec</h1>
          <p className="mt-1 text-slate-600">Drop in a customer contract bundle and get back a first-draft ASC 606 revenue recognition checklist in Excel.</p>
        </div>
        <Card title="Before you start">
          <ul className="list-disc space-y-2 pl-5 text-sm text-slate-700">
            <li>
              This app uses <strong>generative AI models</strong> from the provider you choose: your own API key (OpenAI, Anthropic, Google Gemini, xAI or another
              compatible service) or your own ChatGPT plan through Sign in with ChatGPT.
            </li>
            <li>
              The workbook is a <strong>first draft for professional review</strong>. Check every conclusion, assumption and open item before relying on it. Each
              conclusion carries a quote from the contract, and the app marks any quote it could not find word for word.
            </li>
            <li>Your documents stay on this computer. Contract text goes only to the model provider or providers you choose, and the app names each one before each run.</li>
            <li>
              Recommended: connect a Precedera account to add interpretive US GAAP guidance from the Precedera Technical Library, rather than relying on
              the model&apos;s training data alone. Only short search queries (at most ten per review) and entry IDs are sent, never contract text. A new
              account includes ten inquiries at no charge, enough for at least one review with guidance. Without it, reviews still run using the model&apos;s general knowledge.
            </li>
            <li>
              Found a problem?{' '}
              <button className="text-navy-700 underline" onClick={() => void api.app.open('report-problem')}>
                Report it here
              </button>
              , or use About in the menu at any time.
            </li>
          </ul>
        </Card>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => onDone(false)}>Get started</Button>
          <Button variant="secondary" onClick={() => onDone(true)}>
            Open the sample review (no key or sign-in needed)
          </Button>
        </div>
      </div>
    </div>
  );
}
