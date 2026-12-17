import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { api } from '../../services/api';
import { errMsg, MsgState } from '../common/ui';
import { ReportData } from '../../utils/reportFiles';
import { Btn, Check, Field, field, Note, Panel, SearchBox } from '../payroll/ui';
import {
  Condition, coverage, CustomReport, Definition, Draft, isNumber, noValue, Op, opLabel, PeriodFields, ReportTable, Source, SourceField, startFrom,
} from './reportParts';

const iconBtn = 'p-1.5 rounded text-slate-500 hover:text-primary hover:bg-slate-100 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed';

export const ReportBuilder: React.FC<{
  sources: Source[]; start: Draft; onCancel: () => void; onSaved: (r: CustomReport) => void; setMsg: (m: MsgState) => void;
}> = ({ sources, start, onCancel, onSaved, setMsg }) => {
  const [draft, setDraft] = useState(start);
  const [find, setFind] = useState('');
  const [preview, setPreview] = useState<{ data: ReportData; of: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { d } = draft;
  const source = sources.find((s) => s.key === d.source)!;
  const byKey = useMemo(() => Object.fromEntries(source.fields.map((f) => [f.key, f])), [source]);
  const set = (change: Partial<Definition>) => setDraft((x) => ({ ...x, d: { ...x.d, ...change } }));

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await work();
    } catch (e) {
      setMsg(errMsg(e));
      document.getElementById('report-builder')?.scrollIntoView({ block: 'center' });
    } finally {
      setBusy(false);
    }
  };
  const showPreview = () => act(async () => setPreview({ data: await api.post<ReportData>('/reports-custom/preview', d), of: JSON.stringify(d) }));
  const save = () => act(async () => {
    const body = { ...d, name: draft.name, shared: draft.shared };
    const { report } = draft.id
      ? await api.put<{ report: CustomReport }>(`/reports-custom/${draft.id}`, body)
      : await api.post<{ report: CustomReport }>('/reports-custom', body);
    onSaved(report);
  });

  // columns
  const move = (i: number, by: number) => {
    const columns = [...d.columns];
    [columns[i], columns[i + by]] = [columns[i + by], columns[i]];
    set({ columns });
  };
  const drop = (key: string) => set({ columns: d.columns.filter((c) => c !== key), ...(d.groupBy && d.sortBy === key ? { sortBy: '' } : {}) });
  const found = source.fields.filter((f) => f.label.toLowerCase().includes(find.trim().toLowerCase()));
  const groups: [string, SourceField[]][] = [[source.label, found.filter((f) => !f.employee)], ['Employee details', found.filter((f) => f.employee)]];

  // conditions
  const setCondition = (i: number, change: Partial<Condition>) => set({ filters: d.filters.map((f, n) => (n === i ? { ...f, ...change } : f)) });
  const addCondition = () => set({ filters: [...d.filters, { field: 'department', op: 'is', value: '' }] });

  const sortable = d.groupBy ? d.columns.filter((c) => c !== d.groupBy && isNumber(byKey[c].kind)).map((c) => byKey[c]) : source.fields;
  const groupable = source.fields.filter((f) => ['choice', 'date', 'month'].includes(f.kind) || f.key === 'name');

  return (
    <div className="space-y-5">
      <div id="report-builder">
        <Panel
          title={draft.id ? 'Edit report' : 'New custom report'}
          action={<><Btn onClick={onCancel}>Cancel</Btn><Btn tone="primary" disabled={busy} onClick={save}>Save report</Btn></>}
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Report name" className="lg:col-span-2">
              <input className={field} maxLength={80} placeholder="For example, Pune joiners this year" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Report about" hint={source.rows.charAt(0).toUpperCase() + source.rows.slice(1)}>
              <select
                className={field}
                value={d.source}
                onChange={(e) => { setPreview(null); setFind(''); set(startFrom(sources.find((s) => s.key === e.target.value)!)); }}
              >
                {sources.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </Field>
            {d.period && <PeriodFields label={source.period!} value={d.period} onChange={(period) => set({ period })} />}
          </div>
          <div className="mt-4">
            <Check label="Share with others" checked={draft.shared} onChange={(shared) => setDraft({ ...draft, shared })} />
            <p className="text-[11px] text-slate-500 mt-1">Others can open it only if their role may see every field in it. Managers see only their own team.</p>
          </div>
        </Panel>
      </div>

      <Panel title="Columns" subtitle="Tick what to show, then set the order." action={<SearchBox value={find} onChange={setFind} placeholder="Find a column…" />}>
        <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
          <div className="space-y-5">
            {groups.map(([title, list]) => list.length > 0 && (
              <fieldset key={title}>
                <legend className="text-xs font-semibold text-slate-900 mb-2">{title}</legend>
                <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  {list.map((f) => (
                    <Check key={f.key} label={f.label} checked={d.columns.includes(f.key)} onChange={(on) => (on ? set({ columns: [...d.columns, f.key] }) : drop(f.key))} />
                  ))}
                </div>
              </fieldset>
            ))}
            {!found.length && <p className="text-xs text-slate-500">No column has that name.</p>}
          </div>
          <div>
            <h3 className="text-xs font-semibold text-slate-900 mb-2">Column order ({d.columns.length})</h3>
            {d.columns.length ? (
              <ol className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {d.columns.map((c, i) => (
                  <li key={c} className="flex items-center gap-1 pl-3 pr-1.5 py-1 text-xs text-slate-700">
                    <span className="flex-1 min-w-0 truncate">{byKey[c].label}</span>
                    <button type="button" className={iconBtn} disabled={i === 0} aria-label={`Move ${byKey[c].label} up`} onClick={() => move(i, -1)}><ArrowUp className="w-3.5 h-3.5" /></button>
                    <button type="button" className={iconBtn} disabled={i === d.columns.length - 1} aria-label={`Move ${byKey[c].label} down`} onClick={() => move(i, 1)}><ArrowDown className="w-3.5 h-3.5" /></button>
                    <button type="button" className={iconBtn} aria-label={`Remove ${byKey[c].label}`} onClick={() => drop(c)}><X className="w-3.5 h-3.5" /></button>
                  </li>
                ))}
              </ol>
            ) : <p className="text-xs text-slate-500">No columns chosen yet.</p>}
          </div>
        </div>
      </Panel>

      <Panel
        title="Conditions"
        subtitle="A record must meet all of these. Two “is” conditions on the same field match either value."
        action={<Btn small icon={Plus} onClick={addCondition}>Add condition</Btn>}
      >
        {d.filters.length ? (
          <ul className="space-y-3">
            {d.filters.map((c, i) => {
              const f = byKey[c.field];
              const valueProps = { className: field, 'aria-label': `Value for condition ${i + 1}`, value: c.value };
              return (
                <li key={i} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <select
                    className={`${field} flex-1 min-w-40`}
                    aria-label={`Field for condition ${i + 1}`}
                    value={c.field}
                    onChange={(e) => setCondition(i, { field: e.target.value, op: byKey[e.target.value].ops[0], value: '' })}
                  >
                    {source.fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                  </select>
                  <select
                    className={`${field} w-36! shrink-0`}
                    aria-label={`Comparison for condition ${i + 1}`}
                    value={c.op}
                    onChange={(e) => { const op = e.target.value as Op; setCondition(i, { op, ...(noValue(op) ? { value: '' } : {}) }); }}
                  >
                    {f.ops.map((op) => <option key={op} value={op}>{opLabel(op, f.kind)}</option>)}
                  </select>
                  <div className="flex-1 min-w-40">
                    {!noValue(c.op) && (f.choices ? (
                      <select {...valueProps} onChange={(e) => setCondition(i, { value: e.target.value })}>
                        <option value="">Select…</option>
                        {[...new Set([...f.choices, ...(c.value ? [c.value] : [])])].map((v) => <option key={v} value={v}>{v}</option>)}
                      </select>
                    ) : (
                      <input {...valueProps} type={isNumber(f.kind) ? 'number' : f.kind} step={isNumber(f.kind) ? 'any' : undefined} onChange={(e) => setCondition(i, { value: e.target.value })} />
                    ))}
                  </div>
                  <button type="button" className={iconBtn} aria-label={`Remove condition ${i + 1}`} onClick={() => set({ filters: d.filters.filter((_, n) => n !== i) })}><X className="w-4 h-4" /></button>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-xs text-slate-500">No conditions: every record is included.</p>}
      </Panel>

      <Panel title="Group and sort">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Group by">
            <select className={field} value={d.groupBy} onChange={(e) => set({ groupBy: e.target.value, sortBy: '' })}>
              <option value="">No grouping</option>
              {groupable.map((f) => <option key={f.key} value={f.key}>{f.label}{f.kind === 'date' ? ' (by month)' : ''}</option>)}
            </select>
          </Field>
          {d.groupBy && (
            <Field label="For number columns show">
              <select className={field} value={d.measure} onChange={(e) => set({ measure: e.target.value as Definition['measure'] })}>
                <option value="sum">Total</option>
                <option value="avg">Average</option>
              </select>
            </Field>
          )}
          <Field label="Sort by">
            <select className={field} value={d.sortBy} onChange={(e) => set({ sortBy: e.target.value })}>
              <option value="">{d.groupBy ? byKey[d.groupBy].label : 'Default order'}</option>
              {d.groupBy && <option value="count">Count</option>}
              {sortable.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
          </Field>
          <Field label="Order">
            <select className={field} value={d.sortDir} onChange={(e) => set({ sortDir: e.target.value as Definition['sortDir'] })}>
              <option value="asc">Lowest first (A to Z)</option>
              <option value="desc">Highest first (Z to A)</option>
            </select>
          </Field>
        </div>
        {d.groupBy && (
          <p className="text-xs text-slate-500 mt-3">
            Each group shows its count and the {d.measure === 'avg' ? 'average' : 'total'} of every number column you ticked. Other columns are left out.
          </p>
        )}
      </Panel>

      <Panel
        flush={!!preview}
        title="Preview"
        subtitle={preview ? `${coverage(preview.data)}${(preview.data.total || 0) > preview.data.rows.length ? ` · showing the first ${preview.data.rows.length}` : ''}` : 'See the first 20 rows before saving.'}
        action={<Btn small disabled={busy} onClick={showPreview}>{preview ? 'Refresh preview' : 'Show preview'}</Btn>}
      >
        {preview && (
          <>
            {preview.of !== JSON.stringify(d) && <div className="p-4"><Note tone="warn">You changed the report. Refresh the preview to see the result.</Note></div>}
            <ReportTable data={preview.data} />
          </>
        )}
      </Panel>
    </div>
  );
};
