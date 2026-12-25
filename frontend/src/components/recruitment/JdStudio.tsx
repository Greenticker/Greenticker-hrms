import React, { useEffect, useMemo, useState } from 'react';
import { FileText, Sparkles, ListChecks, Gauge, Upload, Trash2, Copy, Briefcase, Pencil } from 'lucide-react';
import { BAD, btn, card, errMsg, inputCls, Modal, Msg, MsgState, okMsg, openApiFile, PRIMARY, SECONDARY } from '../common/ui';
import { Designation } from '../../types/employee';
import { JobCandidate } from '../../types/modules';
import { jdService, JdInput, JdScreening, JobDescription, MatchBand, Round } from '../../services/jdService';

const BAND: Record<MatchBand, { label: string; bar: string; chip: string }> = {
  STRONG: { label: 'Strong match', bar: 'bg-emerald-500', chip: 'bg-emerald-100 text-emerald-800' },
  GOOD: { label: 'Good match', bar: 'bg-sky-500', chip: 'bg-sky-100 text-sky-800' },
  PARTIAL: { label: 'Partial match', bar: 'bg-amber-500', chip: 'bg-amber-100 text-amber-800' },
  WEAK: { label: 'Weak match', bar: 'bg-rose-500', chip: 'bg-rose-100 text-rose-800' },
};
const DIFF: Record<string, string> = { EASY: 'bg-emerald-50 text-emerald-700', MEDIUM: 'bg-amber-50 text-amber-700', HARD: 'bg-rose-50 text-rose-700' };
const chip = 'px-2 py-0.5 rounded text-[10px] font-bold uppercase';
const expLabel = (lo: number, hi: number) => (hi && hi > lo ? `${lo}-${hi} years` : lo ? `${lo}+ years` : 'Freshers');
const MethodTag: React.FC<{ m?: string }> = ({ m }) =>
  m ? <span className={`${chip} ${m === 'AI' ? 'bg-violet-100 text-violet-800' : 'bg-slate-100 text-slate-600'}`} title={m === 'AI' ? 'Written by the AI model' : 'Built-in rules (no AI key, or the model was unavailable)'}>{m === 'AI' ? 'AI' : 'Rules'}</span> : null;

/** Recruitment > JD & screening: create a JD from a designation, generate interview questions, score resumes against it. */
export const JdStudio: React.FC<{
  designations: Designation[];
  candidates: JobCandidate[];
  onUseForRequisition?: (jd: JobDescription) => void;
  onScored?: () => void;
}> = ({ designations, candidates, onUseForRequisition, onScored }) => {
  const [jds, setJds] = useState<JobDescription[]>([]);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<MsgState>(null);
  const load = () =>
    jdService.list().then((r) => { setJds(r.jds); setAiEnabled(r.aiEnabled); setCanEdit(r.canEdit); }).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const selected = jds.find((j) => j._id === selectedId) || null;
  const replace = (jd: JobDescription) => setJds((prev) => (prev.some((j) => j._id === jd._id) ? prev.map((j) => (j._id === jd._id ? jd : j)) : [jd, ...prev]));

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="text-xs text-slate-600">
          <p className="font-bold text-slate-900 text-sm">JD &amp; screening</p>
          <p>Build a job description from a designation, generate interview questions for each round, and score resumes against it.</p>
          <p className="text-[11px] text-slate-500 mt-1">
            {aiEnabled ? 'AI drafting is on (Gemini). Every score also shows the skills found and missing in the resume.' : 'AI is not configured (GEMINI_API_KEY), so built-in rules draft and score. Results are tagged "Rules".'}
          </p>
        </div>
        {canEdit && <button className={btn(PRIMARY)} onClick={() => setCreating(true)}><Sparkles className="w-3.5 h-3.5" /> New JD</button>}
      </div>
      <Msg msg={msg} />

      <div className="grid grid-cols-1 lg:grid-cols-[16rem_minmax(0,1fr)] gap-4 items-start">
        <div className="space-y-2">
          {jds.length === 0 && <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-xs text-slate-400">No job descriptions yet.</div>}
          {jds.map((j) => {
            const top = j.screenings[0];
            return (
              <button key={j._id} onClick={() => setSelectedId(j._id)}
                className={`w-full text-left bg-white rounded-xl border p-3 text-xs space-y-1 cursor-pointer hover:border-indigo-300 ${selectedId === j._id ? 'border-indigo-500 ring-1 ring-indigo-200' : 'border-slate-200'}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-slate-500">{j.jdNumber}</span>
                  <MethodTag m={j.generatedBy} />
                </div>
                <p className="font-bold text-slate-900">{j.title}</p>
                <p className="text-slate-500">{j.department || '—'} · {expLabel(j.experienceMin, j.experienceMax)}</p>
                <p className="text-[11px] text-slate-500">
                  {Object.keys(j.questions || {}).length} question set{Object.keys(j.questions || {}).length === 1 ? '' : 's'} · {j.screenings.length} resume{j.screenings.length === 1 ? '' : 's'} scored
                  {top ? ` · best ${top.score}` : ''}
                </p>
              </button>
            );
          })}
        </div>
        {selected ? (
          <JdDetail key={selected._id} jd={selected} candidates={candidates} onChange={replace} setMsg={setMsg}
            onDeleted={() => { setSelectedId(null); load(); onScored?.(); }} onUseForRequisition={onUseForRequisition} onScored={onScored} />
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-400">
            {jds.length ? 'Select a job description to see its questions and resume scores.' : canEdit ? 'Use "New JD" to create the first one.' : ''}
          </div>
        )}
      </div>

      {creating && (
        <NewJdModal designations={designations} onClose={() => setCreating(false)}
          onCreated={(jd, method) => { setCreating(false); replace(jd); setSelectedId(jd._id); setMsg(okMsg(`${jd.jdNumber} drafted${method === 'AI' ? ' by AI' : ' from the built-in template'}. Review and edit it before use.`)); }} />
      )}
    </div>
  );
};

const NewJdModal: React.FC<{ designations: Designation[]; onClose: () => void; onCreated: (jd: JobDescription, method: string) => void }> = ({ designations, onClose, onCreated }) => {
  const [f, setF] = useState({ designationId: '', experienceMin: '2', experienceMax: '5', skills: '', specifications: '', employmentType: 'FULL_TIME', location: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<MsgState>(null);
  const desig = designations.find((d) => d._id === f.designationId);
  const sorted = useMemo(() => [...designations].sort((a, b) => a.title.localeCompare(b.title)), [designations]);
  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const body: JdInput = {
        designationId: f.designationId, department: desig?.departmentName || desig?.department, experienceMin: Number(f.experienceMin || 0),
        experienceMax: Number(f.experienceMax || 0), skills: f.skills.split(',').map((x) => x.trim()).filter(Boolean),
        specifications: f.specifications, employmentType: f.employmentType, location: f.location,
      };
      const r = await jdService.generate(body);
      onCreated(r.jd, r.method);
    } catch (e) { setMsg(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title="New job description" onClose={onClose} wide>
      <Msg msg={msg} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="sm:col-span-2">Designation
          <select className={inputCls} value={f.designationId} onChange={(e) => setF({ ...f, designationId: e.target.value })}>
            <option value="">Select from your designations…</option>
            {sorted.map((d) => <option key={d._id} value={d._id}>{d.title}{d.level ? ` · ${d.level}` : ''}{d.departmentName || d.department ? ` · ${d.departmentName || d.department}` : ''}</option>)}
          </select>
        </label>
        {desig && <p className="sm:col-span-2 text-[11px] text-slate-500">Department: <b>{desig.departmentName || desig.department || '—'}</b> · Level: <b>{desig.level || '—'}</b></p>}
        <label>Experience from (years)<input className={inputCls} type="number" min={0} max={40} value={f.experienceMin} onChange={(e) => setF({ ...f, experienceMin: e.target.value })} /></label>
        <label>Experience to (years, optional)<input className={inputCls} type="number" min={0} max={50} value={f.experienceMax} onChange={(e) => setF({ ...f, experienceMax: e.target.value })} /></label>
        <label className="sm:col-span-2">Technical skills (comma separated)
          <input className={inputCls} value={f.skills} onChange={(e) => setF({ ...f, skills: e.target.value })} placeholder="Python, FastAPI, PostgreSQL, Docker, AWS" />
        </label>
        <label className="sm:col-span-2">Specifications and requirements
          <textarea className={inputCls} rows={4} value={f.specifications} onChange={(e) => setF({ ...f, specifications: e.target.value })}
            placeholder="e.g. B.Tech / MCA; experience with payment systems; can lead a team of 3; willing to work in shifts" />
        </label>
        <label>Employment type
          <select className={inputCls} value={f.employmentType} onChange={(e) => setF({ ...f, employmentType: e.target.value })}>
            <option value="FULL_TIME">Full time</option><option value="PART_TIME">Part time</option><option value="CONTRACT">Contract</option><option value="INTERNSHIP">Internship</option>
          </select>
        </label>
        <label>Location<input className={inputCls} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Pune / Hybrid" /></label>
      </div>
      <div className="flex justify-end gap-2">
        <button className={btn(SECONDARY)} onClick={onClose}>Cancel</button>
        <button className={btn(PRIMARY)} disabled={busy || !f.designationId || !f.skills.trim()} onClick={submit}><Sparkles className="w-3.5 h-3.5" />{busy ? 'Drafting…' : 'Create JD'}</button>
      </div>
    </Modal>
  );
};

const JdDetail: React.FC<{
  jd: JobDescription;
  candidates: JobCandidate[];
  onChange: (jd: JobDescription) => void;
  onDeleted: () => void;
  setMsg: (m: MsgState) => void;
  onUseForRequisition?: (jd: JobDescription) => void;
  onScored?: () => void;
}> = ({ jd, candidates, onChange, onDeleted, setMsg, onUseForRequisition, onScored }) => {
  const [section, setSection] = useState<'jd' | 'questions' | 'screening'>('jd');
  const [editing, setEditing] = useState(false);
  const c = jd.content;
  const [draft, setDraft] = useState({ summary: c.summary, responsibilities: c.responsibilities.join('\n'), requirements: c.requirements.join('\n'),
    niceToHave: c.niceToHave.join('\n'), skills: c.skills.join(', ') });
  const save = async () => {
    try {
      const r = await jdService.update(jd._id, { summary: draft.summary, responsibilities: draft.responsibilities.split('\n'), requirements: draft.requirements.split('\n'),
        niceToHave: draft.niceToHave.split('\n'), skills: draft.skills.split(',') });
      onChange(r.jd);
      setEditing(false);
      setMsg(okMsg('JD saved.'));
    } catch (e) { setMsg(errMsg(e)); }
  };
  const remove = async () => {
    if (!window.confirm(`Delete ${jd.jdNumber} with its questions and resume scores?`)) return;
    try { await jdService.remove(jd._id); setMsg(okMsg(`${jd.jdNumber} deleted.`)); onDeleted(); } catch (e) { setMsg(errMsg(e)); }
  };
  const List: React.FC<{ head: string; items: string[] }> = ({ head, items }) =>
    items.length ? <div><p className="font-bold text-slate-800 mb-1">{head}</p><ul className="list-disc pl-5 space-y-0.5 text-slate-700">{items.map((x, i) => <li key={i}>{x}</li>)}</ul></div> : null;

  return (
    <div className={`${card} text-xs min-w-0`}>
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap"><span className="font-mono text-[11px] text-slate-500">{jd.jdNumber}</span><MethodTag m={jd.generatedBy} /></div>
          <h3 className="text-base font-bold text-slate-900">{jd.title}</h3>
          <p className="text-slate-500">{jd.department || '—'}{jd.level ? ` · ${jd.level}` : ''} · {expLabel(jd.experienceMin, jd.experienceMax)} · {jd.employmentType.replace('_', ' ').toLowerCase()}{jd.location ? ` · ${jd.location}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={btn(SECONDARY)} onClick={() => navigator.clipboard.writeText(jd.text).then(() => setMsg(okMsg('JD copied.')))}><Copy className="w-3.5 h-3.5" /> Copy</button>
          {jd.canEdit && onUseForRequisition && <button className={btn(SECONDARY)} onClick={() => onUseForRequisition(jd)}><Briefcase className="w-3.5 h-3.5" /> Raise requisition</button>}
          {jd.canEdit && <button className={btn(BAD)} onClick={remove}><Trash2 className="w-3.5 h-3.5" /></button>}
        </div>
      </div>
      <div className="flex gap-1 border-b border-slate-200 overflow-x-auto">
        {([['jd', 'Job description', FileText], ['questions', 'Interview questions', ListChecks], ['screening', `Resume scores (${jd.screenings.length})`, Gauge]] as const).map(([id, label, Icon]) => (
          <button key={id} onClick={() => setSection(id)} className={`px-3 py-2 -mb-px border-b-2 font-semibold flex items-center gap-1.5 cursor-pointer ${section === id ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            <Icon className="w-3.5 h-3.5" />{label}
          </button>
        ))}
      </div>

      {section === 'jd' && (editing ? (
        <div className="space-y-3">
          <label className="block">Summary<textarea className={inputCls} rows={3} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} /></label>
          {(['responsibilities', 'requirements', 'niceToHave'] as const).map((k) => (
            <label key={k} className="block">{k === 'niceToHave' ? 'Nice to have' : k[0].toUpperCase() + k.slice(1)} (one per line)
              <textarea className={inputCls} rows={5} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
            </label>
          ))}
          <label className="block">Skills (comma separated)<input className={inputCls} value={draft.skills} onChange={(e) => setDraft({ ...draft, skills: e.target.value })} /></label>
          <div className="flex justify-end gap-2"><button className={btn(SECONDARY)} onClick={() => setEditing(false)}>Cancel</button><button className={btn(PRIMARY)} onClick={save}>Save</button></div>
        </div>
      ) : (
        <div className="space-y-3">
          {jd.canEdit && <div className="flex justify-end"><button className={btn(SECONDARY)} onClick={() => setEditing(true)}><Pencil className="w-3.5 h-3.5" /> Edit</button></div>}
          <p className="text-slate-700 leading-relaxed">{c.summary}</p>
          <List head="Responsibilities" items={c.responsibilities} />
          <List head="Requirements" items={c.requirements} />
          <List head="Nice to have" items={c.niceToHave} />
          <div className="flex flex-wrap gap-1.5">{c.skills.map((s) => <span key={s} className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold">{s}</span>)}</div>
          {jd.specifications && <p className="text-[11px] text-slate-500"><b>Specifications given:</b> {jd.specifications}</p>}
        </div>
      ))}

      {section === 'questions' && <Questions jd={jd} onChange={onChange} setMsg={setMsg} />}
      {section === 'screening' && <Screening jd={jd} candidates={candidates} onChange={onChange} setMsg={setMsg} onScored={onScored} />}
    </div>
  );
};

const Questions: React.FC<{ jd: JobDescription; onChange: (jd: JobDescription) => void; setMsg: (m: MsgState) => void }> = ({ jd, onChange, setMsg }) => {
  const [round, setRound] = useState<Round>('TECHNICAL');
  const [count, setCount] = useState(8);
  const [busy, setBusy] = useState(false);
  const set = jd.questions?.[round];
  const generate = async () => {
    if (set && !window.confirm(`Replace the current ${round === 'HR' ? 'HR' : 'technical'} questions?`)) return;
    setBusy(true);
    try {
      const r = await jdService.questions(jd._id, round, count);
      onChange(r.jd);
      setMsg(okMsg(`${count} ${round === 'HR' ? 'HR' : 'technical'} questions generated${r.method === 'AI' ? ' by AI' : ' from the built-in question bank'}.`));
    } catch (e) { setMsg(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex rounded-lg border border-slate-200 overflow-hidden">
          {(['TECHNICAL', 'HR'] as Round[]).map((r) => (
            <button key={r} onClick={() => setRound(r)} className={`px-3 py-1.5 font-semibold cursor-pointer ${round === r ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>
              {r === 'HR' ? 'HR round' : 'Technical round'}{jd.questions?.[r] ? ` (${jd.questions[r]!.items.length})` : ''}
            </button>
          ))}
        </div>
        {jd.canEdit && (
          <>
            <label className="text-[11px]">Questions
              <select className="block border border-slate-300 rounded-lg px-2 py-1.5" value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {[5, 8, 10, 12, 15].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <button className={btn(PRIMARY)} disabled={busy} onClick={generate}><Sparkles className="w-3.5 h-3.5" />{busy ? 'Generating…' : set ? 'Regenerate' : 'Generate'}</button>
          </>
        )}
        {set && <button className={btn(SECONDARY)} onClick={() => navigator.clipboard.writeText(set.items.map((q, i) => `${i + 1}. ${q.question}\n   Look for: ${q.goodAnswer}`).join('\n')).then(() => setMsg(okMsg('Questions copied.')))}><Copy className="w-3.5 h-3.5" /> Copy</button>}
      </div>
      {!set ? (
        <p className="text-slate-400 py-6 text-center">No {round === 'HR' ? 'HR' : 'technical'} questions yet.{jd.canEdit ? ' Choose how many and press Generate.' : ''}</p>
      ) : (
        <>
          <p className="text-[11px] text-slate-500 flex items-center gap-2"><MethodTag m={set.method} /> Generated by {set.generatedBy} on {set.generatedAt.slice(0, 10)}</p>
          <ol className="space-y-2">
            {set.items.map((q, i) => (
              <li key={i} className="border border-slate-200 rounded-lg p-3 space-y-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-slate-900">{i + 1}. {q.question}</p>
                  <div className="flex gap-1 shrink-0"><span className={`${chip} bg-slate-100 text-slate-700 normal-case`}>{q.focus}</span><span className={`${chip} ${DIFF[q.difficulty] || DIFF.MEDIUM}`}>{q.difficulty}</span></div>
                </div>
                {q.goodAnswer && <p className="text-slate-600"><b className="text-slate-700">Look for:</b> {q.goodAnswer}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
};

const Screening: React.FC<{ jd: JobDescription; candidates: JobCandidate[]; onChange: (jd: JobDescription) => void; setMsg: (m: MsgState) => void; onScored?: () => void }> = ({ jd, candidates, onChange, setMsg, onScored }) => {
  const [jobFilter, setJobFilter] = useState('ALL');
  const [picked, setPicked] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: string[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const active = candidates.filter((c) => !c.archived && c.stage !== 'REJECTED' && c.stage !== 'HIRED');
  const jobs = Array.from(new Map(active.map((c) => [c.jobId, c.jobTitle])).entries());
  const shown = active.filter((c) => jobFilter === 'ALL' || c.jobId === jobFilter);
  const scoredIds = new Set(jd.screenings.map((s) => s.candidateId).filter(Boolean));

  const run = async () => {
    const queue: ({ candidateId: string; label: string } | { file: File; label: string })[] = [
      ...picked.map((id) => ({ candidateId: id, label: candidates.find((c) => c._id === id)?.fullName || id })),
      ...files.map((f) => ({ file: f, label: f.name })),
    ];
    setProgress({ done: 0, total: queue.length, failed: [] });
    let latest: JobDescription | null = null;
    const failed: string[] = [];
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      try {
        const r = await jdService.screen(jd._id, 'candidateId' in item ? { candidateId: item.candidateId } : { file: item.file });
        latest = r.jd;
        onChange(r.jd);
      } catch (e) {
        failed.push(`${item.label}: ${(errMsg(e)?.text || ['failed'])[0]}`);
      }
      setProgress({ done: i + 1, total: queue.length, failed: [...failed] });
    }
    setPicked([]);
    setFiles([]);
    if (latest) onScored?.();
    setMsg(failed.length ? errMsg(new Error(`${queue.length - failed.length} scored, ${failed.length} failed: ${failed.join('; ')}`)) : okMsg(`${queue.length} resume${queue.length === 1 ? '' : 's'} scored against ${jd.jdNumber}.`));
  };
  const removeOne = async (s: JdScreening) => {
    try { const r = await jdService.removeScreening(jd._id, s._id); onChange(r.jd); onScored?.(); } catch (e) { setMsg(errMsg(e)); }
  };
  const busy = !!progress && progress.done < progress.total;

  return (
    <div className="space-y-4">
      {jd.canEdit && (
        <div className="border border-slate-200 rounded-xl p-3 space-y-3 bg-slate-50/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold text-slate-800">Score resumes against this JD</p>
            <select className="border border-slate-300 rounded-lg px-2 py-1.5 bg-white" value={jobFilter} onChange={(e) => setJobFilter(e.target.value)} aria-label="Filter candidates by job">
              <option value="ALL">Candidates for all jobs</option>
              {jobs.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </div>
          <div className="max-h-48 overflow-y-auto bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
            {shown.length === 0 && <p className="p-3 text-slate-400">No active candidates.</p>}
            {shown.map((c) => (
              <label key={c._id} className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-slate-50">
                <input type="checkbox" checked={picked.includes(c._id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c._id] : picked.filter((x) => x !== c._id))} />
                <span className="font-semibold text-slate-800">{c.fullName}</span>
                <span className="text-slate-500">{c.jobTitle} · {c.experienceYears} yrs</span>
                {!c.hasResume && <span className="text-[10px] text-amber-700">no resume (scored on experience)</span>}
                {scoredIds.has(c._id) && <span className="text-[10px] text-indigo-700">scored · re-score</span>}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className={`${btn(SECONDARY)} cursor-pointer`}>
              <Upload className="w-3.5 h-3.5" /> Upload resumes
              <input type="file" multiple accept=".pdf,.doc,.docx" className="hidden" onChange={(e) => setFiles([...files, ...Array.from(e.target.files || [])])} />
            </label>
            {files.map((f, i) => (
              <span key={i} className="px-2 py-0.5 bg-white border border-slate-200 rounded-full text-[11px]">
                {f.name} <button className="text-rose-600 ml-1 cursor-pointer" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}>×</button>
              </span>
            ))}
            <div className="flex-1" />
            <button className={btn(PRIMARY)} disabled={busy || (picked.length + files.length === 0)} onClick={run}>
              <Gauge className="w-3.5 h-3.5" />{busy ? `Scoring ${progress!.done + 1} of ${progress!.total}…` : `Score ${picked.length + files.length || ''} resume${picked.length + files.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      )}

      {jd.screenings.length === 0 ? (
        <p className="text-slate-400 py-6 text-center">No resumes scored yet.</p>
      ) : (
        <div className="space-y-2">
          {jd.screenings.map((s, i) => (
            <div key={s._id} className="border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex items-center gap-3 min-w-0 sm:w-64">
                  <span className="text-[11px] font-bold text-slate-400 w-5">#{i + 1}</span>
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 truncate">{s.candidateName}</p>
                    <p className="text-[11px] text-slate-500 truncate">{s.candidateId ? s.jobTitle || 'Candidate' : `Uploaded · ${s.fileName}`}</p>
                  </div>
                </div>
                <div className="flex-1 flex items-center gap-2">
                  <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden"><div className={`h-full ${BAND[s.band].bar}`} style={{ width: `${s.score}%` }} /></div>
                  <span className="font-mono font-bold text-slate-900 w-10 text-right">{s.score}</span>
                  <span className={`${chip} ${BAND[s.band].chip}`}>{BAND[s.band].label}</span>
                  <MethodTag m={s.method} />
                </div>
                <div className="flex gap-1.5 shrink-0">
                  <button className={btn(SECONDARY)} onClick={() => setOpen(open === s._id ? null : s._id)}>{open === s._id ? 'Hide' : 'Details'}</button>
                  {s.hasResume && <button className={btn(SECONDARY)} onClick={() => openApiFile(jdService.resumePath(jd._id, s._id)).catch((e) => setMsg(errMsg(e)))}>Resume</button>}
                  {jd.canEdit && <button className={btn(SECONDARY)} onClick={() => removeOne(s)} aria-label="Remove score"><Trash2 className="w-3.5 h-3.5" /></button>}
                </div>
              </div>
              <p className="text-slate-600">{s.summary}</p>
              <div className="flex flex-wrap gap-1">
                {s.matchedSkills.map((k) => <span key={`m${k}`} className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px]">✓ {k}</span>)}
                {s.missingSkills.map((k) => <span key={`x${k}`} className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 text-[11px]">✕ {k}</span>)}
              </div>
              {open === s._id && (
                <div className="grid sm:grid-cols-2 gap-3 border-t border-slate-100 pt-2">
                  <div><p className="font-bold text-emerald-800">Strengths</p><ul className="list-disc pl-5 text-slate-700">{s.strengths.map((x, j) => <li key={j}>{x}</li>)}</ul></div>
                  <div><p className="font-bold text-rose-800">Gaps</p><ul className="list-disc pl-5 text-slate-700">{s.gaps.map((x, j) => <li key={j}>{x}</li>)}</ul></div>
                  <p className="sm:col-span-2 text-[11px] text-slate-500">
                    Experience: {s.experienceFit}{s.method === 'AI' && s.keywordScore !== undefined ? ` · Keyword match check: ${s.keywordScore}/100` : ''} · Scored by {s.screenedBy} on {s.screenedAt.slice(0, 10)}
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
