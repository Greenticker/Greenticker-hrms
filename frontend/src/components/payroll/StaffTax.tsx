import React, { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { payrollService, DeclarationView } from '../../services/payrollService';
import { Employee } from '../../types/employee';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { Btn, Check, DataTable, Empty, EmployeeSelect, Field, field, Message, Panel, Pill, useAsk } from './ui';

// ------------------------------------------------------------------ when employees can declare and upload

type TaxWindow = { open: boolean; until: string | null };

const TaxWindows: React.FC<{ setMsg: (m: MsgState) => void }> = ({ setMsg }) => {
  const [w, setW] = useState<Record<'declarationWindow' | 'proofWindow', TaxWindow> | null>(null);
  useEffect(() => {
    const closed = { open: false, until: null };
    payrollService.settings()
      .then(({ settings: s }) => setW({ declarationWindow: s.declarationWindow || closed, proofWindow: s.proofWindow || closed }))
      .catch((e) => setMsg(errMsg(e)));
  }, []);
  if (!w) return null;
  const save = async () => {
    try {
      await payrollService.setWindows(w);
      setMsg(okMsg('Tax windows saved.'));
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  return (
    <Panel title="Tax declaration windows" subtitle="When employees can declare investments and upload proofs." action={<Btn small tone="primary" onClick={save}>Save windows</Btn>}>
      <div className="grid md:grid-cols-2 gap-4">
        {(['declarationWindow', 'proofWindow'] as const).map((k) => {
          const name = k === 'declarationWindow' ? 'Declarations' : 'Proof uploads';
          return (
            <div key={k} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg border border-slate-200">
              <Check label={`${name} are open`} checked={!!w[k].open} onChange={(open) => setW({ ...w, [k]: { ...w[k], open } })} />
              <label className="flex items-center gap-2 text-xs text-slate-600">Until
                <input type="date" aria-label={`${name} open until`} className={`${field} w-40!`} value={w[k].until || ''} onChange={(e) => setW({ ...w, [k]: { ...w[k], until: e.target.value || null } })} />
              </label>
            </div>
          );
        })}
      </div>
    </Panel>
  );
};

// ------------------------------------------------------------------ HR / Finance: verify tax proofs

export const DeclarationsPanel: React.FC<{ canVerify: boolean }> = ({ canVerify }) => {
  const [rows, setRows] = useState<DeclarationView[] | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [ask, dialog] = useAsk();
  const load = () => payrollService.allDeclarations().then((r) => setRows(r.declarations)).catch((e) => { setRows([]); setMsg(errMsg(e)); });
  useEffect(() => { load(); }, []);

  const verify = async (d: DeclarationView, proof: DeclarationView['sections'][number]['proofs'][number], decision: 'VERIFIED' | 'REJECTED') => {
    const ok = decision === 'VERIFIED';
    const answer = await ask(ok
      ? { title: `Verify ${proof.fileName}?`, body: `${d.employeeName} claimed ₹${fmtMoney(proof.amount)}.`, confirm: 'Verify', tone: 'success', input: { label: 'Verified amount (₹)', type: 'number', initial: String(proof.amount) } }
      : { title: `Reject ${proof.fileName}?`, confirm: 'Reject proof', tone: 'dangerSolid', input: { label: 'Reason', multiline: true } });
    if (answer === null) return;
    try {
      await payrollService.verifyProof(d.employeeId, proof._id, decision, ok ? Number(answer) || 0 : proof.amount, ok ? '' : answer);
      setMsg(okMsg(`Proof ${decision.toLowerCase()}.`));
      load();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  return (
    <div className="space-y-4">
      {dialog}
      <Message msg={msg} onClose={() => setMsg(null)} />
      {canVerify && <TaxWindows setMsg={setMsg} />}
      {!rows?.length && <Panel><Empty title={rows ? 'No tax declarations yet' : 'Loading…'}>{rows && 'Declarations and proofs submitted by employees are verified here.'}</Empty></Panel>}
      {rows?.map((d) => {
        const waiting = d.sections.reduce((n, s) => n + s.proofs.filter((p) => p.status === 'SUBMITTED').length, 0);
        return (
          <Panel
            key={d.employeeId + d.fy}
            title={d.employeeName}
            subtitle={`FY ${d.fy}, ${d.regime === 'OLD' ? 'old' : 'new'} regime${d.landlordName || d.landlordPan ? `. Landlord: ${[d.landlordName, d.landlordPan].filter(Boolean).join(', PAN ')}` : ''}`}
            action={waiting > 0 && <Pill label={`${waiting} to verify`} tone="amber" />}
            flush
          >
            <DataTable
              rows={d.sections.filter((s) => s.declared || s.proofs.length)}
              rowKey={(s) => s.section}
              empty={<p className="px-5 py-4 text-xs text-slate-500">No amounts declared.</p>}
              cols={[
                { key: 'section', label: 'Section', className: 'font-medium text-slate-900 align-top whitespace-nowrap' },
                { key: 'declared', label: 'Declared (₹)', num: true, className: 'align-top', render: (s) => fmtMoney(s.declared) },
                {
                  key: 'proofs', label: 'Proofs', className: 'w-2/3', render: (s) => (s.proofs.length ? (
                    <ul className="space-y-2">
                      {s.proofs.map((p) => (
                        <li key={p._id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <button type="button" className="inline-flex items-center gap-1 text-primary font-medium hover:underline cursor-pointer" onClick={() => payrollService.proofFile(d.employeeId, p._id).catch((e) => setMsg(errMsg(e)))}>
                            <FileText className="w-3.5 h-3.5" />{p.fileName}
                          </button>
                          <span>₹{fmtMoney(p.amount)}</span>
                          <Pill s={p.status} />
                          {p.verifiedAmount != null && p.status === 'VERIFIED' && <span className="text-slate-500">₹{fmtMoney(p.verifiedAmount)} accepted</span>}
                          {canVerify && p.status === 'SUBMITTED' && (
                            <span className="inline-flex gap-2 ml-auto">
                              <Btn small tone="danger" onClick={() => verify(d, p, 'REJECTED')}>Reject</Btn>
                              <Btn small tone="success" onClick={() => verify(d, p, 'VERIFIED')}>Verify</Btn>
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : <span className="text-slate-500">No proof uploaded</span>),
                },
              ]}
            />
          </Panel>
        );
      })}
    </div>
  );
};

// ------------------------------------------------------------------ income tax preview (annual, month-wise)

const Dot: React.FC<{ actual: boolean }> = ({ actual }) => (
  <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full mr-1.5 ${actual ? 'bg-primary' : 'border border-slate-400 bg-white'}`} />
);

export const ItPreviewPanel: React.FC<{ employees: Employee[] }> = ({ employees }) => {
  const [empId, setEmpId] = useState('');
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  useEffect(() => {
    let current = true;
    setData(null);
    setMsg(null);
    if (empId) payrollService.incomeTaxPreview(empId).then((r) => current && setData(r)).catch((e) => current && setMsg(errMsg(e)));
    return () => { current = false; };
  }, [empId]);
  const sticky = 'sticky left-0 bg-white';
  return (
    <div className="space-y-4">
      <div className="max-w-sm"><Field label="Employee"><EmployeeSelect employees={employees} value={empId} onChange={setEmpId} /></Field></div>
      <Message msg={msg} />
      {!data && !msg && <Panel><Empty title={empId ? 'Loading…' : 'Choose an employee to see the year month by month'} /></Panel>}
      {data && (
        <Panel
          title={`${data.employee.name}, FY ${data.fy}`}
          subtitle={`${data.regime === 'OLD' ? 'Old' : 'New'} regime${data.employee?.pan ? `, PAN ${data.employee.pan}` : ''}`}
          action={<span className="text-xs text-slate-600"><Dot actual />Paid <span className="ml-3"><Dot actual={false} />Projected</span></span>}
          flush
        >
          {data.components.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="text-slate-500">
                    <th className="sticky left-0 bg-slate-50 text-left font-medium py-2.5 pl-5 pr-3">Component</th>
                    <th className="bg-slate-50 text-right font-medium px-3">Year</th>
                    {data.months.map((m: any) => <th key={m.month} className="bg-slate-50 text-right font-medium px-3 last:pr-5 whitespace-nowrap"><Dot actual={m.source === 'CURRENT'} />{m.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.components.map((c: any) => (
                    <tr key={c.code} className="border-t border-slate-100 text-slate-700">
                      <th scope="row" className={`${sticky} text-left font-medium text-slate-900 py-3 pl-5 pr-3 min-w-36`}>{c.name}</th>
                      <td className="text-right px-3 font-semibold text-slate-900 whitespace-nowrap">{fmtMoney(c.total)}</td>
                      {data.months.map((m: any) => <td key={m.month} className="text-right px-3 last:pr-5 whitespace-nowrap">{c.values[m.month] ? fmtMoney(c.values[m.month]) : '–'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty title="No salary breakup available" />}
          {data.previousEmployerGross > 0 && <p className="px-5 py-3 border-t border-slate-100 text-xs text-slate-600">Previous employer gross this year: ₹{fmtMoney(data.previousEmployerGross)}</p>}
        </Panel>
      )}
    </div>
  );
};
