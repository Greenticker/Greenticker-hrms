import React, { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { autopilotService, TeamOverlap } from '../../services/autopilotService';

/** While applying for leave: who else in the team is away on those dates. */
export const TeamClash: React.FC<{ start: string; end: string }> = ({ start, end }) => {
  const [res, setRes] = useState<TeamOverlap | null>(null);
  useEffect(() => {
    if (!start || !end) return;
    const t = window.setTimeout(() => autopilotService.teamOverlap(start, end).then(setRes).catch(() => setRes(null)), 300);
    return () => window.clearTimeout(t);
  }, [start, end]);
  if (!res || !res.people.length) return null;
  const share = res.teamSize ? Math.round((res.people.length / res.teamSize) * 100) : 0;
  return (
    <div className={`rounded-lg border p-2.5 text-[11px] flex gap-2 ${share >= 30 ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-slate-50 border-slate-200 text-slate-700'}`} role="status">
      <Users className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div>
        <p className="font-semibold">{res.people.length} of your team {res.people.length === 1 ? 'is' : 'are'} also away then{share >= 30 ? ` (${share}% of the team)` : ''}:</p>
        <ul>{res.people.map((p) => (
          <li key={p.employeeId}>{p.employeeName}{p.isManager ? ' (your manager)' : ''}: {p.leaves.map((l) => `${l.from}${l.to !== l.from ? ` to ${l.to}` : ''}${l.status === 'PENDING' ? ' (pending)' : ''}`).join(', ')}</li>
        ))}</ul>
      </div>
    </div>
  );
};
