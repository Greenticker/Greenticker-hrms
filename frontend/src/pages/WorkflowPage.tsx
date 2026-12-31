import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { ArrowLeft, CalendarDays, Check, Download, ExternalLink, RefreshCw, X } from 'lucide-react';
import { usePageTabs } from '../context/PageTabsContext';
import { WfAction, WfItem, WfType, workflowService } from '../services/workflowService';
import { errMsg, fmtMoney, MsgState, okMsg } from '../components/common/ui';
import { Btn, Empty, field, Message, Note, Pill, SearchBox, Segmented } from '../components/payroll/ui';
import { officeMonth } from '../utils/officeDate';
import { AiExplain } from '../components/ai/AiExplain';
import { DocumentCheckPanel } from '../components/ai/DocumentCheckPanel';
import { aiService } from '../services/aiService';
import { useAuth } from '../context/AuthContext';
import { canWrite } from '../utils/access';
import { useStickyState } from '../utils/useStickyState';

type Tab = 'review' | 'monitor';
export const workflowTabs = (): { id: Tab; label: string }[] => [{ id: 'review', label: 'Review' }, { id: 'monitor', label: 'Monitor' }];

const TONE: Record<string, 'green' | 'amber' | 'red' | 'grey' | 'blue'> = {
  APPROVED: 'green', VERIFIED: 'green', POSTED: 'green', PUBLISHED: 'green', RESOLVED: 'green', CLOSED: 'green', LOCKED: 'green', HR_APPROVED: 'green',
  DISBURSED: 'green', PAID: 'green', PAYROLL_QUEUED: 'green', REIMBURSED: 'green', FULFILLED: 'green', SETTLED: 'green', UNLOCKED: 'green',
  REJECTED: 'red', APPROVAL_REJECTED: 'red', CANCELLED: 'grey', WITHDRAWN: 'grey', ARCHIVED: 'grey',
};
const tone = (it: WfItem) => (it.state === 'PENDING' ? 'amber' : TONE[it.status] || 'blue');
const day = (s?: string | null) => (s ? new Date(s.length <= 10 ? `${s}T00:00:00` : s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '–');
const time = (s?: string | null) => (s && s.length > 10 ? new Date(s).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '');
const initials = (n: string) => n.replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
const COLORS = ['bg-emerald-100 text-emerald-800', 'bg-violet-100 text-violet-800', 'bg-sky-100 text-sky-800', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-800'];
const color = (n: string) => COLORS[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const monthOptions = () => {
  const [y, m] = officeMonth().split('-').map(Number);
  return Array.from({ length: 13 }, (_, i) => {
    const d = new Date(y, m - 1 - i, 1);
    const id = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { id, label: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }).replace(' ', "'") };
  });
};

const Avatar: React.FC<{ name: string; small?: boolean }> = ({ name, small }) => (
  <span className={`${small ? 'w-7 h-7 text-[10px]' : 'w-9 h-9 text-xs'} shrink-0 rounded-full grid place-items-center font-semibold ${color(name)}`} aria-hidden="true">{initials(name)}</span>
);
const Person: React.FC<{ name: string; code?: string; small?: boolean }> = ({ name, code, small }) => (
  <span className="flex items-center gap-2.5 min-w-0">
    <Avatar name={name || '?'} small={small} />
    <span className="min-w-0">
      <span className="block font-medium text-slate-900 truncate">{name || '–'}</span>
      {code && <span className="block text-[11px] text-slate-500">#{code}</span>}
    </span>
  </span>
);

/** Workflow: every approval in one place. Review = waiting for me; Monitor = everything I may track. */
export const WorkflowPage: React.FC = () => {
  const [tab] = usePageTabs<Tab>('workflow', workflowTabs());
  const [types, setTypes] = useState<WfType[]>([]);
  const [type, setType] = useState('ALL');
  const [month, setMonth] = useState('ALL');
  const [state, setState] = useStickyState<'PENDING' | 'COMPLETED'>('workflow.monitor.state', 'PENDING');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<WfItem[] | null>(null);
  const [open, setOpen] = useState<{ type: string; id: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  const [bulkComment, setBulkComment] = useState('');
  const [tick, setTick] = useState(0);

  const refresh = () => setTick((t) => t + 1);
  useEffect(() => { workflowService.types().then((r) => setTypes(r.types)).catch(() => setTypes([])); }, [tick]);
  useEffect(() => {
    setItems(null);
    setPicked(new Set());
    const t = setTimeout(() => {
      workflowService.items({ view: tab, type, state, month, q }).then((r) => setItems(r.items)).catch((e) => { setItems([]); setMsg(errMsg(e)); });
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [tab, type, state, month, q, tick]);
  useEffect(() => { setOpen(null); }, [tab]);

  const count = (t: WfType) => (tab === 'review' ? t.review : t.pending);
  const listed = useMemo(() => [...types].sort((a, b) => a.label.localeCompare(b.label)), [types]);
  const totalCount = types.reduce((n, t) => n + count(t), 0);
  const typeLabel = type === 'ALL' ? 'All workflows' : types.find((t) => t.id === type)?.label || '';
  const key = (i: WfItem) => `${i.type}|${i.id}`;

  const bulk = async (action: 'APPROVE' | 'REJECT') => {
    const chosen = (items || []).filter((i) => picked.has(key(i)));
    if (!chosen.length || busy) return;
    if (action === 'REJECT' && !bulkComment.trim()) { setMsg({ ok: false, text: ['Write a comment for the rejection first.'] }); return; }
    setBusy(true);
    try {
      const r = await workflowService.bulk(chosen.map((i) => ({ type: i.type, id: i.id })), action, bulkComment.trim());
      const fails = r.results.filter((x) => !x.ok).map((x) => {
        const it = chosen.find((i) => i.type === x.type && i.id === x.id);
        return `${it?.employeeName || ''} · ${it?.typeLabel || x.type}: ${x.error}`;
      });
      setMsg(fails.length ? { ok: false, text: [`${r.done} done, ${r.failed} could not be ${action === 'APPROVE' ? 'approved' : 'rejected'}:`, ...fails] }
        : okMsg(`${r.done} request(s) ${action === 'APPROVE' ? 'approved' : 'rejected'}.`));
      setBulkComment('');
      refresh();
    } catch (e) {
      setMsg(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    const rows = (items || []).map((i) => ({
      'Employee': i.employeeName, 'Employee code': i.employeeCode, 'Department': i.department, 'Workflow': i.typeLabel, 'Request': i.title,
      'Details': i.summary, 'Amount': i.amount ?? '', 'Status': i.statusLabel, 'Currently with': i.currentlyWith || '',
      'Submitted on': i.submittedAt ? day(i.submittedAt) : '', 'Completed on': i.completedAt ? day(i.completedAt) : '',
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Workflow');
    XLSX.writeFile(wb, `Workflow_${tab}_${type}_${tab === 'monitor' ? state.toLowerCase() : 'pending'}${month !== 'ALL' ? `_${month}` : ''}.xlsx`);
  };

  const allChecked = !!items?.length && items.every((i) => picked.has(key(i)));
  const months = useMemo(monthOptions, []);

  return (
    <div className="space-y-4">
      {/* header: breadcrumb + month + refresh, like the rest of the workflow screens */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <p className="text-xs text-slate-500">Workflow &gt; {tab === 'review' ? 'Review' : 'Monitor'}</p>
          <h1 className="text-xl font-semibold text-navy">{open ? types.find((t) => t.id === open.type)?.label || 'Request' : typeLabel}</h1>
        </div>
        <label className="flex items-center gap-2 h-10 px-3 bg-white border border-slate-300 rounded-lg text-xs text-slate-600">
          <CalendarDays className="w-4 h-4" aria-hidden="true" /> Month:
          <select aria-label="Month" className="bg-transparent font-semibold text-slate-900 cursor-pointer focus:outline-none" value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="ALL">All months</option>
            {months.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <button type="button" onClick={refresh} aria-label="Refresh" className="h-10 w-10 grid place-items-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer">
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      <Message msg={msg} onClose={() => setMsg(null)} />

      {open ? (
        <Detail type={open.type} id={open.id} onBack={() => setOpen(null)} onDone={(text) => { setMsg(okMsg(text)); setOpen(null); refresh(); }} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)] items-start">
          {/* workflow types */}
          <nav aria-label="Workflow types" className="bg-white border border-slate-200 rounded-xl p-2 lg:sticky lg:top-4 max-h-[75vh] overflow-y-auto">
            <TypeButton active={type === 'ALL'} label="All workflows" count={totalCount} onClick={() => setType('ALL')} />
            <div className="my-1.5 border-t border-slate-100" />
            {listed.map((t) => <TypeButton key={t.id} active={type === t.id} label={t.label} count={count(t)} dim={!t.total} onClick={() => setType(t.id)} />)}
          </nav>

          <div className="space-y-3 min-w-0">
            {tab === 'monitor' && (
              <div className="flex justify-center">
                <Segmented label="Status" value={state} onChange={setState} options={[{ id: 'PENDING', label: 'Pending' }, { id: 'COMPLETED', label: 'Completed' }]} />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-72 max-w-full"><SearchBox value={q} onChange={setQ} placeholder="Search by employee details" /></div>
              <span className="text-xs text-slate-500 mr-auto">{items ? `${items.length} request(s)` : ''}</span>
              <button type="button" onClick={download} disabled={!items?.length} aria-label="Download to Excel" title="Download to Excel"
                className="h-9 w-9 grid place-items-center rounded-full border border-slate-300 bg-white text-primary enabled:hover:bg-slate-50 enabled:cursor-pointer disabled:opacity-40">
                <Download className="w-4 h-4" />
              </button>
            </div>

            {tab === 'review' && picked.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 bg-primary-subtle border border-primary/20 rounded-xl px-4 py-2.5">
                <span className="text-xs font-semibold text-primary">{picked.size} selected</span>
                <input className={`${field} flex-1 min-w-48 h-9!`} placeholder="Comment (needed to reject)" value={bulkComment} onChange={(e) => setBulkComment(e.target.value)} aria-label="Comment for the selected requests" />
                <Btn small tone="danger" icon={X} disabled={busy} onClick={() => bulk('REJECT')}>Reject</Btn>
                <Btn small tone="primary" icon={Check} disabled={busy} onClick={() => bulk('APPROVE')}>Approve</Btn>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              {!items ? <Empty title="Loading…" /> : !items.length ? (
                <Empty title={tab === 'review' ? 'Nothing is waiting for you' : `No ${state === 'PENDING' ? 'pending' : 'completed'} requests`}>
                  {tab === 'review' ? 'Requests you need to approve show up here.' : month !== 'ALL' ? 'Try "All months".' : undefined}
                </Empty>
              ) : (
                <div className="overflow-x-auto max-h-[70vh]">
                  <table className="w-full text-[13px]">
                    <thead className="bg-slate-50 text-slate-600 sticky top-0 z-[1]">
                      <tr>
                        {tab === 'review' && <th className="w-10 px-3 py-3"><input type="checkbox" aria-label="Select all" checked={allChecked}
                          onChange={() => setPicked(allChecked ? new Set() : new Set(items.map(key)))} /></th>}
                        <th className="px-3 py-3 text-left font-semibold">Employee Details</th>
                        <th className="px-3 py-3 text-left font-semibold">Request</th>
                        <th className="px-3 py-3 text-left font-semibold">Status</th>
                        <th className="px-3 py-3 text-left font-semibold">{tab === 'monitor' && state === 'COMPLETED' ? 'Completed On' : 'Currently With'}</th>
                        <th className="px-3 py-3 text-left font-semibold">Submitted On</th>
                        <th className="px-3 py-3"><span className="sr-only">Open</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((i) => (
                        <tr key={key(i)} className={`border-t border-slate-100 hover:bg-slate-50/70 ${picked.has(key(i)) ? 'bg-primary-subtle!' : ''}`}>
                          {tab === 'review' && <td className="px-3 py-3"><input type="checkbox" aria-label={`Select ${i.employeeName} ${i.typeLabel}`} checked={picked.has(key(i))}
                            onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(key(i))) n.delete(key(i)); else n.add(key(i)); return n; })} /></td>}
                          <td className="px-3 py-3 min-w-40"><Person name={i.employeeName} code={i.employeeCode} /></td>
                          <td className="px-3 py-3 min-w-48 max-w-72">
                            <span className="block text-slate-900 font-medium">{i.title}</span>
                            {(i.summary || i.amount != null) && <span className="block text-xs text-slate-600 line-clamp-2">{[i.summary, i.amount != null ? `₹${fmtMoney(i.amount)}` : ''].filter(Boolean).join(' · ')}</span>}
                            {type === 'ALL' && i.title !== i.typeLabel && <span className="block text-[11px] text-slate-400">{i.typeLabel}</span>}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap"><Pill label={i.state === 'PENDING' && tab === 'review' ? 'Pending' : i.statusLabel} tone={tone(i)} /></td>
                          <td className="px-3 py-3 text-slate-600 min-w-28">
                            {tab === 'monitor' && state === 'COMPLETED' ? <span className="whitespace-nowrap">{day(i.completedAt)}</span>
                              : tab === 'review' ? <span>You<span className="block text-[11px] text-slate-500 line-clamp-2">as {i.capacity}</span></span>
                              : <span className="line-clamp-2 max-w-44">{i.currentlyWith || '–'}</span>}
                          </td>
                          <td className="px-3 py-3 text-slate-600 whitespace-nowrap">{day(i.submittedAt)}</td>
                          <td className="px-3 py-3 text-right whitespace-nowrap">
                            <button type="button" className="text-primary font-semibold hover:underline cursor-pointer" onClick={() => setOpen({ type: i.type, id: i.id })}>View Details</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const TypeButton: React.FC<{ active: boolean; label: string; count: number; dim?: boolean; onClick: () => void }> = ({ active, label, count, dim, onClick }) => (
  <button type="button" onClick={onClick} aria-current={active ? 'true' : undefined}
    className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left text-[13px] cursor-pointer ${active ? 'bg-primary-subtle text-primary font-semibold' : dim ? 'text-slate-400 hover:bg-slate-50' : 'text-slate-700 hover:bg-slate-50'}`}>
    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? 'bg-primary' : 'bg-orange-400'}`} aria-hidden="true" />
    <span className="flex-1 min-w-0 truncate">{label}</span>
    {count > 0 && <span className={`min-w-5 px-1.5 h-5 grid place-items-center rounded-full text-[11px] font-semibold ${active ? 'bg-primary text-white' : 'bg-slate-100 text-slate-700'}`}>{count}</span>}
  </button>
);

// ------------------------------------------------------------------ one request

const Detail: React.FC<{ type: string; id: string; onBack: () => void; onDone: (text: string) => void }> = ({ type, id, onBack, onDone }) => {
  const { user } = useAuth();
  const [it, setIt] = useState<WfItem | null>(null);
  const [error, setError] = useState<MsgState>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [genuine, setGenuine] = useState(false);
  useEffect(() => { workflowService.item(type, id).then((r) => setIt(r.item)).catch((e) => setError(errMsg(e))); }, [type, id]);

  const act = async (a: WfAction) => {
    if (!it || busy) return;
    if (a.comment === 'required' && !comment.trim()) { setError({ ok: false, text: [`Write your comment to ${a.label.toLowerCase()}.`] }); return; }
    setBusy(true);
    setError(null);
    try {
      await workflowService.act(it.type, it.id, a.id, comment.trim(), genuine ? { acceptDuplicate: true } : undefined);
      onDone(`${it.typeLabel} of ${it.employeeName || 'the request'}: ${a.label.toLowerCase()} done.`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (!it) return error ? <Message msg={error} /> : <div className="bg-white border border-slate-200 rounded-xl"><Empty title="Loading…" /></div>;
  const duplicate = it.details.find((d) => d.label === 'Duplicate check');
  const go = () => { window.location.hash = `#${it.link}`; };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm text-primary font-semibold cursor-pointer hover:underline"><ArrowLeft className="w-4 h-4" /> Back to the list</button>
        {it.link && <button type="button" onClick={go} className="ml-auto flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer hover:text-primary">Open in {it.group} <ExternalLink className="w-3.5 h-3.5" /></button>}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px] items-start">
        <div className="space-y-4 min-w-0">
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-wrap items-start gap-6">
            <div><p className="text-[11px] text-slate-500 mb-1.5">Applied By</p><Person name={it.employeeName} code={it.employeeCode} /></div>
            <div><p className="text-[11px] text-slate-500 mb-1.5">{it.state === 'PENDING' ? 'Currently With' : 'Completed On'}</p>
              {it.state === 'PENDING' ? <Person name={it.canAct ? `You (${it.capacity})` : it.currentlyWith || '–'} /> : <p className="text-sm font-medium text-slate-900 pt-2">{day(it.completedAt)}</p>}</div>
            <div className="ml-auto"><Pill label={it.state === 'PENDING' ? 'Pending' : it.statusLabel} tone={tone(it)} /></div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-baseline gap-x-3">
              <h2 className="text-sm font-semibold text-navy">{it.title}</h2>
              <span className="text-xs text-slate-500">Submitted {day(it.submittedAt)}{it.department ? ` · ${it.department}` : ''}</span>
            </div>
            <dl className="grid sm:grid-cols-2 text-[13px]">
              {it.details.map((d) => (
                <div key={d.label} className="px-5 py-3 border-b border-slate-100 sm:odd:border-r">
                  <dt className="text-[11px] text-slate-500">{d.label}</dt>
                  <dd className="text-slate-900 mt-0.5 whitespace-pre-wrap break-words">{/^\d+(\.\d+)?$/.test(d.value) && /amount|salary|ctc|pay|debit|credit|value|budget/i.test(d.label) ? `₹${fmtMoney(Number(d.value))}` : d.value}</dd>
                </div>
              ))}
              {!it.details.length && <div className="px-5 py-4 text-slate-500">No more details.</div>}
            </dl>
          </div>
          {it.canAct && (
            <AiExplain key={`${it.type}/${it.id}`} label="Get a second look" heading="Worth knowing before you decide" className="bg-white border border-slate-200 rounded-xl px-5 py-4"
              aiNote="Written by AI from the records. It does not decide for you." rulesNote="Worked out from the records."
              load={() => aiService.approvalInsight(it.type, it.id)} />
          )}
          {it.type === 'document' && it.state === 'PENDING' && canWrite(user?.role, 'core_hr') && <DocumentCheckPanel key={it.id} docId={it.id} />}
          {it.type === 'tax_proof' && it.canAct && (
            <DocumentCheckPanel key={it.id} docId={it.id} label="Check proof against the claim"
              load={() => aiService.checkTaxProof(it.id.split('~')[0], it.id.split('~').slice(1).join('~'))} />
          )}
        </div>

        {/* timeline */}
        <aside className="bg-white border border-slate-200 rounded-xl p-5" aria-label="Timeline">
          <h3 className="text-sm font-semibold text-navy mb-4">Timeline</h3>
          <ol className="relative space-y-5 before:absolute before:left-3.5 before:top-2 before:bottom-2 before:w-px before:bg-slate-200">
            {it.state === 'PENDING' && (
              <li className="relative flex gap-3">
                <Avatar small name={it.canAct ? 'You' : it.currentlyWith || '?'} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-slate-900">{it.canAct ? `You (${it.capacity})` : it.currentlyWith}</p>
                  <p className="text-xs text-amber-700 font-medium">Pending</p>
                  {it.canAct && (
                    <textarea className={`${field} mt-2 min-h-16`} placeholder="Write your comment here" value={comment} onChange={(e) => setComment(e.target.value)} aria-label="Your comment" />
                  )}
                </div>
              </li>
            )}
            {[...it.timeline].reverse().map((s, i) => (
              <li key={i} className="relative flex gap-3">
                <Avatar small name={s.by || '?'} />
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-slate-900">{s.by || '–'}</p>
                  <p className="text-[11px] text-slate-500">{day(s.at)} {time(s.at)}</p>
                  <p className="text-xs text-slate-700 mt-0.5">{s.action}</p>
                  {s.comment && <p className="text-xs text-slate-500 mt-0.5 italic break-words">"{s.comment}"</p>}
                </div>
              </li>
            ))}
          </ol>
        </aside>
      </div>

      {it.canAct && (
        <div className="sticky bottom-0 z-[2] bg-white border border-slate-200 rounded-xl px-5 py-3 flex flex-wrap items-center gap-3 shadow-[0_-4px_12px_rgba(15,23,42,0.06)]">
          <div className="mr-auto min-w-0"><Message msg={error} onClose={() => setError(null)} /></div>
          {duplicate && (
            <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={genuine} onChange={(e) => setGenuine(e.target.checked)} /> The bill is genuine (not a duplicate)</label>
          )}
          <Btn tone="secondary" onClick={onBack}>Cancel</Btn>
          {it.actions.map((a) => (
            <Btn key={a.id} tone={a.tone === 'danger' ? 'danger' : 'primary'} disabled={busy} onClick={() => act(a)}>{a.label}</Btn>
          ))}
        </div>
      )}
      {!it.canAct && error && <Message msg={error} />}
      {it.state === 'PENDING' && !it.canAct && <Note tone="info">This request is with {it.currentlyWith || 'the approver'}. You can follow its progress here.</Note>}
    </div>
  );
};

export default WorkflowPage;
