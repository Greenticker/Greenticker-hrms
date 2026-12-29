import React, { useState } from 'react';
import { Sparkles, ScanSearch } from 'lucide-react';
import { aiService, PolicyReview } from '../../services/aiService';
import { errMsg } from '../common/ui';

const msgOf = (e: unknown, fallback: string) => { const m = errMsg(e); return m && 'text' in m ? m.text.join(' ') : fallback; };

/** Policy editor helpers: draft from a few notes, and check the text against the policies already published. */
export const PolicyAiTools: React.FC<{
  title: string; content: string; policyId?: string; policyGroupId?: string;
  onDraft: (content: string, summary: string) => void;
}> = ({ title, content, policyId, policyGroupId, onDraft }) => {
  const [notes, setNotes] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [review, setReview] = useState<PolicyReview | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  const draft = async () => {
    if (content.trim() && !window.confirm('Replace the current policy text with an AI draft?')) return;
    setDrafting(true); setError('');
    try { const r = await aiService.draftPolicy(title, notes); onDraft(r.content, r.summary); setReview(null); } catch (e) { setError(msgOf(e, 'Could not draft right now.')); } finally { setDrafting(false); }
  };
  const check = async () => {
    setChecking(true); setError('');
    try { setReview(await aiService.reviewPolicy({ policyId, policyGroupId, title, content })); } catch (e) { setError(msgOf(e, 'Could not check right now.')); } finally { setChecking(false); }
  };
  const btn = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-violet-200 bg-violet-50 text-violet-800 font-semibold disabled:opacity-50 cursor-pointer';

  return (
    <div className="md:col-span-2 rounded-lg border border-violet-200 p-3 space-y-2">
      <div className="flex flex-wrap gap-2 items-end">
        <label className="flex-1 min-w-60">What should the policy cover? (for the AI draft)
          <input className="w-full mt-1 p-2 border border-slate-200 rounded-lg" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. 2 WFH days a week, manager approval, not in probation" />
        </label>
        <button type="button" className={btn} disabled={drafting || title.trim().length < 3} onClick={draft} title={title.trim().length < 3 ? 'Enter a title first' : undefined}>
          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />{drafting ? 'Drafting…' : 'Draft with AI'}
        </button>
        <button type="button" className={btn} disabled={checking || content.trim().length < 40} onClick={check}>
          <ScanSearch className="w-3.5 h-3.5" aria-hidden="true" />{checking ? 'Checking…' : 'Check against other policies'}
        </button>
      </div>
      {error && <p className="text-red-700">{error}</p>}
      {review && (
        <div className="space-y-1.5">
          {review.summary && <p className="text-slate-700">{review.summary}</p>}
          {review.conflicts.length > 0 && (<><p className="font-semibold text-red-800">Conflicts</p><ul className="list-disc pl-5">{review.conflicts.map((c, i) => <li key={i}><b>{c.policy}:</b> {c.issue}</li>)}</ul></>)}
          {review.gaps.length > 0 && (<><p className="font-semibold text-amber-800">Not covered</p><ul className="list-disc pl-5">{review.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul></>)}
          {review.unclear.length > 0 && (<><p className="font-semibold text-slate-700">Could be read two ways</p><ul className="list-disc pl-5">{review.unclear.map((u, i) => <li key={i}>{u}</li>)}</ul></>)}
          {!review.conflicts.length && !review.gaps.length && !review.unclear.length && <p className="text-emerald-700">No conflicts, gaps or unclear wording found.</p>}
          <p className="text-[11px] text-slate-500">AI review: a second pair of eyes, not legal advice.</p>
        </div>
      )}
    </div>
  );
};
