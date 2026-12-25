import React, { useState } from 'react';
import { FileCheck, X } from 'lucide-react';
import { api } from '../../services/api';
import { openApiFile } from '../common/ui';
import { apiErrorMessages } from '../../utils/access';
import { Employee } from '../../types/employee';

type Address = { line?: string; city?: string; state?: string; postalCode?: string; country?: string };
const LABELS: Record<string, string> = {
  firstName: 'First name', middleName: 'Middle name', lastName: 'Last name', dob: 'Date of birth',
  currentAddress: 'Current address', permanentAddress: 'Permanent address',
};
const fmt = (v: unknown) =>
  v && typeof v === 'object'
    ? [(v as Address).line, (v as Address).city, (v as Address).state, (v as Address).postalCode, (v as Address).country].filter(Boolean).join(', ')
    : String(v ?? '—') || '—';
const field = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs';

/** Name, date of birth and addresses change only through a request with a proof document that HR verifies. */
export const PersonalChangeRequest: React.FC<{
  employee: Employee & { pendingPersonalChange?: any; personalChangeHistory?: any[] };
  isSelf: boolean;
  canReview: boolean;
  onChanged: () => void;
}> = ({ employee, isSelf, canReview, onChanged }) => {
  const pending = employee.pendingPersonalChange?.status === 'PENDING' ? employee.pendingPersonalChange : null;
  const last = (employee.personalChangeHistory || []).slice(-1)[0];
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState('');
  const [showReject, setShowReject] = useState(false);

  const review = async (decision: 'APPROVED' | 'REJECTED') => {
    setBusy(true);
    try {
      await api.post(`/employees/${employee._id}/personal-change/review`, { decision, comment: rejecting });
      setMsg({ ok: true, text: decision === 'APPROVED' ? 'Verified and applied to the record.' : 'Request rejected; the employee is notified.' });
      onChanged();
    } catch (e) { setMsg({ ok: false, text: apiErrorMessages(e).join(' ') }); } finally { setBusy(false); }
  };

  if (!isSelf && !pending && !canReview) return null;
  return (
    <div className="space-y-2">
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`p-3 rounded-xl text-xs font-semibold border ${msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700'}`}>{msg.text}</p>}
      {pending ? (
        <div className="p-4 rounded-xl border border-amber-300 bg-amber-50 text-xs space-y-2">
          <p className="font-bold text-amber-950">Personal details change awaiting HR verification</p>
          <table className="w-full text-left">
            <thead><tr className="text-amber-800"><th className="py-1 pr-3">Field</th><th className="py-1 pr-3">Current</th><th className="py-1">Requested</th></tr></thead>
            <tbody>
              {Object.entries(pending.changes || {}).map(([k, v]) => (
                <tr key={k} className="border-t border-amber-200 align-top">
                  <td className="py-1 pr-3 font-semibold text-amber-950">{LABELS[k] || k}</td>
                  <td className="py-1 pr-3 text-amber-900">{fmt(pending.previous?.[k])}</td>
                  <td className="py-1 font-semibold text-amber-950">{fmt(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-amber-800">
            Requested by {pending.requestedByName} on {new Date(pending.requestedAt).toLocaleString()}{pending.reason ? ` · Reason: ${pending.reason}` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            {(pending.proofs || []).map((p: { fileName: string }, i: number) => (
              <button key={i} onClick={() => openApiFile(`/employees/${employee._id}/personal-change/proof/${i}`).catch((e) => setMsg({ ok: false, text: apiErrorMessages(e).join(' ') }))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-semibold cursor-pointer hover:bg-amber-100">
                <FileCheck className="w-3.5 h-3.5" /> {p.fileName}
              </button>
            ))}
          </div>
          {canReview && !isSelf ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button onClick={() => review('APPROVED')} disabled={busy} className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50 cursor-pointer">Verify &amp; apply</button>
              {showReject ? (
                <>
                  <input value={rejecting} onChange={(e) => setRejecting(e.target.value)} placeholder="Reason for rejection" aria-label="Reason for rejection" className="rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white" />
                  <button onClick={() => review('REJECTED')} disabled={busy || !rejecting.trim()} className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-50 cursor-pointer">Reject</button>
                </>
              ) : (
                <button onClick={() => setShowReject(true)} className="px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-700 hover:bg-rose-50 font-semibold cursor-pointer">Reject...</button>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-amber-700 italic">Your record changes once HR checks the proof.</p>
          )}
        </div>
      ) : (
        isSelf && (
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => { setMsg(null); setOpen(true); }} className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
              Request change to name, date of birth or address
            </button>
            <span className="text-[11px] text-slate-500">Needs a proof document; HR verifies it before your record is updated.</span>
          </div>
        )
      )}
      {!pending && last && isSelf && (
        <p className="text-[11px] text-slate-500">
          Last request {last.status === 'APPROVED' ? 'verified' : 'rejected'} by {last.reviewedByName} on {String(last.reviewedAt).slice(0, 10)}{last.reviewComment ? `: ${last.reviewComment}` : ''}
        </p>
      )}
      {open && <RequestModal employee={employee} onClose={() => setOpen(false)} onDone={(t) => { setOpen(false); setMsg({ ok: true, text: t }); onChanged(); }} />}
    </div>
  );
};

const RequestModal: React.FC<{ employee: Employee; onClose: () => void; onDone: (text: string) => void }> = ({ employee, onClose, onDone }) => {
  const [f, setF] = useState({
    firstName: employee.firstName || '', middleName: (employee as any).middleName || '', lastName: employee.lastName || '', dob: employee.dob || '',
    currentAddress: { ...(employee.currentAddress || {}) } as Address, permanentAddress: { ...((employee as any).permanentAddress || {}) } as Address,
  });
  const [files, setFiles] = useState<File[]>([]);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    try {
      // Only what differs from the record is sent
      const orig: Record<string, unknown> = { firstName: employee.firstName || '', middleName: (employee as any).middleName || '', lastName: employee.lastName || '',
        dob: employee.dob || '', currentAddress: employee.currentAddress || {}, permanentAddress: (employee as any).permanentAddress || {} };
      const changes: Record<string, unknown> = {};
      (Object.keys(f) as (keyof typeof f)[]).forEach((k) => { if (JSON.stringify(f[k]) !== JSON.stringify(orig[k])) changes[k] = f[k]; });
      if (!Object.keys(changes).length) { setErrors(['Change at least one detail.']); return; }
      const fd = new FormData();
      fd.append('changes', JSON.stringify(changes));
      fd.append('reason', reason);
      files.forEach((x) => fd.append('proof', x));
      const r = await api.upload<{ message: string }>(`/employees/${employee._id}/personal-change`, fd);
      onDone(r.message);
    } catch (err) { setErrors(apiErrorMessages(err)); } finally { setBusy(false); }
  };
  const AddressFields: React.FC<{ k: 'currentAddress' | 'permanentAddress' }> = ({ k }) => (
    <div className="space-y-2">
      <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">{LABELS[k]}</p>
      <input aria-label={`${LABELS[k]} line`} placeholder="House / street" className={field} value={f[k].line || ''} onChange={(e) => setF({ ...f, [k]: { ...f[k], line: e.target.value } })} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {(['city', 'state', 'postalCode', 'country'] as const).map((p) => (
          <input key={p} aria-label={`${LABELS[k]} ${p}`} placeholder={p === 'postalCode' ? 'PIN code' : p[0].toUpperCase() + p.slice(1)} className={field}
            value={f[k][p] || ''} onChange={(e) => setF({ ...f, [k]: { ...f[k], [p]: e.target.value } })} />
        ))}
      </div>
    </div>
  );
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Request a change to personal details">
      <form onSubmit={submit} className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <h3 className="text-sm font-bold text-slate-900">Request a change to personal details</h3>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
          {errors.length > 0 && <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg">{errors.join(' ')}</div>}
          <p className="text-slate-600">Change only what is wrong or out of date. Attach proof: Aadhaar, passport or PAN for name and date of birth; rent agreement, utility bill or Aadhaar for an address.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(['firstName', 'middleName', 'lastName'] as const).map((k) => (
              <label key={k} className="font-semibold text-slate-700">{LABELS[k]}<input className={field} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
            ))}
          </div>
          <label className="block font-semibold text-slate-700 sm:w-1/2">Date of birth<input type="date" className={field} value={f.dob} onChange={(e) => setF({ ...f, dob: e.target.value })} /></label>
          <AddressFields k="currentAddress" />
          <AddressFields k="permanentAddress" />
          <label className="block font-semibold text-slate-700">Proof documents (PDF, JPG or PNG, up to 3)
            <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" className="mt-1 block text-xs" onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 3))} />
          </label>
          <label className="block font-semibold text-slate-700">Reason (optional)<input className={field} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Moved house; correction as per Aadhaar" /></label>
        </div>
        <div className="p-4 border-t border-slate-100 flex justify-end gap-2 bg-slate-50">
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
          <button type="submit" disabled={busy || files.length === 0} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer">{busy ? 'Sending…' : 'Send to HR'}</button>
        </div>
      </form>
    </div>
  );
};
