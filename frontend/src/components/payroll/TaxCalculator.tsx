import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, UserCheck, CheckCircle2, AlertTriangle } from 'lucide-react';
import { payrollCalculatorsService } from '../../services/payrollCalculatorsService';
import {
  IncomeTaxInputs,
  IncomeTaxOptions,
  IncomeTaxResult,
  TaxLine,
  TaxRow,
} from '../../types/payrollCalculators';
import { Btn, DataTable, Empty, Field, field, fieldGrid, Note, Panel, Segmented, StatRow, TabBar } from './ui';
import { useStickyState } from '../../utils/useStickyState';

const inr = (n: number | undefined) =>
  `${Math.round(n || 0) < 0 ? '−' : ''}₹${Math.abs(Math.round(n || 0)).toLocaleString('en-IN')}`;

type Section = 'employee' | 'ctc' | 'exemptions' | 'perquisites' | 'deductions' | 'computation';

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'employee', label: 'Employee' },
  { id: 'ctc', label: 'CTC' },
  { id: 'exemptions', label: 'Exemptions' },
  { id: 'perquisites', label: 'Perquisites' },
  { id: 'deductions', label: 'Deductions' },
  { id: 'computation', label: 'Tax computation' },
];

type Group = 'root' | 'otherIncome' | 'retirement' | 'exemptions' | 'perquisites' | 'deductions';
type FieldDef =
  | { kind: 'number'; group: Group; key: string; label: string; step?: number; hint?: string }
  | { kind: 'bool'; group: Group; key: string; label: string }
  | { kind: 'select'; group: Group; key: string; label: string; options: { value: string; label: string }[] };

const num = (group: Group, key: string, label: string, hint?: string, step?: number): FieldDef => ({ kind: 'number', group, key, label, hint, step });
const bool = (group: Group, key: string, label: string): FieldDef => ({ kind: 'bool', group, key, label });
const sel = (group: Group, key: string, label: string, options: [string, string][]): FieldDef => ({
  kind: 'select', group, key, label, options: options.map(([value, l]) => ({ value, label: l })),
});

const EMPLOYEE_FIELDS: FieldDef[] = [
  sel('root', 'ageCategory', 'Age category', [['BELOW_60', 'Below 60'], ['SENIOR', '60 to 79 (Senior)'], ['SUPER_SENIOR', '80 & above (Super Senior)']]),
  sel('root', 'employerType', 'Employer type', [['NON_GOVT', 'Non-Government'], ['GOVT', 'Government']]),
  num('root', 'monthsEmployed', 'Months of employment in tax year', 'Caps monthly exemption limits'),
  num('root', 'monthsRemaining', 'Months remaining for TDS (incl. current)'),
  num('root', 'tdsDeducted', 'TDS already deducted this year', 'Incl. previous employer (Form 130)'),
  num('root', 'professionalTax', 'Professional tax paid (annual)', 'Old regime only'),
];
const OTHER_INCOME_FIELDS: FieldDef[] = [
  num('otherIncome', 'savingsInterest', 'Interest on savings bank account'),
  num('otherIncome', 'depositInterest', 'Interest on fixed / recurring deposits'),
  num('otherIncome', 'otherSources', 'Any other income (other sources)'),
  num('otherIncome', 'houseProperty', 'Net income / (loss) from let-out house property', 'Negative = loss'),
  num('otherIncome', 'previousEmployerSalary', 'Taxable salary from previous employer'),
];
const RETIREMENT_FIELDS: FieldDef[] = [
  num('retirement', 'gratuityReceived', 'Gratuity received'),
  num('retirement', 'gratuityExemptFormula', 'Gratuity exempt as per statutory formula'),
  num('retirement', 'leaveEncashment', 'Leave encashment received'),
  num('retirement', 'leaveEncashmentExemptFormula', 'Leave encashment exempt as per formula'),
  num('retirement', 'profitsInLieu', 'Profits in lieu of salary'),
];
const EXEMPTION_FIELDS: FieldDef[] = [
  num('exemptions', 'rentPaid', 'Rent paid by employee (annual)'),
  num('exemptions', 'rentMonths', 'Months for which rent paid / HRA received'),
  num('exemptions', 'ltaFare', 'LTA – eligible travel fare actually incurred'),
  num('exemptions', 'ceaChildren', 'No. of children for Children Education Allowance'),
  num('exemptions', 'hostelChildren', 'No. of children in hostel'),
  bool('exemptions', 'isDivyang', 'Employee is blind / deaf & dumb / orthopaedically handicapped'),
  bool('exemptions', 'transportDailyAllowance', 'Transport-system employee receiving daily allowance'),
  num('exemptions', 'otherPrescribedMonthlyLimit', 'Other 10(14)(ii) allowance – exempt limit per month'),
  num('exemptions', 'spendConveyance', 'Actual spend – conveyance for official duties'),
  num('exemptions', 'spendTravel', 'Actual spend – travel / tour / transfer'),
  num('exemptions', 'spendDailyAllowance', 'Actual spend – daily allowance on tour'),
  num('exemptions', 'spendBooks', 'Actual spend – books & periodicals'),
  num('exemptions', 'spendUniform', 'Actual spend – uniform'),
  num('exemptions', 'spendHelper', 'Actual spend – helper'),
  num('exemptions', 'spendAcademic', 'Actual spend – academic research / training'),
];
const PERQUISITE_FIELDS: { title: string; fields: FieldDef[] }[] = [
  {
    title: 'Rent-free or concessional accommodation',
    fields: [
      sel('perquisites', 'accommodation', 'Accommodation provided', [['NONE', 'None'], ['OWNED', 'Employer-owned'], ['LEASED', 'Employer-leased']]),
      sel('perquisites', 'cityPopulation', 'City population (2011 census)', [['ABOVE_40L', 'Above 40 lakh'], ['15_TO_40L', '15 to 40 lakh'], ['BELOW_15L', 'Below 15 lakh']]),
      num('perquisites', 'leaseRent', 'Lease rent paid by employer (annual)'),
      num('perquisites', 'accommodationMonths', 'Months occupied'),
      num('perquisites', 'furnitureCost', 'Cost of furniture provided'),
      num('perquisites', 'furnitureHire', 'Hire charges of furniture'),
      num('perquisites', 'rentRecovered', 'Rent recovered from employee (annual)'),
    ],
  },
  {
    title: 'Motor car',
    fields: [
      sel('perquisites', 'carProvidedBy', 'Car owned / hired by', [['NONE', 'None'], ['EMPLOYER', 'Employer'], ['EMPLOYEE', 'Employee']]),
      sel('perquisites', 'carEngine', 'Engine capacity', [['SMALL', 'Up to 1.6L / EV'], ['LARGE', 'Above 1.6L']]),
      sel('perquisites', 'carUsage', 'Usage', [['OFFICIAL', 'Official only (logbook)'], ['MIXED', 'Mixed (official + personal)'], ['PERSONAL', 'Personal only']]),
      sel('perquisites', 'carRunningBorneBy', 'Running & maintenance borne by', [['EMPLOYER', 'Employer'], ['EMPLOYEE', 'Employee']]),
      bool('perquisites', 'chauffeur', 'Chauffeur provided / reimbursed'),
      num('perquisites', 'carMonths', 'Months car provided'),
      num('perquisites', 'carCost', 'Actual cost of car / annual hire charges'),
      num('perquisites', 'carRunningExpense', 'Running, maintenance & driver expense by employer'),
      num('perquisites', 'carRecovered', 'Amount recovered from employee'),
    ],
  },
  {
    title: 'Telephone, meals, loans, education and ESOP',
    fields: [
      num('perquisites', 'telephoneBills', 'Telephone bills submitted (annual)'),
      num('perquisites', 'meals', 'Number of meals provided in the year'),
      num('perquisites', 'loanAmount', 'Interest-free loan – aggregate amount'),
      num('perquisites', 'loanAvgOutstanding', 'Loan – average monthly outstanding'),
      num('perquisites', 'loanSbiRate', 'SBI benchmark rate (e.g. 0.09)', undefined, 0.0025),
      num('perquisites', 'loanChargedRate', 'Interest rate charged (e.g. 0.04)', undefined, 0.0025),
      bool('perquisites', 'loanMedical', 'Loan for specified medical treatment'),
      num('perquisites', 'loanMonths', 'Months loan outstanding'),
      num('perquisites', 'educationCostPerChild', 'Free education – cost per child per month'),
      num('perquisites', 'educationChildren', 'Free education – no. of children'),
      num('perquisites', 'educationMonths', 'Free education – months'),
      num('perquisites', 'esopShares', 'ESOP – shares allotted'),
      num('perquisites', 'esopFmv', 'ESOP – FMV per share on exercise'),
      num('perquisites', 'esopExercisePrice', 'ESOP – exercise price per share'),
    ],
  },
  {
    title: 'Other perquisites (taxable value under Rule 15)',
    fields: [
      num('perquisites', 'club', 'Club membership / expenses'),
      num('perquisites', 'creditCard', 'Credit card expenses (personal)'),
      num('perquisites', 'servants', 'Domestic servants, gas, electricity, water'),
      num('perquisites', 'assets', 'Use / transfer of movable assets'),
      num('perquisites', 'medicalAbroad', 'Medical treatment abroad (taxable portion)'),
      num('perquisites', 'otherPerquisite', 'Any other perquisite'),
    ],
  },
];
const DISABILITY: [string, string][] = [['NONE', 'None'], ['DISABILITY', 'Disability (40%+)'], ['SEVERE', 'Severe (80%+)']];
const DEDUCTION_FIELDS = (sec80c: { key: string; label: string }[]): { title: string; fields: FieldDef[] }[] => [
  {
    title: '80C, 80CCC and 80CCD(1), combined limit ₹1.5 lakh',
    fields: [
      ...sec80c.map((i) => num('deductions', i.key, i.label)),
      num('deductions', 'pension80CCC', 'Pension fund contribution (80CCC)'),
      num('deductions', 'nps80CCD1', 'Employee NPS Tier I (80CCD(1))'),
    ],
  },
  {
    title: 'NPS & Agniveer',
    fields: [
      num('deductions', 'nps80CCD1B', 'Additional own NPS (80CCD(1B))'),
      num('deductions', 'agniveerOwn', 'Agniveer – own contribution (80CCH(1))'),
    ],
  },
  {
    title: 'Health (80D / 80DD / 80DDB / 80U)',
    fields: [
      bool('deductions', 'selfSenior', 'Self / spouse / children – any senior citizen'),
      num('deductions', 'healthSelf', 'Health insurance – self / family'),
      num('deductions', 'checkupSelf', 'Preventive check-up – self / family'),
      bool('deductions', 'parentsSenior', 'Parents – senior citizen'),
      num('deductions', 'healthParents', 'Health insurance / medical exp. – parents'),
      num('deductions', 'checkupParents', 'Preventive check-up – parents'),
      sel('deductions', 'disabledDependant', 'Disabled dependant (80DD)', DISABILITY),
      num('deductions', 'ddbAmount', 'Specified disease treatment – amount spent'),
      num('deductions', 'ddbReimbursed', 'Less: insurance / employer reimbursement'),
      bool('deductions', 'ddbSenior', 'Patient is senior citizen'),
      sel('deductions', 'selfDisability', 'Self disability (80U)', DISABILITY),
    ],
  },
  {
    title: 'Loans, interest, rent & donations',
    fields: [
      num('deductions', 'educationLoanInterest', 'Interest on education loan (80E)'),
      num('deductions', 'homeLoan80EE', 'Home loan interest – first-time buyer (80EE)'),
      num('deductions', 'homeLoan80EEA', 'Home loan interest – affordable housing (80EEA)'),
      num('deductions', 'evLoan', 'Electric vehicle loan interest (80EEB)'),
      num('deductions', 'politicalDonation', 'Political party contribution (80GGC)'),
      num('deductions', 'rentNoHra', 'Rent paid – no HRA received (80GG)'),
      num('deductions', 'donation100', 'Donations – 100% without limit'),
      num('deductions', 'donation50', 'Donations – 50% without limit'),
      num('deductions', 'donation100Limited', 'Donations – 100% subject to limit'),
      num('deductions', 'donation50Limited', 'Donations – 50% subject to limit'),
      num('deductions', 'homeLoanInterest24b', 'Home loan interest – self-occupied (Sec 24(b))'),
    ],
  },
];

/** What-if calculator with every exemption and perquisite. Nothing here is saved or used by payroll. */
export const TaxCalculator: React.FC = () => {
  const [options, setOptions] = useState<IncomeTaxOptions | null>(null);
  const [inputs, setInputs] = useState<IncomeTaxInputs | null>(null);
  const [result, setResult] = useState<IncomeTaxResult | null>(null);
  const [section, setSection] = useStickyState<Section>('tax.calculator.section', 'employee');
  const [employeeId, setEmployeeId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requestSeq = useRef(0);

  useEffect(() => {
    (async () => {
      try {
        const opts = await payrollCalculatorsService.getIncomeTaxOptions();
        setOptions(opts);
        // Start from the logged-in employee's own CTC; fall back to the workbook example.
        try {
          const pre = await payrollCalculatorsService.prefillIncomeTax();
          setInputs(pre.inputs);
          setResult(pre.result);
        } catch {
          setInputs(opts.defaults);
        }
      } catch (err: any) {
        setError(err?.message || 'Could not load the income tax calculator.');
      }
    })();
  }, []);

  // Recalculate (debounced) whenever an input changes.
  useEffect(() => {
    if (!inputs) return;
    const seq = ++requestSeq.current;
    const timer = setTimeout(async () => {
      try {
        const res = await payrollCalculatorsService.calculateIncomeTax(inputs);
        if (seq === requestSeq.current) {
          setResult(res);
          setError(null);
        }
      } catch (err: any) {
        if (seq === requestSeq.current) setError(err?.message || 'Calculation failed.');
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [inputs]);

  const setValue = useCallback((group: Group, key: string, value: any) => {
    setInputs((prev) => {
      if (!prev) return prev;
      if (group === 'root') return { ...prev, [key]: value };
      return { ...prev, [group]: { ...(prev as any)[group], [key]: value } };
    });
  }, []);

  const getValue = (group: Group, key: string): any =>
    inputs ? (group === 'root' ? (inputs as any)[key] : (inputs as any)[group][key]) : undefined;

  const loadEmployee = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const pre = await payrollCalculatorsService.prefillIncomeTax(employeeId || undefined);
      setInputs(pre.inputs);
      setResult(pre.result);
      setNotice(
        pre.annualCtc > 0
          ? `Loaded ${pre.inputs.employee.name}'s CTC of ${inr(pre.annualCtc)}${pre.hasDeclaration ? ' and saved tax declaration' : ''}.`
          : `${pre.inputs.employee.name} has no annual CTC on file; enter the CTC components manually.`
      );
    } catch (err: any) {
      setError(err?.message || 'Could not load employee data.');
    } finally {
      setBusy(false);
    }
  };

  const renderField = (f: FieldDef) => {
    const value = getValue(f.group, f.key);
    return (
      <Field key={`${f.group}.${f.key}`} label={f.label} hint={f.kind === 'number' ? f.hint : undefined}>
        {f.kind === 'number' && (
          <input
            type="number"
            step={f.step ?? 1}
            className={field}
            value={value ?? 0}
            onChange={(e) => setValue(f.group, f.key, e.target.value === '' ? 0 : Number(e.target.value))}
          />
        )}
        {f.kind === 'bool' && (
          <select className={field} value={value ? 'Yes' : 'No'} onChange={(e) => setValue(f.group, f.key, e.target.value === 'Yes')}>
            <option>No</option>
            <option>Yes</option>
          </select>
        )}
        {f.kind === 'select' && (
          <select className={field} value={value} onChange={(e) => setValue(f.group, f.key, e.target.value)}>
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        )}
      </Field>
    );
  };

  const gridCls = `${fieldGrid} grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`;
  const fields = (defs: FieldDef[]) => <div className={gridCls}>{defs.map(renderField)}</div>;

  const regime = inputs?.regime ?? 'NEW';
  const regimeLabel = regime === 'NEW' ? 'new' : 'old';

  const rowsTable = (rows: TaxRow[], totals: { old: number; new: number; amount?: number }, withAmount = true) => {
    const inactive = (r: TaxRow) => r.status === 'Inactive – New regime';
    const dim = (r: TaxRow, v: number | undefined) => <span className={inactive(r) ? 'text-slate-500' : ''}>{inr(v)}</span>;
    return (
      <DataTable<TaxRow>
        rows={rows}
        rowKey={(r) => r.key}
        cols={[
          {
            key: 'label', label: 'Item', className: 'min-w-56', render: (r) => (
              <>
                <span className={`block font-medium ${inactive(r) ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{r.label}</span>
                <span className="block text-[11px] text-slate-500">{r.act1961} → {r.act2025}{r.allowedInNew === false && ', old regime only'}</span>
              </>
            ),
          },
          ...(withAmount ? [{ key: 'amount', label: 'Amount', num: true, render: (r: TaxRow) => dim(r, r.amount) }] : []),
          { key: 'old', label: 'Old regime', num: true, render: (r) => dim(r, r.old) },
          { key: 'new', label: 'New regime', num: true, render: (r) => dim(r, r.new) },
          { key: 'applied', label: `Applied (${regimeLabel})`, num: true, className: 'font-semibold', render: (r) => dim(r, r.applied) },
        ]}
        footer={['Total', ...(withAmount ? [inr(totals.amount)] : []), inr(totals.old), inr(totals.new), inr(regime === 'NEW' ? totals.new : totals.old)]}
      />
    );
  };

  const computationTable = (lines: TaxLine[]) => {
    const strong = new Set(['grossSalary', 'salaryIncome', 'gti', 'totalIncome', 'totalTax', 'monthlyTds']);
    const line = (l: TaxLine, v: number) => (
      <span className={strong.has(l.key) ? 'font-semibold text-slate-900' : ''}>
        {l.key === 'surchargeRate' || l.key === 'effectiveRate' ? `${(v * 100).toFixed(2)}%` : inr(v)}
      </span>
    );
    return (
      <DataTable<TaxLine>
        rows={lines}
        rowKey={(l) => l.key}
        isActive={(l) => strong.has(l.key)}
        cols={[
          {
            key: 'label', label: 'Particulars', className: 'min-w-56', render: (l) => (
              <>
                <span className={`block ${strong.has(l.key) ? 'font-semibold text-slate-900' : ''}`}>{l.label}</span>
                {(l.act1961 || l.act2025) && <span className="block text-[11px] text-slate-500">{l.act1961}{l.act2025 && ` → ${l.act2025}`}</span>}
              </>
            ),
          },
          { key: 'old', label: 'Old regime', num: true, render: (l) => line(l, l.old) },
          { key: 'new', label: 'New regime', num: true, render: (l) => line(l, l.new) },
          { key: 'selected', label: `Selected (${regimeLabel})`, num: true, className: 'font-semibold', render: (l) => line(l, l.selected) },
        ]}
      />
    );
  };

  const deductionGroups = useMemo(() => (options ? DEDUCTION_FIELDS(options.sec80cItems) : []), [options]);

  if (!inputs || !options) {
    return error ? <Note tone="bad">{error}</Note> : <Panel><Empty title="Loading the income tax calculator…" /></Panel>;
  }

  const s = result?.summary;

  return (
    <div className="space-y-4">
      <Panel title="Income tax calculator" subtitle="Tax year 2026-27 (AY 2027-28). Try out figures in both regimes; nothing is saved or used by payroll." action={(<>
        {options.employees && (
          <select aria-label="Employee" className={`${field} w-56!`} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">My own CTC</option>
            {options.employees.map((e) => (
              <option key={e._id} value={e._id}>{e.name} ({e.employeeCode})</option>
            ))}
          </select>
        )}
        <Btn tone="primary" icon={UserCheck} onClick={loadEmployee} disabled={busy}>{busy ? 'Loading…' : 'Load'}</Btn>
        <Btn icon={RotateCcw} onClick={() => { setInputs(options.defaults); setNotice('Loaded the example employee from the workbook.'); }}>Use example</Btn>
      </>)}>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <span className="text-xs font-medium text-slate-700">Tax regime</span>
          <Segmented label="Tax regime" options={[{ id: 'OLD', label: 'Old regime' }, { id: 'NEW', label: 'New regime' }]} value={regime} onChange={(r) => setValue('root', 'regime', r)} />
          {s && (
            <p className={`flex items-center gap-2 text-xs font-medium ${s.selectedIsBeneficial ? 'text-green-800' : 'text-amber-800'}`}>
              {s.selectedIsBeneficial ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
              {s.beneficialRegime === 'EQUAL'
                ? 'Both regimes give the same tax.'
                : `The ${s.beneficialRegime === 'NEW' ? 'new' : 'old'} regime is cheaper by ${inr(Math.abs(s.savingWithNew))}.`}
              {!s.selectedIsBeneficial && ' Consider switching.'}
            </p>
          )}
        </div>
      </Panel>

      {notice && <Note onClose={() => setNotice(null)}>{notice}</Note>}
      {error && <Note tone="bad">{error}</Note>}

      {s && (
        <StatRow items={[
          { label: 'Old regime tax', value: inr(s.oldTax), note: s.beneficialRegime === 'OLD' ? 'Lower' : undefined },
          { label: 'New regime tax', value: inr(s.newTax), note: s.beneficialRegime === 'NEW' ? 'Lower' : undefined },
          { label: `Monthly TDS (${regimeLabel} regime)`, value: inr(s.selectedMonthlyTds), strong: true },
          { label: 'Monthly take-home (approx.)', value: inr(s.monthlyTakeHome) },
        ]} />
      )}

      <TabBar tabs={SECTIONS} value={section} onChange={setSection} />

      {section === 'employee' && (
        <div className="space-y-4">
          <Panel title="Employee details">
            <div className={gridCls}>
              {(['name', 'code', 'pan'] as const).map((k) => (
                <Field key={k} label={{ name: 'Employee name', code: 'Employee code', pan: 'PAN' }[k]}>
                  <input
                    className={field}
                    value={inputs.employee[k]}
                    onChange={(e) => setInputs((p) => (p ? { ...p, employee: { ...p.employee, [k]: e.target.value } } : p))}
                  />
                </Field>
              ))}
              <Field label="City of residence or posting" hint={`Metro for HRA: ${result?.metroCity ? 'yes (50%)' : 'no (40%)'}`}>
                <select className={field} value={inputs.city} onChange={(e) => setValue('root', 'city', e.target.value)}>
                  {options.cities.map((c) => <option key={c}>{c}</option>)}
                </select>
              </Field>
              {EMPLOYEE_FIELDS.map(renderField)}
            </div>
          </Panel>
          <Panel title="Other income declared by the employee" subtitle="Form 124 (old Form 12BB)">{fields(OTHER_INCOME_FIELDS)}</Panel>
          <Panel title="Retirement and full and final receipts" subtitle="Not part of CTC">{fields(RETIREMENT_FIELDS)}</Panel>
        </div>
      )}

      {section === 'ctc' && (
        <Panel title="CTC structure (annual ₹)" subtitle="Exemptions and perquisites come from these components. Chapter VI-A deductions are declarations, not part of CTC." flush>
          <DataTable
            rows={options.ctcComponents}
            rowKey={(c) => c.key}
            cols={[
              { key: 'label', label: 'Component', className: 'font-medium text-slate-900 min-w-48' },
              {
                key: 'amount', label: 'Annual amount', num: true, className: 'w-44', render: (c) => (
                  <input
                    type="number"
                    aria-label={`${c.label}, annual amount`}
                    className={`${field} text-right min-w-32`}
                    value={inputs.ctc[c.key] ?? 0}
                    onChange={(e) => setInputs((p) => (p ? { ...p, ctc: { ...p.ctc, [c.key]: Number(e.target.value) || 0 } } : p))}
                  />
                ),
              },
              { key: 'monthly', label: 'Monthly', num: true, render: (c) => inr((inputs.ctc[c.key] || 0) / 12) },
              { key: 'treatment', label: 'Tax treatment', className: 'min-w-64' },
            ]}
            footer={['Total CTC', inr(result?.totalCtc), inr((result?.totalCtc || 0) / 12), '']}
          />
        </Panel>
      )}

      {section === 'exemptions' && (
        <div className="space-y-4">
          <Panel title="Details used to work out exemptions">{fields(EXEMPTION_FIELDS)}</Panel>
          {result && (
            <Panel title="Exemptions" subtitle="Section 10 (now Schedule II/III and Sec 19). Struck-through rows are not allowed in the new regime." flush>
              {rowsTable(result.exemptions.rows, { old: result.exemptions.totalOld, new: result.exemptions.totalNew, amount: result.exemptions.totalAmount })}
            </Panel>
          )}
        </div>
      )}

      {section === 'perquisites' && (
        <div className="space-y-4">
          {PERQUISITE_FIELDS.map((g) => <Panel key={g.title} title={g.title}>{fields(g.fields)}</Panel>)}
          {result && (
            <Panel title="Perquisites" subtitle="Section 17(2) (now Sec 17 with Rule 15). The value is the same in both regimes, except rent-free accommodation." flush>
              {rowsTable(result.perquisites.rows, { old: result.perquisites.totalOld, new: result.perquisites.totalNew }, false)}
            </Panel>
          )}
        </div>
      )}

      {section === 'deductions' && (
        <div className="space-y-4">
          {deductionGroups.map((g) => <Panel key={g.title} title={g.title}>{fields(g.fields)}</Panel>)}
          {result && (
            <Panel title="Deductions" subtitle="Chapter VI-A (now Sec 122-154). Only employer NPS (80CCD(2)) and Agniveer (80CCH(2)) stay active in the new regime." flush>
              {rowsTable(result.deductions.rows, { old: result.deductions.totalOld, new: result.deductions.totalNew })}
            </Panel>
          )}
        </div>
      )}

      {section === 'computation' && result && (
        <Panel title="Tax computation" subtitle="Income and tax are rounded to the nearest ₹10 (Sec 288A/288B). Surcharge includes marginal relief and is capped at 25% in the new regime." flush>
          {computationTable(result.computation)}
        </Panel>
      )}
    </div>
  );
};
