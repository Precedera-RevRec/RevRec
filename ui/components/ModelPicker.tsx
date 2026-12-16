import { useEffect, useRef, useState } from 'react';
import { api, type ModelChoice, type ModelOption, type ProviderSummary } from '../api';
import { Badge, inputClass } from './ui';

const OTHER = '__other__';

/**
 * Provider and model for one role. The model is a dropdown of the provider's full model list;
 * "Other" opens a text field for a model the provider does not list.
 */
export function ModelPicker({
  label,
  providers,
  value,
  onChange,
  showUntestedNote = true,
  stacked = false,
}: {
  label: string;
  providers: ProviderSummary[];
  value?: ModelChoice;
  onChange: (c: ModelChoice) => void;
  /** Off where the screen already notes untested models elsewhere (New review lists them before the run). */
  showUntestedNote?: boolean;
  /** Label above the two fields, for narrow columns. */
  stacked?: boolean;
}) {
  const [models, setModels] = useState<ModelOption[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  /** True once the user picked "Other": the text field stays open even while it is empty. */
  const [typing, setTyping] = useState(false);
  const source = value?.source ?? '';

  const onChangeRef = useRef(onChange);
  const modelRef = useRef(value?.model);
  onChangeRef.current = onChange;
  modelRef.current = value?.model;

  useEffect(() => {
    setTyping(false);
    if (!source) {
      setModels([]);
      setError(undefined);
      return;
    }
    let live = true;
    setLoading(true);
    setError(undefined);
    api.providers
      .models(source)
      .then((m) => {
        if (!live) return;
        setModels(m);
        if (!modelRef.current && m[0]) onChangeRef.current({ source, model: m[0].id });
      })
      .catch((e: Error) => live && setError(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [source]);

  const known = models.find((m) => m.id === value?.model);
  // A saved model the provider no longer lists (or one typed earlier) is shown in the text field.
  const custom = typing || (!!value?.model && !loading && !known);

  return (
    <div className={stacked ? 'grid grid-cols-2 items-center gap-x-2.5 gap-y-1.5' : 'grid grid-cols-[5.5rem_1fr_1fr] items-center gap-2.5'}>
      <span className={`text-sm font-medium text-slate-700 ${stacked ? 'col-span-2' : ''}`}>{label}</span>
      <select className={inputClass} value={source} onChange={(e) => onChange({ source: e.target.value, model: '' })} aria-label={`${label} provider`}>
        {!source && <option value="">Choose a provider</option>}
        {providers.map((p) => (
          <option key={p.instanceId} value={p.instanceId} disabled={!p.available}>
            {p.label}
            {p.keyHint ? ` ${p.keyHint}` : ''}
          </option>
        ))}
      </select>
      <div className="grid gap-1.5">
        <select
          className={inputClass}
          value={custom ? OTHER : (value?.model ?? '')}
          onChange={(e) => {
            if (e.target.value === OTHER) {
              setTyping(true);
              onChange({ source, model: '' });
            } else {
              setTyping(false);
              onChange({ source, model: e.target.value });
            }
          }}
          aria-label={`${label} model`}
          disabled={!source || loading}
        >
          {!custom && !value?.model && <option value="">{loading ? 'Loading models…' : 'Choose a model'}</option>}
          {loading && value?.model && <option value={value.model}>{value.model}</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
              {m.tested ? ' · Tested' : ''}
            </option>
          ))}
          <option value={OTHER}>Other (type a model name)</option>
        </select>
        {custom && (
          <input
            className={inputClass}
            value={value?.model ?? ''}
            placeholder="Model name"
            onChange={(e) => onChange({ source, model: e.target.value })}
            aria-label={`${label} model name`}
            autoFocus={typing}
          />
        )}
      </div>
      {!stacked && <span />}
      <div className="col-span-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
        {error && <span className="text-red-700">{error}</span>}
        {value?.model && known?.tested && <Badge tone="green">Tested</Badge>}
        {showUntestedNote && value?.model && !known?.tested && !error && <span>This provider and model have not been tested with this app. You can still use them.</span>}
      </div>
    </div>
  );
}
