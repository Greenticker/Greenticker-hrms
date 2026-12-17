import React, { useEffect, useMemo, useState } from 'react';
import { modulesService } from '../services/modulesService';
import { FullFinalSettlement } from '../types/modules';
import { fnfReportPdf } from '../utils/fnfReportPdf';
import { Banknote, Calculator, FileDown, Sparkles, UserX } from 'lucide-react';
import { Btn, Dialog, Empty, Field, field, Note, PageHead, Panel, Pill, StatRow } from '../components/payroll/ui';

const inr = (n: number | undefined) => `${(n || 0) < 0 ? '−' : ''}₹${Math.abs(n || 0).toLocaleString('en-IN')}`;

const fmt = (iso?: string) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';

type Components = FullFinalSettlement['settlementComponents'];
type PayoutState = 'PAID' | 'PREPARED' | 'READY' | 'BLOCKED';

/** Paid; figures saved and ready to pay; exit approved and figures to prepare; or exit still in progress. */
const payoutState = (f: FullFinalSettlement): PayoutState => {
  if (f.status === 'DISBURSED') return 'PAID';
  if (f.status === 'HR_APPROVED') return f.fnf?.status === 'SETTLEMENT_PREPARED' ? 'PREPARED' : 'READY';
  return 'BLOCKED';
};

const PAYOUT: Record<PayoutState, { label: string; tone: 'green' | 'blue' | 'amber' | 'grey' }> = {
  PAID: { label: 'Paid', tone: 'green' },
  PREPARED: { label: 'Ready to pay', tone: 'blue' },
  READY: { label: 'Figures to prepare', tone: 'amber' },
  BLOCKED: { label: 'Exit in progress', tone: 'grey' },
};

const DEDUCTIONS: { key: keyof Components; label: string }[] = [
  { key: 'pfEmployee', label: 'PF (employee)' },
  { key: 'esicEmployee', label: 'ESIC (employee)' },
  { key: 'professionalTax', label: 'Professional tax' },
  { key: 'incomeTax', label: 'Income tax (TDS)' },
  { key: 'noticePayShortfallDeduction', label: 'Notice shortfall recovery' },
  { key: 'assetRecovery', label: 'Asset recovery' },
  { key: 'loanRecovery', label: 'Loan / advance recovery' },
  { key: 'otherDeductions', label: 'Other deductions' },
];

const totalDeductions = (c: Components) => DEDUCTIONS.reduce((sum, d) => sum + ((c[d.key] as number) || 0), 0);

const total = (c: Components) =>
  (c.unpaidSalary || 0) + (c.leaveEncashmentAmount || 0) + (c.gratuity || 0) + (c.bonusOrIncentive || 0) - totalDeductions(c);

const FIELDS: { key: keyof Components; label: string; kind: 'earning' | 'deduction' | 'days' }[] = [
  { key: 'unpaidSalary', label: 'Unpaid salary (final month)', kind: 'earning' },
  { key: 'leaveEncashmentDays', label: 'Leave encashment days', kind: 'days' },
  { key: 'leaveEncashmentAmount', label: 'Leave encashment amount', kind: 'earning' },
  { key: 'gratuity', label: 'Gratuity', kind: 'earning' },
  { key: 'bonusOrIncentive', label: 'Bonus / incentive', kind: 'earning' },
  ...DEDUCTIONS.map((d) => ({ ...d, kind: 'deduction' as const })),
];

const SettlementForm: React.FC<{ fnf: FullFinalSettlement; onClose: () => void; onSaved: (s: FullFinalSettlement) => void }> = ({ fnf, onClose, onSaved }) => {
  const [values, setValues] = useState<Components>({ ...fnf.settlementComponents, otherDeductions: fnf.settlementComponents.otherDeductions || 0 });
  const [note, setNote] = useState(fnf.settlementComponents.otherDeductionsNote || '');
  const [basis, setBasis] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const net = total(values);

  const suggest = async () => {
    setError(null);
    try {
      const res = await modulesService.getSettlementSuggestion(fnf._id, values.bonusOrIncentive || 0);
      setBasis(res.basis);
      if (res.components) setValues({ ...res.components, otherDeductions: values.otherDeductions || 0 });
    } catch (err: any) {
      setError(err?.message || 'Could not work out suggested figures.');
    }
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await modulesService.saveSettlement(fnf._id, { ...values, otherDeductionsNote: note.trim() });
      onSaved(res.settlement);
    } catch (err: any) {
      setError(err?.message || 'Could not save the settlement.');
      setBusy(false);
    }
  };
  const group = (title: string, deduction: boolean) => (
    <fieldset className="min-w-0 space-y-4">
      <legend className="text-xs font-semibold text-slate-900 mb-3">{title}</legend>
      {FIELDS.filter((f) => (f.kind === 'deduction') === deduction).map((f) => (
        <Field key={f.key} label={f.kind === 'days' ? f.label : `${f.label} (₹)`}>
          <input
            type="number"
            min={0}
            step="any"
            className={field}
            value={(values[f.key] as number) ?? 0}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: Math.max(0, Number(e.target.value) || 0) }))}
          />
        </Field>
      ))}
      {deduction && (values.otherDeductions || 0) > 0 && (
        <Field label="What are the other deductions for?"><input required className={field} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Unreturned charger" /></Field>
      )}
    </fieldset>
  );

  return (
    <Dialog
      title={`Settlement for ${fnf.employeeName}`}
      subtitle={`Last working day ${fmt(fnf.lastWorkingDay)}, served ${fnf.noticeServedDays} of ${fnf.noticePeriodDays} notice days`}
      onClose={onClose}
      wide
      footer={(
        <>
          <p className="mr-auto self-center text-xs text-slate-600">
            {net < 0 ? 'To recover from employee' : 'Net payable'}
            <span className={`ml-2 text-base font-semibold tabular-nums ${net < 0 ? 'text-rose-700' : 'text-slate-900'}`}>{inr(net)}</span>
          </p>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn type="submit" form="fnf-form" tone="primary" disabled={busy}>{busy ? 'Saving…' : 'Save settlement'}</Btn>
        </>
      )}
    >
      <form id="fnf-form" onSubmit={save} className="space-y-5">
        {error && <Note tone="bad">{error}</Note>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-slate-600">Enter the figures, or start from the suggested ones and check them.</p>
          <Btn small icon={Sparkles} onClick={suggest}>Suggest figures</Btn>
        </div>
        {basis.length > 0 && (
          <Note>
            <ul className="space-y-1 list-disc pl-4">{basis.map((b) => <li key={b}>{b}</li>)}</ul>
            <p className="mt-2">These are suggestions. Check them against payroll and your policies before saving.</p>
          </Note>
        )}
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-6">{group('Earnings', false)}{group('Deductions', true)}</div>
      </form>
    </Dialog>
  );
};

const PaidForm: React.FC<{ fnf: FullFinalSettlement; onClose: () => void; onPaid: (s: FullFinalSettlement, emails: string[]) => void }> = ({ fnf, onClose, onPaid }) => {
  const today = new Date();
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(`${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await modulesService.disburseSettlement(fnf._id, reference.trim(), paidOn);
      onPaid(res.settlement, res.emails.map((m) => m.email));
    } catch (err: any) {
      setError(err?.message || 'Could not mark as paid.');
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Mark ${fnf.employeeName}'s settlement as paid`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <p className="text-slate-600">
          Net amount <strong className="text-slate-900">{inr(fnf.settlementComponents.totalPayable)}</strong>. The employee is emailed and the settlement is locked.
        </p>
        {error && <Note tone="bad">{error}</Note>}
        <Field label="Payment reference"><input required data-autofocus className={field} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Bank UTR or transaction ID" /></Field>
        <Field label="Paid on"><input type="date" required className={field} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn type="submit" tone="success" disabled={busy || !reference.trim()}>{busy ? 'Saving…' : 'Mark as paid'}</Btn>
        </div>
      </form>
    </Dialog>
  );
};

const Amounts: React.FC<{ title: string; rows: { label: string; value: number }[]; totalLabel: string; total: number }> = ({ title, rows, totalLabel, total: sum }) => (
  <div className="min-w-0">
    <h3 className="text-xs font-semibold text-slate-900 pb-2 border-b border-slate-200">{title}</h3>
    <dl className="text-xs tabular-nums">
      {rows.map((r) => (
        <div key={r.label} className="flex justify-between gap-4 py-2 border-b border-slate-100">
          <dt className="text-slate-600 min-w-0 break-words">{r.label}</dt><dd className="text-slate-900 whitespace-nowrap">{inr(r.value)}</dd>
        </div>
      ))}
      <div className="flex justify-between gap-4 py-2 font-semibold text-slate-900"><dt>{totalLabel}</dt><dd>{inr(sum)}</dd></div>
    </dl>
  </div>
);

export const FullFinalPage: React.FC = () => {
  const [settlements, setSettlements] = useState<FullFinalSettlement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<FullFinalSettlement | null>(null);
  const [paying, setPaying] = useState<FullFinalSettlement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const downloadReport = async (fnf: FullFinalSettlement) => {
    setDownloadingId(fnf._id);
    setError(null);
    try {
      const report = await modulesService.getFnfReport(fnf._id);
      (await fnfReportPdf(report)).save(`FnF-${fnf.employeeCode || fnf.employeeName}.pdf`);
    } catch (err: any) {
      setNotice(null);
      setError(err?.message || 'Could not generate the F&F report.');
    } finally {
      setDownloadingId(null);
    }
  };

  useEffect(() => {
    const fetchFnF = async () => {
      setLoading(true);
      try {
        const res = await modulesService.getFullFinalSettlements();
        setSettlements(res.settlements);
      } catch (err: any) {
        console.error('Failed to load FnF records', err);
        setError(err?.message || 'Could not load settlement records.');
      } finally {
        setLoading(false);
      }
    };
    fetchFnF();
  }, []);

  const replace = (s: FullFinalSettlement) => setSettlements((prev) => prev.map((x) => (x._id === s._id ? s : x)));

  const totals = useMemo(() => {
    const sum = (pick: (f: FullFinalSettlement) => number, list = settlements) => list.reduce((acc, f) => acc + (pick(f) || 0), 0);
    const unpaid = settlements.filter((f) => payoutState(f) !== 'PAID');
    return {
      netPayable: sum((f) => f.settlementComponents?.totalPayable),
      pendingPayout: sum((f) => f.settlementComponents?.totalPayable, unpaid),
      pendingCount: unpaid.length,
      gratuity: sum((f) => f.settlementComponents?.gratuity),
      disbursed: settlements.length - unpaid.length,
    };
  }, [settlements]);

  return (
    <div className="space-y-5">
      <PageHead title="Full and final settlement" subtitle="A settlement starts when an exit gets final approval. HR prepares the figures, then Finance records the payment." />

      {notice && <Note tone="good" onClose={() => setNotice(null)}>{notice}</Note>}
      {error && <Note tone="bad" onClose={() => setError(null)}>{error}</Note>}

      {settlements.length > 0 && (
        <StatRow items={[
          { label: 'Still to pay', value: inr(totals.pendingPayout), note: `${totals.pendingCount} ${totals.pendingCount === 1 ? 'settlement' : 'settlements'}`, strong: true },
          { label: 'Settlements paid', value: totals.disbursed },
          { label: 'Gratuity, all settlements', value: inr(totals.gratuity) },
          { label: 'Net, all settlements', value: inr(totals.netPayable) },
        ]} />
      )}

      {loading ? (
        <Panel><Empty title="Loading settlements…" /></Panel>
      ) : settlements.length === 0 ? (
        !error && <Panel><Empty title="No settlements yet">They appear here when an employee's exit is recorded in Exit Management.</Empty></Panel>
      ) : (
        settlements.map((fnf) => {
          const c = fnf.settlementComponents;
          const state = payoutState(fnf);
          const earnings = [
            { label: 'Unpaid salary', value: c.unpaidSalary || 0 },
            { label: `Leave encashment (${c.leaveEncashmentDays} days)`, value: c.leaveEncashmentAmount || 0 },
            { label: 'Gratuity', value: c.gratuity || 0 },
            { label: 'Bonus or incentive', value: c.bonusOrIncentive || 0 },
          ];
          const deductions = DEDUCTIONS.filter((d) => c[d.key] || d.key === 'noticePayShortfallDeduction').map((d) => ({
            label: d.key === 'noticePayShortfallDeduction'
              ? `Notice shortfall (${Math.max(0, fnf.noticePeriodDays - fnf.noticeServedDays)} days)`
              : d.key === 'otherDeductions' ? `Other: ${c.otherDeductionsNote}` : d.label,
            value: (c[d.key] as number) || 0,
          }));
          const trail = state === 'PAID' && fnf.fnf
            ? `Paid on ${fmt(fnf.fnf.paidOn)} by ${fnf.fnf.paidBy}, reference ${fnf.fnf.paymentReference}`
            : state === 'PREPARED' && fnf.fnf?.preparedBy ? `Prepared by ${fnf.fnf.preparedBy} on ${fmt(fnf.fnf.preparedOn)}` : '';

          return (
            <Panel
              key={fnf._id}
              title={`${fnf.employeeName} (${fnf.employeeCode})`}
              subtitle={(
                <>
                  {fnf.department}, last working day {fmt(fnf.lastWorkingDay)}
                  {fnf.employeeDeactivatedOn && <span className="flex items-center gap-1 mt-1"><UserX className="w-3.5 h-3.5" /> Login disabled on {fmt(fnf.employeeDeactivatedOn)}</span>}
                </>
              )}
              action={<Pill label={PAYOUT[state].label} tone={PAYOUT[state].tone} />}
              flush
            >
              {state === 'BLOCKED' ? (
                <p className="px-5 py-4 text-xs text-slate-600">The settlement starts once the exit gets final approval in Exit Management.</p>
              ) : (
                <>
                  <div className="grid md:grid-cols-2 gap-x-10 gap-y-5 p-5">
                    <Amounts title="Earnings" rows={earnings} totalLabel="Gross earnings" total={earnings.reduce((sum, e) => sum + e.value, 0)} />
                    <Amounts title="Deductions" rows={deductions} totalLabel="Total deductions" total={totalDeductions(c)} />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 bg-slate-50 border-t border-slate-200 rounded-b-xl">
                    <div>
                      <p className="text-xs text-slate-600">{state === 'PAID' ? 'Net paid' : (c.totalPayable || 0) < 0 ? 'To recover from employee' : 'Net payable'}</p>
                      <p className="text-lg font-semibold text-slate-900 tabular-nums">{inr(c.totalPayable)}</p>
                      {trail && <p className="text-[11px] text-slate-500 mt-0.5">{trail}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Btn icon={FileDown} onClick={() => downloadReport(fnf)} disabled={downloadingId === fnf._id}>{downloadingId === fnf._id ? 'Preparing…' : 'F&F report'}</Btn>
                      {fnf.permissions?.canSettle && (
                        <Btn tone={state === 'PREPARED' ? 'secondary' : 'primary'} icon={Calculator} onClick={() => setEditing(fnf)}>{state === 'PREPARED' ? 'Edit figures' : 'Prepare settlement'}</Btn>
                      )}
                      {fnf.permissions?.canDisburse && <Btn tone="success" icon={Banknote} onClick={() => setPaying(fnf)}>Mark as paid</Btn>}
                    </div>
                  </div>
                </>
              )}
            </Panel>
          );
        })
      )}

      {editing && (
        <SettlementForm
          fnf={editing}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            replace(s);
            setEditing(null);
            setNotice(`Settlement for ${s.employeeName} saved. Net ${inr(s.settlementComponents.totalPayable)}.`);
          }}
        />
      )}
      {paying && (
        <PaidForm
          fnf={paying}
          onClose={() => setPaying(null)}
          onPaid={(s, emails) => {
            replace(s);
            setPaying(null);
            setNotice(`F&F of ${s.employeeName} marked as paid.${emails.length ? ` Email sent to ${emails.join(', ')}.` : ''}`);
          }}
        />
      )}
    </div>
  );
};
