import React, { useEffect, useMemo, useState } from 'react';
import { Banknote, Check as Tick, ChevronDown, Download, Eye, Lock } from 'lucide-react';
import { payrollService, PayrollException, PayrollRun, PayslipFull } from '../../services/payrollService';
import type { EsicRow, PfRow } from '../../utils/statutoryExcel';
import { apiErrorMessages } from '../../utils/access';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { PayslipDialog, slipStatus } from './MyPay';
import { PayrollCheck } from '../ai/PayrollCheck';
import { Btn, DataTable, Empty, Message, MonthPicker, monthName, Note, Panel, Person, Pill, SearchBox, StatRow, useAsk } from './ui';

export const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const rs = (n?: number) => `₹${fmtMoney(n || 0)}`;
const sentence = (s: string) => { const w = s.replace(/_/g, ' ').toLowerCase(); return w.charAt(0).toUpperCase() + w.slice(1); };

// ------------------------------------------------------------------ progress

/** Where the month stands: prepare, approve and lock, release. */
const Steps: React.FC<{ run?: PayrollRun }> = ({ run }) => {
  const status = run?.status || 'NONE';
  const done = status === 'PAID' ? 3 : status === 'APPROVED' ? 2 : status === 'PENDING_APPROVAL' ? 1 : 0;
  const steps = [
    { label: 'Prepare', who: run?.preparedBy },
    { label: 'Approve and lock', who: run?.approvedBy },
    { label: 'Release payment', who: run?.releasedBy },
  ];
  return (
    <ol className="grid gap-3 sm:grid-cols-3 sm:gap-4">
      {steps.map((s, i) => {
        const complete = i < done;
        const current = i === done;
        return (
          <li key={s.label} aria-current={current ? 'step' : undefined} className={`flex items-center gap-3 sm:block sm:border-t-2 sm:pt-3 ${complete || current ? 'border-primary' : 'border-slate-200'}`}>
            <span className={`flex items-center gap-2 text-xs font-semibold ${current ? 'text-primary' : complete ? 'text-slate-900' : 'text-slate-500'}`}>
              <span className={`w-5 h-5 grid place-items-center rounded-full text-[10px] shrink-0 ${complete ? 'bg-primary text-white' : current ? 'border-2 border-primary text-primary' : 'border border-slate-300 text-slate-500'}`}>
                {complete ? <Tick className="w-3 h-3" aria-label="Done" /> : i + 1}
              </span>
              {s.label}
            </span>
            <span className="text-[11px] text-slate-500 sm:block sm:mt-1 sm:pl-7">{complete ? (s.who ? `by ${s.who}` : 'Done') : current ? 'Next step' : 'Not yet'}</span>
          </li>
        );
      })}
    </ol>
  );
};

// ------------------------------------------------------------------ exceptions and register

const EXCEPTION_LABEL: Record<string, string> = {
  STOPPED: 'Salary processing stopped', ON_HOLD: 'Salary on hold', ZERO_PAY: 'No salary on record', VARIANCE: 'Net pay changed a lot', NEW_IN_PAYROLL: 'New in payroll', PRORATED: 'Paid for part of the month',
  MISSING_BANK: 'No bank account', MISSING_PAN: 'No PAN', MISSING_UAN: 'No UAN', NEGATIVE_NET: 'Net pay is negative', ZERO_NET: 'Net pay is zero', BELOW_MINIMUM_WAGE: 'Below minimum wage',
};

export const Exceptions: React.FC<{ items: PayrollException[] }> = ({ items }) => {
  const groups = useMemo(() => {
    const map = new Map<string, PayrollException[]>();
    items.forEach((x) => map.set(x.type, [...(map.get(x.type) || []), x]));
    return [...map.entries()].sort((a, b) => Number(b[1].some((x) => x.blocking)) - Number(a[1].some((x) => x.blocking)));
  }, [items]);
  const blocking = items.filter((x) => x.blocking).length;
  return (
    <Panel
      title={`Points to check (${items.length})`}
      subtitle={blocking ? `${blocking} must be fixed before payroll can be prepared.` : 'None of these stop the payroll. Open a group to see the employees.'}
      flush
    >
      {groups.map(([type, rows]) => {
        const stops = rows.some((x) => x.blocking);
        return (
          <details key={type} open={stops} className="group border-b border-slate-100 last:border-0">
            <summary className="flex items-center gap-3 px-5 py-3 text-xs cursor-pointer hover:bg-slate-50 list-none [&::-webkit-details-marker]:hidden">
              <ChevronDown className="w-4 h-4 text-slate-400 -rotate-90 group-open:rotate-0" aria-hidden="true" />
              <span className="font-medium text-slate-900">{EXCEPTION_LABEL[type] || sentence(type)}</span>
              <Pill label={`${rows.length} ${rows.length === 1 ? 'employee' : 'employees'}`} tone={stops ? 'red' : 'amber'} />
              {stops && <span className="text-red-700">Must be fixed</span>}
            </summary>
            <ul className="px-5 pb-3 pl-12 max-h-72 overflow-y-auto text-xs">
              {rows.map((x, i) => (
                <li key={i} className="py-1.5 sm:flex gap-3">
                  <span className="font-medium text-slate-900 sm:w-44 shrink-0 block">{x.employeeName}</span><span className="text-slate-600">{x.message}</span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </Panel>
  );
};

const totalOf = (rows: PayslipFull[], k: keyof PayslipFull) => fmtMoney(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0));

const SlipPanel: React.FC<{ title: string; subtitle?: string; rows: PayslipFull[]; action?: React.ReactNode; onOpen: (p: PayslipFull) => void }> = ({ title, subtitle, rows, action, onOpen }) => {
  const [q, setQ] = useState('');
  const find = q.trim().toLowerCase();
  const shown = find ? rows.filter((r) => `${r.employeeName} ${r.employeeCode} ${r.department || ''}`.toLowerCase().includes(find)) : rows;
  return (
    <Panel title={title} subtitle={subtitle} action={<>{action}{rows.length > 5 && <SearchBox value={q} onChange={setQ} placeholder="Search employee" />}</>} flush>
      <DataTable
        rows={shown}
        onRow={onOpen}
        maxHeight="max-h-[60vh]"
        empty={find ? <Empty title="No employee matches that search" /> : <Empty title="No payslips for this month yet">Preview the month to check the figures, then prepare the payroll.</Empty>}
        cols={[
          { key: 'employeeName', label: 'Employee', render: (p) => <Person name={p.employeeName} code={p.employeeCode} /> },
          { key: 'workedDays', label: 'Paid days', num: true },
          { key: 'gross', label: 'Gross', num: true, render: (p) => fmtMoney(p.grossSalary) },
          { key: 'pf', label: 'PF', num: true, render: (p) => fmtMoney(p.providentFund) },
          { key: 'tds', label: 'TDS', num: true, render: (p) => fmtMoney(p.tds) },
          { key: 'ded', label: 'All deductions', num: true, render: (p) => fmtMoney(p.totalDeductions) },
          { key: 'net', label: 'Net pay', num: true, className: 'font-semibold text-slate-900', render: (p) => fmtMoney(p.netSalary) },
          { key: 'var', label: 'vs last month', num: true, render: (p) => (p.variancePct != null ? `${p.variancePct > 0 ? '+' : ''}${p.variancePct}%` : '–') },
          { key: 'status', label: 'Status', render: (p) => <Pill s={slipStatus(p) || 'DRAFT'} /> },
        ]}
        footer={[`Total (${shown.length})`, '', totalOf(shown, 'grossSalary'), totalOf(shown, 'providentFund'), totalOf(shown, 'tds'), totalOf(shown, 'totalDeductions'), totalOf(shown, 'netSalary'), '', '']}
      />
    </Panel>
  );
};

// ------------------------------------------------------------------ runs: maker prepares, checker approves / releases

const FILES: [string, string][] = [['pf-ecr', 'PF text file (ECR)'], ['pt', 'Professional tax'], ['lwf', 'Labour welfare fund']];

export const RunsPanel: React.FC<{ month: string; setMonth: (m: string) => void; goTo: (tab: 'hold') => void; isMaker: boolean; isChecker: boolean; isAccounts: boolean }> = ({
  month, setMonth, goTo, isMaker, isChecker, isAccounts,
}) => {
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [preview, setPreview] = useState<{ rows: PayslipFull[]; totals: Record<string, number> } | null>(null);
  const [exceptions, setExceptions] = useState<PayrollException[]>([]);
  const [register, setRegister] = useState<any>(null);
  const [open, setOpen] = useState<PayslipFull | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [fileWarnings, setFileWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [ask, dialog] = useAsk();

  const loadRuns = () => payrollService.runs().then((r) => setRuns(r.runs)).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { loadRuns(); }, []);
  useEffect(() => {
    let current = true;
    setPreview(null);
    setExceptions([]);
    setRegister(null);
    setFileWarnings([]);
    payrollService.register(month).then((r) => current && setRegister(r)).catch(() => undefined);
    return () => { current = false; };
  }, [month]);

  const run = runs.find((r) => r._id === month);
  const status = run?.status || 'NONE';
  const name = monthName(month);
  const locked = !!run?.locked;
  const final = status === 'APPROVED' || status === 'PAID';

  const act = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg(okMsg(r?.message || ok));
      setPreview(null);
      setExceptions(r?.exceptions || []);
      loadRuns();
      payrollService.register(month).then(setRegister).catch(() => setRegister(null));
    } catch (e: any) {
      setExceptions(e?.data?.exceptions || []);
      setMsg({ ok: false, text: apiErrorMessages(e) });
    } finally {
      setBusy(false);
    }
  };
  const doPreview = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await payrollService.preview(month);
      setPreview(r);
      setExceptions(r.exceptions);
    } catch (e) {
      setMsg(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const download = (p: Promise<void>) => p.catch((e) => setMsg(errMsg(e)));

  const excel = async (kind: 'pf' | 'esic') => {
    setMsg(null);
    setFileWarnings([]);
    try {
      const { downloadEsicExcel, downloadPfExcel } = await import('../../utils/statutoryExcel');
      const warnings = kind === 'pf'
        ? await payrollService.statutorySheet<PfRow>('pf', month).then((s) => { downloadPfExcel(s); return s.warnings; })
        : await payrollService.statutorySheet<EsicRow>('esic', month).then((s) => { downloadEsicExcel(s); return s.warnings; });
      setFileWarnings(warnings);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  const slips: PayslipFull[] = preview?.rows || register?.rows || [];
  const held = slips.filter((p) => slipStatus(p) === 'ON_HOLD');
  const heldNet = held.reduce((n, p) => n + Math.max(0, p.netSalary), 0);
  const stopChanges = run?.stopChanges || [];
  const net = rs(run?.totals?.netSalary);
  const approve = async () => {
    if (await ask({ title: `Approve and lock ${name} payroll?`, body: `Net pay is ${net} for ${run?.totals?.headcount ?? 'all'} employees. After locking, changes need an approved unlock.`, confirm: 'Approve and lock', tone: 'success' }) !== null) {
      act(() => payrollService.approve(month), 'Payroll approved and locked.');
    }
  };
  const sendBack = async () => {
    const c = await ask({ title: `Send ${name} payroll back?`, confirm: 'Send back', tone: 'dangerSolid', input: { label: 'What has to be corrected?', multiline: true } });
    if (c) act(() => payrollService.reject(month, c), 'Payroll sent back for correction.');
  };
  const unpaid: { slipId: string; employeeName: string; employeeCode: string; netSalary: number; bankReady: boolean; released: boolean }[] = register?.unpaid || [];
  const noBank = unpaid.filter((u) => !u.released);
  const noBankNet = noBank.reduce((n, u) => n + u.netSalary, 0);
  const release = async () => {
    const ref = await ask({
      title: `Release ${name} salaries?`,
      body: `This records ${rs((run?.totals?.netSalary || 0) - heldNet - noBankNet)} as paid. It can't be undone.${held.length ? ` ${held.length} on hold (${rs(heldNet)}) will not be paid.` : ''}${noBank.length ? ` ${noBank.length} without a verified bank account (${rs(noBankNet)}) will not be paid; you can pay them once their accounts are verified.` : ''}`,
      confirm: 'Release payment', input: { label: 'Bank payment or UTR reference' },
    });
    if (ref) act(() => payrollService.release(month, ref), 'Salary released; payslips are visible to employees.');
  };
  const askUnlock = async () => {
    const r = await ask({ title: `Ask to unlock ${name}?`, body: 'Someone else has to approve the unlock.', confirm: 'Request unlock', input: { label: 'Why does it need to be unlocked?', multiline: true } });
    if (r) act(() => payrollService.requestUnlock(month, r), 'Unlock requested.');
  };
  const approveUnlock = async () => {
    if (await ask({ title: `Unlock ${name} payroll?`, body: <>Requested by {run?.unlockRequest?.by}: “{run?.unlockRequest?.reason}”. The payroll will have to be prepared and approved again.</>, confirm: 'Unlock month' }) !== null) {
      act(() => payrollService.approveUnlock(month), 'Month unlocked for corrections.');
    }
  };

  const canPrepare = isMaker && !locked && status !== 'PAID';
  const pending = status === 'PENDING_APPROVAL';
  const totals: Record<string, number> | undefined = preview?.totals || (register?.rows?.length ? { ...run?.totals, ...register.totals } : undefined);

  return (
    <div className="space-y-4">
      {dialog}
      <Panel>
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <MonthPicker value={month} onChange={setMonth} />
            <Pill s={status} />
            {locked && <span className="inline-flex items-center gap-1 text-xs text-slate-600"><Lock className="w-3.5 h-3.5" /> Locked</span>}
          </div>
          <Steps run={run} />
          {(isMaker || isChecker) && (pending || status === 'APPROVED') && <PayrollCheck month={month} />}
          <div className="flex flex-wrap sm:justify-end gap-2 empty:hidden">
            {(isMaker || isChecker) && status !== 'PAID' && <Btn icon={Eye} disabled={busy} onClick={doPreview}>Preview</Btn>}
            {canPrepare && (
              <Btn tone={pending ? 'secondary' : 'primary'} disabled={busy} onClick={() => act(() => payrollService.prepare(month), 'Payroll prepared.')}>{pending ? 'Prepare again' : 'Prepare payroll'}</Btn>
            )}
            {isChecker && pending && (
              <>
                <Btn tone="danger" disabled={busy} onClick={sendBack}>Send back</Btn>
                <Btn tone="primary" icon={Lock} disabled={busy || !run?.canApprove || stopChanges.length > 0} onClick={approve}>Approve and lock</Btn>
              </>
            )}
            {isMaker && locked && status !== 'PAID' && !run?.unlockRequest && <Btn tone="quiet" disabled={busy} onClick={askUnlock}>Request unlock</Btn>}
            {isChecker && status === 'APPROVED' && (
              <>
                <Btn icon={Download} onClick={() => download(payrollService.bankAdvice(month))}>Bank file (NEFT)</Btn>
                <Btn tone="primary" icon={Banknote} disabled={busy} onClick={release}>Release payment</Btn>
              </>
            )}
          </div>
        </div>
      </Panel>

      {run?.unlockRequest && (
        <Note tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{run.unlockRequest.by} asked to unlock this month: {run.unlockRequest.reason}</span>
            {isChecker && <Btn small disabled={busy} onClick={approveUnlock}>Review request</Btn>}
          </div>
        </Note>
      )}
      {stopChanges.length > 0 && <Note tone="warn">Salary processing was stopped or resumed for {stopChanges.join(', ')} after this payroll was prepared. Prepare it again before approving.</Note>}
      {held.length > 0 && (
        <Note tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{held.length === 1 ? `${held[0].employeeName}'s salary is` : `${held.length} salaries are`} on hold: {rs(heldNet)} is left out of the bank file and the payment.</span>
            {!isAccounts && <Btn small onClick={() => goTo('hold')}>View holds</Btn>}
          </div>
        </Note>
      )}
      {status === 'APPROVED' && noBank.length > 0 && (
        <Note tone="warn">
          {noBank.length === 1 ? `${noBank[0].employeeName} has` : `${noBank.length} employees have`} no verified bank account. {rs(noBankNet)} is left out of the bank file and will not be marked as paid at release.
        </Note>
      )}
      {status === 'PAID' && unpaid.some((u) => u.released) && (
        <Panel title="Not paid: no verified bank account" subtitle="These salaries were not paid at release. Pay each one once the employee's bank details are verified, and record the bank reference." flush>
          <DataTable rows={unpaid.filter((u) => u.released)} rowKey={(u) => u.slipId} cols={[
            { key: 'n', label: 'Employee', render: (u) => <Person name={u.employeeName} code={u.employeeCode} /> },
            { key: 'net', label: 'Net pay', num: true, render: (u) => rs(u.netSalary) },
            { key: 'b', label: 'Bank account', render: (u) => (u.bankReady ? <Pill s="VERIFIED" /> : <span className="text-xs text-slate-500">Not verified yet</span>) },
            { key: 'a', label: '', num: true, render: (u) => isChecker && (
              <Btn small tone="primary" disabled={busy || !u.bankReady} title={u.bankReady ? undefined : 'Verify the bank details on the employee profile first'}
                onClick={async () => {
                  const ref = await ask({ title: `Pay ${u.employeeName}'s ${name} salary?`, body: `Records ${rs(u.netSalary)} as paid to the verified account.`, confirm: 'Record payment', input: { label: 'Bank payment or UTR reference' } });
                  if (ref) act(() => payrollService.payUnpaid(u.slipId, ref), 'Salary recorded as paid.');
                }}>Pay</Btn>
            ) },
          ]} />
        </Panel>
      )}
      {run?.rejectionComment && status === 'REJECTED' && <Note tone="bad">Sent back for correction: {run.rejectionComment}</Note>}
      {!!run?.conflicts?.length && <Note tone="bad">You cannot approve: you created the employee record of {run.conflicts.join(', ')}.</Note>}
      <Message msg={msg} onClose={() => setMsg(null)} />

      {totals && (
        <StatRow items={[
          { label: 'Employees', value: preview?.rows.length ?? register.rows.length },
          { label: 'Gross pay', value: rs(totals.grossSalary) },
          { label: 'Deductions', value: rs(totals.totalDeductions), note: `TDS ${rs(totals.tds)}` },
          { label: 'Net pay', value: rs(totals.netSalary), strong: true },
          ...(held.length ? [{ label: 'On hold', value: rs(heldNet), note: `To pay now ${rs(totals.netSalary - heldNet)}` }] : []),
          ...(totals.employerCost != null ? [{ label: 'Employer contributions', value: rs(totals.employerCost) }] : []),
        ]} />
      )}

      {!isAccounts && final && (
        <Panel title="Statutory files" subtitle={`For filing ${name} returns.`} action={(
          <>
            <Btn small icon={Download} onClick={() => excel('pf')}>PF Excel</Btn>
            <Btn small icon={Download} onClick={() => excel('esic')}>ESIC Excel</Btn>
            {FILES.map(([k, label]) => <Btn key={k} small icon={Download} onClick={() => download(payrollService.statutoryFile(k, month))}>{label}</Btn>)}
          </>
        )} />
      )}
      {fileWarnings.length > 0 && (
        <Note tone="warn" onClose={() => setFileWarnings([])}>
          <p className="font-semibold">The file was downloaded. Check this before you upload it:</p>
          <ul className="list-disc pl-4 mt-1 space-y-0.5">{fileWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </Note>
      )}
      {exceptions.length > 0 && <Exceptions items={exceptions} />}

      {preview ? (
        <SlipPanel key="preview" title={`Preview, ${name}`} subtitle="Nothing is saved until you prepare the payroll." rows={preview.rows} onOpen={setOpen}
          action={<Btn small onClick={() => { setPreview(null); setExceptions([]); }}>Close preview</Btn>} />
      ) : register?.summaryOnly ? (
        <Panel title={`Department summary, ${name}`} flush>
          <DataTable
            rows={register.departments}
            rowKey={(d: any) => d.department}
            empty={<Empty title="No approved payroll for this month yet" />}
            cols={[
              { key: 'department', label: 'Department', className: 'font-medium text-slate-900' },
              { key: 'headcount', label: 'Employees', num: true },
              ...[['gross', 'Gross'], ['deductions', 'Deductions'], ['net', 'Net pay'], ['employerCost', 'Employer cost']].map(([key, label]) => ({ key, label, num: true, render: (d: any) => fmtMoney(d[key]) })),
            ]}
          />
        </Panel>
      ) : register && (
        <SlipPanel key={`register-${month}`} title={`Payroll register, ${name}`} subtitle="Select an employee to open the payslip." rows={register.rows || []} onOpen={setOpen} />
      )}

      <Panel title="All months" flush>
        <DataTable
          rows={runs}
          onRow={(r) => setMonth(r._id)}
          isActive={(r) => r._id === month}
          empty={<Empty title="No payroll has been run yet" />}
          cols={[
            { key: 'month', label: 'Month', className: 'font-medium text-slate-900 whitespace-nowrap', render: (r) => r.monthName || monthName(r._id) },
            { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
            { key: 'net', label: 'Net pay', num: true, render: (r) => fmtMoney(r.totals?.netSalary) },
            { key: 'preparedBy', label: 'Prepared by' },
            { key: 'approvedBy', label: 'Approved by' },
            { key: 'paymentReference', label: 'Payment reference' },
          ]}
        />
      </Panel>
      {open && <PayslipDialog p={open} onClose={() => setOpen(null)} />}
    </div>
  );
};
