import React, { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { aiService, PayrollAnomaly } from '../../services/aiService';
import { errMsg } from '../common/ui';
import { Btn } from '../payroll/ui';

/** Before approving: payroll lines that look unusual (big swings, PF missing, paid after leaving, bank changed just before, shared accounts). */
export const PayrollCheck: React.FC<{ month: string }> = ({ month }) => {
  const [res, setRes] = useState<{ anomalies: PayrollAnomaly[]; overview: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setRes(null); setError(''); }, [month]);
  const run = async () => {
    setBusy(true);
    setError('');
    try { setRes(await aiService.payrollAnomalies(month)); } catch (e) { const m = errMsg(e); setError(m && 'text' in m ? m.text.join(' ') : 'Check failed.'); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Btn small tone="secondary" icon={ShieldCheck} onClick={run} disabled={busy}>{busy ? 'Checking…' : res ? 'Check again' : 'Check for anomalies'}</Btn>
        {res && <span className={res.anomalies.length ? 'text-amber-800' : 'text-emerald-700'}>{res.overview}</span>}
        {error && <span className="text-red-700 text-xs">{error}</span>}
      </div>
      {res && res.anomalies.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-left text-slate-500"><th className="py-1 pr-3">Employee</th><th className="pr-3">Check</th><th>Detail</th></tr></thead>
            <tbody>
              {res.anomalies.map((a, i) => (
                <tr key={i} className="border-t border-slate-100 align-top">
                  <td className="py-1.5 pr-3 whitespace-nowrap">{a.employeeName} <span className="text-slate-400">{a.employeeCode}</span></td>
                  <td className="pr-3 whitespace-nowrap"><span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${a.severity === 'HIGH' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}>{a.severity}</span> {a.check}</td>
                  <td className="text-slate-700">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
