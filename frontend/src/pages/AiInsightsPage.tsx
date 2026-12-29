import React, { useEffect, useState } from 'react';
import { Sparkles, Search, UserRoundSearch } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { aiService, PeopleSignal, ReportAnswer } from '../services/aiService';
import { errMsg } from '../components/common/ui';
import { canWriteMaster } from '../utils/access';

const msgOf = (e: unknown, fallback: string) => { const m = errMsg(e); return m && 'text' in m ? m.text.join(' ') : fallback; };
const EXAMPLES = ['Headcount by department', 'Who joined last month?', 'Leave taken this financial year', 'Attrition this year'];
const cell = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Ask a report question in plain words. The answer is the matching standard report, run with your own access. */
const AskReports: React.FC = () => {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<ReportAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ask = async (question = q) => {
    if (question.trim().length < 3) return;
    setQ(question); setBusy(true); setError('');
    try { setRes(await aiService.askReports(question.trim())); } catch (e) { setError(msgOf(e, 'Could not answer right now.')); setRes(null); } finally { setBusy(false); }
  };
  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3" aria-labelledby="ask-h">
      <h2 id="ask-h" className="text-sm font-semibold text-navy flex items-center gap-2"><Search className="w-4 h-4" aria-hidden="true" /> Ask your reports</h2>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} placeholder="e.g. How many people joined in each department this year?" aria-label="Your question"
          className="flex-1 text-sm p-2.5 border border-slate-200 rounded-xl" />
        <button type="submit" disabled={busy || q.trim().length < 3} className="px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold disabled:opacity-50 cursor-pointer">{busy ? 'Finding…' : 'Ask'}</button>
      </form>
      <div className="flex flex-wrap gap-1.5">
        {EXAMPLES.map((x) => <button key={x} type="button" onClick={() => ask(x)} className="text-[11px] px-2 py-1 rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer">{x}</button>)}
      </div>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {res && (
        <div className="space-y-2 text-xs">
          <p className="text-slate-700"><b>{res.title}</b>{Object.keys(res.filters).length > 0 && <span className="text-slate-500"> · {Object.entries(res.filters).map(([k, v]) => `${k}: ${v}`).join(', ')}</span>}</p>
          <p className="text-slate-600">{res.explanation}</p>
          {res.rows.length === 0 ? <p className="text-slate-500">The report has no rows for this.</p> : (
            <div className="overflow-x-auto max-h-[28rem] border border-slate-100 rounded-lg">
              <table className="w-full">
                <thead className="bg-slate-50 sticky top-0"><tr>{res.columns.map((c) => <th key={c.key} className="text-left px-2 py-1.5 font-semibold text-slate-600 whitespace-nowrap">{c.label}</th>)}</tr></thead>
                <tbody>{res.rows.map((r, i) => <tr key={i} className="border-t border-slate-100">{res.columns.map((c) => <td key={c.key} className="px-2 py-1 whitespace-nowrap">{cell(r[c.key])}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
          {res.totalRows > res.rows.length && <p className="text-slate-500">Showing {res.rows.length} of {res.totalRows} rows. Open Reports for the full list and export.</p>}
          <p className="text-[11px] text-slate-400">{res.source === 'AI' ? 'AI picked the report; the figures come straight from the report.' : 'Picked by matching words in your question.'}</p>
        </div>
      )}
    </section>
  );
};

/** HR only: people who might need a conversation. Patterns, not judgements. */
const PeopleSignals: React.FC = () => {
  const [res, setRes] = useState<{ people: PeopleSignal[]; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true); setError('');
    try { setRes(await aiService.peopleSignals()); } catch (e) { setError(msgOf(e, 'Could not load right now.')); } finally { setBusy(false); }
  };
  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3" aria-labelledby="sig-h">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <h2 id="sig-h" className="text-sm font-semibold text-navy flex items-center gap-2"><UserRoundSearch className="w-4 h-4" aria-hidden="true" /> People who may need a check-in</h2>
        <button type="button" onClick={run} disabled={busy} className="px-3 py-1.5 rounded-xl border border-violet-200 bg-violet-50 text-violet-800 text-xs font-semibold disabled:opacity-50 cursor-pointer">{busy ? 'Looking…' : res ? 'Refresh' : 'Show'}</button>
      </div>
      <p className="text-xs text-slate-500">Looks at leave patterns, late marks, absences, time since the last salary revision and ratings. Only HR sees this.</p>
      {error && <p className="text-xs text-red-700">{error}</p>}
      {res && (
        <>
          {res.people.length === 0 ? <p className="text-xs text-emerald-700">No one stands out right now.</p> : (
            <ul className="divide-y divide-slate-100 text-xs">
              {res.people.map((p) => (
                <li key={p.employeeId} className="py-2">
                  <p className="font-semibold text-slate-900">{p.employeeName} <span className="text-slate-400 font-normal">{p.employeeCode} · {p.department}</span></p>
                  <ul className="list-disc pl-5 text-slate-700">{p.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                </li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-slate-500">{res.note}</p>
        </>
      )}
    </section>
  );
};

export const AiInsightsPage: React.FC = () => {
  const { user } = useAuth();
  const [aiOn, setAiOn] = useState<boolean | null>(null);
  useEffect(() => { aiService.available().then(setAiOn).catch(() => setAiOn(false)); }, []);
  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex items-center gap-2">
        <Sparkles className="w-5 h-5 text-violet-600" aria-hidden="true" />
        <h1 className="text-lg font-bold text-navy">AI Insights</h1>
      </div>
      {aiOn === false && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">The AI service is not set up, so answers below are worked out by simple rules.</p>}
      <AskReports />
      {canWriteMaster(user?.role) && <PeopleSignals />}
    </div>
  );
};

export default AiInsightsPage;
