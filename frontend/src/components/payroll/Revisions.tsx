import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { request } from '../../services/api';
import { payrollService, SalaryRevision } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { BulkUploadButton } from '../common/BulkUpload';
import { Btn, Column, DataTable, Dialog, Empty, EmployeeSelect, Field, field, Message, Panel, Person, Pill, useAsk } from './ui';

import { officeToday } from '../../utils/officeDate';
interface PendingIncrement {
  appraisalId: string;
  employeeName: string;
  employeeCode?: string;
  incrementPct?: number;
  oldSalary?: number;
  newSalary?: number;
  effectiveFrom: string;
  proposedBy?: string;
  canApprove: boolean;
}

const change = (from?: number, to?: number) => (from && to ? `${to >= from ? '+' : ''}${(((to - from) / from) * 100).toFixed(1)}%` : '–');

export const RevisionsPanel: React.FC<{ employees: Employee[]; isMaker: boolean; isChecker: boolean }> = ({ employees, isMaker, isChecker }) => {
  const [rows, setRows] = useState<SalaryRevision[]>([]);
  const [increments, setIncrements] = useState<PendingIncrement[]>([]);
  const [form, setForm] = useState({ employeeId: '', newAnnualSalary: '', effectiveFrom: officeToday(), reason: '' });
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<MsgState>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [ask, dialog] = useAsk();
  const load = () => {
    payrollService.revisions().then((r) => setRows(r.revisions)).catch((e) => setMsg(errMsg(e)));
    request<{ increments: PendingIncrement[] }>('/performance/appraisals/increments?status=PENDING_APPROVAL')
      .then((r) => setIncrements(r.increments))
      .catch(() => setIncrements([]));
  };
  useEffect(load, []);

  const propose = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await payrollService.proposeRevision({ ...form, newAnnualSalary: Number(form.newAnnualSalary) });
      setMsg(okMsg('Revision sent for approval.'));
      setForm({ ...form, employeeId: '', newAnnualSalary: '', reason: '' });
      setAdding(false);
      load();
    } catch (err) {
      setFormError(errMsg(err));
    }
  };
  const decide = async (r: SalaryRevision, decision: 'APPROVED' | 'REJECTED') => {
    let comment = '';
    if (decision === 'REJECTED') {
      const c = await ask({ title: `Reject the revision for ${r.employeeName}?`, confirm: 'Reject', tone: 'dangerSolid', input: { label: 'Reason', multiline: true } });
      if (!c) return;
      comment = c;
    }
    try {
      await payrollService.decideRevision(r.employeeId, r._id, decision, comment);
      setMsg(okMsg(`Revision ${decision.toLowerCase()}.`));
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const decidable = increments.filter((i) => i.canApprove);
  const decideIncrements = async (decision: 'APPROVED' | 'REJECTED') => {
    const rejecting = decision === 'REJECTED';
    const comment = await ask(rejecting
      ? { title: `Reject ${decidable.length} increments?`, confirm: 'Reject all', tone: 'dangerSolid', input: { label: 'Reason', multiline: true } }
      : { title: `Approve ${decidable.length} increments?`, body: 'The new salaries apply from their effective dates.', confirm: 'Approve all' });
    if (comment === null) return;
    try {
      const res = await request<{ decided: number }>('/performance/appraisals/increments/approve', {
        method: 'POST',
        body: JSON.stringify({ decision, comment, appraisalIds: decidable.map((i) => i.appraisalId) }),
      });
      setMsg(okMsg(`${res.decided} increment(s) ${decision.toLowerCase()}.`));
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const money: Column<any>[] = [
    { key: 'old', label: 'Current CTC', num: true, render: (r) => fmtMoney(r.oldSalary) },
    { key: 'new', label: 'New CTC', num: true, className: 'font-semibold text-slate-900', render: (r) => fmtMoney(r.newSalary) },
  ];
  const who: Column<any> = { key: 'employeeName', label: 'Employee', render: (r) => <Person name={r.employeeName} code={r.employeeCode} /> };
  return (
    <div className="space-y-4">
      {dialog}
      <Message msg={msg} onClose={() => setMsg(null)} />
      {increments.length > 0 && (
        <Panel
          title={`Appraisal increments awaiting approval (${increments.length})`}
          action={isChecker && (
            <>
              <Btn small tone="danger" disabled={!decidable.length} onClick={() => decideIncrements('REJECTED')}>Reject all</Btn>
              <Btn small tone="success" disabled={!decidable.length} onClick={() => decideIncrements('APPROVED')}>Approve all</Btn>
            </>
          )}
          flush
        >
          <DataTable<PendingIncrement> rows={increments} rowKey={(i) => i.appraisalId} cols={[
            who, ...money,
            { key: 'incrementPct', label: 'Change', num: true, render: (i) => `${i.incrementPct ?? '–'}%` },
            { key: 'effectiveFrom', label: 'Effective from' }, { key: 'proposedBy', label: 'Proposed by' },
          ]} />
        </Panel>
      )}
      <Panel
        title="Salary revisions"
        subtitle="A new salary applies only after approval. Backdated revisions are paid as arrears."
        action={isMaker && (
          <span className="inline-flex gap-2">
            <BulkUploadButton small kind="salary-revisions" title="Salary revisions"
              description="Appraisal letters for many employees at once. Every row becomes a proposal that a checker approves before the new CTC applies."
              onDone={load} />
            <Btn small tone="primary" icon={Plus} onClick={() => { setFormError(null); setAdding(true); }}>Propose revision</Btn>
          </span>
        )}
        flush
      >
        <DataTable
          rows={rows}
          empty={<Empty title="No salary revisions yet">Proposed changes to an employee's CTC are listed here with their approval status.</Empty>}
          cols={[
            who, ...money,
            { key: 'change', label: 'Change', num: true, render: (r) => change(r.oldSalary, r.newSalary) },
            { key: 'effectiveFrom', label: 'Effective from', className: 'whitespace-nowrap' },
            { key: 'reason', label: 'Reason', className: 'min-w-32', render: (r) => r.reason || r.source || '–' },
            { key: 'proposedBy', label: 'Proposed by' },
            { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
            {
              key: 'a', label: '', num: true, render: (r) => isChecker && r.status === 'PENDING_APPROVAL' && (
                <span className="inline-flex gap-2" title={r.canDecide ? undefined : 'You proposed it or it is your own salary'}>
                  <Btn small tone="danger" disabled={!r.canDecide} onClick={() => decide(r, 'REJECTED')}>Reject</Btn>
                  <Btn small tone="success" disabled={!r.canDecide} onClick={() => decide(r, 'APPROVED')}>Approve</Btn>
                </span>
              ),
            },
          ]}
        />
      </Panel>
      {adding && (
        <Dialog title="Propose a salary revision" onClose={() => setAdding(false)}>
          <form className="space-y-4" onSubmit={propose}>
            <Message msg={formError} />
            <Field label="Employee"><EmployeeSelect employees={employees} value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })} /></Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="New annual CTC (₹)"><input className={field} type="number" value={form.newAnnualSalary} onChange={(e) => setForm({ ...form, newAnnualSalary: e.target.value })} /></Field>
              <Field label="Effective from"><input className={field} type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></Field>
            </div>
            <Field label="Reason"><input className={field} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
            <div className="flex justify-end gap-2"><Btn onClick={() => setAdding(false)}>Cancel</Btn><Btn type="submit" tone="primary">Send for approval</Btn></div>
          </form>
        </Dialog>
      )}
    </div>
  );
};
