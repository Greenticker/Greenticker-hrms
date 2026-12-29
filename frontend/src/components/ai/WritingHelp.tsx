import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { aiService, WritingReview } from '../../services/aiService';
import { errMsg } from '../common/ui';

/** Under a review / feedback box: flags vague or biased words, and (with AI) offers a clearer version the writer can take or leave. */
export const WritingHelp: React.FC<{ text: string; kind: 'self' | 'manager' | 'feedback'; onUse: (t: string) => void }> = ({ text, kind, onUse }) => {
  const [res, setRes] = useState<WritingReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try { setRes(await aiService.reviewWriting(text, kind)); } catch (e) { const m = errMsg(e); setError(m && 'text' in m ? m.text.join(' ') : 'Could not check this right now.'); } finally { setBusy(false); }
  };
  return (
    <div className="mt-1.5 text-xs space-y-1.5">
      <button type="button" onClick={run} disabled={busy || text.trim().length < 15}
        className="inline-flex items-center gap-1 text-violet-700 font-semibold disabled:opacity-40 cursor-pointer disabled:cursor-default">
        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />{busy ? 'Checking…' : 'Check my writing'}
      </button>
      {error && <p className="text-red-700">{error}</p>}
      {res && (
        <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-2.5 space-y-1.5">
          {res.flags.length ? (
            <ul className="space-y-0.5">{res.flags.map((f) => <li key={f.phrase}><b>"{f.phrase}"</b> — {f.why}</li>)}</ul>
          ) : <p className="text-emerald-700">No vague or biased wording found.</p>}
          {res.improved && (
            <>
              <p className="font-semibold text-slate-700">A clearer version (fill any [add example]):</p>
              <p className="whitespace-pre-wrap bg-white border border-violet-100 rounded p-2">{res.improved}</p>
              <button type="button" className="text-violet-700 font-semibold underline cursor-pointer" onClick={() => { onUse(res.improved!); setRes(null); }}>Use this version</button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
