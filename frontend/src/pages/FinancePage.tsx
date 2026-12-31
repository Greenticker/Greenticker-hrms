import React, { useEffect, useState } from 'react';
import { Download, Plus, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { employeeService } from '../services/employeeService';
import { Employee } from '../types/employee';
import { BulkUploadButton } from '../components/common/BulkUpload';
import { downloadFile } from '../services/payrollService';
import { downloadApiFile, errMsg, fmtDate, fmtMoney, MsgState, okMsg } from '../components/common/ui';
import {
  Btn, DataTable, Dialog, Empty, EmployeeSelect, Field, field, Message, MonthPicker, monthName, PageHead, Panel, Pill, TabBar, useAsk,
} from '../components/payroll/ui';
import { moduleRoles } from '../utils/access';

import { officeMonth } from '../utils/officeDate';
import { useStickyState } from '../utils/useStickyState';
type Tab = 'journals' | 'gl' | 'payments' | 'loans' | 'recon' | 'periods';
const thisMonth = () => officeMonth();
const strong = 'font-medium text-slate-900';

export const FinancePage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role || '';
  // Accounts prepares and Finance approves; the role settings of Admin > Roles apply (approval is never granted)
  const isAccounts = moduleRoles('accounting', ['ACCOUNTS'], 'write').includes(role);
  const isFinance = moduleRoles('accounting', ['FINANCE'], 'write', false).includes(role);
  const sanctionsLoans = moduleRoles('employee_adv_loan', ['FINANCE'], 'write').includes(role);
  const [tab, setTab] = useStickyState<Tab>('finance.tab', 'journals');
  const [msg, setMsg] = useState<MsgState>(null);
  const tabs: { id: Tab; label: string }[] = [
    { id: 'journals', label: 'Journals' }, { id: 'gl', label: 'GL mapping' }, { id: 'payments', label: 'Claim payments' },
    { id: 'loans', label: 'Loans and advances' }, { id: 'recon', label: 'Bank reconciliation' }, { id: 'periods', label: 'Period close' },
  ];
  return (
    <div className="space-y-5">
      <PageHead title="Finance and accounting"
        subtitle={isAccounts ? 'You post journals, reconcile and close periods. Finance approves and releases.' : isFinance ? 'You approve journals and mapping changes, and release payments.' : 'Read-only.'} />
      <TabBar tabs={tabs} value={tab} onChange={(t) => { setTab(t); setMsg(null); }} />
      <Message msg={msg} onClose={() => setMsg(null)} />
      {tab === 'journals' && <Journals isAccounts={isAccounts} setMsg={setMsg} />}
      {tab === 'gl' && <GlMapping canPropose={isAccounts || isFinance} setMsg={setMsg} />}
      {tab === 'payments' && <Payments isAccounts={isAccounts} setMsg={setMsg} />}
      {tab === 'loans' && <Loans isFinance={sanctionsLoans} setMsg={setMsg} />}
      {tab === 'recon' && <Recon isAccounts={isAccounts} setMsg={setMsg} />}
      {tab === 'periods' && <Periods isAccounts={isAccounts} isFinance={isFinance} setMsg={setMsg} />}
    </div>
  );
};

type SetMsg = { setMsg: (m: MsgState) => void };

const Journals: React.FC<{ isAccounts: boolean } & SetMsg> = ({ isAccounts, setMsg }) => {
  const [rows, setRows] = useState<any[]>([]);
  const [month, setMonth] = useState(thisMonth());
  const [open, setOpen] = useState<any>(null);
  const [ask, dialog] = useAsk();
  const load = () => api.get<{ journals: any[] }>('/finance/journals').then((r) => setRows(r.journals)).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: string) => {
    try {
      await fn();
      setMsg(okMsg(ok));
      load();
    } catch (e: any) {
      setMsg(errMsg(e));
    } finally {
      setOpen(null);
    }
  };
  const reject = async (j: any) => {
    setOpen(null);
    const c = await ask({ title: `Reject ${j.number}?`, confirm: 'Reject journal', tone: 'dangerSolid', input: { label: 'Reason', multiline: true } });
    if (c) act(() => api.post(`/finance/journals/${j._id}/reject`, { comment: c }), 'Journal rejected.');
  };
  const save = (j: any, format: string, name: string) => downloadApiFile(`/finance/journals/${j._id}/export?format=${format}`, name).catch((e) => { setOpen(null); setMsg(errMsg(e)); });
  return (
    <>
      {dialog}
      <Panel
        title="Journals"
        subtitle="Select a voucher to see its entries."
        action={isAccounts && (
          <>
            <MonthPicker value={month} onChange={setMonth} />
            <Btn onClick={() => act(() => api.post('/finance/provisions', { month }), 'Provision journal created.')}>Month-end provisions</Btn>
            <Btn tone="primary" onClick={() => act(() => api.post('/finance/journals/payroll', { month }), 'Payroll journal created; waiting for Finance approval.')}>Create payroll journal</Btn>
          </>
        )}
        flush
      >
        <DataTable rows={rows} onRow={setOpen} empty={<Empty title="No journals yet" />} cols={[
          { key: 'number', label: 'Voucher', className: 'font-medium text-primary whitespace-nowrap' },
          { key: 'type', label: 'Type' }, { key: 'month', label: 'Month', className: 'whitespace-nowrap' },
          { key: 'totalDebit', label: 'Debit', num: true, render: (j) => fmtMoney(j.totalDebit) },
          { key: 'totalCredit', label: 'Credit', num: true, render: (j) => fmtMoney(j.totalCredit) },
          { key: 'createdBy', label: 'Prepared by' }, { key: 'approvedBy', label: 'Approved by', render: (j) => j.approvedBy || '–' },
          { key: 'status', label: 'Status', render: (j) => <Pill s={j.status} tone={j.status === 'POSTED' ? 'green' : undefined} /> },
        ]} />
      </Panel>
      {open && (
        <Dialog
          title={open.number}
          subtitle={open.narration}
          onClose={() => setOpen(null)}
          wide
          footer={(open.canApprove || open.status === 'POSTED') && (
            <>
              {open.status === 'POSTED' && <Btn icon={Download} onClick={() => save(open, 'csv', `${open.number}.csv`)}>CSV</Btn>}
              {open.status === 'POSTED' && <Btn icon={Download} onClick={() => save(open, 'tally', `${open.number}.xml`)}>Tally XML</Btn>}
              {isAccounts && open.status === 'POSTED' && <Btn onClick={() => act(() => api.post(`/finance/journals/${open._id}/reverse`, {}), 'Reversal created for next month.')}>Reverse</Btn>}
              {open.canApprove && <Btn tone="danger" onClick={() => reject(open)}>Reject</Btn>}
              {open.canApprove && <Btn tone="success" onClick={() => act(() => api.post(`/finance/journals/${open._id}/approve`), 'Journal posted.')}>Approve and post</Btn>}
            </>
          )}
        >
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <DataTable<any> rows={open.lines} rowKey={(_, i) => String(i)} footer={['Total', '', '', fmtMoney(open.totalDebit), fmtMoney(open.totalCredit)]} cols={[
              { key: 'glCode', label: 'GL' }, { key: 'glName', label: 'Account', className: strong }, { key: 'costCenter', label: 'Cost centre' },
              { key: 'debit', label: 'Debit (₹)', num: true, render: (l) => (l.debit ? fmtMoney(l.debit) : '') },
              { key: 'credit', label: 'Credit (₹)', num: true, render: (l) => (l.credit ? fmtMoney(l.credit) : '') },
            ]} />
          </div>
          {open.costCenters && (
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <DataTable<any> rows={open.costCenters} rowKey={(c) => c.costCenter} cols={[
                { key: 'costCenter', label: 'Cost centre', className: strong }, { key: 'headcount', label: 'Employees', num: true },
                { key: 'gross', label: 'Gross (₹)', num: true, render: (c) => fmtMoney(c.gross) }, { key: 'net', label: 'Net (₹)', num: true, render: (c) => fmtMoney(c.net) },
              ]} />
            </div>
          )}
        </Dialog>
      )}
    </>
  );
};

const GlMapping: React.FC<{ canPropose: boolean } & SetMsg> = ({ canPropose, setMsg }) => {
  const [data, setData] = useState<{ mappings: any[]; changes: any[] }>({ mappings: [], changes: [] });
  const [f, setF] = useState({ component: '', glCode: '', glName: '', side: 'DR' });
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<MsgState>(null);
  const load = () => api.get<any>('/finance/gl-mappings').then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const propose = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/finance/gl-mappings/changes', f);
      setMsg(okMsg('Change sent for approval; it applies once another Finance user approves it.'));
      setAdding(false);
      load();
    } catch (err) { setFormError(errMsg(err)); }
  };
  const decide = async (id: string, decision: string) => {
    try { await api.post(`/finance/gl-mappings/changes/${id}/decide`, { decision }); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  const pending = data.changes.filter((c) => c.status === 'PENDING');
  return (
    <div className="space-y-4">
      {pending.length > 0 && (
        <Panel title={`Changes waiting for approval (${pending.length})`} flush>
          <DataTable rows={pending} cols={[
            { key: 'component', label: 'Pay component', className: strong }, { key: 'new', label: 'New account', render: (c) => `${c.glCode} ${c.glName}` },
            { key: 'old', label: 'Current account', render: (c) => (c.old ? `${c.old.glCode} ${c.old.glName}` : 'Not mapped') },
            { key: 'requestedBy', label: 'Requested by' },
            {
              key: 'a', label: '', num: true, render: (c) => c.canApprove && (
                <span className="inline-flex gap-2"><Btn small tone="danger" onClick={() => decide(c._id, 'REJECTED')}>Reject</Btn><Btn small tone="success" onClick={() => decide(c._id, 'APPROVED')}>Approve</Btn></span>
              ),
            },
          ]} />
        </Panel>
      )}
      <Panel
        title="GL mapping"
        subtitle="The ledger account each pay component is posted to."
        action={canPropose && <Btn small tone="primary" icon={Plus} onClick={() => { setFormError(null); setAdding(true); }}>Propose change</Btn>}
        flush
      >
        <DataTable rows={data.mappings} rowKey={(m) => m.component} cols={[
          { key: 'component', label: 'Pay component', className: strong }, { key: 'glCode', label: 'GL code' }, { key: 'glName', label: 'GL account' },
          { key: 'side', label: 'Side', render: (m) => (m.side === 'DR' ? 'Debit' : m.side === 'CR' ? 'Credit' : m.side || '–') }, { key: 'approvedBy', label: 'Approved by' },
        ]} />
      </Panel>
      {adding && (
        <Dialog title="Propose a mapping change" onClose={() => setAdding(false)}>
          <form className="space-y-4" onSubmit={propose}>
            <Message msg={formError} />
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Pay component"><input data-autofocus className={field} placeholder="e.g. NIGHT" value={f.component} onChange={(e) => setF({ ...f, component: e.target.value.toUpperCase() })} /></Field>
              <Field label="Side"><select className={field} value={f.side} onChange={(e) => setF({ ...f, side: e.target.value })}><option value="DR">Expense (debit)</option><option value="CR">Liability (credit)</option></select></Field>
              <Field label="GL code"><input className={field} value={f.glCode} onChange={(e) => setF({ ...f, glCode: e.target.value })} /></Field>
              <Field label="GL account name"><input className={field} value={f.glName} onChange={(e) => setF({ ...f, glName: e.target.value })} /></Field>
            </div>
            <div className="flex justify-end gap-2"><Btn onClick={() => setAdding(false)}>Cancel</Btn><Btn type="submit" tone="primary">Send for approval</Btn></div>
          </form>
        </Dialog>
      )}
    </div>
  );
};

const Payments: React.FC<{ isAccounts: boolean } & SetMsg> = ({ isAccounts, setMsg }) => {
  const [claims, setClaims] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [ask, dialog] = useAsk();
  const load = () => {
    api.get<any>('/expenses?status=VERIFIED').then((r) => setClaims(r.claims.filter((c: any) => c.paymentMode === 'BANK' && !c.batchId))).catch(() => setClaims([]));
    api.get<any>('/finance/payment-batches').then((r) => setBatches(r.batches)).catch((e) => setMsg(errMsg(e)));
  };
  useEffect(load, []);
  const prepare = async () => {
    try { await api.post('/finance/payment-batches', { claimIds: sel }); setSel([]); setMsg(okMsg('Payment batch prepared for Finance to release.')); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  const release = async (b: any) => {
    const reference = await ask({ title: 'Release this payment?', body: `${b.count} claims, total ₹${fmtMoney(b.total)}. The claims are marked as paid.`, confirm: 'Release payment', input: { label: 'Bank payment or UTR reference' } });
    if (!reference) return;
    try { await api.post(`/finance/payment-batches/${b._id}/release`, { reference }); setMsg(okMsg('Payment released; claims marked paid.')); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  const total = claims.filter((c) => sel.includes(c._id)).reduce((n, c) => n + (Number(c.amount) || 0), 0);
  return (
    <div className="space-y-4">
      {dialog}
      <Panel
        title="Verified claims to pay by bank"
        subtitle={sel.length ? `${sel.length} selected, ₹${fmtMoney(total)}` : isAccounts ? 'Select the claims to pay together.' : undefined}
        action={isAccounts && <Btn small tone="primary" disabled={!sel.length} onClick={prepare}>Prepare payment batch</Btn>}
        flush
      >
        <DataTable rows={claims} empty={<Empty title="No verified claims waiting for payment" />} cols={[
          ...(isAccounts ? [{ key: 's', label: '', className: 'w-10', render: (c: any) => <input type="checkbox" className="w-4 h-4" aria-label={`Select ${c.title}`} checked={sel.includes(c._id)} onChange={(e) => setSel(e.target.checked ? [...sel, c._id] : sel.filter((x) => x !== c._id))} /> }] : []),
          { key: 'employeeName', label: 'Employee', className: strong }, { key: 'title', label: 'Claim' }, { key: 'amount', label: 'Amount (₹)', num: true, render: (c: any) => fmtMoney(c.amount) },
        ]} />
      </Panel>
      <Panel title="Payment batches" flush>
        <DataTable rows={batches} empty={<Empty title="No payment batches yet" />} cols={[
          { key: 'preparedAt', label: 'Prepared', className: 'whitespace-nowrap', render: (b) => fmtDate(b.preparedAt) }, { key: 'count', label: 'Claims', num: true },
          { key: 'total', label: 'Total (₹)', num: true, render: (b) => fmtMoney(b.total) }, { key: 'preparedBy', label: 'Prepared by' },
          { key: 'releasedBy', label: 'Released by', render: (b) => b.releasedBy || '–' }, { key: 'status', label: 'Status', render: (b) => <Pill s={b.status} tone={b.status === 'RELEASED' ? 'green' : undefined} /> },
          { key: 'a', label: '', num: true, render: (b) => b.canRelease && <Btn small tone="success" onClick={() => release(b)}>Release</Btn> },
        ]} />
      </Panel>
    </div>
  );
};

const Loans: React.FC<{ isFinance: boolean } & SetMsg> = ({ isFinance, setMsg }) => {
  const [loans, setLoans] = useState<any[]>([]);
  const [emps, setEmps] = useState<Employee[]>([]);
  const [f, setF] = useState({ employeeId: '', principal: '', tenureMonths: '6', startMonth: thisMonth(), type: 'LOAN', reason: '' });
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<MsgState>(null);
  const load = () => api.get<any>('/finance/loans').then((r) => setLoans(r.loans)).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); if (isFinance) employeeService.getEmployees().then((r) => setEmps(r.employees || [])).catch(() => undefined); }, [isFinance]);
  const sanction = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/finance/loans', { ...f, principal: Number(f.principal), tenureMonths: Number(f.tenureMonths) });
      setMsg(okMsg('Sanctioned; EMIs are added to payroll.'));
      setAdding(false);
      setF({ ...f, employeeId: '', principal: '', reason: '' });
      load();
    } catch (err) { setFormError(errMsg(err)); }
  };
  return (
    <>
      <Panel
        title="Loans and advances"
        subtitle="Instalments are deducted through payroll."
        action={isFinance && (
          <span className="inline-flex flex-wrap gap-2">
            <BulkUploadButton small kind="loans" title="Loans and salary advances"
              description="Sanction loans or advances for many employees. EMIs are added to payroll for each month of the tenure, exactly as with the form."
              onDone={load} />
            <Btn small tone="primary" icon={Plus} onClick={() => { setFormError(null); setAdding(true); }}>Sanction loan or advance</Btn>
          </span>
        )}
        flush
      >
        <DataTable rows={loans} empty={<Empty title="No loans or advances" />} cols={[
          { key: 'employeeName', label: 'Employee', className: strong }, { key: 'type', label: 'Type', render: (l) => (l.type === 'ADVANCE' ? 'Salary advance' : 'Loan') },
          { key: 'principal', label: 'Amount (₹)', num: true, render: (l) => fmtMoney(l.principal) },
          { key: 'emi', label: 'Instalment (₹)', num: true, render: (l) => fmtMoney(l.emi) }, { key: 'startMonth', label: 'From', className: 'whitespace-nowrap' },
          { key: 'recovered', label: 'Recovered (₹)', num: true, render: (l) => fmtMoney(l.recovered) },
          { key: 'outstanding', label: 'Outstanding (₹)', num: true, className: 'font-semibold text-slate-900', render: (l) => fmtMoney(l.outstanding) }, { key: 'status', label: 'Status', render: (l) => <Pill s={l.status} /> },
        ]} />
      </Panel>
      {adding && (
        <Dialog title="Sanction a loan or advance" onClose={() => setAdding(false)}>
          <form className="space-y-4" onSubmit={sanction}>
            <Message msg={formError} />
            <Field label="Employee"><EmployeeSelect employees={emps} value={f.employeeId} onChange={(employeeId) => setF({ ...f, employeeId })} /></Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Type"><select className={field} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="LOAN">Loan</option><option value="ADVANCE">Salary advance</option></select></Field>
              <Field label="Amount (₹)"><input className={field} type="number" value={f.principal} onChange={(e) => setF({ ...f, principal: e.target.value })} /></Field>
              <Field label="Number of instalments"><input className={field} type="number" value={f.tenureMonths} onChange={(e) => setF({ ...f, tenureMonths: e.target.value })} /></Field>
              <Field label="First instalment month"><input className={field} type="month" value={f.startMonth} onChange={(e) => setF({ ...f, startMonth: e.target.value })} /></Field>
            </div>
            <Field label="Reason"><input className={field} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
            <div className="flex justify-end gap-2"><Btn onClick={() => setAdding(false)}>Cancel</Btn><Btn type="submit" tone="primary">Sanction</Btn></div>
          </form>
        </Dialog>
      )}
    </>
  );
};

const RECON_GROUPS = [['failed', 'Failed'], ['unmatched', 'Not matched'], ['unexpected', 'Unexpected'], ['matched', 'Matched']] as const;

const Recon: React.FC<{ isAccounts: boolean } & SetMsg> = ({ isAccounts, setMsg }) => {
  const [recons, setRecons] = useState<any[]>([]);
  const [month, setMonth] = useState(thisMonth());
  const [file, setFile] = useState<File | null>(null);
  const [open, setOpen] = useState<any>(null);
  const load = () => api.get<any>('/finance/bank-recon').then((r) => setRecons(r.recons)).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const upload = async () => {
    if (!file) return;
    const fd = new FormData();
    fd.append('month', month);
    fd.append('file', file);
    try { const r = await api.upload<any>('/finance/bank-recon', fd); setOpen(r.recon); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <div className="space-y-4">
      {isAccounts && (
        <Panel title="Reconcile a bank statement" subtitle="Excel or CSV with the columns Account number, Amount, Status and Reference. Every row is checked; a statement with errors is not used."
          action={<Btn small icon={Download} onClick={() => downloadFile('/bulk/bank-statement/template', 'bank_statement_template.xlsx').catch((e) => setMsg(errMsg(e)))}>Download template</Btn>}>
          <div className="flex flex-wrap items-end gap-4">
            <MonthPicker value={month} onChange={setMonth} />
            <input type="file" accept=".xlsx,.csv" aria-label="Bank statement file" className="text-xs h-10 py-2" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            <Btn tone="primary" icon={Upload} disabled={!file} onClick={upload}>Reconcile</Btn>
          </div>
        </Panel>
      )}
      <Panel title="Reconciliations" flush>
        <DataTable rows={recons} empty={<Empty title="No bank statements reconciled yet" />} cols={[
          { key: 'month', label: 'Month', className: `${strong} whitespace-nowrap` }, { key: 'fileName', label: 'File' }, { key: 'at', label: 'Uploaded', className: 'whitespace-nowrap', render: (r) => fmtDate(r.at) },
          { key: 'm', label: 'Matched', num: true, render: (r) => r.summary.matched }, { key: 'f', label: 'Failed', num: true, render: (r) => r.summary.failed },
          { key: 'u', label: 'Not matched', num: true, render: (r) => r.summary.unmatched },
          { key: 'o', label: '', num: true, render: (r) => <Btn small onClick={() => setOpen(r)}>Details</Btn> },
        ]} />
      </Panel>
      {open && (
        <Dialog title={`Reconciliation, ${monthName(open.month)}`} onClose={() => setOpen(null)} wide>
          {RECON_GROUPS.map(([k, label]) => (
            <div key={k}>
              <h4 className="font-semibold text-slate-900 mb-2">{label} ({open[k].length})</h4>
              {open[k].length > 0 && (
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <DataTable<any> rows={open[k]} rowKey={(_, i) => `${k}${i}`} cols={[
                    { key: 'employeeName', label: 'Employee', className: strong, render: (r) => r.employeeName || '–' }, { key: 'accountNumber', label: 'Account' },
                    { key: 'amount', label: 'Amount (₹)', num: true, render: (r) => fmtMoney(r.amount) }, { key: 'reason', label: 'Note', render: (r) => r.reason || r.reference || '' },
                  ]} />
                </div>
              )}
            </div>
          ))}
        </Dialog>
      )}
    </div>
  );
};

const Periods: React.FC<{ isAccounts: boolean; isFinance: boolean } & SetMsg> = ({ isAccounts, isFinance, setMsg }) => {
  const [rows, setRows] = useState<any[]>([]);
  const [month, setMonth] = useState(thisMonth());
  const [ask, dialog] = useAsk();
  const load = () => api.get<any>('/finance/periods').then((r) => setRows(r.periods)).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const close = async () => {
    if (await ask({ title: `Close ${monthName(month)}?`, body: 'No more entries can be posted to this month unless Finance reopens it.', confirm: 'Close period' }) === null) return;
    api.post(`/finance/periods/${month}/close`).then(() => { setMsg(okMsg(`${monthName(month)} closed; no more postings.`)); load(); }).catch((e) => setMsg(errMsg(e)));
  };
  const reopen = async (p: any) => {
    const reason = await ask({ title: `Reopen ${monthName(p._id)}?`, confirm: 'Reopen period', input: { label: 'Why does it need to be reopened?', multiline: true } });
    if (reason) api.post(`/finance/periods/${p._id}/reopen`, { reason }).then(load).catch((e) => setMsg(errMsg(e)));
  };
  return (
    <>
      {dialog}
      <Panel title="Accounting periods" subtitle="A closed month accepts no more postings."
        action={isAccounts && <><MonthPicker value={month} onChange={setMonth} /><Btn tone="primary" onClick={close}>Close period</Btn></>} flush>
        <DataTable rows={rows} empty={<Empty title="No periods have been closed yet" />} cols={[
          { key: '_id', label: 'Month', className: `${strong} whitespace-nowrap`, render: (p) => monthName(p._id) }, { key: 'status', label: 'Status', render: (p) => <Pill s={p.status} /> }, { key: 'closedBy', label: 'Closed by' },
          { key: 'closedAt', label: 'Closed at', className: 'whitespace-nowrap', render: (p) => fmtDate(p.closedAt) }, { key: 'reopenReason', label: 'Reason reopened', render: (p) => p.reopenReason || '–' },
          { key: 'a', label: '', num: true, render: (p) => isFinance && p.status === 'CLOSED' && <Btn small onClick={() => reopen(p)}>Reopen</Btn> },
        ]} />
      </Panel>
    </>
  );
};

export default FinancePage;
