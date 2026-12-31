import { usePageTabs } from '../../context/PageTabsContext';
import React, { useEffect, useState } from 'react';
import { request, api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { apiErrorMessages, canWriteMaster, isReadOnlyRole, moduleRoles } from '../../utils/access';
import { Lock, Unlock, Upload, X } from 'lucide-react';
import { BulkUploadButton } from '../common/BulkUpload';
import { MyMonth } from './MyMonth';
import { PolicyList } from './PolicyList';
import { officeMonth, officeToday } from '../../utils/officeDate';
import { MissedPunchBanner } from '../ai/MissedPunchBanner';
import { useStickyState } from '../../utils/useStickyState';

/**
 * Attendance requests (regularization / overtime / comp-off), manager approvals, the month
 * summary that feeds payroll, and HR tools (bulk upload, devices, lock / unlock, settings).
 */

type Kind = 'REGULARIZATION' | 'OVERTIME' | 'COMP_OFF';
interface AttRequest {
  _id: string;
  kind: Kind;
  employeeName: string;
  date: string;
  reason: string;
  checkInTime?: string;
  checkOutTime?: string;
  hours?: number;
  days?: number;
  amount?: number;
  expiresOn?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  approverName: string;
  decidedBy?: string;
  comment?: string;
  canDecide: boolean;
}
interface SummaryRow {
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  workingDays: number;
  presentDays: number;
  leaveDays: number;
  absentDays: number;
  halfDays: number;
  lateMarks: number;
  lateDeductionDays: number;
  lopDays: number;
  approvedOvertimeHours: number;
  attendanceExempt?: boolean;
  payrollOnAttendance?: boolean;
  missedPunches?: number;
  missedPunchDates?: string[];
  plDeducted?: number;
  missedPunchLopDays?: number;
  attendanceLopDays?: number;
}

const KIND_LABEL: Record<Kind, string> = { REGULARIZATION: 'Regularization (missed punch)', OVERTIME: 'Overtime', COMP_OFF: 'Comp-off' };
const STATUS_STYLE: Record<string, string> = { PENDING: 'bg-amber-100 text-amber-800', APPROVED: 'bg-emerald-100 text-emerald-800', REJECTED: 'bg-rose-100 text-rose-800' };
const inputCls = 'w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-primary/25';
const btn = (tone: string) => `px-3 py-1.5 rounded-lg font-semibold text-xs cursor-pointer disabled:opacity-50 ${tone}`;
const thisMonth = officeMonth;
const ATT_HR = moduleRoles('attendance', ['ADMIN', 'ADMIN_1', 'HR'], 'write');
const ATT_ADMIN = moduleRoles('attendance', ['ADMIN', 'ADMIN_1', 'HR', 'ADMIN_2'], 'write');
const DEVICE_ADMIN = moduleRoles('attendance', ['ADMIN', 'ADMIN_1', 'ADMIN_2'], 'write', false);
const ATT_TOOLS = moduleRoles('attendance', ['ADMIN', 'ADMIN_1', 'HR', 'ADMIN_2', 'AUDITORS']);
// Attendance exception / Payroll on attendance lists: HR edits; admins, auditors and finance can look
const POLICY_VIEW = moduleRoles('attendance', ['ADMIN', 'ADMIN_1', 'HR', 'ADMIN_2', 'AUDITORS', 'FINANCE', 'ACCOUNTS']);

/** Attendance's sub-pages (sidebar): "Today" shows `today` (check-in and log), the rest the request panel. */
type AttTab = 'today' | 'calendar' | 'requests' | 'approvals' | 'summary' | 'exceptions' | 'payrollbasis' | 'tools';

/** The Attendance sub-pages a role sees; `approvals` is the count waiting (unknown until the page loads its data). */
export const attendanceTabs = (role: string, hasEmployee: boolean, approvals?: number) => {
  const readOnly = isReadOnlyRole(role);
  const isHr = ATT_HR.includes(role);
  const rows: [AttTab, string, boolean][] = [
    ['today', 'Today', true],
    ['calendar', 'My calendar & rules', hasEmployee],
    ['requests', 'My requests', !readOnly],
    ['approvals', approvals === undefined ? 'Approvals' : `Approvals (${approvals})`, (approvals || 0) > 0 || role === 'MANAGER' || isHr],
    ['summary', 'Month summary', true],
    ['exceptions', 'Attendance exception', POLICY_VIEW.includes(role)],
    ['payrollbasis', 'Payroll on attendance', POLICY_VIEW.includes(role)],
    ['tools', 'HR tools', ATT_TOOLS.includes(role)],
  ];
  return rows.filter(([, , s]) => s).map(([id, label]) => ({ id, label }));
};

export const AttendanceWorkflow: React.FC<{ today: React.ReactNode }> = ({ today }) => {
  const { user } = useAuth();
  const role = user?.role || 'EMPLOYEE';
  const readOnly = isReadOnlyRole(role);
  const isHr = ATT_HR.includes(role);
  const [mine, setMine] = useState<AttRequest[]>([]);
  const [approvals, setApprovals] = useState<AttRequest[]>([]);
  const [waiting, setWaiting] = useState(0); // everything waiting for you, whatever the filter
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const flash = (text: string, ok = true) => { setMsg({ ok, text }); window.setTimeout(() => setMsg(null), 7000); };

  // View requests for a date range (the attendance date they are for) and a type
  const [range, setRange] = useStickyState<{ from: string; to: string; kind: Kind | 'ALL' }>('attendance.requests.range', { from: '', to: '', kind: 'ALL' });
  const [rangeError, setRangeError] = useState('');
  const query = () => {
    const q = new URLSearchParams();
    if (range.from) q.set('dateFrom', range.from);
    if (range.to) q.set('dateTo', range.to);
    if (range.kind !== 'ALL') q.set('kind', range.kind);
    return q.toString() ? `&${q}` : '';
  };
  const load = () => {
    if (range.from && range.to && range.from > range.to) { setRangeError('From date cannot be after To date.'); return; }
    setRangeError('');
    request<{ requests: AttRequest[] }>(`/attendance/requests?scope=mine${query()}`).then((r) => setMine(r.requests)).catch(() => {});
    request<{ requests: AttRequest[] }>(`/attendance/requests?scope=approvals${query()}`).then((r) => setApprovals(r.requests)).catch(() => {});
    request<{ requests: AttRequest[] }>('/attendance/requests?scope=approvals').then((r) => setWaiting(r.requests.length)).catch(() => {});
  };
  useEffect(load, [range.from, range.to, range.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = !!(range.from || range.to || range.kind !== 'ALL');
  const filterBar = (
    <div className="flex flex-wrap items-end gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50">
      <label className="text-[11px] font-medium text-slate-600">From date
        <input type="date" value={range.from} max={range.to || undefined} onChange={(e) => setRange({ ...range, from: e.target.value })} className={`${inputCls} mt-1 w-40 bg-white`} />
      </label>
      <label className="text-[11px] font-medium text-slate-600">To date
        <input type="date" value={range.to} min={range.from || undefined} onChange={(e) => setRange({ ...range, to: e.target.value })} className={`${inputCls} mt-1 w-40 bg-white`} />
      </label>
      <label className="text-[11px] font-medium text-slate-600">Type
        <select value={range.kind} onChange={(e) => setRange({ ...range, kind: e.target.value as Kind | 'ALL' })} className={`${inputCls} mt-1 w-56 bg-white`}>
          <option value="ALL">All types</option>
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
      </label>
      {filtered && <button type="button" onClick={() => setRange({ from: '', to: '', kind: 'ALL' })} className={btn('text-slate-600 border border-slate-300 bg-white')}>Clear</button>}
      {rangeError && <p role="alert" className="w-full text-xs text-rose-700">{rangeError}</p>}
    </div>
  );

  // raise
  const [form, setForm] = useState<{ kind: Kind; date: string; checkInTime: string; checkOutTime: string; hours: string; reason: string } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const raise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setErrors([]);
    try {
      await request('/attendance/requests', { method: 'POST', body: JSON.stringify({ ...form, hours: form.hours ? Number(form.hours) : undefined }) });
      setForm(null);
      flash('Request sent to your manager for approval.');
      load();
    } catch (err: any) {
      setErrors(apiErrorMessages(err));
    }
  };

  // decide
  const [deciding, setDeciding] = useState<{ r: AttRequest; decision: 'APPROVED' | 'REJECTED' } | null>(null);
  const [comment, setComment] = useState('');
  const decide = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deciding) return;
    setErrors([]);
    try {
      await request(`/attendance/requests/${deciding.r._id}/decide`, { method: 'POST', body: JSON.stringify({ decision: deciding.decision, comment }) });
      setDeciding(null);
      flash(`Request ${deciding.decision.toLowerCase()}.`);
      load();
    } catch (err: any) {
      setErrors(apiErrorMessages(err));
    }
  };

  const row = (r: AttRequest, showName: boolean) => (
    <div key={r._id} className="p-3.5 rounded-xl border border-slate-200 bg-white text-xs flex flex-col md:flex-row md:items-center justify-between gap-2">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2 flex-wrap">
          {showName && <b className="text-slate-900">{r.employeeName}</b>}
          <span className="font-semibold">{KIND_LABEL[r.kind]}</span>
          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${STATUS_STYLE[r.status]}`}>{r.status}</span>
        </div>
        <p className="text-slate-600">
          {r.date}
          {r.kind === 'REGULARIZATION' && ` · ${r.checkInTime} – ${r.checkOutTime}`}
          {r.kind === 'OVERTIME' && ` · ${r.hours} h${r.amount ? ` · ₹${Math.round(r.amount).toLocaleString('en-IN')} to payroll` : ''}`}
          {r.kind === 'COMP_OFF' && ` · ${r.days} day(s)${r.expiresOn ? ` · expires ${r.expiresOn}` : ''}`}
        </p>
        <p className="text-slate-500">{r.reason}</p>
        <p className="text-[11px] text-slate-400">Approver: {r.approverName}{r.decidedBy ? ` · ${r.status.toLowerCase()} by ${r.decidedBy}` : ''}{r.comment ? ` · "${r.comment}"` : ''}</p>
      </div>
      {r.canDecide && !readOnly && (
        <div className="flex gap-2">
          <button onClick={() => { setErrors([]); setComment(''); setDeciding({ r, decision: 'APPROVED' }); }} className={btn('bg-emerald-600 text-white')}>Approve</button>
          <button onClick={() => { setErrors([]); setComment(''); setDeciding({ r, decision: 'REJECTED' }); }} className={btn('bg-white border border-rose-200 text-rose-700')}>Reject</button>
        </div>
      )}
    </div>
  );

  const shownTabs = attendanceTabs(role, !!(user?.employee || user?.employeeId), waiting);
  const shown = shownTabs.map(({ id, label }) => [id, label] as [AttTab, string]);
  const [tab] = usePageTabs<AttTab>('attendance', shownTabs, 'today');
  if (tab === 'today') return <>{!readOnly && <MissedPunchBanner onSent={load} />}{today}</>;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">{shown.find(([id]) => id === tab)?.[1]}</h2>
        {tab === 'requests' && !readOnly && (
          <button onClick={() => { setErrors([]); setForm({ kind: 'REGULARIZATION', date: officeToday(), checkInTime: '09:00', checkOutTime: '18:00', hours: '', reason: '' }); }} className={btn('bg-primary text-white')}>
            Raise request
          </button>
        )}
      </div>
      {msg && <p role="status" className={`text-xs font-semibold ${msg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{msg.text}</p>}

      {tab === 'requests' && (
        <div className="space-y-2">
          <p className="text-[11px] text-slate-500">Missed a punch, worked overtime or worked on a weekly off? Raise it here; nothing changes until your manager approves.</p>
          {filterBar}
          {mine.length ? mine.map((r) => row(r, false)) : <p className="text-xs text-slate-400">{filtered ? 'No requests in this date range.' : 'No requests yet.'}</p>}
        </div>
      )}
      {tab === 'approvals' && (
        <div className="space-y-2">
          {filterBar}
          {approvals.length ? approvals.map((r) => row(r, true)) : <p className="text-xs text-slate-400">{filtered ? 'Nothing waiting for you in this date range.' : 'Nothing waiting for you.'}</p>}
        </div>
      )}
      {tab === 'calendar' && <MyMonth />}
      {tab === 'summary' && <MonthSummary canFinalise={isHr} flash={flash} />}
      {tab === 'exceptions' && <PolicyList list="exempt" />}
      {tab === 'payrollbasis' && <PolicyList list="payroll" />}
      {tab === 'tools' && <HrTools role={role} flash={flash} />}

      {form && (
        <Dialog title="Raise attendance request" onClose={() => setForm(null)}>
          <form onSubmit={raise} className="space-y-3 text-xs">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Kind })} aria-label="Request type" className={inputCls}>
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
            <input type="date" required max={officeToday()} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} aria-label="Date" className={inputCls} />
            {form.kind === 'REGULARIZATION' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input type="time" required value={form.checkInTime} onChange={(e) => setForm({ ...form, checkInTime: e.target.value })} aria-label="Check-in" className={inputCls} />
                <input type="time" required value={form.checkOutTime} onChange={(e) => setForm({ ...form, checkOutTime: e.target.value })} aria-label="Check-out" className={inputCls} />
              </div>
            )}
            {form.kind === 'OVERTIME' && (
              <input type="number" step="0.25" min="0.25" required placeholder="Overtime hours" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} aria-label="Hours" className={inputCls} />
            )}
            {form.kind === 'COMP_OFF' && <p className="text-slate-500">For work on a weekly off or holiday. Approved comp-off is credited to your leave and expires after a set number of days.</p>}
            <textarea required rows={2} placeholder="Reason" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} aria-label="Reason" className={inputCls} />
            <ErrorList list={errors} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setForm(null)} className={btn('text-slate-600')}>Cancel</button>
              <button type="submit" className={btn('bg-primary text-white')}>Submit</button>
            </div>
          </form>
        </Dialog>
      )}
      {deciding && (
        <Dialog title={`${deciding.decision === 'APPROVED' ? 'Approve' : 'Reject'} ${KIND_LABEL[deciding.r.kind].toLowerCase()}`} onClose={() => setDeciding(null)}>
          <form onSubmit={decide} className="space-y-3 text-xs">
            <p>{deciding.r.employeeName} · {deciding.r.date}</p>
            <textarea rows={2} required={deciding.decision === 'REJECTED'} placeholder={deciding.decision === 'REJECTED' ? 'Reason (required)' : 'Comment'} value={comment} onChange={(e) => setComment(e.target.value)} aria-label="Comment" className={inputCls} />
            <ErrorList list={errors} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeciding(null)} className={btn('text-slate-600')}>Back</button>
              <button type="submit" className={btn(deciding.decision === 'APPROVED' ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white')}>Confirm</button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
};

const Dialog: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
    <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-3 shadow-2xl">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        <button onClick={onClose} aria-label="Close" className="text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
      </div>
      {children}
    </div>
  </div>
);

const ErrorList: React.FC<{ list: string[] }> = ({ list }) =>
  list.length ? <div role="alert" className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{list.join(' ')}</div> : null;

const MonthSummary: React.FC<{ canFinalise: boolean; flash: (t: string, ok?: boolean) => void }> = ({ canFinalise, flash }) => {
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<{ rows: SummaryRow[]; finalised: boolean; finalisedBy?: string; locked: boolean } | null>(null);
  const load = () => request<{ rows: SummaryRow[]; finalised: boolean; finalisedBy?: string; locked: boolean }>(`/attendance/summary?month=${month}`).then(setData).catch(() => setData(null));
  useEffect(() => { load(); }, [month]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" className="rounded-lg border border-slate-300 px-2 py-1.5" />
        {data && <span className="text-slate-500">{data.finalised ? `Finalised${data.finalisedBy ? ` by ${data.finalisedBy}` : ''}` : 'Not finalised'}{data.locked ? ' · locked' : ''}</span>}
        {canFinalise && data && !data.locked && (
          <button
            onClick={async () => {
              if (!window.confirm(`Finalise ${month}?\n\n• Missed punches with no regularization request are deducted from privilege leave, or sent to payroll as LOP when there is none left.\n• Absent days, half days and late marks are sent as LOP only for employees paid on attendance.\n• Exempted employees are not deducted.`)) return;
              try {
                await request('/attendance/finalize', { method: 'POST', body: JSON.stringify({ month }) });
                flash('Month finalised: privilege leave deducted for missed punches and LOP sent to payroll.');
                load();
              } catch (err: any) {
                flash(err.message, false);
              }
            }}
            className={btn('bg-primary text-white')}
          >
            Finalise for payroll
          </button>
        )}
      </div>
      <div className="overflow-x-auto border border-slate-200 rounded-xl">
        <table className="w-full text-left">
          <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500">
            <tr>{['Employee', 'Working', 'Present', 'Leave', 'Absent', 'Half days', 'Late', 'Late deduction', 'Missed punches', 'PL deducted', 'LOP days', 'OT hours'].map((h) => <th key={h} className="py-2 px-3">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data?.rows.map((r) => (
              <tr key={r.employeeId}>
                <td className="py-2 px-3 font-semibold">
                  {r.employeeName} <span className="text-slate-400 font-normal">{r.employeeCode}</span>
                  <div className="flex flex-wrap gap-1 mt-0.5">
                    {r.attendanceExempt && <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">Exempted</span>}
                    {r.payrollOnAttendance && <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold">Paid on attendance</span>}
                  </div>
                </td>
                {[r.workingDays, r.presentDays, r.leaveDays, r.absentDays, r.halfDays, r.lateMarks, r.lateDeductionDays, r.missedPunches ?? 0, r.plDeducted ?? 0, r.lopDays, r.approvedOvertimeHours].map((v, i) => (
                  <td key={i} title={i === 7 && r.missedPunchDates?.length ? r.missedPunchDates.join(', ') : undefined}
                    className={`py-2 px-3 font-mono ${i === 9 && v ? 'text-rose-700 font-bold' : ''} ${(i === 7 || i === 8) && v ? 'text-fuchsia-700 font-bold' : ''}`}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const HrTools: React.FC<{ role: string; flash: (t: string, ok?: boolean) => void }> = ({ role, flash }) => {
  const canEdit = ATT_ADMIN.includes(role);
  const isDeviceAdmin = DEVICE_ADMIN.includes(role);
  const [locks, setLocks] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);
  const [lockMonth, setLockMonth] = useState(thisMonth());
  const [newKey, setNewKey] = useState<string | null>(null);
  const load = () => {
    request<{ locks: any[] }>('/attendance/locks').then((r) => setLocks(r.locks)).catch(() => {});
    request<{ devices: any[] }>('/attendance/devices').then((r) => setDevices(r.devices)).catch(() => {});
    request<{ settings: any }>('/attendance/settings').then((r) => setSettings(r.settings)).catch(() => {});
  };
  useEffect(load, []);
  const call = async (path: string, body: unknown, ok: string) => {
    try {
      await request(path, { method: 'POST', body: JSON.stringify(body) });
      flash(ok);
      load();
    } catch (err: any) {
      flash(err.message, false);
    }
  };
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
      <section className="border border-slate-200 rounded-xl p-4 space-y-2">
        <h4 className="font-bold text-slate-900">Month lock (after payroll cut-off)</h4>
        {canEdit && (
          <div className="flex gap-2">
            <input type="month" value={lockMonth} onChange={(e) => setLockMonth(e.target.value)} aria-label="Month to lock" className="rounded-lg border border-slate-300 px-2 py-1" />
            <button onClick={() => call('/attendance/lock', { month: lockMonth }, `${lockMonth} locked.`)} className={btn('bg-primary text-white flex items-center gap-1')}><Lock className="w-3 h-3" /> Lock</button>
          </div>
        )}
        {locks.map((l) => (
          <div key={l._id} className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
            <span>{l._id}: {l.locked ? `locked by ${l.lockedBy}` : `unlocked by ${l.unlockedBy}`}{l.unlockRequest ? ` · unlock requested by ${l.unlockRequest.by}: "${l.unlockRequest.reason}"` : ''}</span>
            {canEdit && l.locked && !l.unlockRequest && (
              <button onClick={() => { const reason = window.prompt('Why does this month need to be unlocked?'); if (reason) call('/attendance/unlock-request', { month: l._id, reason }, 'Unlock requested; another approver must approve it.'); }} className={btn('bg-white border border-slate-300')}>Request unlock</button>
            )}
            {canEdit && l.unlockRequest && (
              <button onClick={() => call(`/attendance/unlock/${l._id}/approve`, {}, `${l._id} unlocked.`)} className={btn('bg-amber-600 text-white flex items-center gap-1')}><Unlock className="w-3 h-3" /> Approve unlock</button>
            )}
          </div>
        ))}
      </section>

      {ATT_HR.includes(role) && (
        <section className="border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-bold text-slate-900">Bulk attendance upload</h4>
            <BulkUploadButton small kind="attendance" title="Attendance"
              description="One row per employee per day with check-in and check-out times (or ABSENT). An existing record for that day is replaced; late marks and hours follow the employee's shift. Locked months are refused."
              onDone={load} />
          </div>
          <p className="text-slate-500">For days missed by the biometric devices or attendance kept outside the system. Download the Excel template from the upload window; valid rows are saved and rows with errors are listed.</p>
        </section>
      )}

      <section className="border border-slate-200 rounded-xl p-4 space-y-2">
        <h4 className="font-bold text-slate-900 flex items-center gap-1"><Upload className="w-3.5 h-3.5" /> Biometric devices</h4>
        <p className="text-slate-500">Devices post punches to <code>/api/attendance/device-punches</code> with their key; duplicate punches within a minute are ignored.</p>
        {devices.map((d) => <p key={d._id}>{d.name} ({d.location || 'no location'}) · every {d.syncIntervalMinutes} min · last sync {d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString() : 'never'} · {d.punchCount} punches</p>)}
        {isDeviceAdmin && (
          <button
            onClick={async () => {
              const name = window.prompt('Device name (e.g. Pune main door)');
              if (!name) return;
              try {
                const r = await request<{ deviceKey: string }>('/attendance/devices', { method: 'POST', body: JSON.stringify({ name }) });
                setNewKey(r.deviceKey);
                load();
              } catch (err: any) {
                flash(err.message, false);
              }
            }}
            className={btn('bg-primary text-white')}
          >
            Add device
          </button>
        )}
        {newKey && <p className="p-2 rounded bg-amber-50 border border-amber-200">Device key (shown once, configure it on the device): <code className="select-all">{newKey}</code></p>}
      </section>

      {settings && (
        <section className="border border-slate-200 rounded-xl p-4 space-y-2">
          <h4 className="font-bold text-slate-900">Policy</h4>
          {[
            ['lateMarksPerHalfDay', 'Late marks per half-day deduction'],
            ['otMultiplier', 'Overtime rate (× hourly)'],
            ['compOffExpiryDays', 'Comp-off expires after (days)'],
            ['halfDayMinHours', 'Half day below (hours)'],
          ].map(([k, label]) => (
            <label key={k} className="flex items-center justify-between gap-2">
              <span>{label}</span>
              <input type="number" disabled={!canEdit} value={settings[k]} onChange={(e) => setSettings({ ...settings, [k]: Number(e.target.value) })} className="w-20 rounded border border-slate-300 px-2 py-1" />
            </label>
          ))}
          <label className="flex items-center justify-between gap-2">
            <span>Each missed punch left unregularised costs</span>
            <select disabled={!canEdit} value={settings.missedPunchDeductionDays ?? 1} onChange={(e) => setSettings({ ...settings, missedPunchDeductionDays: Number(e.target.value) })} className="rounded border border-slate-300 px-2 py-1">
              <option value={1}>1 day of PL</option>
              <option value={0.5}>Half a day of PL</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-2">
            <span>Punch outside geo-fence</span>
            <select disabled={!canEdit} value={settings.outsideGeofence} onChange={(e) => setSettings({ ...settings, outsideGeofence: e.target.value })} className="rounded border border-slate-300 px-2 py-1">
              <option value="FLAG">Accept and flag</option>
              <option value="BLOCK">Block</option>
            </select>
          </label>
          {canEdit && (
            <button onClick={async () => { try { await request('/attendance/settings', { method: 'PUT', body: JSON.stringify(settings) }); flash('Policy saved.'); } catch (err: any) { flash(err.message, false); } }} className={btn('bg-primary text-white')}>
              Save policy
            </button>
          )}
        </section>
      )}
    </div>
  );
};
