import { usePageTabs } from '../context/PageTabsContext';
import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { isReadOnlyRole, moduleRoles } from '../utils/access';
import {
  Badge, BAD, btn, card, errMsg, fmtMoney, GOOD, inputCls, Modal, Msg, MsgState, okMsg, openApiFile, PageHeader, PRIMARY, SECONDARY, Table, Tabs,
} from '../components/common/ui';
import { Plus, Sparkles } from 'lucide-react';
import { aiService } from '../services/aiService';

import { officeToday } from '../utils/officeDate';
interface Claim {
  _id: string;
  employeeId: string;
  claimNumber?: string;
  employeeName: string;
  employeeCode?: string;
  title: string;
  category: string;
  amount: number;
  expenseDate: string;
  billNumber?: string;
  description?: string;
  receipt?: { fileName: string; fileUrl: string } | null;
  receiptName?: string;
  status: string;
  approverId?: string;
  duplicateFlag?: string | null;
  paymentMode?: string;
  payrollMonth?: string;
  paymentReference?: string;
  canManagerDecide: boolean;
  canFinanceDecide: boolean;
  canResubmit?: boolean;
  resubmissionCount?: number;
  history?: { action: string; by: string; at: string; comment?: string }[];
}

type Tab = 'mine' | 'approvals' | 'all' | 'limits';
const ALL_ROLES = moduleRoles('expense_claims', ['FINANCE', 'ACCOUNTS', 'AUDITORS']);
const CONFIG_ROLES = moduleRoles('accounting', ['ADMIN', 'SUPER_ADMIN', 'FINANCE'], 'write');

/** The Expense Claims sub-pages a role sees (also used by the sidebar before the page is opened). */
export const expenseTabs = (role: string, hasEmployee: boolean) => {
  const t: { id: Tab; label: string }[] = [];
  if (hasEmployee && !isReadOnlyRole(role)) t.push({ id: 'mine', label: 'My claims' }, { id: 'approvals', label: 'Approvals' });
  if (ALL_ROLES.includes(role)) t.push({ id: 'all', label: 'All claims' });
  t.push({ id: 'limits', label: 'Claim limits' });
  return t;
};

export const ExpensesPage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role || '';
  const hasEmployee = !!(user?.employee || user?.employeeId);
  const tabs = useMemo(() => expenseTabs(role, hasEmployee), [hasEmployee, role]);
  // Shown as sub-items of Expense Claims in the sidebar
  const [tab, setTab] = usePageTabs<Tab>('expenses', tabs);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [msg, setMsg] = useState<MsgState>(null);
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState<Claim | null>(null);
  // A rejected claim being corrected and sent again
  const [redo, setRedo] = useState<Claim | null>(null);

  const load = () => {
    const scope = tab === 'mine' ? 'mine' : tab === 'approvals' ? 'approvals' : 'auto';
    api.get<{ claims: Claim[]; limits: Record<string, number> }>(`/expenses?scope=${scope}`)
      .then((r) => { setClaims(r.claims); setLimits(r.limits); })
      .catch((e) => setMsg(errMsg(e)));
  };
  useEffect(load, [tab]);

  const decide = async (c: Claim, stage: 'manager' | 'finance', decision: string, extra: Record<string, unknown> = {}) => {
    let comment = '';
    if (decision === 'REJECTED') {
      comment = window.prompt('Reason for rejecting?') || '';
      if (!comment.trim()) return;
    }
    try {
      await api.put(`/expenses/${c._id}/${stage}-decision`, { decision, comment, ...extra });
      setMsg(okMsg(`Claim ${decision.toLowerCase()}.`));
      setOpen(null);
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Expense claims" subtitle="Submit claims with the bill. Your manager approves, Finance verifies, and payment goes through payroll or a bank batch.">
        {tab === 'mine' && <button className={btn(PRIMARY)} onClick={() => setShow(true)}><Plus className="w-3 h-3 inline" /> New claim</button>}
      </PageHeader>
      <Msg msg={msg} />
      {tab === 'limits' ? (
        <LimitsPanel limits={limits} canEdit={CONFIG_ROLES.includes(role)} onSaved={(l) => { setLimits(l); setMsg(okMsg('Limits saved.')); }} setMsg={setMsg} />
      ) : (
        <div className={card}>
          <Table<Claim>
            rows={claims}
            empty="No claims."
            cols={[
              { key: 'claimNumber', label: 'Claim no.', render: (c) => <span className="font-mono whitespace-nowrap">{c.claimNumber || '—'}</span> },
              { key: 'employeeName', label: 'Employee', render: (c) => <>{c.employeeName}<div className="text-slate-400">{c.employeeCode}</div></> },
              { key: 'title', label: 'Claim', render: (c) => <button className="text-left underline decoration-dotted" onClick={() => setOpen(c)}>{c.title}</button> },
              { key: 'category', label: 'Category' },
              { key: 'expenseDate', label: 'Date' },
              { key: 'billNumber', label: 'Bill no.', render: (c) => <>{c.billNumber || '—'}{c.duplicateFlag && <div className="text-rose-600 font-semibold">Duplicate bill</div>}</> },
              { key: 'amount', label: 'Amount', right: true, render: (c) => fmtMoney(c.amount) },
              { key: 'status', label: 'Status', render: (c) => <><Badge s={c.status} />{!!c.resubmissionCount && <div className="text-slate-500">Resubmitted{c.resubmissionCount > 1 ? ` ×${c.resubmissionCount}` : ''}</div>}</> },
              {
                key: 'act', label: '', render: (c) => (
                  <div className="flex gap-1 justify-end">
                    {c.canManagerDecide && <><button className={btn(GOOD)} onClick={() => decide(c, 'manager', 'APPROVED')}>Approve</button><button className={btn(BAD)} onClick={() => decide(c, 'manager', 'REJECTED')}>Reject</button></>}
                    {c.canFinanceDecide && <button className={btn(PRIMARY)} onClick={() => setOpen(c)}>Verify</button>}
                    {c.canResubmit && <button className={btn(PRIMARY)} onClick={() => setRedo(c)}>Resubmit</button>}
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}
      {show && <ClaimForm limits={limits} onClose={() => setShow(false)} onDone={(w, no) => { setShow(false); setMsg(okMsg(`Claim ${no || ''} submitted to your manager.${w ? ` Note: ${w}` : ''}`)); load(); }} />}
      {redo && <ClaimForm limits={limits} claim={redo} onClose={() => setRedo(null)} onDone={(w, no) => { setRedo(null); setOpen(null); setMsg(okMsg(`Claim ${no || ''} resubmitted for approval.${w ? ` Note: ${w}` : ''}`)); load(); }} />}
      {open && (
        <Modal title={`${open.claimNumber ? `${open.claimNumber} · ` : ''}${open.title}`} onClose={() => setOpen(null)}>
          <div className="text-xs space-y-1">
            <p><b>{open.employeeName}</b> · {open.category} · {open.expenseDate} · ₹{fmtMoney(open.amount)}</p>
            <p>Bill no. {open.billNumber || '—'} {open.receipt && <button className="underline text-indigo-700 ml-2" onClick={() => openApiFile(`/expenses/${open._id}/receipt`).catch((e) => setMsg(errMsg(e)))}>View bill</button>}</p>
            {open.duplicateFlag && <p className="text-rose-700 font-semibold">{open.duplicateFlag}</p>}
            {open.description && <p className="text-slate-600">{open.description}</p>}
            {open.paymentMode && <p>Payment: {open.paymentMode === 'PAYROLL' ? `with ${open.payrollMonth} salary` : 'bank transfer'} {open.paymentReference ? `(ref ${open.paymentReference})` : ''}</p>}
            <ul className="mt-2 border-t pt-2">
              {(open.history || []).map((h, i) => <li key={i}>{h.at.slice(0, 16).replace('T', ' ')} — {h.action.replace(/_/g, ' ').toLowerCase()} by {h.by}{h.comment ? `: ${h.comment}` : ''}</li>)}
            </ul>
          </div>
          {open.canResubmit && (
            <div className="flex justify-end border-t pt-3">
              <button className={btn(PRIMARY)} onClick={() => setRedo(open)}>Correct and resubmit</button>
            </div>
          )}
          {open.canFinanceDecide && (
            <div className="flex flex-wrap gap-2 justify-end border-t pt-3">
              <button className={btn(GOOD)} onClick={() => decide(open, 'finance', 'VERIFIED', { paymentMode: 'PAYROLL', acceptDuplicate: !!open.duplicateFlag && window.confirm('This bill number was used before. Pay anyway?') })}>Verify · pay with salary</button>
              <button className={btn(SECONDARY)} onClick={() => decide(open, 'finance', 'VERIFIED', { paymentMode: 'BANK', acceptDuplicate: !!open.duplicateFlag && window.confirm('This bill number was used before. Pay anyway?') })}>Verify · bank transfer</button>
              <button className={btn(BAD)} onClick={() => decide(open, 'finance', 'REJECTED')}>Reject</button>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
};

/** New claim, or (with `claim`) a rejected claim corrected and sent again under the same claim number. */
const ClaimForm: React.FC<{ limits: Record<string, number>; claim?: Claim; onClose: () => void; onDone: (warning?: string, claimNumber?: string) => void }> = ({ limits, claim, onClose, onDone }) => {
  const [f, setF] = useState(claim
    ? { title: claim.title, category: claim.category, amount: String(claim.amount), expenseDate: claim.expenseDate, billNumber: claim.billNumber || '', description: claim.description || '', note: '' }
    : { title: '', category: Object.keys(limits)[0] || 'TRAVEL', amount: '', expenseDate: officeToday(), billNumber: '', description: '', note: '' });
  const reason = claim ? [...(claim.history || [])].reverse().find((h) => h.action.endsWith('REJECTED')) : undefined;
  const [file, setFile] = useState<File | null>(null);
  const [aiOn, setAiOn] = useState(false);
  const [reading, setReading] = useState(false);
  const [readNote, setReadNote] = useState<{ warnings: string[]; filled: string[] } | null>(null);
  useEffect(() => { aiService.available().then(setAiOn); }, []);
  const readBill = async () => {
    if (!file) return;
    setReading(true);
    setMsg(null);
    try {
      const r = await aiService.readReceipt(file);
      const x = r.fields;
      const next = { ...f };
      const filled: string[] = [];
      if (x.amount) { next.amount = String(x.amount); filled.push('amount'); }
      if (x.expenseDate) { next.expenseDate = x.expenseDate; filled.push('date'); }
      if (x.category && x.category in limits) { next.category = x.category; filled.push('category'); }
      if (x.billNumber) { next.billNumber = x.billNumber; filled.push('bill no.'); }
      if (x.title && !f.title.trim()) { next.title = x.title; filled.push('title'); }
      if (x.merchant && !f.description.trim()) next.description = `Paid to ${x.merchant}`;
      setF(next);
      setReadNote({ warnings: r.warnings, filled });
    } catch (e) {
      setMsg(errMsg(e));
    } finally {
      setReading(false);
    }
  };
  const [msg, setMsg] = useState<MsgState>(null);
  const over = Number(f.amount) > (limits[f.category] ?? Infinity);
  const submit = async () => {
    try {
      const fd = new FormData();
      Object.entries(f).forEach(([k, v]) => fd.append(k, v));
      if (file) fd.append('receipt', file);
      const r = claim
        ? await api.upload<{ warning?: string; claim: Claim }>(`/expenses/${claim._id}/resubmit`, fd, 'PUT')
        : await api.upload<{ warning?: string; claim: Claim }>('/expenses', fd);
      onDone(r.warning || undefined, r.claim?.claimNumber);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  return (
    <Modal title={claim ? `Resubmit claim ${claim.claimNumber || ''}` : 'New expense claim'} onClose={onClose}>
      <Msg msg={msg} />
      {reason && <p className="text-xs bg-rose-50 border border-rose-200 text-rose-800 rounded px-2 py-1">Rejected by {reason.by}{reason.comment ? `: ${reason.comment}` : ''}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="col-span-2">Title<input className={inputCls} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
        <label>Category
          <select className={inputCls} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            {Object.keys(limits).map((c) => <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>)}
          </select>
        </label>
        <label>Amount (limit ₹{fmtMoney(limits[f.category])})<input className={inputCls} type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        <label>Expense date<input className={inputCls} type="date" value={f.expenseDate} onChange={(e) => setF({ ...f, expenseDate: e.target.value })} /></label>
        <label>Bill / invoice no.<input className={inputCls} value={f.billNumber} onChange={(e) => setF({ ...f, billNumber: e.target.value })} /></label>
        <label className="col-span-2">Description<textarea className={inputCls} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <label className="col-span-2">{claim?.receiptName ? `Bill (PDF / image) · leave empty to keep ${claim.receiptName}` : 'Bill / invoice (PDF / image) · required'}<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => { setFile(e.target.files?.[0] || null); setReadNote(null); }} /></label>
        {aiOn && file && (
          <div className="col-span-2 flex flex-wrap items-center gap-2">
            <button type="button" className={btn('bg-violet-600 hover:bg-violet-700 text-white')} disabled={reading} onClick={readBill}>
              <Sparkles className="w-3.5 h-3.5 inline -mt-0.5 mr-1" aria-hidden="true" />{reading ? 'Reading the bill…' : 'Fill from bill with AI'}
            </button>
            {readNote && <span className="text-slate-600">{readNote.filled.length ? `Filled ${readNote.filled.join(', ')} from the bill. Check them before submitting.` : 'Nothing could be read from the bill.'}</span>}
          </div>
        )}
        {readNote && readNote.warnings.length > 0 && (
          <ul className="col-span-2 list-disc pl-5 text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">{readNote.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        )}
        {claim && <label className="col-span-2">What did you change? (optional)<textarea className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>}
      </div>
      {over && <p className="text-xs text-rose-700">The amount is above the {f.category.toLowerCase()} limit.</p>}
      <div className="flex justify-end"><button className={btn(PRIMARY)} disabled={over || (!file && !claim?.receiptName)} title={!file && !claim?.receiptName ? 'Attach the bill first' : undefined} onClick={submit}>{claim ? 'Resubmit' : 'Submit'}</button></div>
    </Modal>
  );
};

const LimitsPanel: React.FC<{ limits: Record<string, number>; canEdit: boolean; onSaved: (l: Record<string, number>) => void; setMsg: (m: MsgState) => void }> = ({ limits, canEdit, onSaved, setMsg }) => {
  const [l, setL] = useState<Record<string, string>>({});
  useEffect(() => setL(Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, String(v)]))), [limits]);
  const save = async () => {
    try {
      const r = await api.put<{ settings: { claimLimits: Record<string, number> } }>('/finance/settings', { claimLimits: l });
      onSaved(r.settings.claimLimits);
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  return (
    <div className={card}>
      <p className="text-xs text-slate-500">Maximum amount per claim, by category.</p>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
        {Object.keys(l).map((k) => (
          <label key={k}>{k.replace(/_/g, ' ')}<input className={inputCls} type="number" disabled={!canEdit} value={l[k]} onChange={(e) => setL({ ...l, [k]: e.target.value })} /></label>
        ))}
      </div>
      {canEdit && <div className="flex justify-end"><button className={btn(PRIMARY)} onClick={save}>Save limits</button></div>}
    </div>
  );
};

export default ExpensesPage;
