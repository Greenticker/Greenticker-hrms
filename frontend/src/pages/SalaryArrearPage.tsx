import React, { useEffect, useRef, useState } from 'react';
import { Download, Plus, RotateCcw, Trash2, UserCheck } from 'lucide-react';
import { payrollCalculatorsService } from '../services/payrollCalculatorsService';
import { ArrearInputs, ArrearOptions, ArrearResult, ArrearMonth } from '../types/payrollCalculators';
import { exportToExcel } from '../utils/exportUtils';
import { Btn, Empty, Field, field, fieldGrid, Note, PageHead, Panel, StatRow } from '../components/payroll/ui';

const inr = (n: number | undefined) =>
  `${Math.round(n || 0) < 0 ? '−' : ''}₹${Math.abs(Math.round(n || 0)).toLocaleString('en-IN')}`;
const monthLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });

export const SalaryArrearPage: React.FC = () => {
  const [options, setOptions] = useState<ArrearOptions | null>(null);
  const [inputs, setInputs] = useState<ArrearInputs | null>(null);
  const [result, setResult] = useState<ArrearResult | null>(null);
  const [employeeId, setEmployeeId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    payrollCalculatorsService
      .getArrearOptions()
      .then((opts) => {
        setOptions(opts);
        setInputs(opts.defaults);
      })
      .catch((err) => setError(err?.message || 'Could not load the arrear calculator.'));
  }, []);

  useEffect(() => {
    if (!inputs) return;
    const seq = ++seqRef.current;
    const timer = setTimeout(async () => {
      try {
        const res = await payrollCalculatorsService.calculateArrear(inputs);
        if (seq === seqRef.current) {
          setResult(res);
          setError(null);
        }
      } catch (err: any) {
        if (seq === seqRef.current) setError(err?.message || 'Calculation failed.');
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [inputs]);

  const set = <K extends keyof ArrearInputs>(key: K, value: ArrearInputs[K]) =>
    setInputs((p) => (p ? { ...p, [key]: value } : p));

  const setComponent = (idx: number, patch: Partial<ArrearInputs['components'][number]>) =>
    setInputs((p) =>
      p ? { ...p, components: p.components.map((c, i) => (i === idx ? { ...c, ...patch } : c)) } : p
    );

  const loadEmployee = async () => {
    if (!employeeId) return;
    setBusy(true);
    setNotice(null);
    try {
      const pre = await payrollCalculatorsService.prefillArrear(employeeId);
      setInputs(pre.inputs);
      setResult(pre.result);
      setNotice(
        pre.annualCtc > 0
          ? `Loaded ${pre.inputs.employeeName}'s current monthly components as the old salary. Enter the revised amounts.`
          : `${pre.inputs.employeeName} has no annual CTC on file; enter the components manually.`
      );
    } catch (err: any) {
      setError(err?.message || 'Could not load employee data.');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = () => {
    if (!result) return;
    const rows = result.months.map((m) => {
      const row: Record<string, any> = {
        Month: monthLabel(m.monthStart),
        'Period From': m.periodFrom,
        'Period To': m.periodTo,
        'Paid Days': m.paidDays,
        'Days in Month': m.daysInMonth,
      };
      result.structure.components.forEach((c, i) => (row[c.name] = m.earnings[i]));
      row['Gross Arrear'] = m.grossArrear;
      row['PF Arrear'] = m.pfArrear;
      row['ESIC Arrear'] = m.esicArrear;
      row['Total Arrear'] = m.totalArrear;
      return row;
    });
    const columns = Object.keys(rows[0] || { Month: '' }).map((k) => ({ header: k, key: k }));
    exportToExcel(rows, `Salary_Arrear_${result.inputs.employeeCode || 'employee'}`, 'Arrear', columns as any);
  };

  if (!inputs || !options) {
    return error ? <Note tone="bad">{error}</Note> : <Panel><Empty title="Loading the arrears calculator…" /></Panel>;
  }

  const newJoiner = inputs.arrearType === 'NEW_JOINER';
  const monthRows: { label: string; render: (m: ArrearMonth) => React.ReactNode; total?: number; strong?: boolean }[] = result
    ? [
        { label: 'Period', render: (m) => `${dayLabel(m.periodFrom)} – ${dayLabel(m.periodTo)}` },
        { label: 'Paid days / days in month', render: (m) => `${m.paidDays} / ${m.daysInMonth}`, total: result.totals.paidDays },
        { label: 'ESIC applicable (revised / old)', render: (m) => `${m.esicApplicableRevised ? 'Yes' : 'No'} / ${m.esicApplicableOld ? 'Yes' : 'No'}` },
        ...result.structure.components.map((c, i) => ({
          label: c.name,
          render: (m: ArrearMonth) => inr(m.earnings[i]),
          total: result.componentTotals[i]?.total,
        })),
        { label: 'Gross salary arrear (A)', render: (m) => inr(m.grossArrear), total: result.totals.grossArrear, strong: true },
        { label: 'Employer PF, revised / old', render: (m) => `${inr(m.pfRevised)} / ${inr(m.pfOld)}` },
        { label: 'Employer PF arrear', render: (m) => inr(m.pfArrear), total: result.totals.pfArrear },
        { label: 'Employer ESIC, revised / old', render: (m) => `${inr(m.esicRevised)} / ${inr(m.esicOld)}` },
        { label: 'Employer ESIC arrear', render: (m) => inr(m.esicArrear), total: result.totals.esicArrear },
        { label: 'Total contribution arrear (B)', render: (m) => inr(m.contributionArrear), total: result.totals.contributionArrear, strong: true },
        { label: 'Total arrear (A + B)', render: (m) => inr(m.totalArrear), total: result.totals.totalArrear, strong: true },
      ]
    : [];

  return (
    <div className="space-y-5">
      <PageHead title="Salary arrears" subtitle="Month-wise arrears for backdated revisions and joiners after the payroll cut-off, with employer PF and ESIC.">
        {options.employees && (
          <select aria-label="Employee" className={`${field} w-56!`} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">Select employee…</option>
            {options.employees.map((e) => (
              <option key={e._id} value={e._id}>{e.name} ({e.employeeCode})</option>
            ))}
          </select>
        )}
        <Btn tone="primary" icon={UserCheck} onClick={loadEmployee} disabled={busy || !employeeId}>{busy ? 'Loading…' : 'Load'}</Btn>
        <Btn icon={RotateCcw} onClick={() => { setInputs(options.defaults); setNotice('Loaded the example from the workbook.'); }}>Use example</Btn>
      </PageHead>

      {notice && <Note onClose={() => setNotice(null)}>{notice}</Note>}
      {error && <Note tone="bad">{error}</Note>}

      {result && (
        <StatRow items={[
          { label: 'Gross salary arrear (A)', value: inr(result.totals.grossArrear) },
          { label: 'Employer contribution arrear (B)', value: inr(result.totals.contributionArrear) },
          { label: 'Total arrear (A + B)', value: inr(result.totals.totalArrear), strong: true },
        ]} />
      )}

      <Panel title="1. Employee and payroll">
        <div className="space-y-10">
          <div>
            <div className={`${fieldGrid} grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`}>
              <Field label="Employee code"><input className={field} value={inputs.employeeCode} onChange={(e) => set('employeeCode', e.target.value)} /></Field>
              <Field label="Employee name"><input className={field} value={inputs.employeeName} onChange={(e) => set('employeeName', e.target.value)} /></Field>
              <Field label="Arrear type">
                <select className={field} value={inputs.arrearType} onChange={(e) => set('arrearType', e.target.value as ArrearInputs['arrearType'])}>
                  <option value="REVISION">Salary revision, backdated</option>
                  <option value="NEW_JOINER">New joiner after cut-off</option>
                </select>
              </Field>
              {newJoiner ? (
                <Field label="Date of joining"><input type="date" className={field} value={inputs.dateOfJoining || ''} onChange={(e) => set('dateOfJoining', e.target.value || null)} /></Field>
              ) : (
                <Field label="Revision effective from"><input type="date" className={field} value={inputs.effectiveDate || ''} onChange={(e) => set('effectiveDate', e.target.value || null)} /></Field>
              )}
              <Field label="Payroll month">
                <input type="month" className={field} value={(inputs.payrollMonth || '').slice(0, 7)} onChange={(e) => set('payrollMonth', e.target.value ? `${e.target.value}-01` : null)} />
              </Field>
              <Field label="Payroll cut-off day"><input type="number" min={1} max={31} className={field} value={inputs.cutoffDay} onChange={(e) => set('cutoffDay', Number(e.target.value) || 0)} /></Field>
              <Field label="Pay days basis">
                <select className={field} value={inputs.payDaysBasis} onChange={(e) => set('payDaysBasis', e.target.value as ArrearInputs['payDaysBasis'])}>
                  <option value="CALENDAR">Calendar days</option>
                  <option value="FIXED_30">Fixed 30 days</option>
                </select>
              </Field>
            </div>
          </div>
          {result && (
            <Note tone={result.period.ok ? 'good' : 'warn'}>
              <span className="font-semibold">{result.period.status}</span>
              <span className="block mt-0.5">
                Arrear period: {result.period.label}, {result.period.months} {result.period.months === 1 ? 'month' : 'months'}.
                {result.period.esicPeriodEnd && ` ESIC contribution period ends ${dayLabel(result.period.esicPeriodEnd)} ${result.period.esicPeriodEnd.slice(0, 4)}.`}
              </span>
            </Note>
          )}
        </div>
      </Panel>

      <Panel
        title="2. Monthly salary (₹)"
        subtitle={newJoiner ? 'Enter the monthly salary. The old amounts are ignored for a new joiner.' : 'Enter the old and revised amount of each component.'}
        action={(
          <Btn small icon={Plus} disabled={inputs.components.length >= options.maxComponents}
            onClick={() => set('components', [...inputs.components, { name: '', old: 0, revised: 0, pfWage: false, esicWage: true }])}>
            Add component
          </Btn>
        )}
        flush
      >
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="bg-slate-50 text-slate-500">
                <th className="py-2.5 pl-5 pr-3 text-left font-medium">Component</th>
                <th className="px-3 text-right font-medium w-40">{newJoiner ? 'Old (ignored)' : 'Old'}</th>
                <th className="px-3 text-right font-medium w-40">{newJoiner ? 'Monthly salary' : 'Revised'}</th>
                <th className="px-3 text-right font-medium">Difference</th>
                <th className="px-3 text-center font-medium whitespace-nowrap">Counts for PF</th>
                <th className="px-3 text-center font-medium whitespace-nowrap">Counts for ESIC</th>
                <th className="pr-5"><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {inputs.components.map((c, i) => (
                <tr key={i} className="border-t border-slate-100">
                  <td className="py-2 pl-5 pr-3 min-w-48"><input aria-label="Component name" className={field} value={c.name} placeholder="Component name" onChange={(e) => setComponent(i, { name: e.target.value })} /></td>
                  <td className="px-3 min-w-32"><input type="number" aria-label={`${c.name} old`} className={`${field} text-right`} value={c.old} onChange={(e) => setComponent(i, { old: Number(e.target.value) || 0 })} /></td>
                  <td className="px-3 min-w-32"><input type="number" aria-label={`${c.name} revised`} className={`${field} text-right`} value={c.revised} onChange={(e) => setComponent(i, { revised: Number(e.target.value) || 0 })} /></td>
                  <td className="px-3 text-right text-slate-700 whitespace-nowrap">{inr(c.revised - c.old)}</td>
                  <td className="px-3 text-center"><input type="checkbox" className="w-4 h-4" aria-label={`${c.name} counts for PF`} checked={c.pfWage} onChange={(e) => setComponent(i, { pfWage: e.target.checked })} /></td>
                  <td className="px-3 text-center"><input type="checkbox" className="w-4 h-4" aria-label={`${c.name} counts for ESIC`} checked={c.esicWage} onChange={(e) => setComponent(i, { esicWage: e.target.checked })} /></td>
                  <td className="pr-5 text-right">
                    <button type="button" onClick={() => set('components', inputs.components.filter((_, j) => j !== i))} className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Remove ${c.name || 'component'}`}>
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            {result && (
              <tbody className="border-t-2 border-slate-200">
                {([
                  ['Gross salary (A)', result.structure.gross, true],
                  ['PF wage', result.structure.pfWage, false],
                  ['ESIC wage', result.structure.esicWage, false],
                  ['Employer PF', result.structure.employerPf, false],
                  ['Employer ESIC', result.structure.employerEsic, false],
                  ['Total contribution (B)', result.structure.contributions, true],
                  ['Total fixed CTC (A + B)', result.structure.fixedCtc, true],
                ] as const).map(([label, t, strong]) => (
                  <tr key={label} className={strong ? 'bg-slate-50 font-semibold text-slate-900' : 'text-slate-700'}>
                    <td className="py-2.5 pl-5 pr-3">{label}</td>
                    <td className="px-3 text-right whitespace-nowrap"><span className="pr-3">{inr(t.old)}</span></td>
                    <td className="px-3 text-right whitespace-nowrap"><span className="pr-3">{inr(t.revised)}</span></td>
                    <td className="px-3 text-right whitespace-nowrap">{inr(t.difference)}</td>
                    <td colSpan={3} />
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      </Panel>

      <Panel title="3. PF and ESIC rules">
        <div className="space-y-9">
          <div>
            <div className={`${fieldGrid} grid-cols-1 sm:grid-cols-2 lg:grid-cols-5`}>
              <Field label="Employer PF rate"><input type="number" step={0.0025} className={field} value={inputs.pfRate} onChange={(e) => set('pfRate', Number(e.target.value) || 0)} /></Field>
              <Field label="PF wage ceiling (₹)"><input type="number" className={field} value={inputs.pfWageCeiling} onChange={(e) => set('pfWageCeiling', Number(e.target.value) || 0)} /></Field>
              <Field label="Limit PF to the ceiling">
                <select className={field} value={inputs.restrictPfToCeiling ? 'Yes' : 'No'} onChange={(e) => set('restrictPfToCeiling', e.target.value === 'Yes')}>
                  <option>Yes</option>
                  <option>No</option>
                </select>
              </Field>
              <Field label="Employer ESIC rate"><input type="number" step={0.0025} className={field} value={inputs.esicRate} onChange={(e) => set('esicRate', Number(e.target.value) || 0)} /></Field>
              <Field label="ESIC wage ceiling (₹)"><input type="number" className={field} value={inputs.esicWageCeiling} onChange={(e) => set('esicWageCeiling', Number(e.target.value) || 0)} /></Field>
            </div>
          </div>
          <p className="text-xs text-slate-500 max-w-3xl">
            An employee covered by ESIC on the old salary stays covered until the end of the contribution period (Apr–Sep or Oct–Mar) in which the arrear starts.
            New joiners above the ceiling are not covered.
          </p>
        </div>
      </Panel>

      {result && (
        <Panel
          title="Month-wise arrears"
          subtitle={`(Revised − old × factor) × paid days ÷ days in month, rounded per component. Covers up to ${options.maxMonths} months.`}
          action={<Btn small icon={Download} onClick={handleExport} disabled={result.months.length === 0}>Export to Excel</Btn>}
          flush
        >
          {result.months.length === 0 ? <Empty title="No arrear months for these inputs" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="text-slate-500">
                    <th className="sticky left-0 bg-slate-50 py-2.5 pl-5 pr-3 text-left font-medium">Item</th>
                    {result.months.map((m) => <th key={m.month} className="bg-slate-50 px-3 text-right font-medium">{monthLabel(m.monthStart)}</th>)}
                    <th className="bg-slate-50 pl-3 pr-5 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {monthRows.map((r) => {
                    const bg = r.strong ? 'bg-slate-50' : 'bg-white';
                    return (
                      <tr key={r.label} className={`border-t border-slate-100 ${bg} ${r.strong ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>
                        <td className={`sticky left-0 ${bg} py-2.5 pl-5 pr-3 sm:whitespace-nowrap min-w-36`}>{r.label}</td>
                        {result.months.map((m) => <td key={m.month} className="px-3 text-right whitespace-nowrap">{r.render(m)}</td>)}
                        <td className="pl-3 pr-5 text-right whitespace-nowrap">{r.total === undefined ? '' : r.label.startsWith('Paid days') ? r.total : inr(r.total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
};
