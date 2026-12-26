import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '../../services/api';
import { apiErrorMessages } from '../../utils/access';
import { BulkUploadButton } from '../common/BulkUpload';

/**
 * Attendance exception / Payroll on attendance: every active employee with one checkbox.
 * HR ticks or unticks, then saves; the same list can be imported from Excel (template in the upload window).
 */

export type PolicyListId = 'exempt' | 'payroll';

interface Row {
  employeeId: string;
  employeeCode?: string;
  employeeName: string;
  department?: string;
  designation?: string;
  value: boolean;
  updatedBy?: string;
  updatedAt?: string;
}
interface ListResponse { title: string; rows: Row[]; yes: number; canEdit: boolean; me?: string | null }

const COPY: Record<PolicyListId, { column: string; intro: string; yes: string; upload: string }> = {
  exempt: {
    column: 'Exempted',
    intro: 'Ticked employees do not have to follow the attendance policy. They keep punching in and out, but late marks, missed punches and absences are not deducted from their leave or pay.',
    yes: 'exempted',
    upload: 'One row per employee: employee code and Exempted (Yes or No). Employees not in the file keep their current setting.',
  },
  payroll: {
    column: 'Salary on attendance',
    intro: 'Ticked employees are paid on attendance: when the month is finalised, their absent days, half days and late-mark deductions go to payroll as loss of pay. Everyone starts unticked (No), and their salary is not reduced for attendance.',
    yes: 'paid on attendance',
    upload: 'One row per employee: employee code and Salary on attendance (Yes or No). Employees not in the file keep their current setting.',
  },
};

export const PolicyList: React.FC<{ list: PolicyListId }> = ({ list }) => {
  const copy = COPY[list];
  const [data, setData] = useState<ListResponse | null>(null);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [dept, setDept] = useState('');
  const [show, setShow] = useState<'all' | 'yes' | 'no'>('all');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => {
    setMsg(null);
    api.get<ListResponse>(`/attendance/policy-lists/${list}`)
      .then((r) => { setData(r); setDraft({}); })
      .catch((e) => setMsg({ ok: false, text: e?.message || 'Could not load the list.' }));
  };
  useEffect(load, [list]); // eslint-disable-line react-hooks/exhaustive-deps

  const valueOf = (r: Row) => (r.employeeId in draft ? draft[r.employeeId] : r.value);
  const departments = useMemo(() => [...new Set((data?.rows || []).map((r) => r.department).filter(Boolean) as string[])].sort(), [data]);
  const q = query.trim().toLowerCase();
  const shown = (data?.rows || []).filter((r) =>
    (!dept || r.department === dept)
    && (show === 'all' || (show === 'yes') === valueOf(r))
    && (!q || [r.employeeName, r.employeeCode, r.designation].some((x) => (x || '').toLowerCase().includes(q))));
  const changes = (data?.rows || []).filter((r) => r.employeeId in draft && draft[r.employeeId] !== r.value);
  const yesCount = (data?.rows || []).filter(valueOf).length;
  const editable = (r: Row) => !!data?.canEdit && r.employeeId !== data?.me;

  const setMany = (rows: Row[], value: boolean) =>
    setDraft((d) => { const n = { ...d }; rows.filter(editable).forEach((r) => { n[r.employeeId] = value; }); return n; });

  const save = async () => {
    if (!changes.length) return;
    setSaving(true);
    setMsg(null);
    try {
      const r = await api.put<ListResponse & { changed: number }>(`/attendance/policy-lists/${list}`, {
        changes: changes.map((c) => ({ employeeId: c.employeeId, value: draft[c.employeeId] })),
      });
      setData((d) => (d ? { ...d, rows: r.rows, yes: r.yes } : d));
      setDraft({});
      setMsg({ ok: true, text: `Saved ${r.changed} change${r.changed === 1 ? '' : 's'}.` });
    } catch (e: any) {
      setMsg({ ok: false, text: apiErrorMessages(e).join(' ') });
    } finally {
      setSaving(false);
    }
  };

  if (!data) return msg ? <p className="text-xs text-rose-700">{msg.text}</p> : <p className="text-xs text-slate-500">Loading…</p>;

  return (
    <div className="space-y-3 text-xs">
      <p className="text-slate-600 max-w-3xl">{copy.intro}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, code, designation" aria-label="Search employees"
            className="pl-8 pr-2 py-1.5 rounded-lg border border-slate-300 w-56" />
        </div>
        <select value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department" className="rounded-lg border border-slate-300 px-2 py-1.5">
          <option value="">All departments</option>
          {departments.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select value={show} onChange={(e) => setShow(e.target.value as 'all' | 'yes' | 'no')} aria-label="Show" className="rounded-lg border border-slate-300 px-2 py-1.5">
          <option value="all">Everyone</option>
          <option value="yes">Ticked only</option>
          <option value="no">Unticked only</option>
        </select>
        <span className="text-slate-500">{yesCount} of {data.rows.length} {copy.yes}</span>
        <div className="flex-1" />
        {data.canEdit && (
          <BulkUploadButton small kind={`attendance-${list}`} title={data.title} buttonLabel="Import from Excel"
            description={copy.upload} onDone={load} />
        )}
      </div>

      {data.canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setMany(shown, true)} className="px-2.5 py-1 rounded-lg border border-slate-300 font-semibold cursor-pointer hover:bg-slate-50">Tick all shown</button>
          <button onClick={() => setMany(shown, false)} className="px-2.5 py-1 rounded-lg border border-slate-300 font-semibold cursor-pointer hover:bg-slate-50">Untick all shown</button>
          <div className="flex-1" />
          {changes.length > 0 && <span className="text-amber-700 font-semibold">{changes.length} unsaved change{changes.length === 1 ? '' : 's'}</span>}
          <button onClick={() => setDraft({})} disabled={!changes.length || saving} className="px-3 py-1.5 rounded-lg font-semibold text-slate-600 cursor-pointer disabled:opacity-40">Discard</button>
          <button onClick={save} disabled={!changes.length || saving} className="px-3 py-1.5 rounded-lg font-semibold bg-primary text-white cursor-pointer disabled:opacity-50">
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      )}
      {msg && <p role="status" className={`font-semibold ${msg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{msg.text}</p>}

      <div className="overflow-x-auto border border-slate-200 rounded-xl">
        <table className="w-full text-left">
          <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500">
            <tr>
              <th className="py-2 px-3 w-24">{copy.column}</th>
              <th className="py-2 px-3">Employee</th>
              <th className="py-2 px-3">Department</th>
              <th className="py-2 px-3">Designation</th>
              <th className="py-2 px-3">Last changed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((r) => {
              const v = valueOf(r);
              const dirty = r.employeeId in draft && draft[r.employeeId] !== r.value;
              return (
                <tr key={r.employeeId} className={dirty ? 'bg-amber-50/60' : ''}>
                  <td className="py-2 px-3">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={v} disabled={!editable(r)}
                        onChange={(e) => setDraft((d) => ({ ...d, [r.employeeId]: e.target.checked }))}
                        aria-label={`${copy.column}: ${r.employeeName}`} className="w-4 h-4 accent-primary cursor-pointer disabled:cursor-not-allowed" />
                      <span className={v ? 'font-semibold text-slate-900' : 'text-slate-400'}>{v ? 'Yes' : 'No'}</span>
                    </label>
                  </td>
                  <td className="py-2 px-3 font-semibold text-slate-900">
                    {r.employeeName} <span className="text-slate-400 font-normal">{r.employeeCode}</span>
                    {r.employeeId === data.me && <span className="ml-1 text-[10px] text-slate-400">(you · another HR user changes this)</span>}
                  </td>
                  <td className="py-2 px-3 text-slate-600">{r.department || '—'}</td>
                  <td className="py-2 px-3 text-slate-600">{r.designation || '—'}</td>
                  <td className="py-2 px-3 text-slate-500">{r.updatedBy ? `${r.updatedBy}${r.updatedAt ? ` · ${new Date(r.updatedAt).toLocaleDateString('en-IN')}` : ''}` : '—'}</td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={5} className="py-6 text-center text-slate-400">No employees match.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
};
