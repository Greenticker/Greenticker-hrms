import React, { useEffect, useState } from 'react';
import { Plus, Printer } from 'lucide-react';
import { payrollService } from '../../services/payrollService';
import { employeeService } from '../../services/employeeService';
import { Employee } from '../../types/employee';
import { FilingStatus, Form16Data, TaxCompany, TdsStatement } from '../../types/modules';
import { currentFy, formatDate, isNewAct, lastFinishedQuarter, yearLabel } from '../../utils/taxYear';
import { errMsg, MsgState, okMsg } from '../common/ui';
import { Btn, Dialog, EmployeeSelect, Empty, Field, field, Message, Note, Panel, useAsk } from './ui';

const rs = (n: number) => `₹${(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fullPan = (pan?: string) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan || '');
const less = (n: number) => (n ? `−${rs(n)}` : rs(0));
const MISSING = 'Not recorded';
type Fact = [string, React.ReactNode];

// ------------------------------------------------------------------ shared document pieces

/** Prints one document in its own window, or the page with the print rules below if pop-ups are blocked. */
function printDocument(id: string, title: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const w = window.open('', '_blank', 'width=900,height=1100');
  if (!w) {
    window.print();
    return;
  }
  const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
    .map((n) => (n instanceof HTMLLinkElement ? `<link rel="stylesheet" href="${n.href}">` : n.outerHTML))
    .join('\n');
  w.document.open();
  w.document.write(`<!doctype html><html><head><meta charset="UTF-8" />${styles}
    <style>body { background: #fff; padding: 24px; } @page { margin: 12mm; }</style></head><body>${el.outerHTML}</body></html>`);
  w.document.close();
  w.document.title = title;
  w.onload = () => setTimeout(() => { w.focus(); w.print(); }, 500);
}

const PrintRules: React.FC = () => (
  <style>{`
    @media print {
      body * { visibility: hidden !important; }
      #form16-print, #form16-print *, #form27a-print, #form27a-print * { visibility: visible !important; }
      #form16-print, #form27a-print { position: absolute !important; left: 0; top: 0; width: 100%; border: none !important; }
      html, body { height: auto !important; overflow: visible !important; }
    }
  `}</style>
);

const Sheet: React.FC<{ id: string; kicker: string; title: string; subtitle: string; children: React.ReactNode }> = ({ id, kicker, title, subtitle, children }) => (
  <div id={id} className="bg-white rounded-xl border border-slate-200 p-5 sm:p-8 space-y-6 print:space-y-3 tabular-nums print:p-0 print:border-none">
    <header className="border-b border-slate-200 pb-5 print:pb-3">
      <p className="text-xs font-medium text-slate-500">{kicker}</p>
      <h2 className="text-base font-semibold text-navy">{title}</h2>
      <p className="text-xs text-slate-500">{subtitle}</p>
    </header>
    {children}
  </div>
);

const Section: React.FC<{ title: string; action?: React.ReactNode; children: React.ReactNode }> = ({ title, action, children }) => (
  <section className="border border-slate-200 rounded-lg overflow-hidden text-xs">
    <header className="flex items-center justify-between gap-3 bg-slate-50 px-4 py-3 print:py-1.5 border-b border-slate-200">
      <h3 className="font-semibold text-navy">{title}</h3>
      {action}
    </header>
    {children}
  </section>
);

const Facts: React.FC<{ rows: Fact[] }> = ({ rows }) => (
  <dl className="divide-y divide-slate-100">
    {rows.map(([label, value]) => (
      <div key={label} className="flex justify-between gap-6 px-4 py-2.5 print:py-1">
        <dt className="text-slate-600">{label}</dt>
        <dd className="font-medium text-slate-900 text-right">{value}</dd>
      </div>
    ))}
  </dl>
);

/** Columns from `numFrom` on are right-aligned amounts. */
const Grid: React.FC<{ head: string[]; numFrom: number; rows: React.ReactNode[][]; foot?: React.ReactNode[] }> = ({ head, numFrom, rows, foot }) => {
  const cls = (i: number) => `py-2.5 px-4 print:py-1 print:px-2 ${i >= numFrom ? 'text-right whitespace-nowrap' : ''}`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] print:min-w-0 text-left">
        <thead className="text-slate-500 border-b border-slate-200">
          <tr>{head.map((h, i) => <th key={i} scope="col" className={`${cls(i)} font-medium`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-700">
          {rows.map((r, n) => <tr key={n}>{r.map((c, i) => <td key={i} className={cls(i)}>{c}</td>)}</tr>)}
        </tbody>
        {foot && (
          <tfoot className="print:table-row-group border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
            <tr>{foot.map((c, i) => <td key={i} className={cls(i)}>{c}</td>)}</tr>
          </tfoot>
        )}
      </table>
    </div>
  );
};

const companyRows = (c: TaxCompany): Fact[] => [
  ['Name', c.name || MISSING], ['Address', c.address || MISSING], ['TAN', c.tan || MISSING], ['PAN', c.pan || MISSING],
];

const YearSelect: React.FC<{ years: string[]; value: string; onChange: (fy: string) => void }> = ({ years, value, onChange }) => (
  <Field label="Financial year">
    <select className={field} value={value} onChange={(e) => onChange(e.target.value)}>
      {[...new Set([value, currentFy(), ...years])].sort().reverse().map((y) => <option key={y} value={y}>{y}</option>)}
    </select>
  </Field>
);

// ------------------------------------------------------------------ Form 16

export const Form16Tab: React.FC<{ readAll: boolean; hasEmployee: boolean }> = ({ readAll, hasEmployee }) => {
  const [fy, setFy] = useState(currentFy());
  const [years, setYears] = useState<string[]>([]);
  const [empId, setEmpId] = useState('');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [data, setData] = useState<Form16Data | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const chosen = !!empId || hasEmployee;

  useEffect(() => {
    if (readAll) employeeService.getEmployees().then((r) => setEmployees(r.employees || [])).catch((e) => setMsg(errMsg(e)));
  }, [readAll]);
  useEffect(() => {
    let current = true;
    setMsg(null);
    setData(null);
    if (chosen) {
      payrollService.form16(fy, empId || undefined)
        .then((d) => { if (current) { setData(d); setYears(d.years); } })
        .catch((e) => current && setMsg(errMsg(e)));
    }
    return () => { current = false; };
  }, [fy, empId, chosen]);

  const b = data?.partB;
  const old = b?.regime === 'OLD';
  const paid = !!data?.periodFrom;
  const balance = b ? Math.round(b.taxOnIncome) - Math.round(b.tdsDeducted) : 0;
  return (
    <div className="space-y-4">
      <PrintRules />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          {readAll && (
            <div className="w-72">
              <Field label="Employee">
                <EmployeeSelect employees={employees} value={empId} onChange={setEmpId} placeholder={hasEmployee ? 'Myself' : 'Select employee…'} />
              </Field>
            </div>
          )}
          <div className="w-40"><YearSelect years={years} value={fy} onChange={setFy} /></div>
        </div>
        {data && paid && <Btn tone="primary" icon={Printer} onClick={() => printDocument('form16-print', `Form 16 ${data.employee.name} ${fy}`)}>Print Form 16</Btn>}
      </div>
      <Message msg={msg} />
      {!chosen && <Panel><Empty title="Choose an employee to see their Form 16" /></Panel>}
      {chosen && !data && !msg && <Panel><Empty title="Loading…" /></Panel>}
      {data && !paid && (
        <Panel><Empty title={`No approved payroll for ${data.employee.name} in ${fy}`}>Form 16 fills in as each month's payroll is approved.</Empty></Panel>
      )}
      {data && b && paid && (
        <>
          {(!data.company.tan || !fullPan(data.employee.pan)) && (
            <Note tone="warn">
              {[!data.company.tan && 'The company TAN is missing. It is set in Company Setup.', !fullPan(data.employee.pan) && 'The full employee PAN is not recorded. It is set in the employee profile.'].filter(Boolean).join(' ')}
            </Note>
          )}
          <Sheet
            id="form16-print"
            kicker={isNewAct(fy) ? 'Form 130 (earlier Form 16), Part A and Part B' : 'Form 16, Part A and Part B'}
            title="Certificate of tax deducted at source on salary"
            subtitle={`${isNewAct(fy) ? 'Income-tax Act, 2025' : 'Section 203 of the Income-tax Act, 1961'}. Financial year ${fy} (${yearLabel(fy)}).${data.yearComplete ? '' : ' Provisional: the year is not over yet.'}`}
          >
            <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-4 items-start">
              <Section title="Employer (deductor)"><Facts rows={companyRows(data.company)} /></Section>
              <Section title="Employee">
                <Facts rows={[
                  ['Name', data.employee.name], ['Employee code', data.employee.employeeCode || MISSING], ['PAN', data.employee.pan || MISSING],
                  ['Designation', data.employee.designation || MISSING], ['Period', `${formatDate(data.periodFrom)} to ${formatDate(data.periodTo)}`],
                ]} />
              </Section>
            </div>
            <Section title="Part A: tax deducted each quarter">
              <Grid
                head={['Quarter', 'Quarterly statement', 'Acknowledgement no.', 'Salary paid', 'Tax deducted']}
                numFrom={3}
                rows={data.partA.quarters.map((q) => [<span className="whitespace-nowrap">{q.quarter}</span>, q.filingStatus === 'Draft' ? 'Not filed yet' : q.filingStatus, q.acknowledgementNumber || '–', rs(q.gross), rs(q.tds)])}
                foot={['Total', '', '', rs(b.grossSalary), rs(data.partA.totalTds)]}
              />
            </Section>
            <Section title={`Part B: salary and tax, ${old ? 'old' : 'new'} regime`}>
              <Facts rows={[
                [data.includesFnf ? 'Gross salary, including Full and Final settlement' : 'Gross salary', rs(b.grossSalary)],
                ...(b.exemptIncome ? [['Less: exempt gratuity and leave encashment', less(b.exemptIncome)] as Fact] : []),
                ['Less: standard deduction', less(b.standardDeduction)],
                ...(old ? [['Less: professional tax', less(b.professionalTax)] as Fact] : []),
                ['Less: declared deductions and exemptions', less(b.chapterVIA)],
                ['Taxable income', rs(b.taxableIncome)],
                ['Tax on this income, with cess', rs(b.taxOnIncome)],
                ['Tax deducted by employer', rs(b.tdsDeducted)],
                ...(balance ? [[balance > 0 ? 'Balance tax' : 'Extra tax deducted so far', rs(Math.abs(balance))] as Fact] : []),
              ]} />
            </Section>
            <p className="text-[11px] text-slate-500">Prepared from approved payroll. The official Part A is downloaded from TRACES after the quarterly statements are filed.</p>
          </Sheet>
        </>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ Form 27A and quarterly filing

const ChallanDialog: React.FC<{ s: TdsStatement; onClose: () => void; onSaved: (s: TdsStatement) => void }> = ({ s, onClose, onSaved }) => {
  const [f, setF] = useState({ date: '', bsrCode: '', challanNumber: '', tax: '', cess: '', interest: '' });
  const [msg, setMsg] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  const input = (key: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} hint={hint}>
      <input className={field} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} {...props} />
    </Field>
  );
  const amount = { type: 'number', min: 0, step: '0.01' };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved((await payrollService.addChallan({ fy: s.fy, quarter: s.quarter, ...f })).statement);
    } catch (err) {
      setMsg(errMsg(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title="Add challan" subtitle={`${s.quarter} (${s.quarterLabel}), FY ${s.fy}. Copy the details from the bank's challan receipt.`} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <Message msg={msg} />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {input('date', 'Payment date', { type: 'date', required: true })}
          {input('bsrCode', 'BSR code', { inputMode: 'numeric', maxLength: 7, required: true }, '7 digits')}
          {input('challanNumber', 'Challan serial no.', { inputMode: 'numeric', maxLength: 5, required: true }, 'Up to 5 digits')}
          {input('tax', 'Income tax (₹)', { ...amount, required: true })}
          {input('cess', 'Cess (₹)', amount)}
          {input('interest', 'Interest, late fee (₹)', amount)}
        </div>
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn type="submit" tone="primary" disabled={busy}>Add challan</Btn>
        </div>
      </form>
    </Dialog>
  );
};

export const Form27ATab: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const [period, setPeriod] = useState(lastFinishedQuarter());
  const [years, setYears] = useState<string[]>([]);
  const [s, setS] = useState<TdsStatement | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [adding, setAdding] = useState(false);
  const [ask, dialog] = useAsk();

  useEffect(() => {
    let current = true;
    setMsg(null);
    setS(null);
    payrollService.tdsStatement(period.fy, period.quarter)
      .then((r) => { if (current) { setS(r.statement); setYears(r.statement.years); } })
      .catch((e) => current && setMsg(errMsg(e)));
    return () => { current = false; };
  }, [period]);

  const act = async (p: Promise<{ statement: TdsStatement }>, ok: string) => {
    try {
      setS((await p).statement);
      setMsg(okMsg(ok));
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const setStatus = async (status: FilingStatus) => {
    let acknowledgementNumber: string | null = '';
    if (status === 'Acknowledged') {
      acknowledgementNumber = await ask({ title: 'Record the acknowledgement', confirm: 'Save', input: { label: 'Acknowledgement number from the filing receipt' } });
    } else if (status === 'Draft') {
      acknowledgementNumber = await ask({ title: 'Set this quarter back to draft?', body: 'This clears the filing date and acknowledgement number, and lets you change challans again.', confirm: 'Set to draft' });
    }
    if (acknowledgementNumber !== null) act(payrollService.setTdsStatus({ ...period, status, acknowledgementNumber }), `Status set to ${status}.`);
  };
  const remove = async (id: string, number: string) => {
    if (await ask({ title: `Remove challan ${number}?`, confirm: 'Remove', tone: 'dangerSolid' }) !== null) {
      act(payrollService.removeChallan(id, period.fy, period.quarter), 'Challan removed.');
    }
  };

  const draft = s?.filing.status === 'Draft';
  const blocked = !!s?.checks.some((c) => c.level === 'block');
  const canChange = canEdit && draft;
  const form = isNewAct(period.fy) ? 'Form 138 (earlier Form 24Q)' : 'Form 24Q';
  return (
    <div className="space-y-4">
      <PrintRules />
      {dialog}
      {adding && s && <ChallanDialog s={s} onClose={() => setAdding(false)} onSaved={(n) => { setS(n); setAdding(false); setMsg(okMsg('Challan added.')); }} />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          <div className="w-40"><YearSelect years={years} value={period.fy} onChange={(fy) => setPeriod({ ...period, fy })} /></div>
          <div className="w-44">
            <Field label="Quarter">
              <select className={field} value={period.quarter} onChange={(e) => setPeriod({ ...period, quarter: e.target.value })}>
                {[['Q1', 'Apr to Jun'], ['Q2', 'Jul to Sep'], ['Q3', 'Oct to Dec'], ['Q4', 'Jan to Mar']].map(([q, l]) => <option key={q} value={q}>{q} ({l})</option>)}
              </select>
            </Field>
          </div>
          {s && (
            <div className="w-44">
              <Field label="Filing status">
                <select className={field} value={s.filing.status} disabled={!canEdit} onChange={(e) => setStatus(e.target.value as FilingStatus)}>
                  <option value="Draft">Draft</option>
                  <option value="Filed" disabled={draft && blocked}>Filed</option>
                  <option value="Acknowledged" disabled={draft && blocked}>Acknowledged</option>
                </select>
              </Field>
            </div>
          )}
        </div>
        {s && s.employees.length > 0 && (
          <Btn tone="primary" icon={Printer} onClick={() => printDocument('form27a-print', `Form 27A ${period.quarter} ${period.fy}`)}>Print Form 27A</Btn>
        )}
      </div>
      <Message msg={msg} onClose={() => setMsg(null)} />
      {!s && !msg && <Panel><Empty title="Loading…" /></Panel>}
      {s && (['block', 'warn'] as const).map((level) => {
        const items = s.checks.filter((c) => c.level === level);
        return items.length > 0 && (
          <Note key={level} tone={level === 'block' ? 'warn' : 'info'}>
            <p className="font-semibold">{level === 'block' && draft ? 'Before this quarter can be marked as filed' : 'Please check'}</p>
            <ul className="list-disc pl-4 mt-1 space-y-0.5">{items.map((c) => <li key={c.message}>{c.message}</li>)}</ul>
          </Note>
        );
      })}
      {s && !s.checks.length && draft && <Note tone="good">Challans match the TDS deducted, and nothing is missing.</Note>}
      {s && (
        <Sheet
          id="form27a-print"
          kicker="Form 27A"
          title="Control totals for the quarterly salary TDS statement"
          subtitle={`For ${form}. ${s.quarter}, ${formatDate(s.periodFrom)} to ${formatDate(s.periodTo)}. Financial year ${s.fy} (${yearLabel(s.fy)}).`}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-4 items-start">
            <Section title="Employer (deductor)"><Facts rows={companyRows(s.company)} /></Section>
            <Section title="Control totals">
              <Facts rows={[
                ['Employees', s.totals.deductees], ['Amount paid', rs(s.totals.amountPaid)], ['Tax deducted', rs(s.totals.tdsDeducted)],
                ['Tax deposited', rs(s.totals.taxDeposited)], ['Challans', s.challans.length],
                ...(s.filing.filedDate ? [['Filed on', formatDate(s.filing.filedDate)] as Fact] : []),
                ...(s.filing.acknowledgementNumber ? [['Acknowledgement no.', s.filing.acknowledgementNumber] as Fact] : []),
              ]} />
            </Section>
          </div>
          <Section title="Challans" action={canChange && <span className="print:hidden"><Btn small icon={Plus} onClick={() => setAdding(true)}>Add challan</Btn></span>}>
            {s.challans.length ? (
              <Grid
                head={['Paid on', 'BSR code', 'Serial no.', 'Income tax', 'Cess', 'Interest, fee', 'Total', ...(canChange ? [''] : [])]}
                numFrom={3}
                rows={s.challans.map((c) => [
                  formatDate(c.date), c.bsrCode, c.challanNumber, rs(c.tax), rs(c.cess), rs(c.interest), rs(c.total),
                  ...(canChange ? [<span className="print:hidden">{c.monthlyId
                    ? <span className="text-[11px] text-slate-500" title="Change or delete it in Payroll & Finance > Challan Payments">From Payroll challans</span>
                    : <Btn small tone="quiet" aria-label={`Remove challan ${c.challanNumber}`} onClick={() => remove(c.id, c.challanNumber)}>Remove</Btn>}</span>] : []),
                ])}
              />
            ) : <Empty title="No challans recorded for this quarter" />}
          </Section>
          <Section title="Employees">
            {s.employees.length ? (
              <Grid
                head={['Employee', 'PAN', 'Period', 'Salary paid', 'Tax deducted']}
                numFrom={3}
                rows={s.employees.map((e) => [
                  <><span className="font-medium text-slate-900">{e.name}</span> <span className="text-slate-500 whitespace-nowrap">{e.employeeCode}</span></>,
                  e.pan || MISSING, `${formatDate(e.periodFrom)} to ${formatDate(e.periodTo)}`, rs(e.salaryPaid), rs(e.tdsDeducted),
                ])}
                foot={['Total', '', '', rs(s.totals.amountPaid), rs(s.totals.tdsDeducted)]}
              />
            ) : <Empty title="No approved payroll in this quarter" />}
          </Section>
          <div className="p-4 rounded-lg border border-slate-200 text-xs break-inside-avoid">
            <h3 className="font-semibold text-navy">Verification</h3>
            <p className="text-slate-600 mt-2">I certify that the particulars given above are correct and complete.</p>
            <div className="grid grid-cols-2 gap-x-10 gap-y-8 mt-10">
              {['Name and designation', 'Signature', 'Place', 'Date'].map((l) => <p key={l} className="border-t border-slate-400 pt-1 text-slate-500">{l}</p>)}
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
};
