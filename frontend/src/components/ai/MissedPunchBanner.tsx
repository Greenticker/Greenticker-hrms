import React, { useEffect, useState } from 'react';
import { AlarmClockOff } from 'lucide-react';
import { api } from '../../services/api';
import { apiErrorMessages } from '../../utils/access';
import { autopilotService, MissedPunch } from '../../services/autopilotService';

/** Days in the last two weeks with a missed check-out or no attendance: fix each with one tap (sent to the manager like any regularisation). */
export const MissedPunchBanner: React.FC<{ onSent?: () => void }> = ({ onSent }) => {
  const [days, setDays] = useState<MissedPunch[]>([]);
  const [times, setTimes] = useState<Record<string, { in: string; out: string }>>({});
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => autopilotService.missedPunches().then((r) => {
    setDays(r.days);
    setTimes(Object.fromEntries(r.days.map((d) => [d.date, { in: d.checkInTime || '09:30', out: '18:30' }])));
  }).catch(() => setDays([]));
  useEffect(() => { load(); }, []);
  if (!days.length && !msg) return null;
  const send = async (d: MissedPunch) => {
    setBusy(d.date);
    setMsg(null);
    try {
      await api.post('/attendance/requests', { kind: 'REGULARIZATION', date: d.date, checkInTime: times[d.date].in, checkOutTime: times[d.date].out,
        reason: d.kind === 'MISSED_CHECK_OUT' ? 'Missed check-out' : 'Missed punch (worked that day)' });
      setMsg({ ok: true, text: `Regularisation for ${d.date} sent to your manager.` });
      load();
      onSent?.();
    } catch (e) {
      setMsg({ ok: false, text: apiErrorMessages(e).join(' ') });
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-2 text-xs" role="region" aria-label="Missed punches">
      <p className="font-semibold text-amber-900 flex items-center gap-1.5"><AlarmClockOff className="w-4 h-4" aria-hidden="true" />
        {days.length ? `Your attendance is incomplete on ${days.length} day${days.length === 1 ? '' : 's'}` : 'Missed punches'}</p>
      {days.map((d) => (
        <div key={d.date} className="flex flex-wrap items-center gap-2">
          <span className="min-w-56 text-amber-950">{d.message}</span>
          <input type="time" aria-label={`Check-in on ${d.date}`} value={times[d.date]?.in || ''} onChange={(e) => setTimes({ ...times, [d.date]: { ...times[d.date], in: e.target.value } })}
            className="p-1 border border-amber-200 rounded-md bg-white" />
          <span>to</span>
          <input type="time" aria-label={`Check-out on ${d.date}`} value={times[d.date]?.out || ''} onChange={(e) => setTimes({ ...times, [d.date]: { ...times[d.date], out: e.target.value } })}
            className="p-1 border border-amber-200 rounded-md bg-white" />
          <button type="button" disabled={busy === d.date} onClick={() => send(d)}
            className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer disabled:opacity-50">
            {busy === d.date ? 'Sending…' : 'Regularise'}
          </button>
        </div>
      ))}
      {msg && <p role="status" className={msg.ok ? 'text-emerald-700' : 'text-rose-700'}>{msg.text}</p>}
    </div>
  );
};
