import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckSquare, Square, Users } from 'lucide-react';
import { Employee } from '../../types/employee';
import { lifecycleService } from '../../services/lifecycleService';
import { apiErrorMessages } from '../../utils/access';
import { BulkUploadButton } from '../common/BulkUpload';

import { officeToday } from '../../utils/officeDate';
const NO_MANAGER = 'NONE';
const INACTIVE = ['TERMINATED', 'EXITED', 'INACTIVE'];

const fullName = (e?: Employee) => (e ? `${e.firstName} ${e.lastName}`.trim() : '');

const field = 'w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/25';
const label = 'block text-xs font-semibold text-slate-700 mb-1';

/**
 * Manager-to-manager transfer: choose the manager people move from, who moves, and the new manager.
 * single: one employee; bulk: any number of the manager's direct reports (all ticked to start with),
 * plus an Excel upload for moves across many managers at once.
 * Not a <form>: it sits inside the lifecycle modals' own forms.
 */
export const ManagerTransferForm: React.FC<{
  employees: Employee[];
  mode: 'single' | 'bulk';
  onDone: (message: string) => void;
  onCancel: () => void;
}> = ({ employees, mode, onDone, onCancel }) => {
  const active = useMemo(() => employees.filter((e) => !INACTIVE.includes((e.status || '').toUpperCase())), [employees]);
  const byId = useMemo(() => new Map(employees.map((e) => [e._id, e])), [employees]);

  // Managers = everyone with at least one active direct report
  const managers = useMemo(() => {
    const counts = new Map<string, number>();
    active.forEach((e) => e.reportingManagerId && counts.set(e.reportingManagerId, (counts.get(e.reportingManagerId) || 0) + 1));
    return [...counts.entries()]
      .map(([id, n]) => ({ emp: byId.get(id), n }))
      .filter((m): m is { emp: Employee; n: number } => !!m.emp)
      .sort((a, b) => fullName(a.emp).localeCompare(fullName(b.emp)));
  }, [active, byId]);
  const unmanaged = active.filter((e) => !e.reportingManagerId || !byId.has(e.reportingManagerId)).length;

  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [effectiveDate, setEffectiveDate] = useState(officeToday());
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const team = useMemo(
    () =>
      active
        .filter((e) => (fromId === NO_MANAGER ? !e.reportingManagerId || !byId.has(e.reportingManagerId) : fromId && e.reportingManagerId === fromId))
        .sort((a, b) => fullName(a).localeCompare(fullName(b))),
    [active, byId, fromId],
  );

  // A new "from" manager: bulk ticks the whole team, single starts with nobody picked
  useEffect(() => {
    setSelected(mode === 'bulk' ? team.map((e) => e._id) : []);
    setErrors([]);
  }, [fromId]); // eslint-disable-line react-hooks/exhaustive-deps

  const toOptions = active
    .filter((e) => e._id !== fromId && !selected.includes(e._id))
    .sort((a, b) => fullName(a).localeCompare(fullName(b)));
  const fromName = fromId === NO_MANAGER ? 'No manager' : fullName(byId.get(fromId));
  const toName = fullName(byId.get(toId));

  const toggle = (id: string) =>
    setSelected((prev) => (mode === 'single' ? [id] : prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async () => {
    const problems: string[] = [];
    if (!fromId) problems.push('Select the current manager.');
    if (!selected.length) problems.push(mode === 'single' ? 'Select the employee to move.' : 'Tick at least one employee to move.');
    if (!toId) problems.push('Select the new manager.');
    if (!effectiveDate) problems.push('Give the effective date.');
    if (!reason.trim()) problems.push('Give a reason for the transfer.');
    setErrors(problems);
    if (problems.length) return;

    setBusy(true);
    try {
      const res = await lifecycleService.managerTransfer({
        fromManagerId: fromId,
        toManagerId: toId,
        employeeIds: selected,
        effectiveDate,
        reason: reason.trim(),
        notes: notes.trim() || undefined,
      });
      onDone(`${res.moved} employee${res.moved === 1 ? '' : 's'} moved from ${res.from} to ${res.to}. They and both managers have been e-mailed.`);
    } catch (err) {
      setErrors(apiErrorMessages(err, 'Could not complete the transfer.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {errors.length > 0 && (
        <div role="alert" className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg space-y-0.5">
          {errors.map((e) => (
            <p key={e} className="font-semibold">{e}</p>
          ))}
        </div>
      )}

      {mode === 'bulk' && (
        <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <p className="text-slate-600">
            Moving people between several managers? Fill in the Excel template (one row per employee) and upload it.
          </p>
          <BulkUploadButton
            small
            kind="manager-transfers"
            title="Manager-to-manager transfers"
            buttonLabel="Excel upload"
            description="One row per employee: their current manager, the new manager, the effective date and the reason. Every row is checked before anything is saved."
            onDone={() => onDone('Manager transfers from the Excel upload have been saved.')}
          />
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-3 items-end">
        <div>
          <label className={label} htmlFor="mt-from">From manager *</label>
          <select id="mt-from" value={fromId} onChange={(e) => setFromId(e.target.value)} className={field}>
            <option value="">Select current manager…</option>
            {managers.map(({ emp, n }) => (
              <option key={emp._id} value={emp._id}>
                {fullName(emp)} — {emp.designation} ({n} report{n === 1 ? '' : 's'})
              </option>
            ))}
            {unmanaged > 0 && <option value={NO_MANAGER}>No manager assigned ({unmanaged})</option>}
          </select>
        </div>
        <ArrowRight className="w-4 h-4 text-slate-400 mb-3 hidden sm:block" />
        <div>
          <label className={label} htmlFor="mt-to">To manager *</label>
          <select id="mt-to" value={toId} onChange={(e) => setToId(e.target.value)} className={field} disabled={!fromId}>
            <option value="">Select new manager…</option>
            {toOptions.map((e) => (
              <option key={e._id} value={e._id}>
                {fullName(e)} — {e.designation}
              </option>
            ))}
          </select>
        </div>
      </div>

      {fromId && (
        <div className="border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="font-semibold text-slate-700 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              {mode === 'single' ? 'Employee to move *' : `Employees to move * (${selected.length} of ${team.length})`}
            </span>
            {mode === 'bulk' && team.length > 0 && (
              <button
                type="button"
                onClick={() => setSelected(selected.length === team.length ? [] : team.map((e) => e._id))}
                className="text-primary font-semibold hover:underline cursor-pointer"
              >
                {selected.length === team.length ? 'Clear all' : 'Select all'}
              </button>
            )}
          </div>
          {team.length === 0 ? (
            <p className="p-4 text-center text-slate-400">{fromName} has no active direct reports.</p>
          ) : (
            <ul className="max-h-56 overflow-y-auto divide-y divide-slate-100">
              {team.map((e) => {
                const on = selected.includes(e._id);
                return (
                  <li key={e._id}>
                    <button
                      type="button"
                      onClick={() => toggle(e._id)}
                      aria-pressed={on}
                      className={`w-full px-3 py-2 flex items-center gap-2 text-left cursor-pointer ${on ? 'bg-primary/5' : 'hover:bg-slate-50'}`}
                    >
                      {mode === 'bulk' ? (
                        on ? <CheckSquare className="w-4 h-4 text-primary shrink-0" /> : <Square className="w-4 h-4 text-slate-300 shrink-0" />
                      ) : (
                        <span className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${on ? 'border-primary bg-primary' : 'border-slate-300'}`} />
                      )}
                      <span className="font-semibold text-slate-800">{fullName(e)}</span>
                      <span className="text-slate-400">{e.employeeCode} · {e.designation}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={label} htmlFor="mt-date">Effective date *</label>
          <input id="mt-date" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} className={field} />
        </div>
        <div>
          <label className={label} htmlFor="mt-notes">Notes</label>
          <input id="mt-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Org change memo #12" className={field} />
        </div>
      </div>
      <div>
        <label className={label} htmlFor="mt-reason">Reason *</label>
        <textarea id="mt-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Team restructure" className={field} />
      </div>

      {fromId && toId && selected.length > 0 && (
        <p className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-900">
          {selected.length === 1 ? fullName(byId.get(selected[0])) : `${selected.length} employees`} will move from <b>{fromName}</b> to{' '}
          <b>{toName}</b> on {effectiveDate}. Each employee and both managers get an e-mail.
        </p>
      )}

      <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
        <button type="button" onClick={onCancel} className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer">
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          className="px-5 py-2 bg-slate-900 hover:bg-primary-hover text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          {busy ? 'Moving…' : mode === 'single' ? 'Transfer employee' : `Transfer ${selected.length} employee${selected.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </div>
  );
};
