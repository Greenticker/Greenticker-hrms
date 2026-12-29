import React, { useEffect, useMemo, useState } from 'react';
import { Award, CheckCircle2, Download, ExternalLink, Eye, Pencil, Plus, XCircle } from 'lucide-react';
import { documentService } from '../../services/documentService';
import { CertificationDetails, DocumentItem } from '../../types/documents';
import { Employee } from '../../types/employee';
import { MAX_UPLOAD_BYTES } from '../../utils/uploadLimits';
import { errMsg, MsgState, okMsg } from '../common/ui';
import { Btn, DataTable, Dialog, Field, field, Message, Panel, Pill, SearchBox, Segmented, StatRow, useAsk } from '../payroll/ui';

import { officeToday } from '../../utils/officeDate';
type Filter = 'ALL' | 'VALID' | 'EXPIRING' | 'EXPIRED' | 'PENDING';
const STATE: Record<string, [string, 'green' | 'amber' | 'red']> = { VALID: ['Valid', 'green'], EXPIRING: ['Expiring soon', 'amber'], EXPIRED: ['Expired', 'red'] };
const fmt = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const daysLeft = (d?: string | null) => (d ? Math.ceil((new Date(d).getTime() - Date.now()) / 86400000) : null);

type Form = { employeeId: string; certificationName: string; issuer: string; credentialId: string; credentialUrl: string; issueDate: string; expiryDate: string; noExpiry: boolean };

/** Add a certification (with its file), or correct an existing one's details. */
const CertificationForm: React.FC<{ editing?: DocumentItem; employees: Employee[]; isHr: boolean; myId: string; onClose: () => void; onSaved: (text: string) => void }> = ({
  editing, employees, isHr, myId, onClose, onSaved,
}) => {
  const c = editing?.certification;
  const [f, setF] = useState<Form>({
    employeeId: editing?.employeeId || myId, certificationName: c?.name || editing?.title || '', issuer: c?.issuer || '', credentialId: c?.credentialId || '',
    credentialUrl: c?.credentialUrl || '', issueDate: c?.issueDate || '', expiryDate: c?.expiryDate || '', noExpiry: !!editing && !c?.expiryDate,
  });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const today = officeToday();

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problems = [
      !f.certificationName.trim() && 'Enter the certification name.',
      !f.issuer.trim() && 'Enter the issuing organisation.',
      !editing && !file && 'Attach the certificate (PDF or image).',
      !editing && !f.employeeId && 'Choose the employee.',
      file && file.size > MAX_UPLOAD_BYTES && 'The file is larger than 4 MB.',
    ].filter(Boolean) as string[];
    if (problems.length) { setError({ ok: false, text: problems }); return; }
    const details = {
      certificationName: f.certificationName.trim(), issuer: f.issuer.trim(), credentialId: f.credentialId.trim(), credentialUrl: f.credentialUrl.trim(),
      issueDate: f.issueDate, expiryDate: f.noExpiry ? '' : f.expiryDate,
    };
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await documentService.updateCertification(editing._id, details);
        onSaved('Certification details updated.');
      } else {
        await documentService.uploadDocument({
          file: file!, category: 'CERTIFICATION', title: details.certificationName,
          employeeId: isHr && f.employeeId !== myId ? f.employeeId : undefined, extra: details,
        });
        onSaved(isHr ? 'Certification added.' : 'Certification uploaded. HR will verify it.');
      }
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={editing ? 'Edit certification' : 'Add a certification'} subtitle={editing ? editing.employeeName : 'Professional certificates, licences and course credentials.'} onClose={onClose}>
      <form className="space-y-4" onSubmit={save}>
        <Message msg={error} />
        {isHr && !editing && (
          <Field label="Employee">
            <select className={field} value={f.employeeId} onChange={(e) => set({ employeeId: e.target.value })}>
              <option value="">Choose an employee…</option>
              {myId && <option value={myId}>Myself</option>}
              {employees.filter((e) => e._id !== myId).map((e) => <option key={e._id} value={e._id}>{e.firstName} {e.lastName} ({e.employeeCode})</option>)}
            </select>
          </Field>
        )}
        <Field label="Certification name"><input className={field} value={f.certificationName} placeholder="e.g. AWS Certified Solutions Architect – Associate" onChange={(e) => set({ certificationName: e.target.value })} data-autofocus /></Field>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Issued by"><input className={field} value={f.issuer} placeholder="e.g. Amazon Web Services" onChange={(e) => set({ issuer: e.target.value })} /></Field>
          <Field label="Credential ID (optional)"><input className={field} value={f.credentialId} onChange={(e) => set({ credentialId: e.target.value })} /></Field>
          <Field label="Issue date"><input className={field} type="date" max={today} value={f.issueDate} onChange={(e) => set({ issueDate: e.target.value })} /></Field>
          <Field label="Expiry date">
            <input className={field} type="date" min={f.issueDate || undefined} value={f.noExpiry ? '' : f.expiryDate} disabled={f.noExpiry} onChange={(e) => set({ expiryDate: e.target.value })} />
          </Field>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input type="checkbox" className="accent-primary" checked={f.noExpiry} onChange={(e) => set({ noExpiry: e.target.checked })} /> This certification does not expire
        </label>
        <Field label="Verification link (optional)"><input className={field} type="url" value={f.credentialUrl} placeholder="https://…" onChange={(e) => set({ credentialUrl: e.target.value })} /></Field>
        {!editing && (
          <Field label="Certificate file" hint="PDF, JPG or PNG, up to 4 MB.">
            <input className={`${field} py-2 h-auto`} type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </Field>
        )}
        <div className="flex justify-end gap-2"><Btn onClick={onClose}>Cancel</Btn><Btn type="submit" tone="primary" disabled={busy}>{editing ? 'Save changes' : 'Add certification'}</Btn></div>
      </form>
    </Dialog>
  );
};

export const CertificationsSection: React.FC<{ isHr: boolean; readOnly: boolean; myId: string; employees: Employee[] }> = ({ isHr, readOnly, myId, employees }) => {
  const [rows, setRows] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<MsgState>(null);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');
  const [form, setForm] = useState<{ editing?: DocumentItem } | null>(null);
  const [ask, dialog] = useAsk();

  const load = () => {
    setLoading(true);
    documentService.getDocuments({ category: 'CERTIFICATION' })
      .then((r) => setRows((r.documents || []).filter((d) => !d.isDeleted && !d.replacedById)))
      .catch((e) => setMsg(errMsg(e)))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const stateOf = (d: DocumentItem) => d.certificationState || 'VALID';
  const count = (s: Filter) => rows.filter((d) => (s === 'ALL' ? true : s === 'PENDING' ? d.status === 'PENDING' : stateOf(d) === s)).length;
  const shown = useMemo(() => rows.filter((d) => (filter === 'ALL' || (filter === 'PENDING' ? d.status === 'PENDING' : stateOf(d) === filter))
    && (!q || `${d.certification?.name || d.title} ${d.certification?.issuer || ''} ${d.employeeName} ${d.employeeCode} ${d.certification?.credentialId || ''}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (a.certification?.expiryDate || '9999').localeCompare(b.certification?.expiryDate || '9999')), [rows, filter, q]);

  const run = (p: Promise<unknown>, text: string) => p.then(() => { setMsg(okMsg(text)); load(); }).catch((e) => setMsg(errMsg(e)));
  const reject = async (d: DocumentItem) => {
    const reason = await ask({ title: 'Send this certificate back?', body: `${d.certification?.name || d.title} for ${d.employeeName}. The employee is told why and can upload a corrected copy.`,
      confirm: 'Send back', tone: 'dangerSolid', input: { label: 'Reason', multiline: true } });
    if (reason) run(documentService.rejectDocument(d._id, reason), 'Sent back to the employee.');
  };

  return (
    <div className="space-y-4">
      {dialog}
      <Message msg={msg} onClose={() => setMsg(null)} />
      <StatRow items={[
        { label: 'Certifications', value: rows.length },
        { label: 'Valid', value: count('VALID') },
        { label: 'Expiring in 60 days', value: count('EXPIRING'), strong: count('EXPIRING') > 0 },
        { label: 'Expired', value: count('EXPIRED') },
        ...(isHr ? [{ label: 'Waiting for verification', value: count('PENDING') }] : []),
      ]} />
      <Panel
        title={<span className="inline-flex items-center gap-2"><Award className="w-4 h-4 text-primary" /> Certifications</span>}
        subtitle={isHr ? 'Professional certifications of all employees, soonest expiry first.' : 'Your professional certifications. HR verifies each one.'}
        action={<>
          <SearchBox value={q} onChange={setQ} placeholder="Search certification, issuer or employee" />
          <Segmented<Filter> label="Certification state" value={filter} onChange={setFilter} options={[
            { id: 'ALL', label: 'All' }, { id: 'EXPIRING', label: `Expiring (${count('EXPIRING')})` }, { id: 'EXPIRED', label: 'Expired' },
            ...(isHr ? [{ id: 'PENDING' as Filter, label: `To verify (${count('PENDING')})` }] : []),
          ]} />
          {!readOnly && <Btn tone="primary" icon={Plus} onClick={() => setForm({})}>Add certification</Btn>}
        </>}
        flush
      >
        <DataTable<DocumentItem>
          rows={shown}
          empty={loading ? 'Loading certifications…' : rows.length ? 'No certifications match.' : 'No certifications yet. Use "Add certification" to upload one.'}
          cols={[
            {
              key: 'name', label: 'Certification', render: (d) => (
                <span className="block min-w-48">
                  <span className="block font-medium text-slate-900">{d.certification?.name || d.title}</span>
                  <span className="block text-[11px] text-slate-500">{d.certification?.issuer || 'Issuer not recorded'}{d.certification?.credentialId ? ` · ID ${d.certification.credentialId}` : ''}</span>
                </span>
              ),
            },
            ...(isHr ? [{ key: 'employeeName', label: 'Employee', render: (d: DocumentItem) => <span className="block"><span className="block text-slate-900">{d.employeeName}</span><span className="block text-[11px] text-slate-500">{d.employeeCode}</span></span> }] : []),
            { key: 'issued', label: 'Issued', render: (d) => <span className="whitespace-nowrap">{fmt(d.certification?.issueDate) || '–'}</span> },
            {
              key: 'expires', label: 'Expires', render: (d) => {
                const exp = d.certification?.expiryDate || d.expiryDate;
                const left = daysLeft(exp);
                return exp ? (
                  <span className="whitespace-nowrap">{fmt(exp)}<span className="block text-[11px] text-slate-500">{left! < 0 ? `${-left!} days ago` : left === 0 ? 'today' : `in ${left} days`}</span></span>
                ) : <span className="text-slate-500">Does not expire</span>;
              },
            },
            {
              key: 'state', label: 'Status', render: (d) => (
                <span className="flex flex-wrap gap-1">
                  <Pill label={STATE[stateOf(d)][0]} tone={STATE[stateOf(d)][1]} />
                  {d.status === 'PENDING' && <Pill label="To verify" tone="amber" />}
                  {d.status === 'REJECTED' && <Pill label="Sent back" tone="red" />}
                </span>
              ),
            },
            {
              key: 'x', label: '', num: true, render: (d) => (
                <span className="inline-flex flex-wrap justify-end gap-1">
                  <Btn small tone="quiet" icon={Eye} aria-label={`Open ${d.title}`} onClick={() => documentService.viewDocument(d._id, d.fileName)}>Open</Btn>
                  <Btn small tone="quiet" icon={Download} aria-label={`Download ${d.title}`} onClick={() => documentService.downloadDocument(d._id, d.fileName)} />
                  {d.certification?.credentialUrl && (
                    <a className="inline-flex items-center gap-1 h-8 px-2 text-xs font-semibold text-primary hover:underline" href={d.certification.credentialUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="w-3.5 h-3.5" /> Verify online
                    </a>
                  )}
                  {!readOnly && (isHr || d.employeeId === myId) && <Btn small tone="quiet" icon={Pencil} aria-label={`Edit ${d.title}`} onClick={() => setForm({ editing: d })} />}
                  {isHr && d.status === 'PENDING' && d.employeeId !== myId && <>
                    <Btn small tone="success" icon={CheckCircle2} onClick={() => run(documentService.verifyDocument(d._id), 'Certification verified.')}>Verify</Btn>
                    <Btn small tone="danger" icon={XCircle} onClick={() => reject(d)}>Send back</Btn>
                  </>}
                </span>
              ),
            },
          ]}
        />
      </Panel>
      {form && (
        <CertificationForm editing={form.editing} employees={employees} isHr={isHr} myId={myId} onClose={() => setForm(null)}
          onSaved={(text) => { setForm(null); setMsg(okMsg(text)); load(); }} />
      )}
    </div>
  );
};
