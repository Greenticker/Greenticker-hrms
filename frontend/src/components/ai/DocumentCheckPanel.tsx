import React, { useState } from 'react';
import { ScanSearch } from 'lucide-react';
import { aiService, DocumentCheck } from '../../services/aiService';
import { errMsg } from '../common/ui';
import { Btn } from '../payroll/ui';

const TONE = { MATCH: 'bg-emerald-100 text-emerald-800', MISMATCH: 'bg-red-100 text-red-800', UNREADABLE: 'bg-slate-100 text-slate-700' };

/** HR: read an uploaded ID / bank / education document and compare it with the employee record. */
export const DocumentCheckPanel: React.FC<{ docId: string; load?: () => Promise<DocumentCheck>; label?: string }> = ({ docId, load, label = 'Check document against the record' }) => {
  const [res, setRes] = useState<DocumentCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try { setRes(await (load ? load() : aiService.checkDocument(docId))); } catch (e) { const m = errMsg(e); setError(m && 'text' in m ? m.text.join(' ') : 'Check failed.'); } finally { setBusy(false); }
  };
  return (
    <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 text-sm space-y-2">
      {!res && <Btn small tone="secondary" icon={ScanSearch} onClick={run} disabled={busy}>{busy ? 'Reading the document…' : label}</Btn>}
      {error && <p className="text-xs text-red-700">{error}</p>}
      {res && (
        <>
          <p className="text-xs font-semibold text-slate-700">Read as: {res.documentType || 'unknown document'}</p>
          <ul className="space-y-1">
            {res.checks.map((c) => (
              <li key={c.label} className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`px-1.5 py-0.5 rounded font-semibold ${TONE[c.status]}`}>{c.status === 'MATCH' ? 'Matches' : c.status === 'MISMATCH' ? 'Does not match' : "Couldn't read"}</span>
                <b>{c.label}</b><span className="text-slate-600">{c.detail}</span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-slate-500">{res.note}</p>
        </>
      )}
    </div>
  );
};
