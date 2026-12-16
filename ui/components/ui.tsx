import type { ButtonHTMLAttributes, ReactNode } from 'react';
import chatgptLogoBlack from '../assets/chatgpt-logo-black.svg';
import chatgptLogoWhite from '../assets/chatgpt-logo-white.svg';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'chatgpt';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-navy-800 text-white hover:bg-navy-700 disabled:bg-slate-300',
  secondary: 'bg-white text-slate-800 border border-slate-300 hover:bg-slate-50 disabled:text-slate-400',
  ghost: 'text-navy-700 hover:bg-navy-50 disabled:text-slate-400',
  danger: 'bg-white text-red-700 border border-red-200 hover:bg-red-50',
  chatgpt: 'bg-black text-white hover:bg-neutral-800 disabled:bg-neutral-500',
};

const SHAPE: Record<Variant, string> = {
  primary: 'gap-2 rounded-md px-3.5 py-2 text-sm',
  secondary: 'gap-2 rounded-md px-3.5 py-2 text-sm',
  ghost: 'gap-2 rounded-md px-3.5 py-2 text-sm',
  danger: 'gap-2 rounded-md px-3.5 py-2 text-sm',
  // The "Continue with ChatGPT" format in OpenAI's Sign in with ChatGPT docs (developers.openai.com/siwc/website):
  // 45 px tall, 12 px corners, 20 px side padding, 12 px between logo and label, 15 px medium text.
  chatgpt: 'h-[45px] gap-3 rounded-[12px] px-5 text-[15px]',
};

export function Button({ variant = 'primary', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center font-medium transition-colors disabled:cursor-not-allowed ${SHAPE[variant]} ${VARIANTS[variant]} ${className}`}
      {...rest}
    />
  );
}

export function Card({ title, children, actions, className = '' }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-slate-200 bg-white p-5 shadow-sm ${className}`}>
      {(title || actions) && (
        <header className="mb-3 flex items-center justify-between gap-4">
          {title && <h2 className="text-base font-semibold text-slate-900">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function Badge({ tone = 'slate', children }: { tone?: 'slate' | 'green' | 'amber' | 'red' | 'navy'; children: ReactNode }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-700',
    green: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
    amber: 'bg-amber-50 text-amber-800 ring-1 ring-amber-200',
    red: 'bg-red-50 text-red-700 ring-1 ring-red-200',
    navy: 'bg-navy-50 text-navy-800 ring-1 ring-navy-100',
  };
  return <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  const tones = {
    info: 'border-navy-100 bg-navy-50 text-navy-900',
    warn: 'border-amber-200 bg-amber-50 text-amber-900',
    error: 'border-red-200 bg-red-50 text-red-900',
    ok: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  };
  return <div className={`rounded-md border px-3.5 py-2.5 text-sm ${tones[tone]}`}>{children}</div>;
}

export function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-800">{label}</span>
      {children}
      {help && <span className="mt-1 block text-xs text-slate-500">{help}</span>}
    </label>
  );
}

export const inputClass =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm placeholder:text-slate-400 focus:border-navy-600 focus:outline-none focus:ring-1 focus:ring-navy-600';

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose?: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-6" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-lg rounded-lg bg-white p-6 shadow-xl">
        <div className="mb-3 flex items-start justify-between">
          <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
          {onClose && (
            <button className="text-slate-400 hover:text-slate-700" onClick={onClose} aria-label="Close">
              ✕
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

export function Spinner() {
  return <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden />;
}

/**
 * The ChatGPT logo, from the files OpenAI serves with its Sign in with ChatGPT docs
 * (developers.openai.com/assets/siwc/sign-in-buttons/). White on the black sign-in button,
 * black on light backgrounds. 21 px is the size in OpenAI's button formats.
 */
export function ChatGPTMark({ tone = 'white', size = 21 }: { tone?: 'white' | 'black'; size?: number }) {
  return <img src={tone === 'white' ? chatgptLogoWhite : chatgptLogoBlack} width={size} height={size} alt="" aria-hidden className="shrink-0" />;
}
