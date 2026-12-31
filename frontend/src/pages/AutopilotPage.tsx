import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bot, CalendarClock, CheckCircle2, Download, FileText, ListChecks, Play, RotateCcw, ShieldAlert, History } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  autopilotService, ComplianceItem, DataQuality, Job, JobSetting, Letter, Overview, Task,
} from '../services/autopilotService';
import { Badge, Modal, Msg, MsgState, PageHeader, Tabs, btn, PRIMARY, SECONDARY, GOOD, BAD, downloadApiFile, errMsg, fmtDate, fmtMoney, inputCls, okMsg } from '../components/common/ui';
import { LetterEditor } from '../components/letters/LetterEditor';
import { canRead, canWrite, canWriteMaster } from '../utils/access';
import { useStickyState } from '../utils/useStickyState';

type TabId = 'automations' | 'compliance' | 'tasks' | 'letters' | 'data' | 'history';
const VIEWERS = ['ADMIN', 'ADMIN_1', 'HR', 'ADMIN_2', 'FINANCE', 'AUDITORS'];
const STATUS_TONE: Record<string, string> = { OVERDUE: 'red', DUE: 'amber', UPCOMING: 'blue', DONE: 'green' };
const OWNER_LABEL: Record<string, string> = { HR: 'HR', IT: 'IT', MANAGER: 'Manager', ADMIN: 'Admin', FINANCE: 'Finance' };
const COUNT_LABEL: Record<string, string> = {
  'approvalReminders:reminded': 'approvers reminded', 'approvalReminders:escalated': 'requests escalated', 'helpdeskSla:escalated': 'tickets escalated',
  'payrollAutopilot:prepared': 'payroll prepared', 'payrollAutopilot:failed': 'payroll could not be prepared', 'compliance:reminded': 'filings reminded',
  'joinerAutopilot:welcomed': 'welcome emails', 'exitAutopilot:letters': 'leavers given letters', 'eventLetters:confirmation': 'confirmation letters drafted',
  'eventLetters:increment': 'increment letters drafted', 'celebrations:bday': 'birthdays', 'celebrations:anniv': 'anniversaries',
  'expiryReminders:items': 'expiring documents', 'dataQuality:issues': 'data issues', 'policyChasers:reminded': 'people chased for policies',
  'policyChasers:managers': 'managers told about policies', 'missedPunch:people': 'missed-punch prompts', 'managerWeekly:managers': 'manager summaries',
};
const summarise = (counts: Record<string, number>) =>
  Object.entries(counts).filter(([k]) => !k.endsWith(':emails')).map(([k, v]) => `${v} ${COUNT_LABEL[k] || k}`).join(' · ') || 'Nothing was due.';

// ------------------------------------------------------------------ automations (switches)

const JobCard: React.FC<{ job: Job; value: JobSetting; canEdit: boolean; onSave: (body: Record<string, unknown>) => Promise<void>; onRun: () => void }> = ({ job, value, canEdit, onSave, onRun }) => {
  const [draft, setDraft] = useState<JobSetting>(value);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(value), [value]);
  const dirty = job.fields.some((f) => draft[f.key] !== value[f.key]);
  // keeps the switch where the person put it while saving; a failed save puts it back
  const save = async (body: Record<string, unknown>) => { setBusy(true); try { await onSave(body); } finally { setBusy(false); } };
  return (
    <div className={`rounded-xl border p-4 space-y-3 ${draft.enabled ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-200 bg-white'}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{job.label}</h3>
          <p className="text-xs text-slate-600 mt-1">{job.description}</p>
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold shrink-0 cursor-pointer">
          <input type="checkbox" className="w-4 h-4" checked={!!draft.enabled} disabled={!canEdit || busy}
            onChange={(e) => { const enabled = e.target.checked; setDraft((d) => ({ ...d, enabled })); save({ enabled }).catch(() => setDraft((d) => ({ ...d, enabled: !enabled }))); }}
            aria-label={`${job.label}: on or off`} />
          {draft.enabled ? 'On' : 'Off'}
        </label>
      </div>
      {job.fields.length > 0 && (
        <div className="flex flex-wrap gap-3 items-end text-xs">
          {job.fields.map((f) => (
            <label key={f.key} className="flex flex-col gap-1">
              <span className="text-slate-600">{f.label}</span>
              {f.type === 'bool' ? (
                <input type="checkbox" className="w-4 h-4" checked={!!draft[f.key]} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.checked })} />
              ) : f.type === 'select' ? (
                <select className="p-1.5 border border-slate-200 rounded-lg" value={String(draft[f.key] ?? '')} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}>
                  {(f.options || []).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              ) : (
                <input type="number" min={f.min} max={f.max} className="w-24 p-1.5 border border-slate-200 rounded-lg" value={String(draft[f.key] ?? '')} disabled={!canEdit}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value === '' ? '' : Number(e.target.value) })} />
              )}
            </label>
          ))}
          {canEdit && dirty && <button className={btn(PRIMARY)} disabled={busy} onClick={() => save(Object.fromEntries(job.fields.map((f) => [f.key, draft[f.key]]))).catch(() => undefined)}>Save</button>}
        </div>
      )}
      {canEdit && value.enabled && (
        <button className="text-xs text-primary font-semibold inline-flex items-center gap-1 cursor-pointer" onClick={onRun}><Play className="w-3 h-3" aria-hidden="true" /> Run now</button>
      )}
    </div>
  );
};

const Automations: React.FC<{ data: Overview; reload: () => void; setMsg: (m: MsgState) => void }> = ({ data, reload, setMsg }) => {
  const groups = useMemo(() => Array.from(new Set(data.jobs.map((j) => j.group))), [data.jobs]);
  const save = async (key: string, body: Record<string, unknown>) => {
    try { await autopilotService.save(key, body); setMsg(okMsg('Saved.')); reload(); } catch (e) { setMsg(errMsg(e)); throw e; }
  };
  const run = async (only?: string) => {
    try { const r = await autopilotService.run(only); setMsg(okMsg(`Done: ${summarise(r.counts)}${r.emails ? ` (${r.emails} email${r.emails === 1 ? '' : 's'})` : ''}${Object.keys(r.errors).length ? ` · problems: ${Object.keys(r.errors).join(', ')}` : ''}`)); reload(); }
    catch (e) { setMsg(errMsg(e)); }
  };
  const anyOn = data.jobs.some((j) => data.settings[j.key]?.enabled);
  return (
    <div className="space-y-5">
      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-700 space-y-1">
        <p>Every automation starts <b>off</b>. Switched on, it runs by itself every hour (emails go out from 8 am) and does each day's work once. Nothing is approved or paid for anyone: payroll is prepared for Finance to approve, settlements are prepared for Finance to pay, and letters are drafted for HR to issue.</p>
        {!data.emailLinksReady && <p className="text-amber-800">Approve-from-email links start working after the first page load or run on this server (so the links know its address).</p>}
      </div>
      {data.canEdit && anyOn && <button className={btn(SECONDARY)} onClick={() => run()}><Play className="w-3.5 h-3.5 inline mr-1" aria-hidden="true" />Run everything that is on, now</button>}
      {groups.map((g) => (
        <section key={g} className="space-y-3" aria-label={g}>
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">{g}</h2>
          <div className="grid md:grid-cols-2 gap-3">
            {data.jobs.filter((j) => j.group === g).map((j) => (
              <JobCard key={j.key} job={j} value={data.settings[j.key]} canEdit={data.canEdit} onSave={(b) => save(j.key, b)} onRun={() => run(j.key)} />
            ))}
            {g === 'Records' && (
              <div className={`rounded-xl border p-4 space-y-2 ${data.pmsNudges ? 'border-emerald-300 bg-emerald-50/40' : 'border-slate-200 bg-white'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Goal check-in and appraisal nudges</h3>
                    <p className="text-xs text-slate-600 mt-1">Reminders before goal-setting, check-in and appraisal deadlines of the active performance cycle (the Performance module's own reminders).</p>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold shrink-0 cursor-pointer">
                    <input type="checkbox" className="w-4 h-4" checked={data.pmsNudges} disabled={!data.canEdit} onChange={(e) => save('pmsNudges', { enabled: e.target.checked }).catch(() => undefined)} aria-label="Performance nudges: on or off" />
                    {data.pmsNudges ? 'On' : 'Off'}
                  </label>
                </div>
              </div>
            )}
          </div>
        </section>
      ))}
    </div>
  );
};

// ------------------------------------------------------------------ compliance

const Compliance: React.FC<{ setMsg: (m: MsgState) => void }> = ({ setMsg }) => {
  const [data, setData] = useState<{ items: ComplianceItem[]; canMark: boolean; remindersOn: boolean } | null>(null);
  const [marking, setMarking] = useState<ComplianceItem | null>(null);
  const [ref, setRef] = useState('');
  const load = useCallback(() => autopilotService.compliance().then(setData).catch((e) => setMsg(errMsg(e))), [setMsg]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <p className="text-xs text-slate-500">Loading…</p>;
  const save = async () => {
    if (!marking) return;
    try { const r = await autopilotService.markDone(marking.key, ref.trim()); setData({ ...data, items: r.items }); setMarking(null); setMsg(okMsg(`${marking.title} marked as done.`)); }
    catch (e) { setMsg(errMsg(e)); }
  };
  const undo = async (it: ComplianceItem) => {
    try { const r = await autopilotService.unmark(it.key); setData({ ...data, items: r.items }); } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-600">Statutory payments and filings for the last few months, worked out from the payroll.{' '}
        {data.remindersOn ? 'Reminders are on.' : 'Switch on "Compliance calendar reminders" to be reminded before each due date.'}{' '}
        TDS shows done once its challan is recorded in Payroll &gt; Challans, and Form 24Q once it is marked filed in Form 24Q; mark the others done here with their reference.</p>
      {data.items.length === 0 ? <p className="text-xs text-slate-500 bg-white border border-slate-200 rounded-xl p-6 text-center">Nothing due yet: it appears once a payroll is approved.</p> : (
        <div className="overflow-x-auto bg-white border border-slate-200 rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-slate-50"><tr className="text-left text-slate-600">
              <th className="px-3 py-2">Due</th><th className="px-3">What</th><th className="px-3">Period</th><th className="px-3 text-right">Amount</th><th className="px-3">Status</th><th className="px-3" />
            </tr></thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={it.key} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-2 whitespace-nowrap">{it.dueDate}{it.status !== 'DONE' && <div className="text-[10px] text-slate-500">{it.daysLeft < 0 ? `${-it.daysLeft} day${it.daysLeft === -1 ? '' : 's'} late` : it.daysLeft === 0 ? 'today' : `in ${it.daysLeft} day${it.daysLeft === 1 ? '' : 's'}`}</div>}</td>
                  <td className="px-3 py-2"><b>{it.title}</b><div className="text-slate-500">{it.detail}</div>
                    {it.done && <div className="text-emerald-700">Done by {it.done.by} · ref {it.done.reference}</div>}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{it.period}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{it.amount ? `₹${fmtMoney(it.amount)}` : '—'}</td>
                  <td className="px-3 py-2"><Badge s={it.status} tone={STATUS_TONE[it.status]} /></td>
                  <td className="px-3 py-2 whitespace-nowrap space-x-2">
                    {it.download && <button className="text-primary font-semibold inline-flex items-center gap-1 cursor-pointer" onClick={() => downloadApiFile(it.download!, `${it.kind}_${it.key.split('|')[1] || ''}`).catch((e) => setMsg(errMsg(e)))}><Download className="w-3 h-3" aria-hidden="true" />File</button>}
                    {data.canMark && it.canMark && it.status !== 'DONE' && <button className="text-emerald-700 font-semibold cursor-pointer" onClick={() => { setRef(''); setMarking(it); }}>Mark done</button>}
                    {data.canMark && it.canMark && it.done && <button className="text-slate-500 cursor-pointer" onClick={() => undo(it)}>Undo</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {marking && (
        <Modal title={`Mark done: ${marking.title}`} onClose={() => setMarking(null)}>
          <p className="text-xs text-slate-600">{marking.period} · due {marking.dueDate}</p>
          <label className="block text-xs font-semibold">Challan / acknowledgement number
            <input className={`${inputCls} mt-1`} value={ref} onChange={(e) => setRef(e.target.value)} maxLength={60} autoFocus />
          </label>
          <div className="flex justify-end gap-2"><button className={btn(SECONDARY)} onClick={() => setMarking(null)}>Cancel</button><button className={btn(GOOD)} disabled={!ref.trim()} onClick={save}>Mark done</button></div>
        </Modal>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ tasks

const Tasks: React.FC<{ setMsg: (m: MsgState) => void }> = ({ setMsg }) => {
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [status, setStatus] = useState<'OPEN' | 'DONE'>('OPEN');
  const [data, setData] = useState<{ tasks: Task[]; canSeeAll: boolean } | null>(null);
  const load = useCallback(() => autopilotService.tasks(scope, status).then(setData).catch((e) => setMsg(errMsg(e))), [scope, status, setMsg]);
  useEffect(() => { load(); }, [load]);
  const act = async (t: Task, action: 'done' | 'reopen') => {
    try { await autopilotService.task(t._id, action); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center text-xs">
        {data?.canSeeAll && (
          <select className="p-2 border border-slate-200 rounded-lg" value={scope} onChange={(e) => setScope(e.target.value as 'mine' | 'all')} aria-label="Whose tasks">
            <option value="mine">My tasks</option><option value="all">Everyone's tasks</option>
          </select>
        )}
        <select className="p-2 border border-slate-200 rounded-lg" value={status} onChange={(e) => setStatus(e.target.value as 'OPEN' | 'DONE')} aria-label="Status">
          <option value="OPEN">Open</option><option value="DONE">Done</option>
        </select>
        <span className="text-slate-500">Joiner and leaver tasks created by the Autopilot.</span>
      </div>
      {!data ? <p className="text-xs text-slate-500">Loading…</p> : data.tasks.length === 0 ? (
        <p className="text-xs text-slate-500 bg-white border border-slate-200 rounded-xl p-6 text-center">No {status === 'OPEN' ? 'open' : 'finished'} tasks.</p>
      ) : (
        <ul className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {data.tasks.map((t) => (
            <li key={t._id} className="px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
              <Badge s={t.kind === 'JOINER' ? 'JOINER' : 'LEAVER'} tone={t.kind === 'JOINER' ? 'blue' : 'grey'} />
              <div className="flex-1 min-w-48">
                <p className="font-semibold text-slate-900">{t.title}</p>
                <p className="text-slate-500">{t.employeeName} {t.employeeCode ? `(${t.employeeCode})` : ''} · {OWNER_LABEL[t.ownerRole] || t.ownerRole}
                  {t.dueDate && <> · <span className={t.status === 'OPEN' && t.dueDate < today ? 'text-red-700 font-semibold' : ''}>due {t.dueDate}</span></>}
                  {t.doneBy && <> · done by {t.doneBy}</>}</p>
              </div>
              {t.status === 'OPEN'
                ? <button className={btn(GOOD)} onClick={() => act(t, 'done')}><CheckCircle2 className="w-3.5 h-3.5 inline mr-1" aria-hidden="true" />Done</button>
                : <button className={btn(SECONDARY)} onClick={() => act(t, 'reopen')}><RotateCcw className="w-3.5 h-3.5 inline mr-1" aria-hidden="true" />Reopen</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ letters

const Letters: React.FC<{ setMsg: (m: MsgState) => void }> = ({ setMsg }) => {
  const [status, setStatus] = useState('DRAFT');
  const [rows, setRows] = useState<Letter[] | null>(null);
  const [open, setOpen] = useState<Letter | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => autopilotService.letters(status).then((r) => setRows(r.letters)).catch((e) => setMsg(errMsg(e))), [status, setMsg]);
  useEffect(() => { load(); }, [load]);
  const saveAnd = async (action?: 'issue' | 'discard') => {
    if (!open) return;
    setBusy(true);
    try {
      if (open.status === 'DRAFT' && action !== 'discard') await autopilotService.saveLetter(open._id, { subject: open.subject, content: open.content });
      if (action) {
        if (action === 'issue' && !window.confirm(`Email this ${open.kindLabel.toLowerCase()} to ${open.employeeName}?`)) return;
        const r = await autopilotService.letterAction(open._id, action);
        setMsg(okMsg(action === 'issue' ? (r.letter.sentTo ? `Issued and emailed to ${r.letter.sentTo}.` : 'Issued. There was no email address to send it to.') : 'Letter discarded.'));
      } else setMsg(okMsg('Saved.'));
      setOpen(null);
      load();
    } catch (e) { setMsg(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <div className="flex gap-2 items-center text-xs">
        <select className="p-2 border border-slate-200 rounded-lg" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="DRAFT">To issue</option><option value="ISSUED">Issued</option><option value="DISCARDED">Discarded</option><option value="ALL">All</option>
        </select>
        <span className="text-slate-500">Confirmation, increment, experience and relieving letters drafted by the Autopilot from your letter templates.</span>
      </div>
      {!rows ? <p className="text-xs text-slate-500">Loading…</p> : rows.length === 0 ? (
        <p className="text-xs text-slate-500 bg-white border border-slate-200 rounded-xl p-6 text-center">No letters here.</p>
      ) : (
        <ul className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {rows.map((l) => (
            <li key={l._id} className="px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
              <FileText className="w-4 h-4 text-slate-400" aria-hidden="true" />
              <div className="flex-1 min-w-48">
                <p className="font-semibold text-slate-900">{l.kindLabel}: {l.employeeName} {l.employeeCode ? `(${l.employeeCode})` : ''}</p>
                <p className="text-slate-500">{l.reason} · drafted {fmtDate(l.createdAt)}{l.issuedAt && ` · issued ${fmtDate(l.issuedAt)}${l.sentTo ? ` to ${l.sentTo}` : ''}`}</p>
              </div>
              <Badge s={l.status} />
              <button className={btn(SECONDARY)} onClick={() => setOpen(l)}>{l.status === 'DRAFT' ? 'Review' : 'View'}</button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <Modal title={`${open.kindLabel}: ${open.employeeName}`} onClose={() => setOpen(null)} wide>
          <label className="block text-xs font-semibold">Email subject
            <input className={`${inputCls} mt-1`} value={open.subject} disabled={open.status !== 'DRAFT'} onChange={(e) => setOpen({ ...open, subject: e.target.value })} />
          </label>
          <LetterEditor docKey={open._id} value={open.content} readOnly={open.status !== 'DRAFT'} onChange={(content) => setOpen((o) => (o ? { ...o, content } : o))} />
          <p className="text-[11px] text-slate-500">Check every detail and fill in any [bracketed] text before issuing. Leavers get it at their personal email.</p>
          {open.status === 'DRAFT' && (
            <div className="flex flex-wrap justify-end gap-2">
              <button className={btn(BAD)} disabled={busy} onClick={() => window.confirm('Discard this letter?') && saveAnd('discard')}>Discard</button>
              <button className={btn(SECONDARY)} disabled={busy} onClick={() => saveAnd()}>Save</button>
              <button className={btn(GOOD)} disabled={busy} onClick={() => saveAnd('issue')}>Issue and email</button>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ data quality

const DataCheck: React.FC<{ setMsg: (m: MsgState) => void }> = ({ setMsg }) => {
  const [dq, setDq] = useState<DataQuality | null>(null);
  useEffect(() => { autopilotService.dataQuality().then(setDq).catch((e) => setMsg(errMsg(e))); }, [setMsg]);
  if (!dq) return <p className="text-xs text-slate-500">Checking…</p>;
  return (
    <div className="space-y-4 text-xs">
      <p className="text-slate-600">{dq.employees} active employees checked. Missing PAN, bank or UAN stops payroll payments and statutory filings; shared numbers usually mean a duplicate or a typo.</p>
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <h3 className="font-semibold text-slate-900">Incomplete records ({dq.missing.length})</h3>
        {dq.missing.length === 0 ? <p className="text-emerald-700">Every record has PAN, bank details, UAN and date of birth.</p> : (
          <ul className="divide-y divide-slate-100">{dq.missing.map((m) => (
            <li key={m.employeeId} className="py-1.5 flex flex-wrap gap-2"><b>{m.employeeName}</b><span className="text-slate-500">{m.employeeCode} · {m.department}</span>
              <span className="text-amber-800">missing {m.missing.join(', ')}</span></li>
          ))}</ul>
        )}
      </section>
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <h3 className="font-semibold text-slate-900">Possible duplicates ({dq.duplicates.length})</h3>
        {dq.duplicates.length === 0 ? <p className="text-emerald-700">No shared PAN, Aadhaar, bank account, email or mobile number.</p> : (
          <ul className="divide-y divide-slate-100">{dq.duplicates.map((d, i) => (
            <li key={i} className="py-1.5"><b>Same {d.field}</b> <span className="text-slate-500">({d.value})</span>: {d.employees.map((e) => `${e.employeeName} (${e.employeeCode || '-'})`).join(', ')}</li>
          ))}</ul>
        )}
      </section>
    </div>
  );
};

// ------------------------------------------------------------------ page

export const AutopilotPage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role || '';
  const viewer = VIEWERS.includes(role);
  const tabs = useMemo(() => [
    viewer && { id: 'automations' as TabId, label: 'Automations' },
    (canRead(role, 'payroll') || role === 'ACCOUNTS') && { id: 'compliance' as TabId, label: 'Compliance calendar' },
    { id: 'tasks' as TabId, label: 'Tasks' },
    canWrite(role, 'core_hr') && { id: 'letters' as TabId, label: 'Letters to issue' },
    (canWriteMaster(role) || role === 'AUDITORS') && { id: 'data' as TabId, label: 'Data check' },
    viewer && { id: 'history' as TabId, label: 'Run history' },
  ].filter(Boolean) as { id: TabId; label: string }[], [role, viewer]);
  const [savedTab, setTab] = useStickyState<TabId>('autopilot.tab', tabs[0]?.id || 'tasks');
  const tab = tabs.some((t) => t.id === savedTab) ? savedTab : (tabs[0]?.id || 'tasks');
  const [data, setData] = useState<Overview | null>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const load = useCallback(() => { if (viewer) autopilotService.overview().then(setData).catch((e) => setMsg(errMsg(e))); }, [viewer]);
  useEffect(() => { load(); }, [load]);
  const icon = { automations: Bot, compliance: CalendarClock, tasks: ListChecks, letters: FileText, data: ShieldAlert, history: History }[tab];
  const Icon = icon;
  return (
    <div className="space-y-4 max-w-6xl">
      <PageHeader title={viewer ? 'Autopilot' : 'My Tasks'} subtitle={viewer ? 'The repetitive work the HRMS does by itself: reminders, payroll preparation, compliance, joiners, leavers, letters and checks.' : 'Joiner and leaver tasks assigned to you.'}>
        {data && viewer && <span className="text-xs text-slate-500">{data.openTasks} open task(s) · {data.draftLetters} letter(s) to issue</span>}
      </PageHeader>
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={(t) => { setMsg(null); setTab(t); }} />}
      <Msg msg={msg} />
      <div className="flex items-center gap-2 text-sm font-semibold text-navy"><Icon className="w-4 h-4" aria-hidden="true" />{tabs.find((t) => t.id === tab)?.label}</div>
      {tab === 'automations' && (data ? <Automations data={data} reload={load} setMsg={setMsg} /> : <p className="text-xs text-slate-500">Loading…</p>)}
      {tab === 'compliance' && <Compliance setMsg={setMsg} />}
      {tab === 'tasks' && <Tasks setMsg={setMsg} />}
      {tab === 'letters' && <Letters setMsg={setMsg} />}
      {tab === 'data' && <DataCheck setMsg={setMsg} />}
      {tab === 'history' && data && (
        data.runs.length === 0 ? <p className="text-xs text-slate-500 bg-white border border-slate-200 rounded-xl p-6 text-center">No runs yet.</p> : (
          <ul className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
            {data.runs.map((r, i) => (
              <li key={i} className="px-4 py-2.5">
                <p><b>{fmtDate(r.at)}</b> {r.only ? `· ${data.jobs.find((j) => j.key === r.only)?.label || r.only}` : '· scheduled run'} · {r.emails} email(s)</p>
                <p className="text-slate-600">{summarise(r.counts)}</p>
                {Object.entries(r.errors).map(([k, v]) => <p key={k} className="text-red-700">{data.jobs.find((j) => j.key === k)?.label || k}: {v}</p>)}
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
};

export default AutopilotPage;
