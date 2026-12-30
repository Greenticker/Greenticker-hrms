import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { jobPortalsService, JobPortals, Portal, PortalDetails, Posting } from '../../services/jobPortalsService';
import { apiErrorMessages } from '../../utils/access';
import { Badge, BAD, btn, fmtDate, inputCls, PRIMARY, SECONDARY } from '../common/ui';

const STATUS: Record<Posting['status'], { label: string; tone: string }> = {
  draft: { label: 'details missing', tone: 'amber' }, queued: { label: 'queued', tone: 'blue' }, publishing: { label: 'being published', tone: 'blue' },
  live: { label: 'live', tone: 'green' }, failed: { label: 'failed', tone: 'red' }, closed: { label: 'closed', tone: 'grey' },
};
const ACTIVE = ['draft', 'queued', 'publishing', 'live'];

type NumKey = 'minExperience' | 'maxExperience' | 'minSalary' | 'maxSalary' | 'stipendMin' | 'stipendMax' | 'durationMonths';
const num = (v: string) => (v.trim() === '' ? null : Number(v));

/** One job on the job portals: the details portals need, where to publish, and how each posting is doing. */
export const JobPortalsPanel: React.FC<{ jobId: string; jobTitle: string; canPublish: boolean; onClose: () => void }> = ({ jobId, jobTitle, canPublish, onClose }) => {
  const [portals, setPortals] = useState<Portal[] | null>(null);
  const [state, setState] = useState<JobPortals | null>(null);
  const [details, setDetails] = useState<PortalDetails>({});
  const [locText, setLocText] = useState('');
  const [targets, setTargets] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string[] } | null>(null);

  const take = (r: JobPortals) => { setState(r); setDetails(r.details || {}); setLocText((r.details?.locations || []).join(', ')); };
  const load = () => {
    jobPortalsService.ofJob(jobId).then(take).catch((e) => setMsg({ ok: false, text: apiErrorMessages(e) }));
    jobPortalsService.list().then((r) => setPortals(r.portals)).catch(() => setPortals([]));
  };
  useEffect(load, [jobId]);

  const usable = useMemo(() => (portals || []).filter((p) => p.available && p.connection?.enabled), [portals]);
  const wanted = useMemo(() => {
    const labels = new Map<string, string>();
    usable.forEach((p) => p.jobFields.forEach((f) => labels.set(f.key, f.label)));
    return Array.from(labels.values());
  }, [usable]);

  const run = async (fn: () => Promise<JobPortals | void>, ok: string) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); if (r) take(r); setMsg({ ok: true, text: [ok] }); } catch (e) { setMsg({ ok: false, text: apiErrorMessages(e) }); } finally { setBusy(false); }
  };
  const saveDetails = () => run(() => jobPortalsService.saveDetails(jobId, details), 'Portal details saved.');
  const publish = () => {
    const list = Object.entries(targets).filter(([, b]) => b.length).map(([portal, boards]) => ({ portal, boards }));
    return run(async () => { await jobPortalsService.saveDetails(jobId, details); return jobPortalsService.publish(jobId, list); },
      'Queued. Each board shows its progress below; it usually takes a minute.');
  };
  const retry = (p: Posting, body: { notLive?: boolean; externalId?: string } = {}) =>
    run(async () => { await jobPortalsService.retry(p._id, body); return jobPortalsService.ofJob(jobId); }, 'Sent again.');
  const closeOn = (portal?: string) => {
    if (!window.confirm(portal ? `Take this job off ${portal}?` : 'Take this job off every portal? It stays open here.')) return;
    run(() => jobPortalsService.close(jobId, portal ? [portal] : undefined), 'Closing on the portal(s).');
  };
  const confirmLive = (p: Posting) => {
    const id = window.prompt(`Enter the job's id on ${p.boardLabel}, as shown on the portal:`);
    if (id && id.trim()) retry(p, { externalId: id.trim() });
  };

  const postings = state?.postings || [];
  const live = postings.some((p) => ACTIVE.includes(p.status));
  const numField = (k: NumKey, label: string) => (
    <label className="text-xs block">{label}
      <input type="number" min={0} className={inputCls} value={details[k] ?? ''} disabled={!canPublish} onChange={(e) => setDetails({ ...details, [k]: num(e.target.value) })} />
    </label>
  );
  const textField = (k: 'industry' | 'functionalArea' | 'role', label: string) => (
    <label className="text-xs block">{label}
      <input className={inputCls} value={details[k] ?? ''} disabled={!canPublish} maxLength={200} onChange={(e) => setDetails({ ...details, [k]: e.target.value })} />
    </label>
  );
  const internship = details.opportunityType === 'INTERNSHIP';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-start justify-center overflow-y-auto p-4" role="dialog" aria-modal="true" aria-labelledby="jp-title">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl my-8 p-6 space-y-5 text-sm">
        <div className="flex justify-between items-start gap-4">
          <div>
            <h2 id="jp-title" className="font-bold text-slate-900">Job portals · {jobTitle}</h2>
            <p className="text-xs text-slate-500">Salary is never taken from the internal budget: enter only what the portals may show.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
        </div>
        {msg && <div className={`rounded-lg px-3 py-2 text-xs ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{msg.text.map((t) => <p key={t}>{t}</p>)}</div>}

        <section className="space-y-2" aria-labelledby="jp-status">
          <div className="flex justify-between items-center">
            <h3 id="jp-status" className="font-semibold text-slate-800">Where this job is</h3>
            {canPublish && live && (
              <div className="flex gap-2">
                <button className={btn(SECONDARY)} disabled={busy} onClick={() => run(() => jobPortalsService.update(jobId), 'Sending the current details to every portal.')}>Send updates</button>
                <button className={btn(BAD)} disabled={busy} onClick={() => closeOn()}>Close everywhere</button>
              </div>
            )}
          </div>
          {postings.length === 0 ? <p className="text-xs text-slate-500">Not on any portal yet.</p> : (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600"><tr>{['Board', 'Status', 'Details', 'Updated', ''].map((h) => <th key={h} className="text-left px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {postings.map((p) => (
                    <tr key={p._id} className="align-top">
                      <td className="px-3 py-2 font-medium">{p.boardLabel}<div className="text-slate-400">{p.portal}</div></td>
                      <td className="px-3 py-2"><Badge s={STATUS[p.status]?.label || p.status} tone={STATUS[p.status]?.tone} />{p.pending && <div className="text-slate-400 mt-1">next: {p.pending}{p.nextAttemptAt ? ` at ${fmtDate(p.nextAttemptAt)}` : ''}</div>}</td>
                      <td className="px-3 py-2 max-w-xs">
                        {p.externalUrl && <a href={p.externalUrl} target="_blank" rel="noreferrer noopener" className="text-primary underline">View on portal</a>}
                        {p.lastError && <p className="text-rose-700">{p.lastError}</p>}
                        {p.needsCheck && <p className="text-amber-700">The portal did not answer clearly, so the job may already be live. Check on the portal first.</p>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{fmtDate(p.updatedAt)}</td>
                      <td className="px-3 py-2">
                        {canPublish && (
                          <div className="flex flex-col gap-1 items-start">
                            {p.needsCheck ? (
                              <>
                                <button className="text-primary underline" disabled={busy} onClick={() => retry(p, { notLive: true })}>Not on the portal: send again</button>
                                <button className="text-primary underline" disabled={busy} onClick={() => confirmLive(p)}>It is live: enter its id</button>
                              </>
                            ) : (p.status === 'failed' || p.status === 'draft') && (
                              <button className="text-primary underline" disabled={busy} onClick={() => retry(p)}>Try again</button>
                            )}
                            {ACTIVE.includes(p.status) && <button className="text-rose-700 underline" disabled={busy} onClick={() => closeOn(p.portal)}>Close on {p.portal}</button>}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="space-y-3" aria-labelledby="jp-details">
          <h3 id="jp-details" className="font-semibold text-slate-800">Details the portals need</h3>
          {wanted.length > 0 && <p className="text-xs text-slate-500">Connected portals ask for: {wanted.join(', ')}. Anything missing is listed when you publish.</p>}
          <div className="grid sm:grid-cols-3 gap-3">
            <label className="text-xs block">Job or internship
              <select className={inputCls} value={details.opportunityType || 'JOB'} disabled={!canPublish} onChange={(e) => setDetails({ ...details, opportunityType: e.target.value as 'JOB' | 'INTERNSHIP' })}>
                <option value="JOB">Job</option><option value="INTERNSHIP">Internship</option>
              </select>
            </label>
            {numField('minExperience', 'Minimum experience (years)')}
            {numField('maxExperience', 'Maximum experience (years)')}
            {!internship && <>
              {numField('minSalary', 'Minimum yearly salary')}
              {numField('maxSalary', 'Maximum yearly salary')}
              <label className="text-xs block">Currency
                <select className={inputCls} value={details.currency || 'INR'} disabled={!canPublish} onChange={(e) => setDetails({ ...details, currency: e.target.value as 'INR' | 'USD' })}>
                  <option value="INR">INR</option><option value="USD">USD</option>
                </select>
              </label>
            </>}
            {internship && <>
              {numField('stipendMin', 'Minimum monthly stipend')}
              {numField('stipendMax', 'Maximum monthly stipend')}
              {numField('durationMonths', 'Duration (months)')}
              <label className="text-xs block">Start date
                <input type="date" className={inputCls} value={details.startDate || ''} disabled={!canPublish} onChange={(e) => setDetails({ ...details, startDate: e.target.value || null })} />
              </label>
            </>}
            {textField('industry', 'Industry')}
            {textField('functionalArea', 'Functional area')}
            {textField('role', 'Role')}
            <label className="text-xs block sm:col-span-2">Locations (comma separated)
              <input className={inputCls} value={locText} disabled={!canPublish}
                onChange={(e) => { setLocText(e.target.value); setDetails({ ...details, locations: e.target.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20) }); }} />
            </label>
            <div className="text-xs flex flex-col gap-1 justify-end">
              {!internship && <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={!!details.showSalary} disabled={!canPublish} onChange={(e) => setDetails({ ...details, showSalary: e.target.checked })} /> Show salary to applicants</label>}
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={!!details.workFromHome} disabled={!canPublish} onChange={(e) => setDetails({ ...details, workFromHome: e.target.checked })} /> Work from home</label>
            </div>
          </div>
          {canPublish && <button className={btn(SECONDARY)} disabled={busy} onClick={saveDetails}>Save details</button>}
        </section>

        {canPublish && (
          <section className="space-y-2" aria-labelledby="jp-publish">
            <h3 id="jp-publish" className="font-semibold text-slate-800">Publish</h3>
            {portals === null ? <p className="text-xs text-slate-500">Loading portals…</p> : usable.length === 0 ? (
              <p className="text-xs text-slate-500">No job portal is connected. The Super Admin connects them in System Settings &gt; Integrations.</p>
            ) : (
              <>
                <div className="grid sm:grid-cols-2 gap-3">
                  {usable.map((p) => (
                    <fieldset key={p.portal} className="border border-slate-200 rounded-lg p-3">
                      <legend className="px-1 font-semibold text-xs">{p.label}{p.connection?.environment === 'staging' ? ' (test site)' : ''}</legend>
                      {!p.apiReady && <p className="text-[11px] text-amber-700 mb-1">Waiting for the portal's API details: a publish will fail.</p>}
                      <div className="flex flex-wrap gap-3 text-xs">
                        {p.boards.filter((b) => p.connection?.boards.includes(b.key)).map((b) => (
                          <label key={b.key} className="inline-flex items-center gap-1.5">
                            <input type="checkbox" checked={(targets[p.portal] || []).includes(b.key)}
                              onChange={(e) => setTargets({ ...targets, [p.portal]: e.target.checked ? [...(targets[p.portal] || []), b.key] : (targets[p.portal] || []).filter((x) => x !== b.key) })} />
                            {b.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                </div>
                <button className={btn(PRIMARY)} disabled={busy || !Object.values(targets).some((b) => b.length)} onClick={publish}>Save details and publish</button>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
