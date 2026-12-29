import React, { useEffect, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { api } from '../../services/api';
import { apiErrorMessages } from '../../utils/access';
import { autopilotService, TeamOverlap } from '../../services/autopilotService';

export interface AssistantAction {
  kind: 'APPLY_LEAVE' | 'EMAIL_PAYSLIP' | 'RAISE_TICKET' | 'REGULARISE';
  params: Record<string, any>;
  summary: string;
  options?: { leaveTypes?: { code: string; name: string }[] };
}

const inp = 'w-full mt-0.5 p-1.5 border border-slate-200 rounded-lg text-xs bg-white';

/** The assistant's proposal, editable, done only when the person presses Confirm (through the same endpoint as the normal screen). */
export const AssistantActionCard: React.FC<{ action: AssistantAction; onDone: (text: string, ok: boolean) => void }> = ({ action, onDone }) => {
  const [p, setP] = useState<Record<string, any>>(action.params);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clash, setClash] = useState<TeamOverlap | null>(null);
  const set = (k: string, v: unknown) => setP((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (action.kind !== 'APPLY_LEAVE' || !p.startDate || !p.endDate) return;
    autopilotService.teamOverlap(p.startDate, p.endDate).then(setClash).catch(() => setClash(null));
  }, [action.kind, p.startDate, p.endDate]);

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      if (action.kind === 'APPLY_LEAVE') {
        await api.post('/leave/apply', { leaveType: p.leaveType, startDate: p.startDate, endDate: p.isHalfDay ? p.startDate : p.endDate, isHalfDay: !!p.isHalfDay,
          halfDaySession: p.isHalfDay ? 'FIRST_HALF' : undefined, reason: p.reason });
        onDone(`Done: leave applied from ${p.startDate}${p.endDate !== p.startDate && !p.isHalfDay ? ` to ${p.endDate}` : ''}. Your approver has been told.`, true);
      } else if (action.kind === 'EMAIL_PAYSLIP') {
        const r = await api.post<{ message: string }>('/ai/actions/email-payslip', { month: p.month });
        onDone(r.message, true);
      } else if (action.kind === 'RAISE_TICKET') {
        const r = await api.post<{ acknowledgement: string }>('/helpdesk/tickets', { category: p.category, priority: p.priority, subject: p.subject, description: p.description });
        onDone(r.acknowledgement || 'Ticket raised.', true);
      } else {
        await api.post('/attendance/requests', { kind: 'REGULARIZATION', date: p.date, checkInTime: p.checkInTime, checkOutTime: p.checkOutTime, reason: p.reason });
        onDone(`Done: regularisation for ${p.date} sent for approval.`, true);
      }
    } catch (e) {
      setError(apiErrorMessages(e).join(' '));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2.5 pt-2.5 border-t border-indigo-200/80 space-y-2 text-[11px]">
      {action.kind === 'APPLY_LEAVE' && (
        <>
          <label className="block">Leave type
            <select className={inp} value={p.leaveType} onChange={(e) => set('leaveType', e.target.value)}>
              {(action.options?.leaveTypes || []).map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label>From<input type="date" className={inp} value={p.startDate} onChange={(e) => set('startDate', e.target.value)} /></label>
            <label>To<input type="date" className={inp} value={p.endDate} disabled={!!p.isHalfDay} onChange={(e) => set('endDate', e.target.value)} /></label>
          </div>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={!!p.isHalfDay} onChange={(e) => set('isHalfDay', e.target.checked)} /> Half day</label>
          <label className="block">Reason<input className={inp} value={p.reason} onChange={(e) => set('reason', e.target.value)} /></label>
          {clash && clash.people.length > 0 && (
            <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-1.5">
              Also away then: {clash.people.map((x) => x.employeeName + (x.isManager ? ' (your manager)' : '')).join(', ')}.
            </p>
          )}
        </>
      )}
      {action.kind === 'EMAIL_PAYSLIP' && <p>Month: <b>{p.month}</b>. It goes to the email address on your login.</p>}
      {action.kind === 'RAISE_TICKET' && (
        <>
          <p>Category: <b>{String(p.category).toLowerCase()}</b></p>
          <label className="block">Subject<input className={inp} value={p.subject} onChange={(e) => set('subject', e.target.value)} /></label>
          <label className="block">Description<textarea rows={3} className={inp} value={p.description} onChange={(e) => set('description', e.target.value)} /></label>
          <label className="block">Priority
            <select className={inp} value={p.priority} onChange={(e) => set('priority', e.target.value)}>
              {['HIGH', 'MEDIUM', 'LOW'].map((x) => <option key={x}>{x}</option>)}
            </select>
          </label>
        </>
      )}
      {action.kind === 'REGULARISE' && (
        <>
          <label className="block">Date<input type="date" className={inp} value={p.date} onChange={(e) => set('date', e.target.value)} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label>Check-in<input type="time" className={inp} value={p.checkInTime} onChange={(e) => set('checkInTime', e.target.value)} /></label>
            <label>Check-out<input type="time" className={inp} value={p.checkOutTime} onChange={(e) => set('checkOutTime', e.target.value)} /></label>
          </div>
          <label className="block">Reason<input className={inp} value={p.reason} onChange={(e) => set('reason', e.target.value)} /></label>
        </>
      )}
      {error && <p className="text-rose-700">{error}</p>}
      <div className="flex gap-1.5">
        <button type="button" disabled={busy} onClick={confirm}
          className="flex-1 py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />{busy ? 'Working…' : 'Confirm'}
        </button>
        <button type="button" disabled={busy} onClick={() => onDone('Okay, I have not done anything.', false)}
          className="py-1.5 px-3 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1 cursor-pointer">
          <X className="w-3.5 h-3.5" aria-hidden="true" />Cancel
        </button>
      </div>
    </div>
  );
};
