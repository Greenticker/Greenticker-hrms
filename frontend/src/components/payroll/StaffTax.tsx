import React, { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { payrollService, DeclarationView } from '../../services/payrollService';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { Btn, Check, DataTable, Empty, field, Message, Panel, Pill, useAsk } from './ui';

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
