import React, { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import { payrollService, IncomeTaxPreview } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, MsgState } from '../common/ui';
import { Empty, EmployeeSelect, Field, Message, Panel, Pill } from './ui';

/** Whole rupees, Indian grouping (1,01,60,268). */
const inr = (n: number | undefined | null) => Math.round(Number(n) || 0).toLocaleString('en-IN');

const currentFy = () => {
  const d = new Date();
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
};
const previousFy = (fy: string) => {
  const start = Number(fy.slice(0, 4)) - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
};

const SOURCE = {
  PREVIOUS: { dot: 'bg-teal-500', label: 'Income from Previous Employer' },
  CURRENT: { dot: 'bg-stone-400', label: 'Income from Current Employer (processed payroll)' },
  PROJECTED: { dot: 'bg-amber-400', label: 'Projected Salary' },
} as const;

const Dot: React.FC<{ tone: keyof typeof SOURCE }> = ({ tone }) => (
  <span aria-hidden="true" className={`inline-block w-2.5 h-2.5 rounded-sm ${SOURCE[tone].dot}`} />
);

const Tip: React.FC<{ text: string }> = ({ text }) => (
  <span className="inline-flex align-middle ml-1 text-slate-400 cursor-help" title={text} aria-label={text} role="img">
    <Info className="w-3.5 h-3.5" />
  </span>
);

/** Lettered section heading, as on a tax computation sheet. */
const Section: React.FC<{ letter: string; title: string; sub?: React.ReactNode; children: React.ReactNode }> = ({ letter, title, sub, children }) => (
  <section className="space-y-3">
    <div>
      <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-navy">
        <span className="inline-flex items-center justify-center min-w-6 h-6 px-1 rounded bg-primary text-white text-[11px] font-bold">{letter}</span>
        {title}
      </h3>
      {sub && <div className="ml-[34px] mt-1 text-sm text-slate-700">{sub}</div>}
    </div>
    {children}
  </section>
);

/** Label / amount rows in a bordered box. */
const Rows: React.FC<{ rows: { label: React.ReactNode; amount: number | string; strong?: boolean; key?: string }[]; className?: string }> = ({ rows, className = '' }) => (
  <div className={`border border-slate-200 rounded-lg overflow-hidden ${className}`}>
    <table className="w-full text-sm tabular-nums table-fixed">
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.key || i} className="border-t border-slate-200 first:border-t-0">
            <td className={`px-3 sm:px-4 py-3 [overflow-wrap:anywhere] ${r.strong ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>{r.label}</td>
            <td className={`px-3 sm:px-4 py-3 text-right border-l border-slate-200 w-28 sm:w-64 whitespace-nowrap ${r.strong ? 'font-semibold text-slate-900' : 'text-slate-800'}`}>
              {typeof r.amount === 'number' ? inr(r.amount) : r.amount}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const Sub: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="space-y-2">
    <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
    {children}
  </div>
);

type DeductionRow = { section: string; label: string; declared: number; deductible: number; detail?: string };

const DeductionTable: React.FC<{ rows: DeductionRow[]; total: number; empty: string }> = ({ rows, total, empty }) => {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="border border-slate-200 rounded-lg overflow-x-auto">
      <table className="w-full text-sm tabular-nums min-w-[560px]">
        <thead>
          <tr className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <th className="text-left font-medium px-4 py-2.5 w-52">Section</th>
            <th className="text-left font-medium px-4 py-2.5">Allowance</th>
            <th className="text-right font-medium px-4 py-2.5 w-44">Declared amount</th>
            <th className="text-right font-medium px-4 py-2.5 w-44">Deductible amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr className="border-t border-slate-200"><td colSpan={4} className="px-4 py-3 text-slate-500">{empty}</td></tr>}
          {rows.map((r, i) => (
            <React.Fragment key={`${r.section}-${r.label}`}>
              <tr className="border-t border-slate-200">
                <td className="px-4 py-3 text-slate-700 whitespace-nowrap">{r.section}</td>
                <td className="px-4 py-3 text-slate-700">
                  <span className="mr-4">{r.label}</span>
                  {r.detail && (
                    <button type="button" className="text-primary hover:underline text-sm" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                      {open === i ? 'Hide details' : 'View Details'}
                    </button>
                  )}
                </td>
                <td className="px-4 py-3 text-right text-slate-800">{inr(r.declared)}</td>
                <td className="px-4 py-3 text-right text-slate-800 whitespace-nowrap">
                  {inr(r.deductible)}
                  {r.deductible < r.declared && <Tip text={r.detail ? `Limited: ${r.detail}` : 'Limited by the section'} />}
                </td>
              </tr>
              {open === i && r.detail && (
                <tr className="bg-slate-50/70"><td /><td colSpan={3} className="px-4 py-2 text-xs text-slate-600">{r.detail}</td></tr>
              )}
            </React.Fragment>
          ))}
          <tr className="border-t border-slate-200">
            <td colSpan={3} className="px-4 py-3 font-semibold text-slate-900">Total</td>
            <td className="px-4 py-3 text-right font-semibold text-slate-900">{inr(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};

/** Month-wise list behind a "View Details" link (e.g. professional tax by month). */
const Details: React.FC<{ items: { label: string; amount: number }[] }> = ({ items }) => {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <>
      <button type="button" className="ml-6 text-primary hover:underline text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'View Details'}</button>
      {open && (
        <span className="block mt-2 text-xs text-slate-600">
          {items.map((d) => <span key={d.label} className="inline-block mr-3 whitespace-nowrap">{d.label}: {inr(d.amount)}</span>)}
        </span>
      )}
    </>
  );
};

const SalaryBreakup: React.FC<{ d: IncomeTaxPreview }> = ({ d }) => {
  const prev = d.previousEmployerGross > 0;
  const th = 'bg-slate-50 text-[11px] uppercase tracking-wide font-medium text-slate-500 py-3 px-4 whitespace-nowrap';
  const td = 'px-4 py-3.5 text-slate-800 whitespace-nowrap';
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-700">
        {(prev ? (['PREVIOUS', 'CURRENT', 'PROJECTED'] as const) : (['CURRENT', 'PROJECTED'] as const)).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5"><Dot tone={k} />{SOURCE[k].label}</span>
        ))}
      </div>
      <div className="border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-left">
              <th className={`${th} sticky left-0 z-[1] min-w-44`}>Salary breakup</th>
              <th className={`${th} border-l border-slate-200`}>Total</th>
              {prev && <th className={`${th} border-l border-slate-200`}><span className="inline-flex items-center gap-1.5">Prev. employer <Dot tone="PREVIOUS" /></span></th>}
              {d.months.map((m) => (
                <th key={m.month} className={`${th} border-l border-slate-200`}>
                  <span className="inline-flex items-center gap-1.5">{m.label}{m.source === 'PROJECTED' && <Dot tone="PROJECTED" />}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.components.map((c) => (
              <tr key={c.code} className="border-t border-slate-200">
                <th scope="row" className={`${td} text-left font-normal sticky left-0 bg-white`}>{c.name}</th>
                <td className={`${td} border-l border-slate-200`}>{inr(c.total)}</td>
                {prev && <td className={`${td} border-l border-slate-200`} />}
                {d.months.map((m) => {
                  const v = c.values[m.month];
                  const note = c.notes?.[m.month];
                  return (
                    <td key={m.month} className={`${td} border-l border-slate-200 ${note ? 'text-primary' : ''}`}>
                      {v ? inr(v) : ''}{v && note ? <Tip text={note} /> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
            {prev && (
              <tr className="border-t border-slate-200">
                <th scope="row" className={`${td} text-left font-normal sticky left-0 bg-white`}>Gross salary (previous employer)</th>
                <td className={`${td} border-l border-slate-200`}>{inr(d.previousEmployerGross)}</td>
                <td className={`${td} border-l border-slate-200`}>{inr(d.previousEmployerGross)}</td>
                {d.months.map((m) => <td key={m.month} className={`${td} border-l border-slate-200`} />)}
              </tr>
            )}
            <tr className="border-t border-slate-200 font-semibold">
              <th scope="row" className={`${td} text-left sticky left-0 bg-white font-semibold`}>Total Earnings</th>
              <td className={`${td} border-l border-slate-200`}>{inr(d.totalEarnings.total)}</td>
              {prev && <td className={`${td} border-l border-slate-200`}>{inr(d.previousEmployerGross)}</td>}
              {d.months.map((m) => <td key={m.month} className={`${td} border-l border-slate-200`}>{d.totalEarnings.values[m.month] ? inr(d.totalEarnings.values[m.month]) : ''}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      {d.components.length === 0 && <p className="text-xs text-slate-500">No salary on record for this year.</p>}
    </div>
  );
};

/** One employee's income tax for the year, from salary to the tax still to be deducted. */
export const ItPreviewPanel: React.FC<{ employees: Employee[] }> = ({ employees }) => {
  const [empId, setEmpId] = useState('');
  const [fy, setFy] = useState(currentFy());
  const [d, setData] = useState<IncomeTaxPreview | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  useEffect(() => {
    let current = true;
    setData(null);
    setMsg(null);
    if (empId) payrollService.incomeTaxPreview(empId, fy).then((r) => current && setData(r)).catch((e) => current && setMsg(errMsg(e)));
    return () => { current = false; };
  }, [empId, fy]);
  const fys = [currentFy(), previousFy(currentFy())];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,24rem)_10rem] gap-3">
        <Field label="Employee"><EmployeeSelect employees={employees} value={empId} onChange={setEmpId} /></Field>
        <Field label="Financial year">
          <select className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white" value={fy} onChange={(e) => setFy(e.target.value)}>
            {fys.map((f) => <option key={f} value={f}>FY {f}</option>)}
          </select>
        </Field>
      </div>
      <Message msg={msg} />
      {!d && !msg && <Panel><Empty title={empId ? 'Loading…' : 'Choose an employee to see their income tax for the year'} /></Panel>}
      {d && <Preview d={d} />}
    </div>
  );
};

const Preview: React.FC<{ d: IncomeTaxPreview }> = ({ d }) => {
  const old = d.regime === 'OLD';
  const t = d.tax;
  const c = d.cumulative;
  return (
    <Panel>
      <div className="px-5 pb-6 pt-5 space-y-8">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-600">
          <span className="text-base font-semibold text-navy">{d.employee.name}</span>
          {d.employee.employeeCode && <span>{d.employee.employeeCode}</span>}
          {d.employee.pan && <span>PAN {d.employee.pan}</span>}
          <span>FY {d.fy}</span>
          <Pill tone={old ? 'amber' : 'blue'} label={old ? 'Old regime' : 'New regime'} />
        </div>

        <Section letter="A" title="Salary Breakup">
          <SalaryBreakup d={d} />
        </Section>

        <Section letter="B" title="Taxable Income from All Heads">
          <div className="space-y-5 sm:pl-2">
            <h4 className="flex items-center gap-2.5 text-[15px] font-medium text-navy">
              <span className="inline-flex items-center justify-center min-w-6 h-6 px-1 rounded bg-primary text-white text-[10px] font-bold">IS</span>
              Income from Salaries
            </h4>
            <Rows rows={[
              { label: 'Total Salary Received', amount: d.salaries.received },
              { label: <>Employer's Contribution above {inr(d.salaries.cap)}<Tip text={`Employer PF and NPS for the year: ${inr(d.salaries.retirementContributions)}. Only the part above ${inr(d.salaries.cap)} is taxable.`} /></>, amount: d.salaries.employerContributionAboveCap },
              { label: 'Total', amount: d.salaries.total, strong: true },
            ]} />

            {d.exemptions.length > 0 && (
              <Sub title="Less: Exempt Allowances (Schedule III, Formerly Section 10)">
                <Rows rows={[
                  ...d.exemptions.map((e) => ({ key: e.label, label: <span className="flex flex-wrap gap-x-10 gap-y-0.5"><span className="sm:w-56">{e.section}</span><span>{e.label}{e.detail && <Tip text={e.detail} />}</span></span>, amount: e.amount })),
                  { label: 'Total', amount: d.exemptionsTotal, strong: true },
                ]} />
              </Sub>
            )}

            <Sub title="Less: Section 19 (Formerly 16) Tax Exemptions">
              <Rows rows={[
                ...d.section19.map((s) => ({
                  key: s.label,
                  label: <span className="flex flex-wrap gap-x-10 gap-y-0.5"><span className="sm:w-56">{s.section}</span><span>{s.label}{s.details && <Details items={s.details} />}</span></span>,
                  amount: s.amount,
                })),
                { label: 'Total', amount: d.section19Total, strong: true },
              ]} />
              {!old && <p className="text-xs text-slate-500">Professional tax is not deductible in the new regime.</p>}
            </Sub>

            <Rows rows={[{ label: 'Taxable Amount under Head "Salaries"', amount: d.taxableSalaries, strong: true }]} />
            {d.otherHeads.length > 0 && <Rows rows={d.otherHeads.map((h) => ({ key: h.label, label: h.label, amount: h.amount < 0 ? `(${inr(-h.amount)})` : h.amount }))} />}
            <Rows rows={[{ label: 'Total Gross From all Heads', amount: d.grossAllHeads, strong: true }]} />

            <Sub title="Less: 1.5 Lac Tax Deductions (Section 123 (Formerly 80C) + Others)">
              <DeductionTable rows={d.deductions80C.rows} total={d.deductions80C.total}
                empty={d.deductions80C.allowed ? 'Nothing declared.' : 'Not available in the new regime.'} />
            </Sub>

            <Sub title="Less: Other Tax Deductions">
              <DeductionTable rows={d.otherDeductions.rows} total={d.otherDeductions.total}
                empty={old ? 'Nothing declared.' : 'Only the employer NPS contribution (124, formerly 80CCD(2)) counts in the new regime; none declared.'} />
            </Sub>

            <Rows rows={[
              { label: 'Total Taxable Amount', amount: d.totalTaxable },
              { label: <>Net taxable income is<Tip text="Rounded to the nearest ten rupees (section 288A)" /></>, amount: d.netTaxable, strong: true },
            ]} />
          </div>
        </Section>

        <Section letter="C" title="Tax Calculation"
          sub={d.employee.age != null ? <>Employee Age: {d.employee.age}<Tip text={`Age on 31 March ${Number(d.fy.slice(0, 4)) + 1}.${old ? ' It decides the basic exemption in the old regime.' : ' The new regime has the same slabs at every age.'}`} /></> : <>Employee Age: not recorded<Tip text="Add the date of birth to the employee's profile; slabs for under 60 are used." /></>}>
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-sm tabular-nums table-fixed">
              <thead>
                <tr className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="text-left font-medium px-4 py-2.5">{d.slabHeading}</th>
                  <th className="text-right font-medium px-3 sm:px-4 py-2.5 w-28 sm:w-64 border-l border-slate-200">Tax amount</th>
                </tr>
              </thead>
              <tbody>
                {t.slabs.map((s) => (
                  <tr key={s.label} className="border-t border-slate-200">
                    <td className="px-4 py-3 text-slate-700">{s.label}</td>
                    <td className="px-4 py-3 text-right text-slate-800 border-l border-slate-200">{inr(s.amount)}</td>
                  </tr>
                ))}
                <tr className="border-t border-slate-200 font-semibold">
                  <td className="px-4 py-3 text-slate-900">Gross Income Tax</td>
                  <td className="px-4 py-3 text-right text-slate-900 border-l border-slate-200">{inr(t.grossTax)}</td>
                </tr>
                {t.rebate > 0 && (
                  <>
                    <tr className="border-t border-slate-200">
                      <td className="px-4 py-3 text-slate-700">Less: Rebate under Section 156 (Formerly 87A){!old && <Tip text="Full rebate up to 12,00,000; just above it, tax is limited to the income above 12,00,000" />}</td>
                      <td className="px-4 py-3 text-right text-slate-800 border-l border-slate-200">{inr(t.rebate)}</td>
                    </tr>
                    <tr className="border-t border-slate-200 font-semibold">
                      <td className="px-4 py-3 text-slate-900">Income Tax after Rebate</td>
                      <td className="px-4 py-3 text-right text-slate-900 border-l border-slate-200">{inr(t.taxAfterRebate)}</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </Section>

        <Section letter="D" title="Surcharge & Cess">
          <Rows rows={[
            { label: t.surchargeLabel, amount: t.surcharge },
            { label: <>Marginal Relief on Surcharge<Tip text="Tax and surcharge together cannot rise by more than the income above the surcharge threshold" /></>, amount: t.marginalRelief },
            { label: t.cessLabel, amount: t.cess },
            { label: 'Total Surcharge & Cess', amount: t.surchargeAndCess, strong: true },
          ]} />
        </Section>

        <Section letter="E" title="Net Income Tax Payable">
          <Rows rows={[
            {
              label: (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center justify-center w-6 h-6 rounded bg-primary text-white text-[11px] font-bold">C</span>Tax Calculation
                  <span className="text-slate-500">+</span>
                  <span className="inline-flex items-center justify-center w-6 h-6 rounded bg-primary text-white text-[11px] font-bold">D</span>Surcharge &amp; Cess
                </span>
              ),
              amount: t.total,
            },
            { label: <>Net tax amount of {Math.round(t.total)} after round off is<Tip text="Rounded to the nearest ten rupees (section 288B)" /></>, amount: t.rounded, strong: true },
          ]} />
        </Section>

        <Section letter="F" title="Cumulative Tax Deductions Details">
          <div className="space-y-3">
            <Rows rows={[
              {
                label: (
                  <>
                    Tax Paid Till Now
                    {c.previousEmployerTds > 0 && <Tip text={`This employer ${inr(c.paidThisEmployer)}, previous employer ${inr(c.previousEmployerTds)}`} />}
                    <Details items={c.byMonth} />
                  </>
                ),
                amount: c.paid,
              },
            ]} />
            <Rows rows={[
              c.excess > 0
                ? { label: 'Tax Paid in Excess', amount: c.excess, strong: true }
                : { label: <>Remaining Tax To Be Paid{c.monthsLeft > 0 && c.remaining > 0 && <span className="ml-2 text-xs text-slate-500">about {inr(c.remaining / c.monthsLeft)} a month over the {c.monthsLeft} month{c.monthsLeft === 1 ? '' : 's'} left</span>}</>, amount: c.remaining, strong: true },
            ]} />
          </div>
        </Section>
      </div>
    </Panel>
  );
};
