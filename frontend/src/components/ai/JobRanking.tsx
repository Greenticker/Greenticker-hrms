import React, { useEffect, useState } from 'react';
import { ListOrdered } from 'lucide-react';
import { aiService, CandidateRank } from '../../services/aiService';
import { errMsg } from '../common/ui';

/** Recruiters: order a job's candidates by how well their resume matches the job's skills. A starting point for screening, not a decision. */
export const JobRanking: React.FC<{ jobId: string }> = ({ jobId }) => {
  const [res, setRes] = useState<{ title: string; skills: string[]; candidates: CandidateRank[]; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setRes(null); setError(''); }, [jobId]);
  const run = async () => {
    setBusy(true);
    setError('');
    try { setRes(await aiService.rankCandidates(jobId)); } catch (e) { const m = errMsg(e); setError(m && 'text' in m ? m.text.join(' ') : 'Could not rank right now.'); } finally { setBusy(false); }
  };
  return (
    <div className="bg-white p-4 rounded-2xl border border-slate-200 text-xs space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={run} disabled={busy} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600 text-white font-semibold disabled:opacity-50 cursor-pointer">
          <ListOrdered className="w-3.5 h-3.5" aria-hidden="true" />{busy ? 'Ranking…' : res ? 'Rank again' : 'Rank candidates for this job'}
        </button>
        {res && <span className="text-slate-500">Skills looked for: {res.skills.join(', ') || 'none listed on the job'}</span>}
        {error && <span className="text-red-700">{error}</span>}
      </div>
      {res && (
        <>
          {res.candidates.length === 0 ? <p className="text-slate-500">No active candidates for this job.</p> : (
            <table className="w-full">
              <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2">#</th><th className="pr-2">Candidate</th><th className="pr-2">Match</th><th className="pr-2">Has</th><th>Missing</th></tr></thead>
              <tbody>
                {res.candidates.map((c, i) => (
                  <tr key={c.candidateId} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-2">{i + 1}</td>
                    <td className="pr-2 font-semibold whitespace-nowrap">{c.name}</td>
                    <td className="pr-2">{c.score}%</td>
                    <td className="pr-2 text-emerald-700">{c.matched.join(', ') || '–'}</td>
                    <td className="text-amber-800">{c.missing.join(', ') || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="text-[11px] text-slate-500">{res.note}</p>
        </>
      )}
    </div>
  );
};
