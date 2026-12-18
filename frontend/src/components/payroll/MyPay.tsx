import React, { useEffect, useMemo, useState } from 'react';
import { Download, Eye } from 'lucide-react';
import { payrollService, PayslipFull } from '../../services/payrollService';
import { deductionsOf, earningsOf, fyPeriodOf, payslipPdf, periodPayslipPdf } from '../../utils/payslipPdf';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { Btn, DataTable, Dialog, Empty, field, Message, Panel, Pill, StatRow } from './ui';

// ------------------------------------------------------------------ payslip

const Lines: React.FC<{ title: string; rows: { code: string; name: string; amount: number }[]; totalLabel: string; total: number }> = ({ title, rows, totalLabel, total }) => (
  <div className="border border-slate-200 rounded-lg overflow-hidden flex flex-col">
    <h4 className="px-4 py-2.5 bg-slate-50 text-xs font-semibold text-slate-700">{title}</h4>
    <dl className="px-4 py-1 flex-1 tabular-nums">
      {rows.map((l) => (
        <div key={l.code + l.name} className="flex justify-between gap-4 py-2 border-b border-slate-100 last:border-0">
          <dt className="text-slate-600">{l.name}</dt><dd className="text-slate-900">{fmtMoney(l.amount)}</dd>
        </div>
      ))}
      {!rows.length && <p className="py-2 text-slate-500">None</p>}
    </dl>
    <div className="flex justify-between gap-4 px-4 py-2.5 border-t border-slate-200 font-semibold text-slate-900 tabular-nums"><span>{totalLabel}</span><span>{fmtMoney(total)}</span></div>
  </div>
);

/** An approved payslip whose payment is on hold is shown as "On hold". */
export const slipStatus = (p: PayslipFull) => (p.onHold && p.status !== 'PAID' ? 'ON_HOLD' : p.unpaidReason && p.status !== 'PAID' ? 'NOT_PAID' : p.status);

export const PayslipView: React.FC<{ p: PayslipFull }> = ({ p }) => {
  const facts: [string, React.ReactNode][] = [
    ['Employee', `${p.employeeName} (${p.employeeCode})`],
    ['Month', p.monthName],
    ['Paid days', `${p.workedDays} of ${p.daysInMonth ?? '–'}${p.lopDays ? `, ${p.lopDays} loss of pay` : ''}`],
    ['Status', <Pill key="s" s={slipStatus(p) || 'PREVIEW'} />],
  ];
  return (
    <>
      <dl className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {facts.map(([k, v]) => <div key={k}><dt className="text-slate-500">{k}</dt><dd className="font-medium text-slate-900 mt-0.5">{v}</dd></div>)}
      </dl>
      <div className="grid md:grid-cols-2 gap-4">
        <Lines title="Earnings" rows={earningsOf(p)} totalLabel="Gross pay" total={p.grossSalary} />
        <Lines title="Deductions" rows={deductionsOf(p)} totalLabel="Total deductions" total={p.totalDeductions} />
      </div>
      <div className="flex justify-between items-center px-4 py-3 rounded-lg bg-primary text-white">
        <span className="font-semibold">Net pay</span><span className="text-lg font-semibold tabular-nums">₹{fmtMoney(p.netSalary)}</span>
      </div>
      {!!p.employerContributions?.length && (
        <p className="text-slate-500">
          Paid by the employer on top of this: {p.employerContributions.map((c) => `${c.name} ₹${fmtMoney(c.amount)}`).join(', ')}
        </p>
      )}
    </>
  );
};

export const PayslipDialog: React.FC<{ p: PayslipFull; title?: string; onClose: () => void }> = ({ p, title, onClose }) => (
  <Dialog title={title || `${p.employeeName}, ${p.monthName}`} onClose={onClose} wide><PayslipView p={p} /></Dialog>
);

export const MyPayslips: React.FC = () => {
  const [slips, setSlips] = useState<PayslipFull[] | null>(null);
  const [open, setOpen] = useState<PayslipFull | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  useEffect(() => {
    payrollService.myPayslips().then((r) => setSlips(r.payslips)).catch((e) => { setSlips([]); setMsg(errMsg(e)); });
  }, []);
  const download = async (id: string) => {
    try {
      const r = await payrollService.payslip(id);
      payslipPdf(r.payslip, r.pdfPassword, r.payslipTemplate);
      setMsg(okMsg(`Payslip downloaded. It is password-protected: ${r.pdfPasswordHint}.`));
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  // Quarterly / yearly salary slips: periods of the financial year that have payslips, newest first
  const QUARTER_MONTHS = ['Apr-Jun', 'Jul-Sep', 'Oct-Dec', 'Jan-Mar'];
  const periods = useMemo(() => {
    const out: { id: string; label: string; fileTag: string; months: string[] }[] = [];
    const fys = [...new Set((slips || []).map((p) => fyPeriodOf(p.month).fy))].sort().reverse();
    fys.forEach((fy) => {
      const inFy = (slips || []).filter((p) => fyPeriodOf(p.month).fy === fy);
      out.push({ id: `FY-${fy}`, label: `Year: FY ${fy} (${inFy.length} ${inFy.length === 1 ? 'month' : 'months'})`, fileTag: `FY${fy}`, months: inFy.map((p) => p.month) });
      [4, 3, 2, 1].forEach((q) => {
        const inQ = inFy.filter((p) => fyPeriodOf(p.month).quarter === q);
        if (inQ.length) out.push({ id: `Q${q}-${fy}`, label: `Quarter: Q${q} FY ${fy}, ${QUARTER_MONTHS[q - 1]} (${inQ.length} ${inQ.length === 1 ? 'month' : 'months'})`, fileTag: `Q${q}_FY${fy}`, months: inQ.map((p) => p.month) });
      });
    });
    return out;
  }, [slips]);
  const [periodId, setPeriodId] = useState('');
  const period = periods.find((x) => x.id === periodId) || periods[0];
  const [busy, setBusy] = useState(false);
  const downloadPeriod = async () => {
    if (!period || !slips) return;
    setBusy(true);
    try {
      const chosen = slips.filter((p) => period.months.includes(p.month));
      const full = await Promise.all(chosen.map((p) => payrollService.payslip(p._id)));
      const label = period.id.startsWith('FY') ? `FY ${period.id.slice(3)} (April to March)` : period.label.replace(/^Quarter: /, '').replace(/ \(\d+ months?\)$/, '');
      periodPayslipPdf(full.map((r) => r.payslip), label, period.fileTag, full[0]?.pdfPassword, full[0]?.payslipTemplate);
      setMsg(okMsg(`Salary slips for ${label} downloaded as one PDF (statement plus ${full.length} monthly payslip${full.length === 1 ? '' : 's'}). It is password-protected: ${full[0]?.pdfPasswordHint}.`));
    } catch (e) {
      setMsg(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const latest = slips?.reduce<PayslipFull | null>((a, b) => (!a || b.month > a.month ? b : a), null);
  return (
    <div className="space-y-4">
      <Message msg={msg} onClose={() => setMsg(null)} />
      {latest && (
        <StatRow items={[
          { label: `Net pay, ${latest.monthName}`, value: `₹${fmtMoney(latest.netSalary)}`, strong: true },
          { label: 'Gross pay', value: `₹${fmtMoney(latest.grossSalary)}` },
          { label: 'Deductions', value: `₹${fmtMoney(latest.totalDeductions)}` },
          { label: 'Paid days', value: `${latest.workedDays} of ${latest.daysInMonth ?? '–'}` },
        ]} />
      )}
      <Panel
        title="Payslips"
        subtitle="PDFs are password-protected; the hint shows when you download one."
        action={periods.length > 0 && (
          <>
            <select className={`${field} w-auto max-w-80`} aria-label="Quarter or year to download" value={period?.id || ''} onChange={(e) => setPeriodId(e.target.value)}>
              {periods.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
            <Btn icon={Download} onClick={downloadPeriod} disabled={busy}>{busy ? 'Preparing…' : 'Download quarter / year'}</Btn>
          </>
        )}
        flush
      >
        <DataTable
          rows={slips || []}
          empty={slips ? <Empty title="No payslips yet">They appear here once the month's payroll is approved.</Empty> : 'Loading…'}
          cols={[
            { key: 'monthName', label: 'Month', className: 'font-medium text-slate-900' },
            { key: 'gross', label: 'Gross', num: true, render: (p) => fmtMoney(p.grossSalary) },
            { key: 'ded', label: 'Deductions', num: true, render: (p) => fmtMoney(p.totalDeductions) },
            { key: 'net', label: 'Net pay', num: true, className: 'font-semibold text-slate-900', render: (p) => fmtMoney(p.netSalary) },
            { key: 'status', label: 'Status', render: (p) => <Pill s={slipStatus(p)} /> },
            {
              key: 'a', label: '', num: true, render: (p) => (
                <span className="inline-flex gap-2">
                  <Btn small icon={Eye} onClick={() => setOpen(p)}>View</Btn>
                  <Btn small icon={Download} onClick={() => download(p._id)}>PDF</Btn>
                </span>
              ),
            },
          ]}
        />
      </Panel>
      {open && <PayslipDialog p={open} title={`Payslip, ${open.monthName}`} onClose={() => setOpen(null)} />}
    </div>
  );
};
