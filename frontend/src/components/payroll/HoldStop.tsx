import React, { useEffect, useState } from 'react';
import { Ban, PauseCircle } from 'lucide-react';
import { payrollService, SalaryControl } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { Btn, DataTable, Dialog, Empty, EmployeeSelect, Field, field, Message, monthName, Panel, Person, Pill, useAsk } from './ui';

type Kind = SalaryControl['type'];

const KINDS: { id: Kind; title: string; text: string }[] = [
  { id: 'HOLD', title: 'Hold salary', text: 'The payslip is still prepared, with PF, ESIC and TDS. Only the payment is kept back until you release it.' },
  { id: 'STOP', title: 'Stop salary processing', text: 'The employee is left out of the payroll: no payslip and no pay for those months.' },
];
const period = (c: SalaryControl) => (c.toMonth === c.fromMonth ? monthName(c.fromMonth) : `${monthName(c.fromMonth)} ${c.toMonth ? `to ${monthName(c.toMonth)}` : 'onwards'}`);
const sum = (c: SalaryControl, all = true) => c.held.reduce((n, h) => n + (all || h.payOnRelease ? Math.max(0, h.net) : 0), 0);

/** Hold the payment of an employee's salary, or leave the employee out of the payroll. */
export const HoldStopPanel: React.FC<{ month: string; employees: Employee[]; canEdit: boolean }> = ({ month, employees, canEdit }) => {
  const [rows, setRows] = useState<SalaryControl[] | null>(null);
  const [form, setForm] = useState<{ type: Kind; employeeId: string; fromMonth: string; toMonth: string; reason: string } | null>(null);
  const [formError, setFormError] = useState<MsgState>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  const [ask, dialog] = useAsk();
  const load = () => payrollService.salaryControls().then((r) => setRows(r.controls)).catch((e) => { setRows([]); setMsg(errMsg(e)); });
  useEffect(() => { load(); }, []);

  const start = (type: Kind) => { setFormError(null); setForm({ type, employeeId: '', fromMonth: month, toMonth: '', reason: '' }); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    try {
      const { control } = await payrollService.addSalaryControl(form);
      setForm(null);
      setMsg(okMsg(control.type === 'HOLD'
        ? `${control.employeeName}'s salary is on hold.${control.held.length ? ' If you already downloaded the bank file, download it again.' : ''}`
        : `Salary processing is stopped for ${control.employeeName}. If the month is already prepared, prepare it again.`));
      load();
    } catch (err) {
      setFormError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg(okMsg(ok));
    } catch (e) {
      setMsg(errMsg(e));
    }
    load();
  };
  const release = async (c: SalaryControl) => {
    const now = sum(c, false);
    const months = c.held.filter((h) => h.payOnRelease).map((h) => h.monthName).join(', ');
    const ref = await ask({
      title: `Release ${c.employeeName}'s salary?`,
      body: now > 0
        ? <>The other salaries for {months} are already paid. Pay <strong>₹{fmtMoney(now)}</strong> from the bank first, then enter the reference to mark it as paid.</>
        : 'The salary will be paid with everyone else’s in the next release.',
      confirm: now > 0 ? 'Mark as paid and release' : 'Release hold',
      input: now > 0 ? { label: 'Bank payment or UTR reference' } : undefined,
    });
    if (ref !== null) act(() => payrollService.releaseHold(c._id, ref), `${c.employeeName}'s salary is released.`);
  };
  const resume = async (c: SalaryControl) => {
    const from = await ask({
      title: `Resume salary processing for ${c.employeeName}?`,
      body: 'The stopped months stay unpaid. If something is owed for them, add it as arrears in Pay inputs.',
      confirm: 'Resume processing',
      input: { label: 'First month to pay again', type: 'month', initial: c.fromMonth > month ? c.fromMonth : month },
    });
    if (from) act(() => payrollService.resumeSalary(c._id, from), `${c.employeeName} is back in payroll from ${monthName(from)}.`);
  };

  const active = (rows || []).filter((c) => c.active);
  const past = (rows || []).filter((c) => !c.active);
  return (
    <div className="space-y-4">
      {dialog}
      <Message msg={msg} onClose={() => setMsg(null)} />
      <div className="grid md:grid-cols-2 gap-4">
        {KINDS.map((k) => (
          <Panel key={k.id} title={k.title} subtitle={k.text} action={canEdit && (
            <Btn tone={k.id === 'HOLD' ? 'primary' : 'danger'} icon={k.id === 'HOLD' ? PauseCircle : Ban} onClick={() => start(k.id)}>{k.id === 'HOLD' ? 'Hold a salary' : 'Stop processing'}</Btn>
          )} />
        ))}
      </div>

      <Panel title={`On hold or stopped now${active.length ? ` (${active.length})` : ''}`} flush>
        <DataTable
          rows={active}
          empty={rows ? <Empty title="Nobody is on hold or stopped">Everyone eligible is processed and paid in the monthly payroll.</Empty> : 'Loading…'}
          cols={[
            { key: 'employeeName', label: 'Employee', render: (c) => <Person name={c.employeeName} code={c.employeeCode} /> },
            { key: 'type', label: 'Status', render: (c) => <Pill label={c.type === 'HOLD' ? 'On hold' : 'Stopped'} tone={c.type === 'HOLD' ? 'amber' : 'red'} /> },
            { key: 'period', label: 'Months', className: 'whitespace-nowrap', render: period },
            { key: 'reason', label: 'Reason', className: 'min-w-40', render: (c) => <>{c.reason}<span className="block text-[11px] text-slate-500">by {c.createdBy}</span></> },
            {
              key: 'held', label: 'Kept back', num: true, render: (c) => (c.type === 'STOP' ? '–' : c.held.length
                ? <span className="font-semibold text-slate-900">₹{fmtMoney(sum(c))}<span className="block text-[11px] font-normal text-slate-500">{c.held.length === 1 ? c.held[0].monthName : `${c.held.length} months`}</span></span>
                : 'Nothing yet'),
            },
            ...(canEdit ? [{
              key: 'a', label: '', num: true, render: (c: SalaryControl) => (c.type === 'HOLD'
                ? <Btn small onClick={() => release(c)}>Release</Btn>
                : <Btn small onClick={() => resume(c)}>Resume</Btn>),
            }] : []),
          ]}
        />
      </Panel>

      {past.length > 0 && (
        <Panel title="History" flush>
          <DataTable
            rows={past}
            maxHeight="max-h-80"
            cols={[
              { key: 'employeeName', label: 'Employee', render: (c) => <Person name={c.employeeName} code={c.employeeCode} /> },
              { key: 'type', label: 'What', render: (c) => (c.type === 'HOLD' ? 'Hold' : 'Stop') },
              { key: 'period', label: 'Months', render: (c) => (c.status === 'CANCELLED' ? 'Resumed before it started' : c.type === 'HOLD' ? `From ${monthName(c.fromMonth)}` : period(c)) },
              { key: 'reason', label: 'Reason' },
              { key: 'ended', label: 'Ended by', render: (c) => c.endedBy || 'End month reached' },
              { key: 'paid', label: 'Paid on release', num: true, render: (c) => (c.paidAmount ? <>₹{fmtMoney(c.paidAmount)}<span className="block text-[11px] text-slate-500">{c.paymentReference}</span></> : '–') },
            ]}
          />
        </Panel>
      )}

      {form && (
        <Dialog title={form.type === 'HOLD' ? 'Hold salary' : 'Stop salary processing'} subtitle={KINDS.find((k) => k.id === form.type)!.text} onClose={() => setForm(null)}>
          <form className="space-y-4" onSubmit={save}>
            <Message msg={formError} />
            <Field label="Employee"><EmployeeSelect employees={employees} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="From month"><input type="month" required className={field} value={form.fromMonth} onChange={(e) => setForm({ ...form, fromMonth: e.target.value })} /></Field>
              <Field label="Last month (optional)" hint={`Empty: until you ${form.type === 'HOLD' ? 'release' : 'resume'} it`}>
                <input type="month" min={form.fromMonth} className={field} value={form.toMonth} onChange={(e) => setForm({ ...form, toMonth: e.target.value })} />
              </Field>
            </div>
            <Field label="Reason" hint="Only HR, Finance and Auditors can see this">
              <textarea required rows={2} className={`${field} h-auto! py-2`} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </Field>
            <div className="flex justify-end gap-2">
              <Btn onClick={() => setForm(null)}>Cancel</Btn>
              <Btn type="submit" tone={form.type === 'HOLD' ? 'primary' : 'dangerSolid'} disabled={busy || !form.employeeId}>{form.type === 'HOLD' ? 'Hold salary' : 'Stop processing'}</Btn>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
};
