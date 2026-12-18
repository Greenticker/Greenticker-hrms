import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { payrollService, PayslipFull, SalaryStructureDef, StructureComponent } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, MsgState, okMsg } from '../common/ui';
import { PayslipDialog } from './MyPay';
import { Btn, Check, DataTable, Dialog, Empty, Field, field, Message, Panel, Pill, SearchBox } from './ui';

const emptyStructure = (): Partial<SalaryStructureDef> => ({
  name: '',
  grades: [],
  employerPfInCtc: true,
  active: true,
  components: [
    { code: 'BASIC', name: 'Basic', basis: 'PCT_CTC', value: 40 },
    { code: 'HRA', name: 'HRA', basis: 'PCT_BASIC', value: 50 },
    { code: 'SPECIAL', name: 'Special allowance', basis: 'BALANCE', value: 0 },
  ],
});
const describe = (c: StructureComponent) =>
  `${c.name || c.code}: ${c.basis === 'BALANCE' ? 'balance' : c.basis === 'FIXED' ? `₹${c.value}` : `${c.value}% of ${c.basis === 'PCT_CTC' ? 'CTC' : 'Basic'}`}`;

/** Salary structures and statutory settings. */
export const SetupPanel: React.FC<{ isMaker: boolean; employees: Employee[] }> = ({ isMaker, employees }) => {
  const [structures, setStructures] = useState<SalaryStructureDef[]>([]);
  const [catalog, setCatalog] = useState<{ earnings: { code: string; name: string }[]; deductions: { code: string; name: string; statutory?: boolean }[] }>({ earnings: [], deductions: [] });
  const [settings, setSettings] = useState<any>(null);
  const [edit, setEdit] = useState<Partial<SalaryStructureDef> | null>(null);
  const [assign, setAssign] = useState<SalaryStructureDef | null>(null);
  const [assignIds, setAssignIds] = useState<string[]>([]);
  const [assignFind, setAssignFind] = useState('');
  const [previewCtc, setPreviewCtc] = useState('600000');
  const [previewSlip, setPreviewSlip] = useState<PayslipFull | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [formError, setFormError] = useState<MsgState>(null);
  const load = () => {
    payrollService.structures().then((r) => { setStructures(r.structures); if (r.catalog) setCatalog(r.catalog); }).catch((e) => setMsg(errMsg(e)));
    payrollService.settings().then((r) => setSettings(r.settings)).catch(() => undefined);
  };
  useEffect(load, []);

  const saveStructure = async () => {
    if (!edit) return;
    try {
      await payrollService.saveStructure(edit, edit._id);
      setEdit(null);
      setMsg(okMsg('Structure saved.'));
      load();
    } catch (e) {
      setFormError(errMsg(e));
    }
  };
  const doAssign = async () => {
    if (!assign) return;
    try {
      await payrollService.assignStructure(assign._id, { employeeIds: assignIds });
      setAssign(null);
      setMsg(okMsg('Structure assigned.'));
    } catch (e) {
      setFormError(errMsg(e));
    }
  };
  const saveSettings = async () => {
    try {
      await payrollService.saveSettings({ statutory: settings.statutory, variancePct: settings.variancePct, payslipTemplate: settings.payslipTemplate });
      setMsg(okMsg('Settings saved.'));
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const preview = (id?: string) => payrollService.previewStructure(Number(previewCtc), id).then((r) => setPreviewSlip(r.payslip)).catch((e) => setMsg(errMsg(e)));
  const openEdit = (s: Partial<SalaryStructureDef>) => { setFormError(null); setEdit(s); };
  const setComp = (i: number, patch: Partial<StructureComponent>) =>
    edit && setEdit({ ...edit, components: edit.components!.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const st = settings?.statutory;
  const setStat = (patch: any) => setSettings({ ...settings, statutory: { ...st, ...patch } });
  const number = (label: string, section: 'pf' | 'esic', key: string) => (
    <Field label={label}><input className={field} type="number" step="any" value={st[section][key]} onChange={(e) => setStat({ [section]: { ...st[section], [key]: e.target.value } })} /></Field>
  );
  const toggle = (label: string, section: 'pf' | 'esic', key: string) => (
    <Check label={label} checked={!!st[section][key]} disabled={!isMaker} onChange={(v) => setStat({ [section]: { ...st[section], [key]: v } })} />
  );
  const found = employees.filter((e) => `${e.firstName} ${e.lastName} ${e.employeeCode}`.toLowerCase().includes(assignFind.trim().toLowerCase()));

  return (
    <div className="space-y-4">
      <Message msg={msg} onClose={() => setMsg(null)} />
      <Panel
        title="Salary structures"
        subtitle="How a CTC is split into Basic, HRA and allowances."
        action={isMaker && <Btn small tone="primary" icon={Plus} onClick={() => openEdit(emptyStructure())}>New structure</Btn>}
        flush
      >
        <DataTable
          rows={structures}
          empty={<Empty title="No custom structures">Everyone uses the default: Basic 50% of CTC, HRA and a special allowance.</Empty>}
          cols={[
            { key: 'name', label: 'Name', className: 'font-medium text-slate-900' },
            { key: 'components', label: 'Components', className: 'min-w-64', render: (s) => s.components.map(describe).join(', ') },
            { key: 'grades', label: 'Grades', render: (s) => s.grades.join(', ') || '–' },
            {
              key: 'a', label: '', num: true, render: (s) => (
                <span className="inline-flex gap-2">
                  <Btn small onClick={() => preview(s._id)}>Preview</Btn>
                  {isMaker && <Btn small onClick={() => { setFormError(null); setAssign(s); setAssignIds([]); setAssignFind(''); }}>Assign</Btn>}
                  {isMaker && <Btn small onClick={() => openEdit(s)}>Edit</Btn>}
                </span>
              ),
            },
          ]}
        />
        <div className="flex flex-wrap items-end gap-3 px-5 py-4 border-t border-slate-100">
          <Field label="Annual CTC for previews (₹)" className="w-52"><input className={field} type="number" value={previewCtc} onChange={(e) => setPreviewCtc(e.target.value)} /></Field>
          <Btn onClick={() => preview()}>Preview default structure</Btn>
        </div>
      </Panel>

      {st && (
        <Panel title="Statutory settings" subtitle="Rates and limits used in every payroll." action={isMaker && <Btn small tone="primary" onClick={saveSettings}>Save settings</Btn>}>
          <div className="grid md:grid-cols-3 gap-8">
            <fieldset disabled={!isMaker} className="min-w-0">
              <legend className="text-xs font-semibold text-slate-900 mb-3">Provident fund</legend>
              <div className="space-y-4">
                {toggle('PF is deducted', 'pf', 'enabled')}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{number('Employee rate (%)', 'pf', 'eeRate')}{number('Employer rate (%)', 'pf', 'erRate')}</div>
                {number('Wage ceiling (₹)', 'pf', 'wageCeiling')}
                {toggle('Limit PF to the wage ceiling', 'pf', 'capAtCeiling')}
              </div>
            </fieldset>
            <fieldset disabled={!isMaker} className="min-w-0">
              <legend className="text-xs font-semibold text-slate-900 mb-3">ESIC</legend>
              <div className="space-y-4">
                {toggle('ESIC is deducted', 'esic', 'enabled')}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{number('Employee rate (%)', 'esic', 'eeRate')}{number('Employer rate (%)', 'esic', 'erRate')}</div>
                {number('Gross salary limit (₹)', 'esic', 'grossLimit')}
              </div>
            </fieldset>
            <fieldset disabled={!isMaker} className="min-w-0">
              <legend className="text-xs font-semibold text-slate-900 mb-3">Other</legend>
              <div className="space-y-4">
                <Field label="Default state for PT and LWF" hint={`PT slabs are set up for ${Object.keys(st.pt || {}).join(', ') || 'no states'}.`}>
                  <select className={field} value={st.defaultState} onChange={(e) => setStat({ defaultState: e.target.value })}>
                    {Object.keys(st.pt || {}).map((s) => <option key={s}>{s}</option>)}
                  </select>
                </Field>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Minimum wage (₹/month)"><input className={field} type="number" value={st.minimumMonthlyWage || 0} onChange={(e) => setStat({ minimumMonthlyWage: e.target.value })} /></Field>
                  <Field label="Net pay alert (%)"><input className={field} type="number" title="Warn when net pay changes by more than this" value={settings.variancePct} onChange={(e) => setSettings({ ...settings, variancePct: e.target.value })} /></Field>
                </div>
                <Field label="Payslip layout">
                  <select className={field} value={settings.payslipTemplate || 'CLASSIC'} onChange={(e) => setSettings({ ...settings, payslipTemplate: e.target.value })}>
                    <option value="CLASSIC">Classic (Master &amp; Actual columns)</option>
                    <option value="DETAILED">Detailed (Salary Rate / Arrears / Overtime)</option>
                  </select>
                </Field>
              </div>
            </fieldset>
          </div>
        </Panel>
      )}

      {catalog.deductions.length > 0 && (
        <Panel title="Deductions" subtitle="Where each deduction comes from." flush>
          <DataTable rows={catalog.deductions} rowKey={(d) => d.code} cols={[
            { key: 'name', label: 'Deduction', className: 'font-medium text-slate-900' },
            { key: 'type', label: 'Type', render: (d) => <Pill label={d.statutory ? 'Statutory' : 'Manual'} tone={d.statutory ? 'blue' : 'grey'} /> },
            { key: 'where', label: 'Entered in', render: (d) => (d.statutory ? 'Statutory settings' : d.code === 'LOP' ? 'Attendance or Pay inputs' : 'Pay inputs') },
          ]} />
        </Panel>
      )}

      {edit && (
        <Dialog
          title={edit._id ? `Edit ${edit.name}` : 'New salary structure'}
          onClose={() => setEdit(null)}
          wide
          footer={<><Btn onClick={() => setEdit(null)}>Cancel</Btn><Btn tone="primary" onClick={saveStructure}>Save structure</Btn></>}
        >
          <Message msg={formError} />
          <div className="grid md:grid-cols-2 gap-4">
            <Field label="Name"><input data-autofocus className={field} value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Grades" hint="Separate with commas"><input className={field} value={(edit.grades || []).join(',')} onChange={(e) => setEdit({ ...edit, grades: e.target.value.split(',') })} /></Field>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem]">
              <thead><tr className="text-left text-slate-500">{['Component', 'Code', 'Name', 'Calculated as', 'Value', ''].map((h) => <th key={h} className="font-medium pb-2 pr-2">{h}</th>)}</tr></thead>
              <tbody>
                {edit.components!.map((c, i) => (
                  <tr key={i}>
                    <td className="pb-2 pr-2">
                      <select
                        aria-label="Component"
                        className={field}
                        value={catalog.earnings.some((x) => x.code === c.code) ? c.code : 'CUSTOM'}
                        onChange={(e) => {
                          const picked = catalog.earnings.find((x) => x.code === e.target.value);
                          setComp(i, picked ? { code: picked.code, name: picked.name } : { code: '', name: '' });
                        }}
                      >
                        <option value="CUSTOM">Custom…</option>
                        {catalog.earnings.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}
                      </select>
                    </td>
                    <td className="pb-2 pr-2 w-28"><input aria-label="Code" className={field} value={c.code} onChange={(e) => setComp(i, { code: e.target.value })} /></td>
                    <td className="pb-2 pr-2"><input aria-label="Name" className={field} value={c.name} onChange={(e) => setComp(i, { name: e.target.value })} /></td>
                    <td className="pb-2 pr-2">
                      <select aria-label="Calculated as" className={field} value={c.basis} onChange={(e) => setComp(i, { basis: e.target.value as StructureComponent['basis'] })}>
                        <option value="PCT_CTC">% of monthly CTC</option><option value="PCT_BASIC">% of Basic</option><option value="FIXED">Fixed amount</option><option value="BALANCE">Balancing figure</option>
                      </select>
                    </td>
                    <td className="pb-2 pr-2 w-28"><input aria-label="Value" className={field} type="number" disabled={c.basis === 'BALANCE'} value={c.value} onChange={(e) => setComp(i, { value: Number(e.target.value) })} /></td>
                    <td className="pb-2"><button type="button" aria-label={`Remove ${c.name || 'component'}`} className="p-2 text-slate-400 hover:text-rose-600 cursor-pointer" onClick={() => setEdit({ ...edit, components: edit.components!.filter((_, j) => j !== i) })}><Trash2 className="w-4 h-4" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Btn small icon={Plus} onClick={() => setEdit({ ...edit, components: [...edit.components!, { code: '', name: '', basis: 'FIXED', value: 0 }] })}>Add component</Btn>
        </Dialog>
      )}
      {assign && (
        <Dialog
          title={`Assign ${assign.name}`}
          subtitle={`${assignIds.length} selected`}
          onClose={() => setAssign(null)}
          footer={<><Btn onClick={() => setAssign(null)}>Cancel</Btn><Btn tone="primary" disabled={!assignIds.length} onClick={doAssign}>Assign structure</Btn></>}
        >
          <Message msg={formError} />
          <SearchBox value={assignFind} onChange={setAssignFind} placeholder="Search employee" />
          <div className="max-h-72 overflow-y-auto flex flex-col gap-3">
            {found.map((e) => (
              <Check key={e._id} label={`${e.firstName} ${e.lastName} (${e.employeeCode})`} checked={assignIds.includes(e._id)} onChange={(v) => setAssignIds(v ? [...assignIds, e._id] : assignIds.filter((x) => x !== e._id))} />
            ))}
            {!found.length && <p className="text-slate-500">No employee matches that search.</p>}
          </div>
        </Dialog>
      )}
      {previewSlip && <PayslipDialog p={previewSlip} title="Structure preview" onClose={() => setPreviewSlip(null)} />}
    </div>
  );
};
