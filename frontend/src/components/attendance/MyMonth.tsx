import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, LogOut, Scale, BookOpen } from 'lucide-react';
import { api } from '../../services/api';
import { officeMonth } from '../../utils/officeDate';

type Day = {
  date: string; weekday: string; kind: string; label?: string; shift: string; shiftStart: string; shiftEnd: string;
  checkIn?: string; checkOut?: string; workedMinutes?: number; overtimeMinutes?: number; shortMinutes?: number;
  lateMinutes?: number; earlyMinutes?: number; isLate?: boolean; regularized?: boolean; workMode?: string;
  leave?: { type: string; status: string; half: boolean }; leaveAt?: LeaveAt | null; regularizationRaised?: boolean; offDay?: string;
};
type LeaveAt = { fullDayAt: string; halfDayAt: string; shiftEndsAt: string; note: string };
type MonthView = {
  month: string;
  days: Day[];
  totals: { workedMinutes: number; expectedMinutes: number; overtimeMinutes: number; shortMinutes: number; balanceMinutes: number;
    lateMarks: number; lateDeductionDays: number; present: number; absent: number; leave: number; halfDays: number; holidays: number; weeklyOffs: number; missedPunches?: number };
  today: { date: string; checkIn?: string; checkOut?: string; leaveAt?: LeaveAt | null } | null;
  rules: { shift: { name: string; startTime: string; endTime: string; breakMinutes: number; graceMinutes: number; lengthMinutes: number };
    graceMinutes: number; lateMarksPerHalfDay: number; lines: string[]; exempt?: boolean; missedPunchDeductionDays?: number };
};

const hm = (mins = 0) => `${Math.floor(Math.abs(mins) / 60)}h ${String(Math.abs(mins) % 60).padStart(2, '0')}m`;
const to12 = (t?: string) => {
  if (!t) return '—';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
const TONE: Record<string, string> = {
  PRESENT: 'bg-emerald-50 border-emerald-200 text-emerald-800',
  WORK_FROM_HOME: 'bg-teal-50 border-teal-200 text-teal-800',
  LATE: 'bg-amber-50 border-amber-300 text-amber-800',
  HALF_DAY: 'bg-orange-50 border-orange-300 text-orange-800',
  ABSENT: 'bg-rose-50 border-rose-200 text-rose-700',
  LEAVE: 'bg-sky-50 border-sky-200 text-sky-800',
  HOLIDAY: 'bg-violet-50 border-violet-200 text-violet-800',
  WEEKLY_OFF: 'bg-slate-100 border-slate-200 text-slate-500',
  WORKED_OFF_DAY: 'bg-indigo-50 border-indigo-200 text-indigo-800',
  MISSED_PUNCH: 'bg-fuchsia-50 border-fuchsia-300 text-fuchsia-800',
  TODAY: 'bg-white border-primary text-slate-800',
  UPCOMING: 'bg-white border-slate-200 text-slate-400',
  NOT_JOINED: 'bg-white border-slate-100 text-slate-300',
};
const LEGEND: [string, string][] = [['PRESENT', 'Present'], ['LATE', 'Late'], ['HALF_DAY', 'Half day'], ['ABSENT', 'Absent'], ['LEAVE', 'Leave'], ['HOLIDAY', 'Holiday'], ['WEEKLY_OFF', 'Weekly off'], ['MISSED_PUNCH', 'Missed punch'], ['WORKED_OFF_DAY', 'Worked on an off day']];

/** The employee's month: calendar, time balance (overtime / short time), when to leave today, and the rules. */
export const MyMonth: React.FC<{ employeeId?: string }> = ({ employeeId }) => {
  const [month, setMonth] = useState(officeMonth());
  const [data, setData] = useState<MonthView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Day | null>(null);
  useEffect(() => {
    setError(null);
    api.get<MonthView>(`/attendance/my-month?month=${month}${employeeId ? `&employeeId=${employeeId}` : ''}`)
      .then((r) => { setData(r); setPicked(r.days.find((d) => d.kind === 'TODAY' || d.leaveAt) || null); })
      .catch((e) => setError(e?.message || 'Could not load attendance.'));
  }, [month, employeeId]);
  if (error) return <p className="text-xs text-rose-700">{error}</p>;
  if (!data) return <p className="text-xs text-slate-500">Loading your month…</p>;
  const t = data.totals;
  const first = new Date(`${data.month}-01T00:00:00`);
  const lead = (first.getDay() + 6) % 7; // Monday first
  const isCurrent = data.month === officeMonth();
  const today = data.today;
  const shift = data.rules.shift;

  return (
    <div className="space-y-4 text-xs">
      {/* Today: when you can leave */}
      {isCurrent && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="p-4 rounded-xl border border-slate-200 bg-white">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" /> Today's shift</p>
            <p className="text-sm font-bold text-slate-900 mt-1">{to12(shift.startTime)} – {to12(shift.endTime)}</p>
            <p className="text-slate-500">{shift.name} · {shift.breakMinutes} min break · {shift.graceMinutes} min grace</p>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 bg-white">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Checked in</p>
            <p className="text-sm font-bold text-slate-900 mt-1">{today?.checkIn ? to12(today.checkIn) : 'Not yet'}</p>
            <p className="text-slate-500">{today?.checkOut ? `Checked out at ${to12(today.checkOut)}` : today?.checkIn ? 'Still on shift' : 'Check in from the Today tab'}</p>
          </div>
          <div className={`p-4 rounded-xl border ${today?.leaveAt && !today.checkOut ? 'border-primary bg-primary-subtle' : 'border-slate-200 bg-white'}`}>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5"><LogOut className="w-3.5 h-3.5" /> You can leave at</p>
            {today?.leaveAt && !today.checkOut ? (
              <>
                <p className="text-lg font-bold text-primary mt-1">{to12(today.leaveAt.fullDayAt)}</p>
                <p className="text-slate-600">for a full day · half day from {to12(today.leaveAt.halfDayAt)}</p>
                <p className="text-[11px] text-slate-500 mt-1">{today.leaveAt.note}</p>
              </>
            ) : <p className="text-slate-500 mt-1">{today?.checkOut ? 'Done for today.' : 'Shown once you check in.'}</p>}
          </div>
        </div>
      )}

      {/* Time balance for the month */}
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mb-3"><Scale className="w-3.5 h-3.5" /> Time balance this month</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            ['Worked', hm(t.workedMinutes), `of ${hm(t.expectedMinutes)} expected`, 'text-slate-900'],
            ['Overtime', hm(t.overtimeMinutes), 'beyond your shift', 'text-emerald-700'],
            ['Short time', hm(t.shortMinutes), 'less than your shift', 'text-rose-700'],
            ['Net balance', `${t.balanceMinutes < 0 ? '−' : '+'}${hm(t.balanceMinutes)}`, t.balanceMinutes < 0 ? 'you owe time' : 'ahead', t.balanceMinutes < 0 ? 'text-rose-700' : 'text-emerald-700'],
            ['Late marks', String(t.lateMarks), `${t.lateDeductionDays ? `${t.lateDeductionDays} day LOP` : `LOP every ${data.rules.lateMarksPerHalfDay}`}`, t.lateMarks ? 'text-amber-700' : 'text-slate-900'],
            ['Days', `${t.present} present`, `${t.leave} leave · ${t.absent} absent${t.missedPunches ? ` · ${t.missedPunches} missed punch${t.missedPunches > 1 ? 'es' : ''}` : ''}`, t.missedPunches ? 'text-fuchsia-700' : 'text-slate-900'],
          ].map(([label, value, sub, tone]) => (
            <div key={label} className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[10px] uppercase font-semibold text-slate-500">{label}</p>
              <p className={`text-sm font-bold font-mono mt-0.5 ${tone}`}>{value}</p>
              <p className="text-[11px] text-slate-500">{sub}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-slate-500 mt-2">Measured against your shift length ({hm(shift.lengthMinutes)} including the break) on days you checked out. Overtime is paid only when approved.</p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_18rem] gap-4 items-start">
        {/* Calendar */}
        <div className="p-4 rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between mb-3">
            <button onClick={() => setMonth(shiftMonth(month, -1))} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer" aria-label="Previous month"><ChevronLeft className="w-4 h-4" /></button>
            <p className="text-sm font-bold text-slate-900">{first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</p>
            <button onClick={() => setMonth(shiftMonth(month, 1))} disabled={isCurrent} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer disabled:opacity-30" aria-label="Next month"><ChevronRight className="w-4 h-4" /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold uppercase text-slate-400 mb-1">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d}>{d}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: lead }).map((_, i) => <div key={`b${i}`} />)}
            {data.days.map((d) => (
              <button key={d.date} onClick={() => setPicked(d)} aria-label={`${d.date}: ${d.label || d.kind}`}
                className={`min-h-14 sm:min-h-16 p-1 rounded-lg border text-left flex flex-col cursor-pointer transition ${TONE[d.kind] || TONE.PRESENT} ${picked?.date === d.date ? 'ring-2 ring-primary' : 'hover:ring-1 hover:ring-slate-300'}`}>
                <span className="text-[11px] font-bold">{Number(d.date.slice(8))}</span>
                {d.checkIn && <span className="hidden sm:block text-[9px] leading-tight font-mono">{d.checkIn}{d.checkOut ? `–${d.checkOut}` : ''}</span>}
                {!!d.overtimeMinutes && <span className="text-[9px] leading-tight font-semibold text-emerald-700">+{hm(d.overtimeMinutes)}</span>}
                {!!d.shortMinutes && <span className="text-[9px] leading-tight font-semibold text-rose-700">−{hm(d.shortMinutes)}</span>}
                {!d.checkIn && ['HOLIDAY', 'LEAVE'].includes(d.kind) && <span className="hidden sm:block text-[9px] leading-tight truncate">{d.label}</span>}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 mt-3">
            {LEGEND.map(([k, l]) => <span key={k} className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${TONE[k]}`}>{l}</span>)}
          </div>
        </div>

        <div className="space-y-4">
          {/* The picked day */}
          <div className="p-4 rounded-xl border border-slate-200 bg-white min-h-32">
            {picked ? (
              <div className="space-y-1.5">
                <p className="font-bold text-slate-900">{new Date(`${picked.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
                <p className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${TONE[picked.kind] || TONE.PRESENT}`}>{picked.label || picked.kind}</p>
                {picked.checkIn && <p>In <b>{to12(picked.checkIn)}</b>{picked.checkOut ? <> · Out <b>{to12(picked.checkOut)}</b></> : ' · not checked out'}</p>}
                <p className="text-slate-500">Shift {to12(picked.shiftStart)} – {to12(picked.shiftEnd)}</p>
                {!!picked.workedMinutes && <p>Worked {hm(picked.workedMinutes)} (break included)</p>}
                {!!picked.overtimeMinutes && <p className="text-emerald-700 font-semibold">Overtime {hm(picked.overtimeMinutes)}</p>}
                {!!picked.shortMinutes && <p className="text-rose-700 font-semibold">Short by {hm(picked.shortMinutes)}</p>}
                {picked.isLate && <p className="text-amber-700">Late by {picked.lateMinutes} min (late mark)</p>}
                {!!picked.earlyMinutes && <p className="text-amber-700">Left {picked.earlyMinutes} min before the shift ended</p>}
                {picked.leaveAt && <p className="text-primary font-semibold">Full day at {to12(picked.leaveAt.fullDayAt)}</p>}
                {picked.leave && <p className="text-sky-700">{picked.leave.type}{picked.leave.half ? ' (half day)' : ''} · {picked.leave.status.toLowerCase()}</p>}
                {picked.regularized && <p className="text-slate-500">Regularized</p>}
                {picked.kind === 'MISSED_PUNCH' && (picked.regularizationRaised
                  ? <p className="text-slate-600">A regularization request is raised for this day; nothing is deducted while it is pending or once it is approved.</p>
                  : !data.rules.exempt && <p className="text-fuchsia-700 font-semibold">One punch is missing. Raise a regularization request (Attendance › My requests) before the month is finalised, otherwise {data.rules.missedPunchDeductionDays === 0.5 ? 'half a day' : 'a day'} of privilege leave is deducted, or loss of pay if you have none left.</p>)}
                {picked.kind === 'WORKED_OFF_DAY' && <p className="text-indigo-700">You can claim comp-off for this day from Attendance › My requests.</p>}
              </div>
            ) : <p className="text-slate-400">Select a day to see its details.</p>}
          </div>
          {/* Rules */}
          <div className="p-4 rounded-xl border border-slate-200 bg-white">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mb-2"><BookOpen className="w-3.5 h-3.5" /> Attendance rules</p>
            <ul className="space-y-1.5 list-disc pl-4 text-slate-700">{data.rules.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          </div>
        </div>
      </div>
    </div>
  );
};
