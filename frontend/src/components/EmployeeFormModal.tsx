import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Mail, UserPlus, X } from 'lucide-react';
import { CodeStatus, EmployeeFormFields, EmployeeFormValues } from './EmployeeFormFields';
import { api } from '../services/api';
import { employeeService } from '../services/employeeService';
import { onboardingQueueService } from '../services/onboardingQueueService';
import { attendanceService } from '../services/attendanceService';
import { Department, Designation, Employee, Grade, Location, Subdepartment } from '../types/employee';
import { Shift } from '../types/attendance';
import { InviteInfo } from '../types/onboardingQueue';
import { apiErrorMessages } from '../utils/access';

import { officeToday } from '../utils/officeDate';
const INACTIVE = ['TERMINATED', 'EXITED', 'INACTIVE'];

const blankForm = (): EmployeeFormValues => ({
  employeeCode: '',
  firstName: '',
  middleName: '',
  lastName: '',
  workEmail: '',
  personalEmail: '',
  phone: '',
  grade: '',
  department: '',
  subdepartment: '',
  designation: '',
  reportingManagerId: '',
  joiningDate: officeToday(),
  employmentType: 'FULL_TIME',
  status: 'PROBATION',
  probationMonths: 6,
  shift: 'Standard General (09:00 - 18:00)',
  location: '',
  annualSalary: 1200000,
});

type QuickAddKind = 'department' | 'subdepartment' | 'designation';
const QUICK_ADD_LABEL: Record<QuickAddKind, string> = { department: 'Department', subdepartment: 'Sub-Department', designation: 'Designation' };

export interface CreatedEmployee {
  _id: string;
  employeeCode: string;
  firstName: string;
  lastName: string;
}

interface Props {
  title: string;
  subtitle?: string;
  submitLabel: string;
  /** Prefilled values, e.g. from a candidate's offer. */
  initial?: Partial<EmployeeFormValues>;
  /** Saves the employee. A thrown API error is shown in the form. */
  onSubmit: (values: EmployeeFormValues) => Promise<{ employee: CreatedEmployee; invite: InviteInfo }>;
  /** Closed without saving. */
  onClose: () => void;
  /** Closed after the employee was saved and the confirmation was shown. */
  onDone: (employee: CreatedEmployee) => void;
}

/**
 * The one "new employee" window, used by Employee Directory (Add Employee) and Recruitment
 * (Convert to employee). It loads its own dropdown data so both places behave the same.
 */
export const EmployeeFormModal: React.FC<Props> = ({ title, subtitle, submitLabel, initial, onSubmit, onClose, onDone }) => {
  const [created, setCreated] = useState<{ employee: CreatedEmployee; invite: InviteInfo } | null>(null);
  const [values, setValues] = useState<EmployeeFormValues>(() => ({ ...blankForm(), ...initial }));
  const [departments, setDepartments] = useState<Department[]>([]);
  const [subdepartments, setSubdepartments] = useState<Subdepartment[]>([]);
  const [designations, setDesignations] = useState<Designation[]>([]);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [managers, setManagers] = useState<Employee[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [quickAdd, setQuickAdd] = useState<QuickAddKind | null>(null);

  const patch = (p: Partial<EmployeeFormValues>) => setValues((prev) => ({ ...prev, ...p }));

  // Employee code: start with the next free code, and check every change for duplicates as HR types
  type CodeCheck = { suggested: string; code?: string; available?: boolean; problem?: string | null };
  const [codeStatus, setCodeStatus] = useState<CodeStatus>({ state: 'idle' });
  const [suggested, setSuggested] = useState('');
  useEffect(() => {
    api.get<CodeCheck>('/employees/code-check').then((r) => {
      setSuggested(r.suggested);
      setValues((v) => ({ ...v, employeeCode: v.employeeCode || r.suggested }));
    }).catch(() => setCodeStatus({ state: 'bad', message: 'Could not get the next employee code. Type one in.' }));
  }, []);
  useEffect(() => {
    const code = values.employeeCode.trim();
    if (!code) { setCodeStatus({ state: 'idle' }); return; }
    setCodeStatus({ state: 'checking' });
    let stale = false;
    const t = window.setTimeout(() => {
      api.get<CodeCheck>(`/employees/code-check?code=${encodeURIComponent(code)}`).then((r) => {
        if (stale) return;
        setCodeStatus(r.available
          ? { state: 'ok', message: `${r.code} is available${r.code === suggested ? ' (next free code)' : ''}.` }
          : { state: 'bad', message: `${r.problem || 'This code cannot be used.'}${r.suggested ? ` The next free code is ${r.suggested}.` : ''}` });
      }).catch(() => { if (!stale) setCodeStatus({ state: 'idle', message: 'Could not check the code now; it is checked again when you save.' }); });
    }, 350);
    return () => { stale = true; window.clearTimeout(t); };
  }, [values.employeeCode, suggested]);

  useEffect(() => {
    const failed = (what: string) => () => setErrors((prev) => [...prev, `Could not load ${what}. Close this form and try again.`]);
    employeeService.getDepartments().then(({ departments: list }) => {
      setDepartments(list);
      setValues((v) => ({ ...v, department: v.department || list[0]?.name || '' }));
    }).catch(failed('departments'));
    employeeService.getDesignations().then(({ designations: list }) => {
      setDesignations(list);
      setValues((v) => ({ ...v, designation: v.designation || list[0]?.title || '' }));
    }).catch(failed('designations'));
    employeeService.getLocations().then(({ locations: list }) => {
      setLocations(list);
      // An offer's location is free text, so it may not be one of the office locations
      setValues((v) => {
        const match = list.find((l) => l.name.toLowerCase() === v.location.trim().toLowerCase());
        return { ...v, location: (match || list.find((l) => l.isHeadquarters) || list[0])?.name || '' };
      });
    }).catch(failed('locations'));
    employeeService.getSubdepartments().then((r) => setSubdepartments(r.subdepartments)).catch(failed('sub-departments'));
    employeeService.getGrades().then((r) => setGrades(r.grades)).catch(failed('grades'));
    employeeService.getEmployees().then((r) => setManagers(r.employees.filter((e) => !INACTIVE.includes(e.status)))).catch(failed('reporting managers'));
    attendanceService.getShifts().then((r) => setShifts(r.shifts.filter((s) => s.isActive !== false))).catch(failed('shifts'));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (codeStatus.state === 'bad') {
      setErrors([codeStatus.message || 'Choose another employee code.']);
      return;
    }
    if (codeStatus.state === 'checking') {
      setErrors(['Wait a moment: the employee code is still being checked.']);
      return;
    }
    if (!/^\d{10,13}$/.test(values.phone.replace(/[\s\-()+]/g, ''))) {
      setErrors(['Mobile number must have 10 to 13 digits.']);
      return;
    }
    setErrors([]);
    setBusy(true);
    try {
      setCreated(await onSubmit(values));
    } catch (err) {
      setErrors(apiErrorMessages(err, 'Failed to create employee record'));
    } finally {
      setBusy(false);
    }
  };

  if (created) return <CreatedNotice {...created} onDone={() => onDone(created.employee)} />;

  return (
    <>
      <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
        {/* Capped height: only the fields scroll, so the title and buttons always stay visible */}
        <form onSubmit={submit} className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
          <div className="shrink-0 px-5 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50">
            <div className="flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-indigo-600" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">{title}</h3>
                {subtitle && <p className="text-[11px] text-slate-500">{subtitle}</p>}
              </div>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-200 cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
            <EmployeeFormFields
              value={values}
              onChange={patch}
              departments={departments}
              subdepartments={subdepartments}
              designations={designations}
              grades={grades}
              locations={locations}
              shifts={shifts}
              managers={managers}
              onAddDept={() => setQuickAdd('department')}
              onAddSubdept={() => setQuickAdd('subdepartment')}
              onAddDesignation={() => setQuickAdd('designation')}
              codeStatus={codeStatus}
            />
          </div>

          {errors.length > 0 && (
            <ul role="alert" className="shrink-0 max-h-24 overflow-y-auto mx-5 mb-3 py-2 pr-3 pl-7 list-disc bg-rose-50 border border-rose-200 text-xs text-rose-700 rounded-lg space-y-0.5">
              {errors.map((m) => <li key={m}>{m}</li>)}
            </ul>
          )}

          <div className="shrink-0 px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-3">
            <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer">
              Cancel
            </button>
            <button type="submit" disabled={busy || codeStatus.state === 'bad'} className="px-5 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-primary-hover disabled:opacity-50 rounded-lg cursor-pointer">
              {busy ? 'Submitting...' : submitLabel}
            </button>
          </div>
        </form>
      </div>

      {quickAdd && (
        <QuickAddModal
          kind={quickAdd}
          departments={departments}
          department={values.department}
          onClose={() => setQuickAdd(null)}
          onDepartment={(d) => {
            setDepartments((prev) => [...prev, d]);
            patch({ department: d.name, subdepartment: '' });
          }}
          onSubdepartment={(s) => {
            setSubdepartments((prev) => [...prev, s]);
            patch({ department: s.departmentName, subdepartment: s.name });
          }}
          onDesignation={(d) => {
            setDesignations((prev) => [...prev, d]);
            patch({ designation: d.title });
          }}
        />
      )}
    </>
  );
};

/** Shown after saving: whether the invite e-mail really went out, with a way to send it again. */
const CreatedNotice: React.FC<{ employee: CreatedEmployee; invite: InviteInfo; onDone: () => void }> = ({ employee, invite: first, onDone }) => {
  const [invite, setInvite] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sent = invite.emailStatus === 'SENT';

  const resend = async () => {
    setBusy(true);
    setError(null);
    try {
      setInvite((await onboardingQueueService.resendInvite(employee._id)).invite);
    } catch (err: any) {
      setError(err?.message || 'Could not resend the e-mail.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Employee created">
      <div className="w-full max-w-md max-h-[85vh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-slate-200 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 text-emerald-600" />
          <h3 className="text-sm font-bold text-slate-900">Employee created</h3>
        </div>
        <p className="text-xs text-slate-700">
          <strong>{employee.firstName} {employee.lastName}</strong> was added with login ID <strong className="font-mono select-all">{employee.employeeCode}</strong>.
        </p>
        <div role="status" className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${sent ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
          {sent ? <Mail className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <div className="min-w-0 space-y-1">
            {sent ? (
              <p>Welcome e-mail sent to <strong>{invite.sentTo}</strong>. The password setup link in it works for 48 hours.</p>
            ) : (
              <p>
                The welcome e-mail to <strong>{invite.sentTo}</strong> was not sent.{' '}
                {invite.emailStatus === 'SIMULATED' ? 'No e-mail provider is set up.' : 'The e-mail provider did not accept it.'}
              </p>
            )}
            {invite.devInviteLink && <p className="break-all select-all font-mono text-[10px]">{invite.devInviteLink}</p>}
          </div>
        </div>
        {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          {!sent && (
            <button type="button" onClick={resend} disabled={busy} className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer disabled:opacity-50">
              {busy ? 'Sending...' : 'Resend e-mail'}
            </button>
          )}
          <button type="button" onClick={onDone} className="px-5 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-primary-hover rounded-lg cursor-pointer">Done</button>
        </div>
      </div>
    </div>
  );
};

const quickInp = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-primary/25';

/** Small "create new department / sub-department / designation" window. */
export const QuickAddModal: React.FC<{
  kind: QuickAddKind;
  departments?: Department[];
  department?: string;
  onClose: () => void;
  onDepartment?: (d: Department) => void;
  onSubdepartment?: (s: Subdepartment) => void;
  onDesignation?: (d: Designation) => void;
}> = ({ kind, departments = [], department = '', onClose, onDepartment, onSubdepartment, onDesignation }) => {
  const [form, setForm] = useState({ name: '', code: '', level: 'L2', departmentName: department, description: '' });
  const [grades, setGrades] = useState<Grade[]>([]);
  useEffect(() => {
    if (kind === 'designation') employeeService.getGrades().then((r) => setGrades(r.grades)).catch(() => setGrades([]));
  }, [kind]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = QUICK_ADD_LABEL[kind];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    const code = form.code.trim().toUpperCase() || name.slice(0, 4).toUpperCase();
    setError(null);
    setBusy(true);
    try {
      if (kind === 'department') {
        onDepartment?.((await employeeService.createDepartment({ name, code })).department);
      } else if (kind === 'subdepartment') {
        onSubdepartment?.((await employeeService.createSubdepartment({
          name, code, departmentName: form.departmentName, description: form.description.trim() || undefined,
        })).subdepartment);
      } else {
        onDesignation?.((await employeeService.createDesignation({ title: name, code, level: form.level, department })).designation);
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || `Failed to create ${label.toLowerCase()}`);
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`Create new ${label}`}>
      <form onSubmit={submit} className="w-full max-w-md max-h-[85vh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-slate-200 p-5 space-y-3">
        <h3 className="text-xs font-bold text-slate-900">Create New {label}</h3>
        {error && <div role="alert" className="p-2.5 bg-rose-50 border border-rose-200 text-xs text-rose-700 rounded-lg">{error}</div>}
        {kind === 'subdepartment' && (
          <label className="block text-xs font-semibold text-slate-700">
            Parent Department *
            <select required value={form.departmentName} onChange={(e) => setForm({ ...form, departmentName: e.target.value })} className={quickInp}>
              {!departments.some((d) => d.name === form.departmentName) && <option value={form.departmentName}>{form.departmentName}</option>}
              {departments.map((d) => <option key={d._id} value={d.name}>{d.name}</option>)}
            </select>
          </label>
        )}
        <label className="block text-xs font-semibold text-slate-700">
          {kind === 'designation' ? 'Designation Title' : `${label} Name`} *
          <input type="text" required autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={quickInp} />
        </label>
        <label className="block text-xs font-semibold text-slate-700">
          Code (auto-generated if empty)
          <input type="text" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} className={`${quickInp} font-mono uppercase`} />
        </label>
        {kind === 'designation' && (
          <label className="block text-xs font-semibold text-slate-700">
            Grade
            <select value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })} className={quickInp}>
              {grades.length > 0 ? (
                grades.map((g) => <option key={g._id} value={g.code}>{g.code} · {g.name}</option>)
              ) : (
                <>
                  <option value="L1">L1 - Entry</option>
                  <option value="L2">L2 - Associate</option>
                  <option value="L3">L3 - Senior</option>
                  <option value="L4">L4 - Lead</option>
                  <option value="L5">L5 - Director</option>
                </>
              )}
            </select>
          </label>
        )}
        {kind === 'subdepartment' && (
          <label className="block text-xs font-semibold text-slate-700">
            Description (Optional)
            <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={quickInp} />
          </label>
        )}
        <div className="pt-2 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
          <button type="submit" disabled={busy} className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-primary-hover rounded-lg cursor-pointer disabled:opacity-50">
            {busy ? 'Creating...' : `Create ${label}`}
          </button>
        </div>
      </form>
    </div>
  );
};
