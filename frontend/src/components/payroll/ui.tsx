import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, LucideIcon, Search, X } from 'lucide-react';
import { Employee } from '../../types/employee';
import type { MsgState } from '../common/ui';

/** Building blocks shared by every page in the Payroll & Finance section, so they look and behave the same. */

// ------------------------------------------------------------------ controls

export const field =
  'w-full h-10 px-3 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed';

const BTN_TONE = {
  primary: 'bg-primary border-primary text-white hover:bg-primary-hover',
  secondary: 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400',
  quiet: 'bg-transparent border-transparent text-primary hover:bg-primary-subtle',
  success: 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700',
  danger: 'bg-white border-rose-300 text-rose-700 hover:bg-rose-50',
  dangerSolid: 'bg-rose-600 border-rose-600 text-white hover:bg-rose-700',
};
export type Tone = keyof typeof BTN_TONE;

export const Btn: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; small?: boolean; icon?: LucideIcon }> = ({
  tone = 'secondary', small, icon: Icon, className = '', children, type = 'button', ...props
}) => (
  <button
    type={type}
    className={`inline-flex items-center justify-center gap-1.5 border rounded-lg font-semibold text-xs whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 disabled:cursor-not-allowed ${small ? 'h-8 px-3' : 'h-10 px-4'} ${BTN_TONE[tone]} ${className}`}
    {...props}
  >
    {Icon && <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
    {children}
  </button>
);

export const Field: React.FC<{ label: string; hint?: string; className?: string; children: React.ReactNode }> = ({ label, hint, className = '', children }) => (
  <label className={`block min-w-0 ${className}`}>
    <span className="block text-xs font-medium text-slate-700 mb-1.5">{label}</span>
    {children}
    {hint && <span className="block text-[11px] text-slate-500 mt-1">{hint}</span>}
  </label>
);

/** Grid for Fields: labels, inputs and hints line up across a row even when a label wraps. */
export const fieldGrid =
  'grid gap-x-4 -mb-5 [&>label]:grid [&>label]:grid-rows-subgrid [&>label]:row-span-3 [&>label]:gap-y-0 [&>label]:pb-5 [&>label>span:first-child]:self-end';

export const Check: React.FC<{ label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }> = ({ label, checked, disabled, onChange }) => (
  <label className={`inline-flex items-center gap-2 text-xs font-medium text-slate-700 ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
    <input type="checkbox" className="w-4 h-4" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

export const EmployeeSelect: React.FC<{ employees: Employee[]; value: string; onChange: (id: string) => void; placeholder?: string }> = ({
  employees, value, onChange, placeholder = 'Select employee…',
}) => (
  <select className={field} value={value} aria-label="Employee" onChange={(e) => onChange(e.target.value)}>
    <option value="">{placeholder}</option>
    {employees.map((e) => <option key={e._id} value={e._id}>{e.firstName} {e.lastName} ({e.employeeCode})</option>)}
  </select>
);

export const SearchBox: React.FC<{ value: string; onChange: (v: string) => void; placeholder?: string }> = ({ value, onChange, placeholder = 'Search…' }) => (
  <div className="relative w-full sm:w-64">
    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
    <input type="search" aria-label={placeholder} className={`${field} h-9! pl-8!`} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
  </div>
);

export const monthName = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return y && m ? new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : month;
};
export const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export const MonthPicker: React.FC<{ value: string; onChange: (m: string) => void }> = ({ value, onChange }) => {
  const arrow = 'w-10 h-10 shrink-0 grid place-items-center text-slate-500 hover:bg-slate-50 hover:text-primary cursor-pointer';
  return (
    <div className="inline-flex items-stretch border border-slate-300 rounded-lg overflow-hidden bg-white">
      <button type="button" className={arrow} aria-label="Previous month" onClick={() => onChange(shiftMonth(value, -1))}><ChevronLeft className="w-4 h-4" /></button>
      <input
        type="month"
        aria-label="Month"
        className="h-10 px-2 w-40 text-xs font-semibold text-slate-900 border-x border-slate-200 bg-white focus:outline-none focus:bg-primary-subtle"
        value={value}
        onChange={(e) => e.target.value && onChange(e.target.value)}
      />
      <button type="button" className={arrow} aria-label="Next month" onClick={() => onChange(shiftMonth(value, 1))}><ChevronRight className="w-4 h-4" /></button>
    </div>
  );
};

export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="inline-flex flex-wrap max-w-full p-1 bg-slate-100 rounded-lg" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`h-8 px-4 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap ${value === o.id ? 'bg-white text-primary shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ page layout

export const PageHead: React.FC<{ title: string; subtitle?: string; children?: React.ReactNode }> = ({ title, subtitle, children }) => (
  <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <div className="min-w-0 max-w-3xl">
      <h1 className="text-xl font-bold text-navy">{title}</h1>
      {subtitle && <p className="text-xs text-slate-500 mt-1">{subtitle}</p>}
    </div>
    {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
  </div>
);

/** Underlined tabs on one line; on narrow screens the row scrolls sideways instead of wrapping. */
export function TabBar<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = row.current;
    const tab = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && tab) el.scrollLeft = tab.offsetLeft - el.offsetLeft - 24;
  }, [value]);
  return (
    <div ref={row} className="flex gap-6 border-b border-slate-200 overflow-x-auto no-scrollbar" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`pb-3 pt-1 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer ${value === t.id ? 'border-primary text-primary' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
        >
          {t.label}
          {!!t.count && <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px]">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export const Panel: React.FC<{ title?: React.ReactNode; subtitle?: React.ReactNode; action?: React.ReactNode; flush?: boolean; className?: string; children?: React.ReactNode }> = ({
  title, subtitle, action, flush, className = '', children,
}) => (
  <section className={`bg-white border border-slate-200 rounded-xl min-w-0 ${className}`}>
    {(title || action) && (
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="min-w-0">
          {title && <h2 className="text-sm font-semibold text-navy">{title}</h2>}
          {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </header>
    )}
    {children != null && <div className={flush ? 'border-t border-slate-100 rounded-b-xl overflow-hidden' : `px-5 pb-5 ${title || action ? '' : 'pt-5'}`}>{children}</div>}
  </section>
);

export const StatRow: React.FC<{ items: { label: string; value: React.ReactNode; note?: string; strong?: boolean }[] }> = ({ items }) => (
  <dl className="flex flex-wrap bg-white border border-slate-200 rounded-xl overflow-hidden">
    {items.map((s) => (
      <div key={s.label} className={`flex-1 basis-40 px-5 py-4 -ml-px -mt-px border-l border-t border-slate-200 ${s.strong ? 'bg-primary-subtle' : ''}`}>
        <dt className="text-xs text-slate-500">{s.label}</dt>
        <dd className={`text-lg font-semibold tabular-nums mt-1 whitespace-nowrap ${s.strong ? 'text-primary' : 'text-slate-900'}`}>{s.value}</dd>
        {s.note && <dd className="text-[11px] text-slate-500 mt-0.5">{s.note}</dd>}
      </div>
    ))}
  </dl>
);

// ------------------------------------------------------------------ status and messages

const PILL = {
  green: 'bg-green-100 text-green-800',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-800',
  blue: 'bg-sky-100 text-sky-800',
  grey: 'bg-slate-100 text-slate-700',
};
const STATUS: Record<string, [string, keyof typeof PILL]> = {
  NONE: ['Not started', 'grey'], DRAFT: ['Draft', 'grey'], PREVIEW: ['Preview', 'grey'], PENDING_APPROVAL: ['Awaiting approval', 'amber'],
  APPROVED: ['Approved', 'green'], PAID: ['Paid', 'green'], REJECTED: ['Sent back', 'red'], REOPENED: ['Reopened', 'blue'],
  VERIFIED: ['Verified', 'green'], PENDING: ['Pending', 'amber'], SUBMITTED: ['To verify', 'amber'], ON_HOLD: ['On hold', 'amber'],
  NOT_PAID: ['Not paid: no bank account', 'red'],
};
export const Pill: React.FC<{ s?: string; label?: string; tone?: keyof typeof PILL }> = ({ s = '', label, tone }) => {
  const words = s.replace(/_/g, ' ').toLowerCase();
  const [text, color] = STATUS[s] || [words.charAt(0).toUpperCase() + words.slice(1), 'grey'];
  return <span className={`inline-block px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap ${PILL[tone || color]}`}>{label || text}</span>;
};

const NOTE = {
  info: ['bg-sky-50 border-sky-200 text-sky-900', Info],
  good: ['bg-green-50 border-green-200 text-green-800', CheckCircle2],
  warn: ['bg-amber-50 border-amber-200 text-amber-900', AlertTriangle],
  bad: ['bg-red-50 border-red-200 text-red-800', AlertTriangle],
} as const;
export const Note: React.FC<{ tone?: keyof typeof NOTE; onClose?: () => void; children: React.ReactNode }> = ({ tone = 'info', onClose, children }) => {
  const [cls, Icon] = NOTE[tone];
  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} className={`flex items-start gap-2.5 px-4 py-3 rounded-lg border text-xs ${cls}`}>
      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
      <div className="flex-1 min-w-0">{children}</div>
      {onClose && <button type="button" aria-label="Dismiss" className="cursor-pointer opacity-70 hover:opacity-100" onClick={onClose}><X className="w-4 h-4" /></button>}
    </div>
  );
};

export const Message: React.FC<{ msg: MsgState; onClose?: () => void }> = ({ msg, onClose }) =>
  msg?.text.length ? (
    <Note tone={msg.ok ? 'good' : 'bad'} onClose={onClose}>
      {msg.text.length === 1 ? msg.text[0] : <ul className="list-disc pl-4">{msg.text.map((t) => <li key={t}>{t}</li>)}</ul>}
    </Note>
  ) : null;

export const Empty: React.FC<{ title: string; children?: React.ReactNode }> = ({ title, children }) => (
  <div className="px-5 py-10 text-center">
    <p className="text-xs font-semibold text-slate-700">{title}</p>
    {children && <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">{children}</p>}
  </div>
);

// ------------------------------------------------------------------ tables

export interface Column<T> {
  key: string;
  label: React.ReactNode;
  num?: boolean;
  className?: string;
  render?: (row: T) => React.ReactNode;
}
const cell = 'px-3 first:pl-5 last:pr-5';

export function DataTable<T extends Record<string, any>>({ cols, rows, rowKey, empty = 'Nothing here yet.', onRow, isActive, footer, maxHeight }: {
  cols: Column<T>[]; rows: T[]; rowKey?: (r: T, i: number) => string; empty?: React.ReactNode; onRow?: (r: T) => void; isActive?: (r: T) => boolean;
  footer?: React.ReactNode[]; maxHeight?: string;
}) {
  if (!rows.length) return typeof empty === 'string' ? <Empty title={empty} /> : <>{empty}</>;
  return (
    <div className={`overflow-auto ${maxHeight || ''}`}>
      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} scope="col" className={`${cell} py-2.5 sticky top-0 z-10 bg-slate-50 font-medium text-slate-500 whitespace-nowrap ${c.num ? 'text-right' : 'text-left'}`}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={rowKey ? rowKey(r, i) : r._id || i}
              tabIndex={onRow ? 0 : undefined}
              onClick={onRow && (() => onRow(r))}
              onKeyDown={onRow && ((e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onRow(r); })}
              className={`border-t border-slate-100 ${onRow ? 'cursor-pointer hover:bg-primary-subtle focus-visible:bg-primary-subtle focus-visible:outline-none' : ''} ${isActive?.(r) ? 'bg-primary-subtle' : ''}`}
            >
              {cols.map((c) => (
                <td key={c.key} className={`${cell} py-3 text-slate-700 ${c.num ? 'text-right whitespace-nowrap' : ''} ${c.className || ''}`}>{c.render ? c.render(r) : String(r[c.key] ?? '–')}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer && (
          <tfoot>
            <tr>
              {footer.map((f, i) => (
                <td key={i} className={`${cell} py-3 sticky bottom-0 bg-slate-50 border-t border-slate-200 font-semibold text-slate-900 ${cols[i]?.num ? 'text-right whitespace-nowrap' : ''}`}>{f}</td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export const Person: React.FC<{ name?: string; code?: string }> = ({ name, code }) => (
  <span className="block min-w-32">
    <span className="block font-medium text-slate-900">{name}</span>
    {code && <span className="block text-[11px] text-slate-500">{code}</span>}
  </span>
);

// ------------------------------------------------------------------ dialogs

export const Dialog: React.FC<{ title: string; subtitle?: string; onClose: () => void; wide?: boolean; footer?: React.ReactNode; children?: React.ReactNode }> = ({
  title, subtitle, onClose, wide, footer, children,
}) => {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    (box.current?.querySelector<HTMLElement>('[data-autofocus]') || box.current)?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close.current(); } };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); before?.focus?.(); };
  }, []);
  return (
    <div className="fixed inset-0 m-0! z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div ref={box} tabIndex={-1} className={`bg-white rounded-xl w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} shadow-2xl flex flex-col max-h-[90vh] focus:outline-none`}>
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200">
          <div>
            <h3 className="text-base font-semibold text-navy">{title}</h3>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        {children != null && <div className="p-6 overflow-y-auto space-y-4 text-xs text-slate-700">{children}</div>}
        {footer && <div className="flex flex-wrap justify-end gap-2 px-6 py-4 border-t border-slate-200">{footer}</div>}
      </div>
    </div>
  );
};

export interface AskOptions {
  title: string;
  body?: React.ReactNode;
  confirm: string;
  tone?: Tone;
  /** Asks for a value too. Required unless `optional`. */
  input?: { label: string; type?: 'text' | 'number' | 'month'; initial?: string; placeholder?: string; optional?: boolean; multiline?: boolean };
}

/**
 * In-page replacement for window.confirm / window.prompt.
 * `await ask({...})` gives the typed text ('' when no input was asked for), or null when cancelled.
 */
export function useAsk(): [(o: AskOptions) => Promise<string | null>, React.ReactNode] {
  const [state, setState] = useState<{ o: AskOptions; done: (v: string | null) => void } | null>(null);
  const [value, setValue] = useState('');
  const ask = useCallback((o: AskOptions) => new Promise<string | null>((done) => {
    setValue(o.input?.initial || '');
    setState({ o, done });
  }), []);
  const finish = (v: string | null) => { state?.done(v); setState(null); };
  const o = state?.o;
  const blocked = !!o?.input && !o.input.optional && !value.trim();
  const inputProps = {
    'data-autofocus': true, value, placeholder: o?.input?.placeholder,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValue(e.target.value),
  };
  const node = o ? (
    <Dialog title={o.title} onClose={() => finish(null)}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!blocked) finish(value.trim()); }}>
        {o.body && <div className="text-slate-600">{o.body}</div>}
        {o.input && (
          <Field label={o.input.label}>
            {o.input.multiline
              ? <textarea {...inputProps} rows={3} className={`${field} h-auto! py-2`} />
              : <input {...inputProps} type={o.input.type || 'text'} min={0} step="any" className={field} />}
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Btn onClick={() => finish(null)}>Cancel</Btn>
          <Btn type="submit" tone={o.tone || 'primary'} disabled={blocked} data-autofocus={o.input ? undefined : true}>{o.confirm}</Btn>
        </div>
      </form>
    </Dialog>
  ) : null;
  return [ask, node];
}
