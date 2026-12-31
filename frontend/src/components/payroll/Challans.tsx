import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { ChevronsLeft, ChevronLeft, ChevronRight, ChevronsRight, Download, FileSpreadsheet, FileText, Folder, FolderOpen, Paperclip, Pencil, Plus, ReceiptIndianRupee, Trash2, X } from 'lucide-react';
import {
  ChallanDetail, ChallanInput, ChallanMonth, ChallanRow, ChallanStatus, ChallanView, MonthlyChallan, payrollService,
} from '../../services/payrollService';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { officeToday } from '../../utils/officeDate';
import { challanReceiptPdf } from '../../utils/challanReceiptPdf';
import { amountInWords } from '../../utils/fnfReportPdf';
import { Btn, DataTable, Dialog, Empty, field, Message, monthName, Note, Panel, Person, Pill, SearchBox, Segmented, StatRow, useAsk } from './ui';
import { useStickyState } from '../../utils/useStickyState';

const STATUS: Record<ChallanStatus, [string, 'green' | 'amber' | 'red' | 'grey' | 'blue']> = {
  DEPOSITED: ['Deposited', 'green'], DEPOSITED_LATE: ['Deposited late', 'amber'], PART_ALLOCATED: ['Part allocated', 'amber'],
  NO_PAYROLL: ['No payroll', 'grey'], NO_TDS: ['No TDS', 'grey'], DUE: ['Due', 'blue'], OVERDUE: ['Overdue', 'red'],
};
const rs = (n: number) => `Rs ${fmtMoney(n)}`;
const short = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
const fmtDay = (d?: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const monthEnd = (m: string) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo, 0)); return d.toISOString().slice(0, 10); };
// Default deduction date: the month's last day, or today while that month is still running (no future dates)
const defaultDeduction = (m: string) => { const end = monthEnd(m); const today = officeToday(); return end > today ? today : end; };
const currentFy = () => {
  const [y, m] = officeToday().split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(2)}`;
};
const quarterOf = (m: string) => `Q${[4, 4, 4, 1, 1, 1, 2, 2, 2, 3, 3, 3][Number(m.slice(5, 7)) - 1]}`;
const PAGE = 10;
const AMOUNT_KEYS = ['tds', 'surcharge', 'educationCess', 'interest', 'penalty', 'others', 'lateFee'] as const;
const fyOf = (m: string) => { const y = Number(m.slice(0, 4)); const s = Number(m.slice(5, 7)) >= 4 ? y : y - 1; return `${s}-${String(s + 1).slice(2)}`; };
// Salary TDS section / payment code for the year: 392 (1002) from FY 2026-27, 192 (92B) before it
const defaultSection = (m: string) => (Number(fyOf(m).slice(0, 4)) >= 2026 ? '1002' : '92B');
// Challan Identification Number, as the bank prints it: BSR code + date of deposit (DDMMYY) + challan serial no.
const cinOf = (bsr: string, paid: string, serial: string) => (/^\d{7}$/.test(bsr) && paid.length === 10 && /^\d{1,5}$/.test(serial)
  ? `${bsr}${paid.slice(8, 10)}${paid.slice(5, 7)}${paid.slice(2, 4)}${serial.padStart(5, '0')}` : '');
const words = (n: number) => (n > 0 ? `Rupees ${amountInWords(n).replace(/ Rupees? only$/, '')} Only` : '');

type Sel = { kind: 'year' } | { kind: 'quarter'; q: string } | { kind: 'month'; m: string } | { kind: 'challan'; id: string };
type FormState = { edit: MonthlyChallan | null; f: ChallanInput; totalTouched: boolean };

/** TDS challans (Form 138 / ITNS 281): quarter -> challan tree, challan details, and which employees' tax each challan carries. */
export const ChallansPanel: React.FC = () => {
  const [fy, setFy] = useStickyState('challans.fy', currentFy());
  const [sel, setSel] = useStickyState<Sel>('challans.selection', { kind: 'year' });
  const [view, setView] = useState<ChallanView | null>(null);
  const [detail, setDetail] = useState<ChallanDetail | null>(null);
  const [openQ, setOpenQ] = useState<Record<string, boolean>>({ Q1: true, Q2: true, Q3: true, Q4: true });
  const [msg, setMsg] = useState<MsgState>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  const [ask, dialog] = useAsk();

  const filter = sel.kind === 'quarter' ? [sel.q, 'ALL'] : sel.kind === 'month' ? [quarterOf(sel.m), sel.m] : ['ALL', 'ALL'];
  const load = () => payrollService.challans(fy, filter[0], filter[1]).then(setView).catch((e) => { setMsg(errMsg(e)); setView(null); });
  useEffect(() => { load(); }, [fy, filter[0], filter[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  const challanId = sel.kind === 'challan' ? sel.id : null;
  useEffect(() => {
    setDetail(null);
    if (challanId) payrollService.monthlyChallan(challanId).then(setDetail).catch((e) => { setMsg(errMsg(e)); setSel({ kind: 'year' }); });
  }, [challanId]);

  const thisMonth = officeToday().slice(0, 7);
  const payrollMonths = (view?.tree || []).filter((t) => t.month <= thisMonth);
  const canEdit = !!view?.canEdit;

  const openForm = (edit: MonthlyChallan | null) => {
    setFormError(null);
    if (edit) {
      const f = Object.fromEntries(Object.entries(edit).filter(([, v]) => typeof v !== 'object' || v === null).map(([k, v]) => [k, v == null ? '' : String(v)])) as unknown as ChallanInput;
      if (!f.paymentMode) f.paymentMode = 'Net Banking';
      if (!f.majorHead) f.majorHead = '0021';
      if (!f.sectionCode) f.sectionCode = defaultSection(edit.month);
      if (!f.tenderDate) f.tenderDate = '';
      setForm({ edit, f: { ...f, totalAmount: String(edit.totalAmount) }, totalTouched: true });
      return;
    }
    const preferred = sel.kind === 'month' ? sel.m : detail?.challan.month;
    const pending = payrollMonths.find((t) => ['DUE', 'OVERDUE', 'PART_ALLOCATED'].includes(t.status));
    const lastMonth = [...payrollMonths].reverse().find((t) => !t.challans.length) || payrollMonths[payrollMonths.length - 1];
    const month = payrollMonths.find((t) => t.month === preferred) || pending || lastMonth;
    if (!month) return;
    const left = Math.max(0, Math.round((month.tdsDeducted - month.tdsAllocated) * 100) / 100);
    setForm({
      edit: null, totalTouched: false,
      f: {
        month: month.month, challanSerialNo: '', totalAmount: left ? String(left) : '', voucherDate: '', bsrCode: '', bankName: '',
        tds: left ? String(left) : '', surcharge: '', educationCess: '', interest: '', others: '', chequeDdNumber: '',
        paymentDate: '', deductionDate: defaultDeduction(month.month), ackNumber: '', minorHead: '200', lateFee: '',
        paymentMode: 'Net Banking', bankReference: '', majorHead: '0021', sectionCode: defaultSection(month.month), tenderDate: '', penalty: '',
      },
    });
  };
  const partsTotal = (f: ChallanInput) => Math.round(AMOUNT_KEYS.reduce((n, k) => n + (Number(f[k]) || 0), 0) * 100) / 100;
  const set = (k: keyof ChallanInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((s) => {
    if (!s) return s;
    const f = { ...s.f, [k]: e.target.value };
    if (k === 'month' && !s.edit) { f.deductionDate = defaultDeduction(e.target.value); f.sectionCode = defaultSection(e.target.value); }
    const touched = s.totalTouched || k === 'totalAmount';
    if (!touched) f.totalAmount = partsTotal(f) ? String(partsTotal(f)) : '';
    return { ...s, f, totalTouched: touched };
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    try {
      const d = form.edit ? await payrollService.editMonthlyChallan(form.edit._id, form.f) : await payrollService.recordMonthlyChallan(form.f);
      setForm(null);
      setMsg(okMsg(`Challan ${d.challan.challanSerialNo} for ${monthName(d.challan.month)} saved${form.edit ? '' : ` with ${d.challan.allocatedCount} employee(s) allocated`}.`));
      setDetail(d);
      setSel({ kind: 'challan', id: d.challan._id });
      load();
    } catch (err) {
      setFormError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (c: MonthlyChallan) => {
    if ((await ask({ title: `Delete challan ${c.challanSerialNo}?`, body: `Use this only if it was entered by mistake. Its ${c.allocatedCount} employee(s) become unallocated.`, confirm: 'Delete', tone: 'dangerSolid' })) === null) return;
    try {
      await payrollService.deleteMonthlyChallan(c._id);
      setMsg(okMsg(`Challan ${c.challanSerialNo} deleted.`));
      setSel({ kind: 'month', m: c.month });
    } catch (err) {
      setMsg(errMsg(err));
    }
  };

  return (
    <div className="space-y-4">
      <Message msg={msg} onClose={() => setMsg(null)} />
      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)] items-start">
        {/* ---------------- tree */}
        <nav aria-label="Challans by quarter" className="bg-white border border-slate-200 rounded-xl p-3 lg:sticky lg:top-4">
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="challan-fy">Financial year</label>
          <select id="challan-fy" className={field} value={fy} onChange={(e) => { setFy(e.target.value); setSel({ kind: 'year' }); }}>
            {(view?.years || [fy]).map((y) => <option key={y} value={y}>FY {y}{y === currentFy() ? ' (current)' : ''}</option>)}
          </select>
          <ul className="mt-3 text-[13px] text-slate-700 space-y-0.5">
            <li>
              <TreeButton active={sel.kind === 'year'} onClick={() => setSel({ kind: 'year' })}>
                <FolderOpen className="w-4 h-4 text-slate-500" aria-hidden="true" /> Whole year
              </TreeButton>
            </li>
            {view?.quarters.map((q) => {
              const months = (view.tree || []).filter((t) => t.quarter === q.id && t.status !== 'NO_PAYROLL' && (t.status !== 'NO_TDS' || t.challans.length));
              const open = openQ[q.id];
              return (
                <li key={q.id}>
                  <TreeButton active={sel.kind === 'quarter' && sel.q === q.id} ariaExpanded={open}
                    onClick={() => { setSel({ kind: 'quarter', q: q.id }); setOpenQ((o) => ({ ...o, [q.id]: sel.kind === 'quarter' && sel.q === q.id ? !o[q.id] : true })); }}>
                    {open ? <FolderOpen className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" /> : <Folder className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />}
                    <span>{q.label} <span className="text-slate-500">({short(q.months[0])} - {short(q.months[2])})</span></span>
                  </TreeButton>
                  {open && (
                    <ul className="ml-5 mt-0.5 space-y-0.5">
                      {!months.length && <li className="px-2 py-1 text-[12px] text-slate-400">No payroll</li>}
                      {months.map((t) => (
                        <React.Fragment key={t.month}>
                          {t.challans.map((c) => (
                            <li key={c._id}>
                              <TreeButton active={sel.kind === 'challan' && sel.id === c._id} onClick={() => setSel({ kind: 'challan', id: c._id })}>
                                <ReceiptIndianRupee className="w-4 h-4 text-primary shrink-0" aria-hidden="true" /> {c.challanSerialNo}-{short(t.month)}
                              </TreeButton>
                            </li>
                          ))}
                          {(!t.challans.length || t.status === 'PART_ALLOCATED') && (
                            <li>
                              <TreeButton active={sel.kind === 'month' && sel.m === t.month} onClick={() => setSel({ kind: 'month', m: t.month })}>
                                <span className={`w-4 h-4 shrink-0 rounded-full border-2 ${t.status === 'OVERDUE' ? 'border-red-400' : 'border-amber-400'}`} aria-hidden="true" />
                                <span>{short(t.month)} <span className={t.status === 'OVERDUE' ? 'text-red-700' : 'text-amber-700'}>· {t.challans.length ? 'part allocated' : 'no challan'}</span></span>
                              </TreeButton>
                            </li>
                          )}
                        </React.Fragment>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>

        {/* ---------------- right side */}
        <div className="space-y-4 min-w-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 min-w-0">
              <h2 className="text-base font-semibold text-navy">Challan payments (Form 138)</h2>
              <p className="text-xs text-slate-500">Tax deducted in a month is due by the 7th of the next month (30 April for March). Every challan is also listed in the quarter's Form 24Q.</p>
            </div>
            {canEdit && (
              <Btn tone="secondary" icon={Plus} className="shrink-0" onClick={() => openForm(null)} disabled={!payrollMonths.length}
                title={payrollMonths.length ? undefined : 'This financial year has not started yet'}>Add Challan</Btn>
            )}
          </div>
          {sel.kind === 'challan'
            ? (detail ? <ChallanDetailView d={detail} onChange={(d) => { setDetail(d); load(); }} onEdit={() => openForm(detail.challan)} onDelete={() => remove(detail.challan)} setMsg={setMsg} /> : <Panel><Empty title="Loading…" /></Panel>)
            : view ? <Summary view={view} onPick={(m, id) => setSel(id ? { kind: 'challan', id } : { kind: 'month', m })} /> : <Panel><Empty title="Loading…" /></Panel>}
        </div>
      </div>

      {form && (
        <Dialog
          title={form.edit ? `Edit challan ${form.edit.challanSerialNo}` : 'Add Challan'}
          subtitle="Fields marked * are required. Copy them from the bank's challan receipt. Late pay fee, penalty, tender date, Ack No and Cheque/DD No are optional."
          onClose={() => setForm(null)}
          wide
          footer={<>
            <Btn type="button" tone="secondary" onClick={() => setForm(null)}>Cancel</Btn>
            <Btn type="submit" form="challan-form" tone="primary" disabled={busy}>{busy ? 'Saving…' : 'Save challan'}</Btn>
          </>}
        >
          <form id="challan-form" onSubmit={save} className="space-y-4"
            onInvalidCapture={(e) => {
              // The browser blocks the save with only a small bubble on the field: say which field, at the top of the form
              const el = e.target as HTMLInputElement;
              const label = (el.closest('label')?.querySelector('span')?.textContent || el.closest('label')?.textContent || 'A field').replace('*', '').trim();
              setFormError({ ok: false, text: [`${label}: ${el.validationMessage}`] });
            }}>
            <Message msg={formError} />
            {(() => {
              const m = view?.tree.find((t) => t.month === form.f.month);
              const tan = view?.deductor.tan;
              return (
                <div className="grid gap-x-6 gap-y-1 sm:grid-cols-3 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  <span><span className="text-slate-500">TAN:</span> {tan || <span className="text-amber-700">not set (add it in System Settings &gt; Company)</span>}</span>
                  <span><span className="text-slate-500">Name:</span> {view?.deductor.name || '–'}</span>
                  <span><span className="text-slate-500">Tax year:</span> {fyOf(form.f.month)}</span>
                  {m && m.status === 'NO_PAYROLL' && !form.edit && (
                    <span className="sm:col-span-3 text-amber-700">Payroll for {short(form.f.month)} has not been approved yet. You can still save the challan, and allocate employees to it once the payroll is approved.</span>
                  )}
                </div>
              );
            })()}
            <div className="grid gap-x-10 gap-y-3 md:grid-cols-2">
              <div className="space-y-3">
                <Row label="Payroll Month *">
                  <select className={field} value={form.f.month} onChange={set('month')} disabled={!!form.edit} data-autofocus>
                    {payrollMonths.map((t) => <option key={t.month} value={t.month}>{short(t.month)}</option>)}
                    {form.edit && !payrollMonths.some((t) => t.month === form.f.month) && <option value={form.f.month}>{short(form.f.month)}</option>}
                  </select>
                </Row>
                <Row label="Total Challan Amount *" hint={Math.abs(partsTotal(form.f) - (Number(form.f.totalAmount) || 0)) > 0.5 ? `The parts add up to ${rs(partsTotal(form.f))}` : words(Number(form.f.totalAmount) || 0) || undefined}
                  warn={Math.abs(partsTotal(form.f) - (Number(form.f.totalAmount) || 0)) > 0.5}>
                  <input type="number" min="0" step="0.01" className={field} value={form.f.totalAmount} onChange={set('totalAmount')} required />
                </Row>
                <Row label="BSR Code *"><input className={field} inputMode="numeric" maxLength={7} value={form.f.bsrCode} onChange={set('bsrCode')} required /></Row>
                <Row label="TDS *"><input type="number" min="0" step="0.01" className={field} value={form.f.tds} onChange={set('tds')} required /></Row>
                <Row label="Education Cess"><input type="number" min="0" step="0.01" className={field} value={form.f.educationCess} onChange={set('educationCess')} /></Row>
                <Row label="Others"><input type="number" min="0" step="0.01" className={field} value={form.f.others} onChange={set('others')} /></Row>
                <Row label="Penalty"><input type="number" min="0" step="0.01" className={field} value={form.f.penalty} onChange={set('penalty')} placeholder="Optional" /></Row>
                <Row label="Payment Date (Date of Deposit) *"><input type="date" className={field} max={officeToday()} value={form.f.paymentDate} onChange={set('paymentDate')} required /></Row>
                <Row label="Tender Date"><input type="date" className={field} max={form.f.paymentDate || officeToday()} value={form.f.tenderDate} onChange={set('tenderDate')} /></Row>
                <Row label="Ack No"><input className={field} value={form.f.ackNumber} onChange={set('ackNumber')} placeholder="Optional" /></Row>
                <Row label="Major Head *">
                  <select className={field} value={form.f.majorHead} onChange={set('majorHead')}>
                    {(view?.majorHeads || [{ id: '0021', label: 'Income Tax (Other than Companies) (0021)' }]).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                </Row>
                <Row label="Mode of Payment *">
                  <select className={field} value={form.f.paymentMode} onChange={set('paymentMode')}>
                    {(view?.paymentModes || ['Net Banking']).map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </Row>
              </div>
              <div className="space-y-3">
                <Row label="Challan Serial No *"><input className={field} inputMode="numeric" maxLength={5} value={form.f.challanSerialNo} onChange={set('challanSerialNo')} required /></Row>
                <Row label="Voucher Date *"><input type="date" className={field} max={officeToday()} value={form.f.voucherDate} onChange={set('voucherDate')} required /></Row>
                <Row label="Bank Name *"><input className={field} value={form.f.bankName} onChange={set('bankName')} required /></Row>
                <Row label="Surcharge"><input type="number" min="0" step="0.01" className={field} value={form.f.surcharge} onChange={set('surcharge')} /></Row>
                <Row label="Interest"><input type="number" min="0" step="0.01" className={field} value={form.f.interest} onChange={set('interest')} /></Row>
                <Row label="Cheque/DD No"><input className={field} inputMode="numeric" maxLength={6} value={form.f.chequeDdNumber} onChange={set('chequeDdNumber')} placeholder="Optional" /></Row>
                <Row label="Deduction Date *"><input type="date" className={field} max={officeToday()} value={form.f.deductionDate} onChange={set('deductionDate')} required /></Row>
                <Row label="Minor Head Code *">
                  <select className={field} value={form.f.minorHead} onChange={set('minorHead')}>
                    {(view?.minorHeads || [{ id: '200', label: 'TDS payable by taxpayer (200)' }]).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                </Row>
                <Row label="Late Pay Fee"><input type="number" min="0" step="0.01" className={field} value={form.f.lateFee} onChange={set('lateFee')} placeholder="Optional" /></Row>
                <Row label="Bank Reference No"><input className={field} maxLength={30} value={form.f.bankReference} onChange={set('bankReference')} placeholder="Optional" /></Row>
                <Row label="Section / Nature of Payment *">
                  <select className={field} value={form.f.sectionCode} onChange={set('sectionCode')}>
                    {(view?.sectionCodes || []).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </Row>
                <Row label="CIN" hint="Worked out from the BSR code, date of deposit and challan serial no.">
                  <input className={`${field} bg-slate-50`} readOnly tabIndex={-1} value={cinOf(form.f.bsrCode, form.f.paymentDate, form.f.challanSerialNo)} />
                </Row>
              </div>
            </div>
            {!form.edit && <p className="text-xs text-slate-500">Everyone in the month's payroll with tax that is not on another challan yet is allocated to this challan. You can change that after saving.</p>}
          </form>
        </Dialog>
      )}
      {dialog}
    </div>
  );
};

const TreeButton: React.FC<{ active: boolean; onClick: () => void; ariaExpanded?: boolean; children: React.ReactNode }> = ({ active, onClick, ariaExpanded, children }) => (
  <button type="button" onClick={onClick} aria-current={active ? 'true' : undefined} aria-expanded={ariaExpanded}
    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left cursor-pointer ${active ? 'bg-primary-subtle text-primary font-medium' : 'hover:bg-slate-50'}`}>
    {children}
  </button>
);

const Row: React.FC<{ label: string; hint?: string; warn?: boolean; children: React.ReactNode }> = ({ label, hint, warn, children }) => (
  <label className="grid grid-cols-[170px_minmax(0,1fr)] items-center gap-3">
    <span className="text-xs font-medium text-slate-600 text-right">{label}</span>
    <span className="min-w-0">
      {children}
      {hint && <span className={`block text-[11px] mt-1 ${warn ? 'text-amber-700' : 'text-slate-500'}`}>{hint}</span>}
    </span>
  </label>
);

// ------------------------------------------------------------------ one challan

const ChallanDetailView: React.FC<{ d: ChallanDetail; onChange: (d: ChallanDetail) => void; onEdit: () => void; onDelete: () => void; setMsg: (m: MsgState) => void }> = ({
  d, onChange, onEdit, onDelete, setMsg,
}) => {
  const c = d.challan;
  const [show, setShow] = useState<'all' | 'this' | 'none' | 'other'>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPicked(new Set()); setPage(1); }, [c._id]);

  const rows = useMemo(() => d.rows.filter((r) => {
    const where = !r.allocatedTo ? 'none' : r.allocatedTo._id === c._id ? 'this' : 'other';
    const text = `${r.employeeCode} ${r.employeeName} ${r.panNumber}`.toLowerCase();
    return (show === 'all' || show === where) && text.includes(q.trim().toLowerCase());
  }), [d.rows, c._id, show, q]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const toggle = (k: string) => setPicked((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allShown = shown.length > 0 && shown.every((r) => picked.has(r.key));

  const move = async (on: boolean) => {
    if (!picked.size || busy) return;
    setBusy(true);
    try {
      const next = await payrollService.allocateChallan(c._id, [...picked], on);
      setMsg(okMsg(`${picked.size} employee(s) ${on ? 'allocated to' : 'taken off'} challan ${c.challanSerialNo}.`));
      setPicked(new Set());
      onChange(next);
    } catch (err) {
      setMsg(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const attachReceipt = async (file: File) => {
    if (file.size > 5 * 1024 * 1024) { setMsg({ ok: false, text: ['The receipt must be 5 MB or smaller.'] }); return; }
    setBusy(true);
    try {
      onChange(await payrollService.attachChallanReceipt(c._id, file));
      setMsg(okMsg(`Bank receipt attached to challan ${c.challanSerialNo}.`));
    } catch (err) {
      setMsg(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  const removeReceipt = async () => {
    setBusy(true);
    try {
      onChange(await payrollService.removeChallanReceipt(c._id));
      setMsg(okMsg('Bank receipt removed.'));
    } catch (err) {
      setMsg(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const exportExcel = () => {
    const wb = XLSX.utils.book_new();
    const info: (string | number)[][] = [
      ['Challan Serial No', c.challanSerialNo], ['Total Challan Amount', c.totalAmount], ['Voucher Date', c.voucherDate], ['BSR Code', c.bsrCode],
      ['Bank Name', c.bankName], ['TDS', c.tds], ['Surcharge', c.surcharge], ['Education Cess', c.educationCess], ['Interest', c.interest],
      ['Others', c.others], ['Cheque/DD No', c.chequeDdNumber || ''], ['Payment Date', c.paymentDate], ['Deduction Date', c.deductionDate],
      ['Ack No', c.ackNumber || ''], ['Payroll', monthName(c.month)], ['Minor Head Code', c.minorHeadLabel], ['Late Pay Fee', c.lateFee],
      ['Mode of Payment', c.paymentMode], ['Bank Reference No', c.bankReference || ''], ['CIN', c.cin],
      ['Major Head', c.majorHeadLabel], ['Section / Nature of Payment', c.sectionLabel], ['Tender Date', c.tenderDate || ''], ['Penalty', c.penalty],
      ['TAN', d.deductor?.tan || ''], ['Name', d.deductor?.name || ''], ['Tax Year', c.fy], ['Amount (in words)', words(c.totalAmount)],
      ['Due Date', c.dueDate], ['Days late', c.lateByDays],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Field', 'Value'], ...info]), 'Challan');
    const mine = d.rows.filter((r) => r.allocatedTo?._id === c._id);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Employee No', 'Name', 'PAN', 'Type', 'Income Tax', 'Taxable Amount'],
      ...mine.map((r) => [r.employeeCode, r.employeeName, r.panNumber, r.type, r.tds, r.taxable]),
      ['', 'Total', '', '', mine.reduce((n, r) => n + r.tds, 0), mine.reduce((n, r) => n + r.taxable, 0)],
    ]), 'Employees');
    XLSX.writeFile(wb, `TDS_Challan_${c.challanSerialNo}_${c.month}.xlsx`);
  };

  const cells: [string, React.ReactNode][] = [
    ['Challan Serial No', c.challanSerialNo], ['Total Challan Amount', rs(c.totalAmount)], ['Voucher Date', fmtDay(c.voucherDate)],
    ['BSR Code', c.bsrCode], ['Bank Name', c.bankName], ['TDS', rs(c.tds)],
    ['Surcharge', rs(c.surcharge)], ['Education Cess', rs(c.educationCess)], ['Interest', rs(c.interest)],
    ['Others', rs(c.others)], ['Cheque/DD No', c.chequeDdNumber || ''], ['Payment Date', fmtDay(c.paymentDate)],
    ['Deduction Date', fmtDay(c.deductionDate)], ['Ack No', c.ackNumber || ''], ['Payroll', short(c.month)],
    ['Minor Head Code', c.minorHeadLabel], ['Late Pay Fee', c.lateFee ? rs(c.lateFee) : ''],
    ['Mode of Payment', c.paymentMode], ['Bank Reference No', c.bankReference || ''], ['CIN', c.cin],
    ['Major Head', c.majorHeadLabel], ['Section', `${c.section} (code ${c.sectionCode})`], ['Tender Date', fmtDay(c.tenderDate)],
    ['Penalty', c.penalty ? rs(c.penalty) : ''], ['TAN', d.deductor?.tan || ''], ['Tax Year', c.fy],
    ['Amount (in words)', words(c.totalAmount)],
    ['Due Date', <>{fmtDay(c.dueDate)}{c.lateByDays > 0 && <span className="text-amber-700"> · paid {c.lateByDays} day(s) late</span>}</>],
  ];
  const diff = Math.round((c.challanTax - c.allocatedTax) * 100) / 100;

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <dl className="grid md:grid-cols-2 2xl:grid-cols-3 text-[13px] -mb-px -mr-px">
          {cells.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[150px_minmax(0,1fr)] border-b border-r border-slate-200">
              <dt className="px-3 py-2 font-semibold text-slate-800 bg-slate-50/60 border-r border-slate-200">{label}</dt>
              <dd className="px-3 py-2 text-slate-700 tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap justify-center gap-2 px-4 py-3 bg-sky-50 border-t border-slate-200">
          {d.canEdit && <Btn small tone="secondary" icon={Pencil} onClick={onEdit}>Edit</Btn>}
          {d.canEdit && <Btn small tone="secondary" icon={Trash2} onClick={onDelete}>Delete</Btn>}
          <Btn small tone="secondary" icon={FileSpreadsheet} onClick={exportExcel}>Export to excel</Btn>
          <Btn small tone="secondary" icon={FileText} onClick={() => challanReceiptPdf(d).save(`TDS_Challan_${c.challanSerialNo}_${c.month}.pdf`)}>Challan summary (PDF)</Btn>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 px-4 py-2.5 border-t border-slate-200 text-xs text-slate-600">
          <Paperclip className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          {c.receipt ? (
            <>
              <span>Bank receipt: <span className="font-medium text-slate-800">{c.receipt.fileName}</span> · attached by {c.receipt.uploadedBy} on {fmtDay(c.receipt.uploadedAt.slice(0, 10))}</span>
              <Btn small tone="secondary" icon={Download} onClick={() => payrollService.downloadChallanReceipt(c._id, c.receipt!.fileName).catch((e) => setMsg(errMsg(e)))}>Download</Btn>
              {d.canEdit && <Btn small tone="secondary" icon={X} disabled={busy} onClick={removeReceipt}>Remove</Btn>}
            </>
          ) : <span>No bank receipt attached yet.</span>}
          {d.canEdit && (
            <label className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 bg-white font-medium text-slate-700 ${busy ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50'}`}>
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> {c.receipt ? 'Replace' : 'Attach bank receipt'}
              <input type="file" accept=".pdf,.jpg,.jpeg,.png" className="sr-only" disabled={busy}
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) attachReceipt(f); }} />
            </label>
          )}
        </div>
      </div>

      {Math.abs(diff) > 0.5 && (
        <Note tone="warn">
          Tax on this challan (TDS + surcharge + cess) is {rs(c.challanTax)}, but the employees allocated to it had {rs(c.allocatedTax)} deducted
          ({diff > 0 ? 'challan is higher' : 'challan is short'} by {rs(Math.abs(diff))}). Allocate or unallocate employees, or edit the challan.
        </Note>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-navy mr-auto">Employees in the {monthName(c.month)} payroll <span className="font-normal text-slate-500">· {c.allocatedCount} on this challan, {rs(c.allocatedTax)}</span></h3>
          <Segmented label="Show" value={show} onChange={(v) => { setShow(v); setPage(1); }}
            options={[{ id: 'all', label: 'All' }, { id: 'this', label: 'On this challan' }, { id: 'none', label: 'Not allocated' }, { id: 'other', label: 'Other challan' }]} />
          <div className="w-56"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee or PAN" /></div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] tabular-nums">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                {d.canEdit && <th className="w-10 px-3 py-2.5"><input type="checkbox" aria-label="Select all shown" checked={allShown}
                  onChange={() => setPicked((s) => { const n = new Set(s); shown.forEach((r) => (allShown ? n.delete(r.key) : n.add(r.key))); return n; })} /></th>}
                <th className="px-3 py-2.5 text-left font-semibold">Employee No</th>
                <th className="px-3 py-2.5 text-left font-semibold">Name</th>
                <th className="px-3 py-2.5 text-left font-semibold">Type</th>
                <th className="px-3 py-2.5 text-right font-semibold">Income Tax</th>
                <th className="px-3 py-2.5 text-right font-semibold" title="Gross salary paid in the month">Taxable Amount</th>
                <th className="px-3 py-2.5 text-left font-semibold">Challan</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r: ChallanRow) => (
                <tr key={r.key} className={`border-t border-slate-100 even:bg-slate-50/50 ${picked.has(r.key) ? 'bg-primary-subtle!' : ''}`}>
                  {d.canEdit && <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${r.employeeName}`} checked={picked.has(r.key)} onChange={() => toggle(r.key)} /></td>}
                  <td className="px-3 py-2">{r.employeeCode}</td>
                  <td className="px-3 py-2">{r.employeeName}</td>
                  <td className="px-3 py-2">{r.type}</td>
                  <td className="px-3 py-2 text-right">{rs(r.tds)}</td>
                  <td className="px-3 py-2 text-right">{rs(r.taxable)}</td>
                  <td className="px-3 py-2">{!r.allocatedTo ? <Pill label="Not allocated" tone={r.tds ? 'amber' : 'grey'} />
                    : r.allocatedTo._id === c._id ? <Pill label="This challan" tone="green" /> : <Pill label={`Challan ${r.allocatedTo.challanSerialNo}`} tone="blue" />}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={7}><Empty title="No employees match" /></td></tr>}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-t border-slate-200 text-xs text-slate-600">
          <span>Total Items: {rows.length}{picked.size ? ` · ${picked.size} selected` : ''}</span>
          <div className="flex items-center gap-1">
            <PageBtn label="First page" disabled={page <= 1} onClick={() => setPage(1)}><ChevronsLeft className="w-4 h-4" /></PageBtn>
            <PageBtn label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft className="w-4 h-4" /></PageBtn>
            <input aria-label="Page" className="w-14 h-7 px-2 border border-slate-300 rounded text-center" value={Math.min(page, pages)}
              onChange={(e) => { const n = Number(e.target.value); if (n >= 1 && n <= pages) setPage(n); }} />
            <span className="px-1">of {pages}</span>
            <PageBtn label="Next page" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}><ChevronRight className="w-4 h-4" /></PageBtn>
            <PageBtn label="Last page" disabled={page >= pages} onClick={() => setPage(pages)}><ChevronsRight className="w-4 h-4" /></PageBtn>
          </div>
        </div>
        {d.canEdit && (
          <div className="flex justify-center gap-2 px-4 py-3 bg-sky-50 border-t border-slate-200">
            <Btn small tone="secondary" disabled={!picked.size || busy} onClick={() => move(true)}>Allocate</Btn>
            <Btn small tone="secondary" disabled={!picked.size || busy} onClick={() => move(false)}>Unallocate</Btn>
          </div>
        )}
      </div>
    </div>
  );
};

const PageBtn: React.FC<{ label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }> = ({ label, disabled, onClick, children }) => (
  <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
    className="w-7 h-7 grid place-items-center border border-slate-300 rounded bg-white enabled:hover:bg-slate-50 enabled:cursor-pointer disabled:opacity-40">{children}</button>
);

// ------------------------------------------------------------------ year / quarter / month summary

const Summary: React.FC<{ view: ChallanView; onPick: (month: string, challanId?: string) => void }> = ({ view, onPick }) => {
  const t = view.totals;
  const shownMonths = view.months.map((m) => m.month);
  const title = view.month !== 'ALL' ? monthName(view.month) : view.quarter !== 'ALL' ? `${view.quarters.find((q) => q.id === view.quarter)?.label} of FY ${view.fy}` : `FY ${view.fy}`;
  return (
    <div className="space-y-4">
      <StatRow items={[
        { label: `TDS deducted · ${title}`, value: rs(t.tdsDeducted), note: `${view.employees.length} employee(s)` },
        { label: 'TDS deposited (allocated)', value: rs(t.tdsDeposited), note: `${t.challans} challan(s), ${rs(t.totalPaid)} paid in all` },
        { label: 'Late pay fee + interest', value: rs(t.lateFee + t.interest), note: `Late fee ${rs(t.lateFee)}, interest ${rs(t.interest)}` },
        { label: 'Still to deposit', value: rs(Math.max(0, t.pending)), note: t.pendingMonths ? `${t.pendingMonths} month(s) pending` : 'Nothing pending', strong: t.pending > 0 },
      ]} />

      <Panel title="Month by month" subtitle="Click a month to open it." flush>
        <DataTable<ChallanMonth>
          rows={view.months}
          rowKey={(r) => r.month}
          onRow={(r) => onPick(r.month, r.challans.length === 1 ? r.challans[0]._id : undefined)}
          cols={[
            { key: 'month', label: 'Month', render: (r) => <span className="font-medium text-slate-900 whitespace-nowrap">{monthName(r.month)}</span> },
            { key: 'tds', label: 'TDS deducted', num: true, render: (r) => rs(r.tdsDeducted) },
            { key: 'due', label: 'Due by', render: (r) => <span className="whitespace-nowrap">{fmtDay(r.dueDate)}</span> },
            { key: 'ch', label: 'Challans', render: (r) => r.challans.length ? (
              <span className="flex flex-col gap-0.5">{r.challans.map((c) => (
                <button key={c._id} type="button" className="text-left text-primary hover:underline cursor-pointer whitespace-nowrap" onClick={(e) => { e.stopPropagation(); onPick(r.month, c._id); }}>
                  {c.challanSerialNo} · {fmtDay(c.paymentDate)}{c.lateByDays > 0 && <span className="text-amber-700"> ({c.lateByDays}d late)</span>}
                </button>
              ))}</span>
            ) : '–' },
            { key: 'fee', label: 'Late fee + interest', num: true, render: (r) => r.challans.length ? rs(r.challans.reduce((n, c) => n + c.lateFee + c.interest, 0)) : '–' },
            { key: 'paid', label: 'Challan total', num: true, render: (r) => r.challans.length ? rs(r.challans.reduce((n, c) => n + c.totalAmount, 0)) : '–' },
            { key: 'status', label: 'Status', render: (r) => <span><Pill label={STATUS[r.status][0]} tone={STATUS[r.status][1]} />{r.notAllocated > 0 && r.challans.length > 0 && <span className="block text-[11px] text-amber-700 mt-0.5">{r.notAllocated} not allocated</span>}</span> },
          ]}
          footer={view.months.length > 1 ? ['Total', rs(t.tdsDeducted), '', '', rs(t.lateFee + t.interest), rs(t.totalPaid), ''] : undefined}
        />
      </Panel>

      <Panel title="Employee-wise tax" subtitle="How much tax was deducted from each employee, and how much of it is on a challan." flush>
        <DataTable
          rows={view.employees}
          rowKey={(r) => r.employeeId}
          maxHeight="max-h-[60vh]"
          empty={<Empty title="No tax deducted in this period">Tax shows here once the month's payroll is approved.</Empty>}
          cols={[
            { key: 'emp', label: 'Employee', render: (r) => <Person name={r.employeeName} code={r.employeeCode} /> },
            { key: 'pan', label: 'PAN', render: (r) => r.panNumber || <span className="text-red-700">Missing</span> },
            ...(shownMonths.length > 1 ? shownMonths.map((m) => ({
              key: m, label: monthName(m).slice(0, 3), num: true,
              render: (r: ChallanView['employees'][number]) => {
                const c = r.months[m];
                if (!c) return <span className="text-slate-400">–</span>;
                const short = c.deposited < c.deducted;
                return <span className={short ? 'text-amber-700' : ''} title={short ? 'Not on a challan yet' : `On challan ${c.challan || ''}`}>{fmtMoney(c.deducted)}</span>;
              },
            })) : []),
            { key: 'ded', label: 'Tax deducted', num: true, render: (r) => rs(r.tdsDeducted) },
            { key: 'dep', label: 'Deposited', num: true, render: (r) => rs(r.tdsDeposited) },
            { key: 'pend', label: 'Pending', num: true, render: (r) => r.pending > 0 ? <span className="text-amber-700 font-medium">{rs(r.pending)}</span> : rs(0) },
          ]}
          footer={view.employees.length ? [
            `${view.employees.length} employee(s)`, '',
            ...(shownMonths.length > 1 ? shownMonths.map((m) => fmtMoney(view.employees.reduce((n, e) => n + (e.months[m]?.deducted || 0), 0))) : []),
            rs(t.tdsDeducted), rs(t.tdsDeposited), rs(Math.max(0, t.pending)),
          ] : undefined}
        />
      </Panel>
    </div>
  );
};
