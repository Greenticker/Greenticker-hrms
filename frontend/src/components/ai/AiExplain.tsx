import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { AiPoints } from '../../services/aiService';
import { errMsg } from '../common/ui';
import { Btn } from '../payroll/ui';

/** "Explain this ..." button that shows a short plain-language explanation, and says where it came from. */
export const AiExplain: React.FC<{ label: string; load: () => Promise<AiPoints>; className?: string; heading?: string; aiNote?: string; rulesNote?: string }> = ({
  label, load, className = '', heading = 'In plain words', aiNote = 'Written by AI from your figures; the figures above are what counts.', rulesNote = 'Worked out from your figures.',
}) => {
  const [res, setRes] = useState<AiPoints | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      setRes(await load());
    } catch (e) {
      const m = errMsg(e);
      setError(m && 'text' in m ? m.text.join(' ') : 'Could not explain this right now.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`print:hidden ${className}`}>
      {!res && <Btn small tone="secondary" icon={Sparkles} onClick={run} disabled={busy}>{busy ? 'Explaining…' : label}</Btn>}
      {error && <p className="text-xs text-red-700 mt-2">{error}</p>}
      {res && (
        <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3 text-sm text-slate-800">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-violet-800 mb-1.5"><Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> {heading}</p>
          <ul className="list-disc pl-5 space-y-1">{res.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
          <p className="text-[11px] text-slate-500 mt-2">
            {res.source === 'AI' ? aiNote : rulesNote}
          </p>
        </div>
      )}
    </div>
  );
};
