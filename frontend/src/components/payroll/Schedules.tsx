import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Pencil, Plus, RotateCcw, SkipForward, Square, Trash2 } from 'lucide-react';
import { payrollService, PaySchedule, ScheduleKind, ScheduleMonth } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { BulkUploadButton } from '../common/BulkUpload';
import { thisMonth } from './Runs';
import {
  Btn, DataTable, Dialog, EmployeeSelect, Field, field, Message, monthName, Note, Panel, Person, Pill, SearchBox, Segmented, shiftMonth, StatRow, useAsk,
} from './ui';

const short = (m?: string | null) => {
  if (!m) return '';
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
};
const monthsBetween = (a: string, b: string) => {
  const [y1, m1] = a.split('-').map(Number);
  const [y2, m2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
};
const STATUS_TONE = { ACTIVE: 'green', STOPPED: 'red', COMPLETED: 'grey' } as const;
type Filter = 'ACTIVE' | 'STOPPED' | 'COMPLETED' | 'ALL';

// ------------------------------------------------------------------ create / edit

type Form = { employeeId: string; kind: string; amount: string; startMonth: string; till: 'month' | 'open' | 'total'; endMonth: string; total: string; label: string; notes: string };

const ScheduleForm: React.FC<{ kinds: ScheduleKind[]; employees: Employee[]; editing?: PaySchedule; onClose: () => void; onSaved: (s: PaySchedule, text: string) => void }> = ({
  kinds, employees, editing, onClose, onSaved,
}) => {
  const start = shiftMonth(thisMonth(), 1);
  const [f, setF] = useState<Form>(editing
    ? { employeeId: editing.employeeId, kind: editing.kind, amount: String(editing.amount), startMonth: editing.startMonth, till: editing.endMonth ? 'month' : 'open',
        endMonth: editing.endMonth || '', total: '', label: editing.label, notes: editing.notes || '' }
    : { employeeId: '', kind: kinds.find((k) => !k.earning)?.kind || '', amount: '', startMonth: start, till: 'month', endMonth: shiftMonth(start, 11), total: '', label: '', notes: '' });
  const [error, setError] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const paid = editing?.progress.monthsPaid || 0;

  // "Recover a total": months needed at the monthly amount; the last month takes what is left
  const amount = Number(f.amount) || 0;
  const total = Number(f.total) || 0;
  const plan = useMemo(() => {
    if (f.till !== 'total' || amount <= 0 || total <= 0 || !f.startMonth) return null;
    const n = Math.ceil(total / amount - 1e-9);
    const last = Math.round((total - amount * (n - 1)) * 100) / 100;
    return { n, endMonth: shiftMonth(f.startMonth, n - 1), last };
  }, [f.till, amount, total, f.startMonth]);
  const endMonth = f.till === 'open' ? null : f.till === 'total' ? plan?.endMonth || null : f.endMonth || null;
  const count = endMonth && f.startMonth && endMonth >= f.startMonth ? monthsBetween(f.startMonth, endMonth) : null;
  const kind = kinds.find((k) => k.kind === f.kind);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.employeeId || !f.kind) { setError({ ok: false, text: ['Choose an employee and a type.'] }); return; }
    if (f.till === 'total' && !plan) { setError({ ok: false, text: ['Enter the monthly amount and the total to recover.'] }); return; }
    if (f.till === 'month' && !f.endMonth) { setError({ ok: false, text: ['Choose the till month, or pick "Until stopped".'] }); return; }
    setBusy(true);
    setError(null);
    try {
      const body = { amount, startMonth: f.startMonth, endMonth, label: f.label, notes: f.notes };
      let s = editing
        ? (await payrollService.updateSchedule(editing._id, body)).schedule
        : (await payrollService.addSchedule({ ...body, employeeId: f.employeeId, kind: f.kind })).schedule;
      if (plan && plan.last !== amount) {
        s = (await payrollService.overrideScheduleMonth(s._id, plan.endMonth, { amount: plan.last, note: 'Balance of the total' })).schedule;
      }
      onSaved(s, editing ? 'Schedule updated. Months not yet locked follow the new plan.' : `Scheduled for ${s.employeeName}.`);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={editing ? 'Edit schedule' : 'New scheduled deduction or payment'} subtitle={editing ? `${editing.employeeName}, ${editing.kindLabel}` : 'Repeats every month in the payroll, from the first month to the last.'} onClose={onClose}>
      <form className="space-y-4" onSubmit={save}>
        <Message msg={error} />
        {!editing && (
          <>
            <Field label="Employee"><EmployeeSelect employees={employees} value={f.employeeId} onChange={(employeeId) => set({ employeeId })} /></Field>
            <Field label="Type">
              <select className={field} value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
                <optgroup label="Deductions">{kinds.filter((k) => !k.earning && !k.zeroAllowed).map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</optgroup>
                <optgroup label="Payments">{kinds.filter((k) => k.earning).map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</optgroup>
                <optgroup label="Statutory overrides">{kinds.filter((k) => k.zeroAllowed).map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</optgroup>
              </select>
            </Field>
          </>
        )}
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Amount per month (₹)" hint={kind?.zeroAllowed ? '0 waives it for those months.' : undefined}>
            <input className={field} type="number" min={0} step="any" value={f.amount} onChange={(e) => set({ amount: e.target.value })} data-autofocus />
          </Field>
          <Field label="From month" hint={paid ? 'Fixed: months have been paid.' : undefined}>
            <input className={field} type="month" value={f.startMonth} disabled={paid > 0} onChange={(e) => e.target.value && set({ startMonth: e.target.value })} />
          </Field>
        </div>
        <fieldset>
          <legend className="text-xs font-medium text-slate-700 mb-1.5">Runs</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {([['month', 'Till a month'], ['total', 'Until a total is reached'], ['open', 'Until stopped']] as const).map(([id, label]) => (
              <label key={id} className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="radio" name="till" checked={f.till === id} onChange={() => set({ till: id })} className="accent-primary" /> {label}
              </label>
            ))}
          </div>
        </fieldset>
        {f.till === 'month' && (
          <Field label="Till month (last month it runs)">
            <input className={field} type="month" min={f.startMonth} value={f.endMonth} onChange={(e) => set({ endMonth: e.target.value })} />
          </Field>
        )}
        {f.till === 'total' && (
          <Field label="Total to recover or pay (₹)" hint={plan ? `${plan.n} months, ${short(f.startMonth)} to ${short(plan.endMonth)}${plan.last !== amount ? `; the last month is ₹${fmtMoney(plan.last)}` : ''}.` : 'The till month is worked out from the monthly amount.'}>
            <input className={field} type="number" min={0} step="any" value={f.total} onChange={(e) => set({ total: e.target.value })} />
          </Field>
        )}
        {count != null && amount > 0 && f.till === 'month' && (
          <p className="text-xs text-slate-600">{count} {count === 1 ? 'month' : 'months'}, {short(f.startMonth)} to {short(endMonth)}: ₹{fmtMoney(amount * count)} in all.</p>
        )}
        {f.till === 'open' && <p className="text-xs text-slate-600">Runs every month from {short(f.startMonth)} until you stop it.</p>}
        <Field label="Description (on the payslip)"><input className={field} value={f.label} placeholder={kind?.label} onChange={(e) => set({ label: e.target.value })} /></Field>
        <Field label="Notes (internal, optional)"><input className={field} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {editing && Object.keys(editing.overrides || {}).length > 0 && <Note>Months you changed or skipped keep their override; ones outside the new period are dropped.</Note>}
        <div className="flex justify-end gap-2"><Btn onClick={onClose}>Cancel</Btn><Btn type="submit" tone="primary" disabled={busy}>{editing ? 'Save changes' : 'Create schedule'}</Btn></div>
      </form>
    </Dialog>
  );
};

// ------------------------------------------------------------------ one month's override

const MonthOverride: React.FC<{ s: PaySchedule; m: ScheduleMonth; onClose: () => void; onSaved: (s: PaySchedule) => void }> = ({ s, m, onClose, onSaved }) => {
  const [amount, setAmount] = useState(String(m.amount ?? s.amount));
  const [note, setNote] = useState(m.override?.note || '');
  const [error, setError] = useState<MsgState>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      onSaved((await payrollService.overrideScheduleMonth(s._id, m.month, { amount: Number(amount), note })).schedule);
    } catch (err) {
      setError(errMsg(err));
    }
  };
  return (
    <Dialog title={`Change ${monthName(m.month)}`} subtitle={`${s.employeeName}, ${s.label}. Every other month stays at ₹${fmtMoney(s.amount)}.`} onClose={onClose}>
      <form className="space-y-4" onSubmit={save}>
        <Message msg={error} />
        <Field label={`Amount for ${monthName(m.month)} (₹)`}><input className={field} type="number" min={0} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} data-autofocus /></Field>
        <Field label="Reason (optional)"><input className={field} value={note} placeholder="e.g. Half month, joined mid-month" onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="flex justify-end gap-2"><Btn onClick={onClose}>Cancel</Btn><Btn type="submit" tone="primary">Save for this month</Btn></div>
      </form>
    </Dialog>
  );
};

// ------------------------------------------------------------------ detail: month by month

const ScheduleDetail: React.FC<{ id: string; isMaker: boolean; onClose: () => void; onEdit: (s: PaySchedule) => void; onChanged: (text?: string) => void }> = ({
  id, isMaker, onClose, onEdit, onChanged,
}) => {
  const [data, setData] = useState<Awaited<ReturnType<typeof payrollService.schedule>> | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [changing, setChanging] = useState<ScheduleMonth | null>(null);
  const [ask, dialog] = useAsk();
  const load = () => payrollService.schedule(id).then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, [id]);
  const s = data?.schedule;
  const done = (text: string) => { setMsg(okMsg(text)); load(); onChanged(); };
  const run = (p: Promise<unknown>, text: string) => p.then(() => done(text)).catch((e) => setMsg(errMsg(e)));

  if (!s || !data) return <Dialog title="Schedule" onClose={onClose}><Message msg={msg} />{!msg && <p>Loading…</p>}</Dialog>;
  const live = s.status === 'ACTIVE' && isMaker;
  const firstOpen = data.months.find((m) => !m.locked)?.month || shiftMonth(thisMonth(), 1);

  const stop = async () => {
    const from = await ask({ title: 'Stop this schedule?', confirm: 'Stop schedule', tone: 'dangerSolid',
      body: `${s.label} for ${s.employeeName}. Months already paid stay paid; nothing is added from the month you choose.`,
      input: { label: 'Stop from (first month without it)', type: 'month', initial: firstOpen } });
    if (from) run(payrollService.stopSchedule(s._id, from, ''), `Stopped from ${monthName(from)}.`);
  };
  const remove = async () => {
    if (await ask({ title: 'Delete this schedule?', body: 'Nothing has been paid from it yet, so it is removed completely.', confirm: 'Delete', tone: 'dangerSolid' }) === null) return;
    payrollService.deleteSchedule(s._id).then(() => { onChanged('Schedule deleted.'); onClose(); }).catch((e) => setMsg(errMsg(e)));
  };
  const p = s.progress;

  return (
    <Dialog wide title={`${s.label}`} subtitle={`${s.employeeName}${s.employeeCode ? ` (${s.employeeCode})` : ''} · ${s.kindLabel} · ${short(s.startMonth)} to ${s.lastMonth ? short(s.lastMonth) : 'until stopped'}`} onClose={onClose}
      footer={<>
        {live && p.monthsPaid === 0 && <Btn tone="danger" icon={Trash2} onClick={remove}>Delete</Btn>}
        {live && <Btn tone="danger" icon={Square} onClick={stop}>Stop</Btn>}
        {live && <Btn icon={Pencil} onClick={() => onEdit(s)}>Edit schedule</Btn>}
        <Btn tone="primary" onClick={onClose}>Close</Btn>
      </>}>
      {dialog}
      <Message msg={msg} onClose={() => setMsg(null)} />
      <StatRow items={[
        { label: 'Per month', value: `₹${fmtMoney(s.amount)}` },
        { label: 'Paid so far', value: `₹${fmtMoney(p.amountPaid)}`, note: `${p.monthsPaid} ${p.monthsPaid === 1 ? 'month' : 'months'}` },
        p.amountPlanned != null
          ? { label: 'Total planned', value: `₹${fmtMoney(p.amountPlanned)}`, note: `${p.monthsPlanned} months`, strong: true }
          : { label: 'Total planned', value: 'Open', note: 'Until stopped', strong: true },
        { label: 'Remaining', value: p.amountPlanned != null ? `₹${fmtMoney(p.amountPlanned - p.amountPaid)}` : '–' },
      ]} />
      {s.stoppedFrom && <Note tone="warn">Stopped from {monthName(s.stoppedFrom)}{s.stopReason ? `: ${s.stopReason}` : ''}.</Note>}
      {data.openEnded && <p className="text-slate-500">Showing the next 12 months; it keeps going until it is stopped.</p>}
      <div className="border border-slate-200 rounded-lg overflow-hidden">
        <DataTable<ScheduleMonth>
          rows={data.months}
          rowKey={(m) => m.month}
          maxHeight="max-h-96"
          cols={[
            { key: 'month', label: 'Month', className: 'font-medium text-slate-900', render: (m) => monthName(m.month) },
            {
              key: 'amount', label: 'Amount', num: true,
              render: (m) => m.amount == null ? <span className="text-slate-400 line-through">₹{fmtMoney(m.planned)}</span>
                : <>₹{fmtMoney(m.paid ? m.paidAmount : m.amount)}{m.override && !m.override.skip && <span className="block text-[11px] text-slate-500">planned ₹{fmtMoney(m.planned)}</span>}</>,
            },
            {
              key: 'state', label: 'Status', render: (m) => (
                <span className="flex flex-wrap items-center gap-1.5">
                  {m.paid ? <Pill label="Paid" tone="green" /> : m.locked ? <Pill label="Locked" tone="grey" /> : m.override?.skip ? <Pill label="Skipped" tone="amber" />
                    : m.override ? <Pill label="Changed" tone="blue" /> : <Pill label="Planned" tone="grey" />}
                  {m.override?.note && <span className="text-[11px] text-slate-500">{m.override.note}</span>}
                </span>
              ),
            },
            {
              key: 'x', label: '', num: true, render: (m) => live && !m.locked && (
                <span className="inline-flex gap-1">
                  {m.amount != null && <Btn small tone="quiet" icon={Pencil} aria-label={`Change ${monthName(m.month)}`} onClick={() => setChanging(m)}>Change</Btn>}
                  {m.amount != null && <Btn small tone="quiet" icon={SkipForward} aria-label={`Skip ${monthName(m.month)}`}
                    onClick={() => run(payrollService.overrideScheduleMonth(s._id, m.month, { skip: true }), `${monthName(m.month)} skipped.`)}>Skip</Btn>}
                  {m.override && <Btn small tone="quiet" icon={RotateCcw} aria-label={`Reset ${monthName(m.month)}`}
                    onClick={() => run(payrollService.resetScheduleMonth(s._id, m.month), `${monthName(m.month)} is back to ₹${fmtMoney(s.amount)}.`)}>Reset</Btn>}
                </span>
              ),
            },
          ]}
        />
      </div>
      {changing && <MonthOverride s={s} m={changing} onClose={() => setChanging(null)} onSaved={() => { setChanging(null); done(`${monthName(changing.month)} changed.`); }} />}
    </Dialog>
  );
};

// ------------------------------------------------------------------ list

export const SchedulesPanel: React.FC<{ employees: Employee[]; isMaker: boolean }> = ({ employees, isMaker }) => {
  const [data, setData] = useState<Awaited<ReturnType<typeof payrollService.schedules>> | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [filter, setFilter] = useState<Filter>('ACTIVE');
  const [q, setQ] = useState('');
  const [form, setForm] = useState<{ editing?: PaySchedule } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => payrollService.schedules().then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);

  const all = data?.schedules || [];
  const rows = all.filter((s) => (filter === 'ALL' || s.status === filter)
    && (!q || `${s.employeeName} ${s.employeeCode} ${s.label} ${s.kindLabel}`.toLowerCase().includes(q.toLowerCase())));
  const count = (f: Filter) => all.filter((s) => f === 'ALL' || s.status === f).length;
  const nextMonth = shiftMonth(thisMonth(), 0);
  const dueNow = all.filter((s) => s.progress.nextMonth === nextMonth && !s.earning).reduce((t, s) => t + (s.progress.nextAmount || 0), 0);

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <CalendarClock className="w-5 h-5 text-primary shrink-0" aria-hidden="true" />
          <p className="text-xs text-slate-600 flex-1 min-w-64">
            Recoveries, EMIs, premiums and other amounts that repeat every month, from a month till a month of a year (or until stopped).
            Any single month can be changed or skipped. They show up in Pay inputs and the payroll run on their own.
          </p>
          {isMaker && (
            <>
              <BulkUploadButton kind="pay-schedules" title="Scheduled deductions and payments"
                description="One row per schedule: employee code, type, amount per month, from month and till month (blank runs until stopped). Locked months are refused."
                onDone={load} />
              <Btn tone="primary" icon={Plus} onClick={() => setForm({})}>New schedule</Btn>
            </>
          )}
        </div>
      </Panel>
      <Message msg={msg} onClose={() => setMsg(null)} />
      <StatRow items={[
        { label: 'Active schedules', value: count('ACTIVE') },
        { label: `Deductions due in ${monthName(nextMonth)}`, value: `₹${fmtMoney(dueNow)}`, strong: true },
        { label: 'Stopped', value: count('STOPPED') },
        { label: 'Completed', value: count('COMPLETED') },
      ]} />
      <Panel
        title="Schedules"
        subtitle={`${rows.length} shown`}
        action={<>
          <SearchBox value={q} onChange={setQ} placeholder="Search employee or description" />
          <Segmented<Filter> label="Status" value={filter} onChange={setFilter}
            options={[{ id: 'ACTIVE', label: `Active (${count('ACTIVE')})` }, { id: 'STOPPED', label: 'Stopped' }, { id: 'COMPLETED', label: 'Completed' }, { id: 'ALL', label: 'All' }]} />
        </>}
        flush
      >
        <DataTable<PaySchedule>
          rows={rows}
          onRow={(s) => setOpen(s._id)}
          empty={filter === 'ACTIVE' && !all.length ? 'No scheduled deductions yet. Use "New schedule" or the Excel upload.' : 'No schedules match.'}
          cols={[
            { key: 'employeeName', label: 'Employee', render: (s) => <Person name={s.employeeName} code={s.employeeCode} /> },
            { key: 'label', label: 'Type', render: (s) => <><span className="block text-slate-900">{s.label}</span>{s.label !== s.kindLabel && <span className="block text-[11px] text-slate-500">{s.kindLabel}</span>}</> },
            { key: 'amount', label: 'Per month', num: true, render: (s) => <>{s.earning ? '' : '−'}₹{fmtMoney(s.amount)}{Object.keys(s.overrides || {}).length > 0 && <span className="block text-[11px] text-slate-500">{Object.keys(s.overrides).length} month(s) changed</span>}</> },
            { key: 'period', label: 'From – till', render: (s) => <span className="whitespace-nowrap">{short(s.startMonth)} – {s.lastMonth ? short(s.lastMonth) : 'until stopped'}</span> },
            {
              key: 'progress', label: 'Progress', render: (s) => {
                const p = s.progress;
                const pct = p.amountPlanned ? Math.min(100, Math.round((p.amountPaid / p.amountPlanned) * 100)) : null;
                return (
                  <span className="block min-w-36">
                    <span className="block">{p.monthsPaid}{p.monthsPlanned != null ? ` of ${p.monthsPlanned}` : ''} months · ₹{fmtMoney(p.amountPaid)}</span>
                    {pct != null && <span className="block h-1.5 mt-1 rounded bg-slate-100 overflow-hidden" aria-hidden="true"><span className="block h-full bg-primary" style={{ width: `${pct}%` }} /></span>}
                  </span>
                );
              },
            },
            { key: 'next', label: 'Next', render: (s) => s.progress.nextMonth ? <span className="whitespace-nowrap">{short(s.progress.nextMonth)}: ₹{fmtMoney(s.progress.nextAmount)}</span> : '–' },
            { key: 'status', label: 'Status', render: (s) => <Pill label={s.status.charAt(0) + s.status.slice(1).toLowerCase()} tone={STATUS_TONE[s.status]} /> },
          ]}
        />
      </Panel>

      {open && !form && <ScheduleDetail id={open} isMaker={isMaker} onClose={() => setOpen(null)} onEdit={(s) => setForm({ editing: s })} onChanged={(text) => { load(); if (text) setMsg(okMsg(text)); }} />}
      {form && data && (
        <ScheduleForm kinds={data.kinds} employees={employees} editing={form.editing} onClose={() => setForm(null)}
          onSaved={(s, text) => { setForm(null); setMsg(okMsg(text)); load(); setOpen(s._id); }} />
      )}
    </div>
  );
};
