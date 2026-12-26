import React from 'react';
import { Plus } from 'lucide-react';
import { Department, Designation, Employee, Grade, Location, Subdepartment, gradeLabel } from '../types/employee';
import { Shift } from '../types/attendance';

/**
 * The fields of EmployeeFormModal. PAN and Aadhaar are not asked here: the new employee enters
 * them during onboarding and they reach the employee record when HR approves it.
 */
export interface EmployeeFormValues {
  /** The login ID. Prefilled with the next free code; must not belong to anyone else. */
  employeeCode: string;
  firstName: string;
  /** Optional. */
  middleName: string;
  lastName: string;
  workEmail: string;
  personalEmail: string;
  phone: string;
  grade: string;
  department: string;
  subdepartment: string;
  designation: string;
  reportingManagerId: string;
  joiningDate: string;
  employmentType: string;
  status: string;
  probationMonths: number;
  shift: string;
  location: string;
  annualSalary: number;
}

interface Props {
  value: EmployeeFormValues;
  onChange: (patch: Partial<EmployeeFormValues>) => void;
  departments: Department[];
  subdepartments: Subdepartment[];
  designations: Designation[];
  grades: Grade[];
  locations: Location[];
  shifts: Shift[];
  managers: Employee[];
  /** When provided, the matching "+ Add" shortcut shows next to the field. */
  onAddDept?: () => void;
  onAddSubdept?: () => void;
  onAddDesignation?: () => void;
  /** Result of the live duplicate check of the employee code. */
  codeStatus?: CodeStatus;
}

export type CodeStatus = { state: 'idle' | 'checking' | 'ok' | 'bad'; message?: string };

const inp = 'mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary/25';

export const EmployeeFormFields: React.FC<Props> = ({
  value, onChange, departments, subdepartments, designations, grades, locations, shifts, managers,
  onAddDept, onAddSubdept, onAddDesignation, codeStatus,
}) => (
  <div className="space-y-3">
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label htmlFor="employee-code" className="block text-xs font-semibold text-slate-700">Employee Code *</label>
        <input id="employee-code" type="text" required value={value.employeeCode} maxLength={20} autoComplete="off" spellCheck={false}
          onChange={(e) => onChange({ employeeCode: e.target.value.toUpperCase().replace(/\s+/g, '') })}
          aria-invalid={codeStatus?.state === 'bad'} aria-describedby="employee-code-status"
          className={`${inp} font-mono uppercase ${codeStatus?.state === 'bad' ? 'border-rose-400 focus:ring-rose-300' : codeStatus?.state === 'ok' ? 'border-emerald-400' : ''}`} placeholder="RHA-045" />
      </div>
      <p id="employee-code-status" role="status" className={`sm:col-span-2 self-end pb-1.5 text-[11px] ${
        codeStatus?.state === 'bad' ? 'text-rose-700 font-semibold' : codeStatus?.state === 'ok' ? 'text-emerald-700 font-semibold' : 'text-slate-500'}`}>
        {codeStatus?.state === 'checking' ? 'Checking the code…' : codeStatus?.message || 'This is the employee\'s login ID. It must not belong to anyone else, past or present.'}
      </p>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">First Name *</label>
        <input type="text" required value={value.firstName} onChange={(e) => onChange({ firstName: e.target.value })} className={inp} placeholder="Liam" />
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Middle Name <span className="font-normal text-slate-500">(optional)</span></label>
        <input type="text" value={value.middleName} onChange={(e) => onChange({ middleName: e.target.value })} className={inp} placeholder="James" />
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Last Name *</label>
        <input type="text" required value={value.lastName} onChange={(e) => onChange({ lastName: e.target.value })} className={inp} placeholder="Morrison" />
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">Work Email</label>
        <input type="email" value={value.workEmail} onChange={(e) => onChange({ workEmail: e.target.value })} className={inp} placeholder="Optional (login ID is the employee code)" />
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Personal Email Address *</label>
        <input type="email" required value={value.personalEmail} onChange={(e) => onChange({ personalEmail: e.target.value })} className={inp} placeholder="rohan.verma@gmail.com" />
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">Mobile Number *</label>
        <input type="tel" required value={value.phone} onChange={(e) => onChange({ phone: e.target.value })} className={inp} placeholder="+91 98452 01948" />
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Joining Date *</label>
        <input type="date" required value={value.joiningDate} onChange={(e) => onChange({ joiningDate: e.target.value })} className={inp} />
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <div className="flex items-center justify-between">
          <label className="block text-xs font-semibold text-slate-700">Department *</label>
          {onAddDept && (
            <button type="button" onClick={onAddDept} className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 cursor-pointer"><Plus className="w-3 h-3" />Add Dept</button>
          )}
        </div>
        <select
          value={value.department}
          onChange={(e) => {
            const newDept = e.target.value;
            const matchingSub = subdepartments.find((s) => s.departmentName === newDept);
            onChange({ department: newDept, subdepartment: matchingSub ? matchingSub.name : '' });
          }}
          className={`${inp} bg-white`}
        >
          {departments.map((d) => <option key={d._id} value={d.name}>{d.name}</option>)}
          {!departments.some((d) => d.name === value.department) && <option value={value.department}>{value.department}</option>}
        </select>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <label className="block text-xs font-semibold text-slate-700">Sub-Department</label>
          {onAddSubdept && (
            <button type="button" onClick={onAddSubdept} className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 cursor-pointer"><Plus className="w-3 h-3" />Add Subdept</button>
          )}
        </div>
        <select value={value.subdepartment} onChange={(e) => onChange({ subdepartment: e.target.value })} className={`${inp} bg-white`}>
          <option value="">None / General</option>
          {subdepartments.filter((s) => !value.department || s.departmentName === value.department).map((s) => <option key={s._id} value={s.name}>{s.name}</option>)}
          {value.subdepartment && !subdepartments.some((s) => s.name === value.subdepartment) && <option value={value.subdepartment}>{value.subdepartment}</option>}
        </select>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <label className="block text-xs font-semibold text-slate-700">Designation *</label>
          {onAddDesignation && (
            <button type="button" onClick={onAddDesignation} className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 cursor-pointer"><Plus className="w-3 h-3" />Add Designation</button>
          )}
        </div>
        <select
          value={value.designation}
          onChange={(e) => {
            // A designation sits in a grade: fill the grade when none has been picked yet
            const level = (designations.find((d) => d.title === e.target.value)?.level || '').split(' ')[0].toUpperCase();
            const grade = !value.grade && grades.some((g) => g.code === level) ? level : value.grade;
            onChange({ designation: e.target.value, grade });
          }}
          className={`${inp} bg-white`}
        >
          {designations.map((d) => <option key={d._id} value={d.title}>{d.title} ({gradeLabel(d.level, grades)})</option>)}
          {!designations.some((d) => d.title === value.designation) && <option value={value.designation}>{value.designation}</option>}
        </select>
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">Reporting Manager</label>
        <select value={value.reportingManagerId} onChange={(e) => onChange({ reportingManagerId: e.target.value })} className={inp}>
          <option value="">Executive Committee (Direct)</option>
          {managers.map((emp) => <option key={emp._id} value={emp._id}>{emp.firstName} {emp.lastName} ({emp.designation})</option>)}
        </select>
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Work Location</label>
        <select value={value.location} onChange={(e) => onChange({ location: e.target.value })} className={`${inp} bg-white`}>
          {locations.map((loc) => <option key={loc._id} value={loc.name}>{loc.name} ({loc.country})</option>)}
          {!locations.some((loc) => loc.name === value.location) && value.location && <option value={value.location}>{value.location}</option>}
        </select>
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">Work Shift *</label>
        <select value={value.shift} onChange={(e) => onChange({ shift: e.target.value })} className={`${inp} font-medium bg-white`}>
          {shifts.map((s) => <option key={s._id} value={`${s.name} (${s.startTime} - ${s.endTime})`}>{s.name} ({s.startTime} - {s.endTime})</option>)}
          {!shifts.some((s) => `${s.name} (${s.startTime} - ${s.endTime})` === value.shift || s.name === value.shift) && <option value={value.shift}>{value.shift}</option>}
        </select>
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Job Type *</label>
        <select value={value.employmentType} onChange={(e) => onChange({ employmentType: e.target.value })} className={`${inp} font-medium`}>
          <option value="FULL_TIME">Full time</option>
          <option value="INTERN">Internship</option>
          <option value="PART_TIME">Part time</option>
          <option value="CONTRACT">Contract</option>
        </select>
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">Initial Employee Status *</label>
        <select value={value.status} onChange={(e) => onChange({ status: e.target.value })} className={`${inp} font-bold`}>
          <option value="PROBATION">Probation (Default)</option>
          <option value="PERMANENT">Permanent</option>
          <option value="TEMPORARY">Temporary</option>
        </select>
      </div>
      {value.status === 'PROBATION' && (
        <div>
          <label className="block text-xs font-semibold text-slate-700">Probation Duration (Months) *</label>
          <input type="number" required min="1" max="24" value={value.probationMonths} onChange={(e) => onChange({ probationMonths: Number(e.target.value) })} className={`${inp} font-mono font-bold`} />
        </div>
      )}
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-700">Grade</label>
        <select value={value.grade} onChange={(e) => onChange({ grade: e.target.value })} className={`${inp} bg-white`}>
          <option value="">Not assigned</option>
          {grades.map((g) => <option key={g._id} value={g.code}>{g.code} · {g.name}</option>)}
        </select>
      </div>
      <div>
        <label className="block text-xs font-semibold text-slate-700">Annual CTC (₹ INR) *</label>
        <input type="number" required min="0" step="1000" value={value.annualSalary} onChange={(e) => onChange({ annualSalary: Number(e.target.value) })} className={`${inp} font-mono tabular-nums`} placeholder="1200000" />
      </div>
    </div>
  </div>
);
