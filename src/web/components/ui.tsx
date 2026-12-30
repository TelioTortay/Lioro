// Petits éléments de formulaire.

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { nominalFps, pad2, parseTc } from '../../shared/timecode';

/** Densité de pixels de l'écran, mise à jour quand la fenêtre passe sur un écran Retina ou non. */
export function useDpr(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const mq = matchMedia(`(resolution: ${dpr}dppx)`);
    const on = () => setDpr(window.devicePixelRatio || 1);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [dpr]);
  return dpr;
}
import type { FrameRate } from '../../shared/types';

export function Toggle({ on, onChange, disabled, title }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <button class={`toggle ${on ? 'on' : ''}`} role="switch" aria-checked={on} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  wide,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  wide?: boolean;
}) {
  const idx = options.findIndex((o) => o.value === value);
  return (
    <span class={`select ${wide ? 'wide' : ''}`}>
      <select disabled={disabled} value={String(idx)} onChange={(e) => {
          const el = e.target as HTMLSelectElement;
          onChange(options[Number(el.value)].value);
          // sélection contrôlée : si la valeur n'a pas changé (choix annulé), le menu revient à l'état réel
          el.value = String(idx);
        }}
      >
        {idx < 0 && <option value="-1">—</option>}
        {options.map((o, i) => (
          <option value={String(i)} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <svg viewBox="0 0 10 14" width="8" height="12" aria-hidden="true">
        <path d="M2 5l3-3 3 3M2 9l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
  );
}

/** Champ numérique validé à la sortie du champ (ou Entrée). */
export function NumberInput({ value, onChange, min, max, step = 1, width = 64, suffix }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; width?: number; suffix?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    let v = Number(text.replace(',', '.'));
    if (!isFinite(v)) v = value;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <span class="num-input">
      <input
        type="text"
        inputMode="decimal"
        style={{ width: `${width}px` }}
        value={text}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const v = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, Number(text) + (e.key === 'ArrowUp' ? step : -step)));
            setText(String(+v.toFixed(3)));
            onChange(+v.toFixed(3));
          }
        }}
      />
      {suffix && <span class="muted">{suffix}</span>}
    </span>
  );
}

/** Saisie d'un timecode en 4 cases (heures, minutes, secondes, images). */
export function TcFields({ value, fps, onChange }: { value: string; fps: FrameRate; onChange: (v: string) => void }) {
  const tc = parseTc(value, fps) ?? { h: 0, m: 0, s: 0, f: 0 };
  const parts: [keyof typeof tc, string, number][] = [
    ['h', T.tcFields.h, 23],
    ['m', T.tcFields.m, 59],
    ['s', T.tcFields.s, 59],
    ['f', T.tcFields.f, nominalFps(fps) - 1],
  ];
  return (
    <div class="tc-fields">
      {parts.map(([k, label, max]) => (
        <label>
          <input
            class="mono"
            value={pad2(tc[k])}
            onFocus={(e) => (e.target as HTMLInputElement).select()}
            onChange={(e) => {
              const n = Math.min(max, Math.max(0, parseInt((e.target as HTMLInputElement).value, 10) || 0));
              const next = { ...tc, [k]: n };
              onChange(`${pad2(next.h)}:${pad2(next.m)}:${pad2(next.s)}:${pad2(next.f)}`);
            }}
          />
          <small>{label}</small>
        </label>
      ))}
    </div>
  );
}

/** Texte modifiable sur place (double-clic), validé par Entrée ou en quittant le champ. */
export function InlineEdit({
  value,
  editing,
  onStart,
  onCommit,
  onCancel,
  placeholder,
  class: cls,
  validate,
  clickToEdit,
}: {
  value: string;
  editing: boolean;
  onStart?: () => void;
  onCommit: (v: string) => void;
  onCancel?: () => void;
  placeholder?: string;
  class?: string;
  validate?: (v: string) => boolean;
  /** un simple clic passe en édition (sinon double-clic) */
  clickToEdit?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  useEffect(() => {
    if (editing) {
      setText(value);
      requestAnimationFrame(() => {
        ref.current?.focus();
        ref.current?.select();
      });
    }
  }, [editing]);
  if (!editing)
    return (
      <span
        class={`inline-text ${cls ?? ''} ${value ? '' : 'placeholder'}`}
        onClick={clickToEdit ? (e) => (e.stopPropagation(), onStart?.()) : undefined}
        onDblClick={(e) => (e.stopPropagation(), onStart?.())}
      >
        {value || placeholder}
      </span>
    );
  const ok = !validate || validate(text);
  return (
    <input
      ref={ref}
      class={`inline-input ${cls ?? ''} ${ok ? '' : 'invalid'}`}
      value={text}
      placeholder={placeholder}
      onClick={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && ok) onCommit(text);
        if (e.key === 'Escape') onCancel?.();
      }}
      onBlur={() => (ok ? onCommit(text) : onCancel?.())}
    />
  );
}

export function Row({ label, hint, children }: { label: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="set-row">
      <div class="set-label">
        {label}
        {hint && <small>{hint}</small>}
      </div>
      <div class="set-control">{children}</div>
    </div>
  );
}

export function Group({ title, children, aside }: { title?: string; children: ComponentChildren; aside?: ComponentChildren }) {
  return (
    <section class="set-group">
      {(title || aside) && (
        <header>
          {title && <h3>{title}</h3>}
          {aside}
        </header>
      )}
      <div class="set-card">{children}</div>
    </section>
  );
}

export function Dot({ state }: { state: 'ok' | 'err' | 'off' | 'warn' }) {
  return <span class={`dot ${state}`} />;
}
