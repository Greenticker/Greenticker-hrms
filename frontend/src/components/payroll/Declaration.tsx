import React, { useEffect, useState } from 'react';
import { ChevronDown, Upload } from 'lucide-react';
import { payrollService, DeclarationView, RegimeComparison, RegimeTax } from '../../services/payrollService';
import { errMsg, fmtMoney, MsgState, okMsg } from '../common/ui';
import { Btn, Column, DataTable, Dialog, Empty, Field, field, Message, Note, Panel, Pill } from './ui';
import { AiExplain } from '../ai/AiExplain';
import { aiService } from '../../services/aiService';

const fmt = (n: number) => Math.round(n || 0).toLocaleString('en-IN');

const RegimeCard: React.FC<{ title: string; gross: number; t: RegimeTax }> = ({ title, gross, t }) => {
  const row = (label: string, value: number, strong = false) => (
    <div key={label} className={`flex justify-between gap-4 px-5 py-2.5 border-t border-slate-100 ${strong ? 'font-semibold text-slate-900' : 'text-slate-600'}`}>
      <dt>{label}</dt><dd className="whitespace-nowrap">{value < 0 ? '−' : ''}₹{fmt(Math.abs(value))}</dd>
    </div>
  );
  return (
    <Panel title={title} flush>
      <dl className="text-xs tabular-nums">
        {row('Gross salary for a full year', gross)}
        {row('Standard deduction', -t.standardDeduction)}
        {t.lines.map((l) => row(l.label, -l.amount))}
        {row('Taxable income', t.taxable, true)}
        {row('Tax as per slabs', t.tax)}
        {t.rebate > 0 && row('Rebate u/s 87A', -t.rebate)}
        {t.surcharge > 0 && row('Surcharge', t.surcharge)}
        {row('Health and education cess (4%)', t.cess)}
        {!!t.roundOff && row('Rounded to the nearest ₹10', t.roundOff)}
        <div className="flex justify-between items-center gap-4 px-5 py-4 border-t border-slate-200 bg-slate-50 rounded-b-xl font-semibold text-slate-900">
          <dt>Estimated yearly tax</dt><dd className="text-base text-primary">₹{fmt(t.total)}</dd>
        </div>
      </dl>
    </Panel>
  );
};

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

// Names only: slab limits and deduction amounts change with each Budget, so they are not described here
const REGIMES = [
  ['NEW', 'New regime (default)'],
  ['OLD', 'Old regime'],
] as const;

/** The employee's tax declaration, with the yearly tax in both regimes. Payroll TDS uses it. */
export const MyDeclaration: React.FC = () => {
  const [decl, setDecl] = useState<DeclarationView | null>(null);
  const [tax, setTax] = useState<RegimeComparison | null>(null);
  const loadTax = () => payrollService.compareRegimes().then(setTax).catch(() => setTax(null));
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<MsgState>(null);
  const [proof, setProof] = useState<{ section: string; label: string; amount: string; file: File | null } | null>(null);
  const [proofError, setProofError] = useState<MsgState>(null);
  const apply = (v: DeclarationView) => {
    setDecl(v);
    setAmounts(Object.fromEntries(v.sections.map((s) => [s.section, s.declared ? String(s.declared) : ''])));
  };
  useEffect(() => {
    payrollService.myDeclaration().then((r) => apply(r.declaration)).catch((e) => setMsg(errMsg(e)));
    loadTax();
  }, []);
  if (!decl) return msg ? <Message msg={msg} /> : <Panel><Empty title="Loading…" /></Panel>;

  const save = async () => {
    try {
      const items: Record<string, number> = {};
      Object.entries(amounts).forEach(([k, v]) => (items[k] = Number(v) || 0));
      const r = await payrollService.saveDeclaration({ regime: decl.regime, items, cityType: decl.cityType, landlordName: decl.landlordName, landlordPan: decl.landlordPan });
      apply(r.declaration);
      loadTax();
      setMsg(okMsg('Declaration saved. TDS from the next payroll uses it.'));
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  const upload = async () => {
    if (!proof) return;
    if (!proof.file) { setProofError({ ok: false, text: ['Choose the proof file.'] }); return; }
    try {
      const r = await payrollService.uploadProof(proof.section, Number(proof.amount) || 0, proof.file);
      apply(r.declaration);
      setProof(null);
      setMsg(okMsg('Proof uploaded for verification.'));
    } catch (e) {
      setProofError(errMsg(e));
    }
  };
  const editable = decl.declarationOpen;
  const priced = tax && tax.gross > 0 ? tax : null;
  const old = decl.regime === 'OLD';
  const setRegime = (regime: 'OLD' | 'NEW') => setDecl({ ...decl, regime, sections: decl.sections.map((s) => ({ ...s, applies: regime in s.caps })) });
  const shown = decl.sections.filter((s) => s.applies);
  const showProofs = decl.proofOpen || shown.some((s) => s.proofs.length > 0);
  const hidden = decl.sections.length - shown.length;
  const windowText = (open: boolean, until?: string | null) => `${open ? 'Open' : 'Closed'}${until ? ` until ${until}` : ''}`;
  return (
    <div className="space-y-4">
      <Message msg={msg} onClose={() => setMsg(null)} />
      {decl.carriedOver && <Note>These amounts come from your earlier Tax & Ledger form. Check them and save; until then they are not used for your tax.</Note>}
      {!editable && <Note>The declaration window is closed, so nothing can be changed now.</Note>}
      <Panel title={`Tax regime, FY ${decl.fy}`} subtitle={`Declarations: ${windowText(decl.declarationOpen, decl.windows?.declaration?.until)}. Proofs: ${windowText(decl.proofOpen, decl.windows?.proof?.until)}.`}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4" role="radiogroup" aria-label="Tax regime">
          {REGIMES.map(([id, name]) => (
            <label key={id} className={`flex items-start gap-3 p-4 rounded-lg border ${editable ? 'cursor-pointer' : 'opacity-70'} ${decl.regime === id ? 'border-primary bg-primary-subtle ring-1 ring-primary' : 'border-slate-200 hover:border-slate-400'}`}>
              <input type="radio" name="tax-regime" className="w-4 h-4 mt-0.5 shrink-0 accent-primary" disabled={!editable} checked={decl.regime === id} onChange={() => setRegime(id)} />
              <span>
                <span className="block text-xs font-semibold text-slate-900">{name}</span>
                {priced && (
                  <span className="flex flex-wrap items-center gap-2 text-xs text-slate-600 mt-3">
                    Estimated yearly tax <span className="text-sm font-semibold text-slate-900 tabular-nums">₹{fmt(priced.regimes[id].total)}</span>
                    {priced.regimes[id].total < priced.regimes[id === 'NEW' ? 'OLD' : 'NEW'].total && <Pill label="Lower tax" tone="green" />}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
        {priced ? (
          <details className="group mt-4">
            <summary className="inline-flex items-center gap-1 text-xs font-semibold text-primary cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <ChevronDown className="w-4 h-4 -rotate-90 group-open:rotate-0" aria-hidden="true" />See how the tax is worked out
            </summary>
            <p className="text-xs text-slate-500 my-3">For a full year at your current salary, using the amounts you last saved.</p>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              <RegimeCard title="New regime" gross={priced.gross} t={priced.regimes.NEW} />
              <RegimeCard title="Old regime" gross={priced.gross} t={priced.regimes.OLD} />
            </div>
          </details>
        ) : null}
        {priced ? (
          <AiExplain className="mt-4" label="Explain my tax in plain words" load={aiService.explainTax} />
        ) : tax && <p className="text-xs text-slate-500 mt-4">No salary is set on your profile yet, so the tax can't be estimated.</p>}
      </Panel>
      <Panel
        title="Amounts for the year"
        subtitle={old ? `Don't enter your PF: about ${rupees(decl.yearlyPf)} a year is added to 80C automatically.` : undefined}
        action={<Btn tone="primary" disabled={!editable} onClick={save}>Save declaration</Btn>}
        flush
      >
        <DataTable
          rows={shown}
          rowKey={(s) => s.section}
          cols={[
            {
              key: 'label', label: 'Section', render: (s) => (
                <>
                  <span className="block text-slate-900">{s.label}</span>
                  {s.caps[decl.regime] != null && <span className="block text-[11px] text-slate-500">Limit {rupees(s.caps[decl.regime]!)} a year</span>}
                </>
              ),
            },
            {
              key: 'declared', label: 'Amount (₹)', num: true, className: 'w-32 sm:w-44', render: (s) => (
                <input type="number" min={0} aria-label={`Declared ${s.section}`} className={`${field} text-right min-w-24`} disabled={!editable} placeholder="0"
                  value={amounts[s.section] || ''} onChange={(e) => setAmounts({ ...amounts, [s.section]: e.target.value })} />
              ),
            },
            ...(showProofs ? [
              {
                key: 'proofs', label: 'Proofs', render: (s) => (s.proofs.length ? s.proofs.map((p) => (
                  <div key={p._id} className="py-0.5">{p.fileName}, ₹{fmtMoney(p.amount)} <Pill s={p.status} />{p.comment && <span className="block text-slate-500">{p.comment}</span>}</div>
                )) : '–'),
              },
              {
                key: 'a', label: '', num: true, render: (s) => decl.proofOpen && (
                  <Btn small icon={Upload} onClick={() => { setProofError(null); setProof({ section: s.section, label: s.label, amount: amounts[s.section] || '', file: null }); }}>Upload proof</Btn>
                ),
              },
            ] as Column<DeclarationView['sections'][number]>[] : []),
          ]}
        />
        {old && Number(amounts.HRA) > 0 && (
          <div className="p-5 border-t border-slate-100">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="City you rent in">
                <select className={field} disabled={!editable} value={decl.cityType} onChange={(e) => setDecl({ ...decl, cityType: e.target.value as DeclarationView['cityType'] })}>
                  <option value="METRO">Metro (50% of Basic)</option>
                  <option value="NON_METRO">Other city (40% of Basic)</option>
                </select>
              </Field>
              <Field label="Landlord name"><input className={field} disabled={!editable} value={decl.landlordName || ''} onChange={(e) => setDecl({ ...decl, landlordName: e.target.value })} /></Field>
              <Field label="Landlord PAN" hint="Needed if the rent is above ₹1,00,000 a year"><input className={`${field} uppercase placeholder:normal-case`} maxLength={10} disabled={!editable} value={decl.landlordPan || ''} onChange={(e) => setDecl({ ...decl, landlordPan: e.target.value.toUpperCase() })} /></Field>
            </div>
          </div>
        )}
        {hidden > 0 && <p className="px-5 py-3 border-t border-slate-100 text-xs text-slate-500">{hidden} sections count only in the old regime, so they are hidden. Amounts you saved there are kept.</p>}
      </Panel>
      {proof && (
        <Dialog title="Upload proof" subtitle={proof.label} onClose={() => setProof(null)} footer={<><Btn onClick={() => setProof(null)}>Cancel</Btn><Btn tone="primary" onClick={upload}>Upload</Btn></>}>
          <Message msg={proofError} />
          <Field label="Amount on the proof (₹)"><input type="number" data-autofocus className={field} value={proof.amount} onChange={(e) => setProof({ ...proof, amount: e.target.value })} /></Field>
          <Field label="File" hint="PDF, JPG or PNG"><input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setProof({ ...proof, file: e.target.files?.[0] || null })} /></Field>
        </Dialog>
      )}
    </div>
  );
};
