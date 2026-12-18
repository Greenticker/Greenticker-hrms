import React, { useEffect, useState } from 'react';
import { ArrowRight, Lock, Plus, Trash2 } from 'lucide-react';
import { payrollService } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { BulkUploadButton } from '../common/BulkUpload';
import { Btn, DataTable, Dialog, EmployeeSelect, Field, field, Message, MonthPicker, monthName, Panel, Pill, useAsk } from './ui';

type InputsData = Awaited<ReturnType<typeof payrollService.inputs>>;
type Category = InputsData['categories'][number];

const stamp = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
};
const lastChange = (rows: any[]) => rows.reduce((m: string, r) => { const t = r.updatedAt || r.createdAt || ''; return t > m ? t : m; }, '');

export const InputsPanel: React.FC<{ month: string; setMonth: (m: string) => void; employees: Employee[]; isMaker: boolean; onNext: () => void }> = ({ month, setMonth, employees, isMaker, onNext }) => {
  const [data, setData] = useState<InputsData | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [adding, setAdding] = useState<Category | null>(null);
  const [form, setForm] = useState({ employeeId: '', kind: '', amount: '', label: '' });
  const [formError, setFormError] = useState<MsgState>(null);
  const [ask, dialog] = useAsk();

  const load = () => payrollService.inputs(month).then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, [month]);

  const manualOf = (cat: Category) => cat.kinds.filter((k) => data?.manualKinds.includes(k));
  const startAdd = (cat: Category) => {
    setForm({ employeeId: '', kind: manualOf(cat)[0] || '', amount: '', label: '' });
    setFormError(null);
    setAdding(cat);
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.employeeId || !form.kind) { setFormError({ ok: false, text: ['Choose an employee and a type.'] }); return; }
    try {
      await payrollService.addInput({ employeeId: form.employeeId, month, kind: form.kind, amount: Number(form.amount), label: form.label });
      setAdding(null);
      setMsg(okMsg('Input added.'));
      load();
    } catch (err) {
      setFormError(errMsg(err));
    }
  };
  const remove = async (r: any) => {
    const yes = await ask({ title: 'Remove this input?', body: `${data?.kinds[r.kind]?.label || r.kind} for ${r.employeeName}.`, confirm: 'Remove', tone: 'dangerSolid' });
    if (yes !== null) payrollService.removeInput(r._id).then(load).catch((e) => setMsg(errMsg(e)));
  };
  const locked = !!data?.locked;

  return (
    <div className="space-y-4">
      {dialog}
      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <MonthPicker value={month} onChange={setMonth} />
          <p className="text-xs text-slate-600 flex-1 min-w-48">
            {locked ? <span className="inline-flex items-center gap-1"><Lock className="w-3.5 h-3.5" /> Payroll is locked for this month.</span> : 'Add everything that changes pay this month, then go to the payroll run.'}
          </p>
          {isMaker && (
            <BulkUploadButton kind="pay-inputs" title="Pay inputs"
              description="Bonuses, reimbursements, deductions, arrears and overrides for many employees. Each row names its payroll month; locked months are refused, and an input already added is not added twice."
              onDone={load} />
          )}
          <Btn icon={ArrowRight} onClick={onNext}>Go to payroll run</Btn>
        </div>
      </Panel>
      <Message msg={msg} onClose={() => setMsg(null)} />

      <div className="grid lg:grid-cols-2 gap-4 items-start">
        {(data?.categories || []).map((cat) => {
          const rows = (data?.inputs || []).filter((r) => cat.kinds.includes(r.kind));
          const changed = stamp(lastChange(rows));
          const auto = cat.id === 'joinees_exits';
          return (
            <Panel
              key={cat.id}
              title={cat.label}
              subtitle={auto ? 'Automatic: part months are worked out from joining and last working dates.' : rows.length ? `${rows.length} this month${changed ? `, last changed ${changed}` : ''}` : 'Nothing added this month'}
              action={isMaker && !locked && manualOf(cat).length > 0 && <Btn small icon={Plus} aria-label={`Add to ${cat.label}`} onClick={() => startAdd(cat)}>Add</Btn>}
              flush
            >
              {rows.length > 0 ? (
                <DataTable
                  rows={rows}
                  maxHeight="max-h-80"
                  cols={[
                    { key: 'employeeName', label: 'Employee', className: 'font-medium text-slate-900' },
                    { key: 'kind', label: 'Type', render: (r) => <>{data?.kinds[r.kind]?.label || r.kind}{r.source === 'SCHEDULE' && <> <Pill label="Scheduled" tone="blue" /></>}{r.label && <span className="block text-[11px] text-slate-500">{r.label}</span>}</> },
                    { key: 'amount', label: 'Amount or days', num: true, render: (r) => (r.days ? `${r.days} ${Number(r.days) === 1 ? 'day' : 'days'}` : fmtMoney(r.amount)) },
                    {
                      key: 'x', label: '', num: true, render: (r) => isMaker && r.source === 'MANUAL' && !locked && (
                        <button type="button" className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Remove input for ${r.employeeName}`} onClick={() => remove(r)}><Trash2 className="w-4 h-4" /></button>
                      ),
                    },
                  ]}
                />
              ) : undefined}
            </Panel>
          );
        })}
      </div>

      {adding && (
        <Dialog title="Add pay input" subtitle={`${adding.label}, ${monthName(month)}`} onClose={() => setAdding(null)}>
          <form className="space-y-4" onSubmit={add}>
            <Message msg={formError} />
            <Field label="Employee"><EmployeeSelect employees={employees} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Type">
                <select className={field} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                  {manualOf(adding).map((k) => <option key={k} value={k}>{data?.kinds[k]?.label || k}</option>)}
                </select>
              </Field>
              <Field label="Amount (₹)"><input className={field} type="number" step="any" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
            </div>
            <Field label="Note (optional)"><input className={field} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
            <div className="flex justify-end gap-2"><Btn onClick={() => setAdding(null)}>Cancel</Btn><Btn type="submit" tone="primary">Save input</Btn></div>
          </form>
        </Dialog>
      )}
    </div>
  );
};
