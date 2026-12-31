import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { Employee, Department, DirectoryEntry, PeersResponse } from '../types/employee';
import { BulkUploadDialog } from '../components/common/BulkUpload';
import { canWriteMaster, canViewAllEmployees } from '../utils/access';
import { employeeService } from '../services/employeeService';
import { getProbationDetails, formatProbationDate } from '../utils/probation';
import { EmployeeFormModal, QuickAddModal } from '../components/EmployeeFormModal';
import { EmployeeFormValues } from '../components/EmployeeFormFields';
import {
  Users,
  Search,
  Filter,
  Plus,
  ChevronRight,
  Mail,
  Phone,
  MapPin,
  Calendar,
  Shield,
  MoreVertical,
  CheckCircle,
  AlertCircle,
  X,
  Clock,
  Upload,
  Layers,
} from 'lucide-react';
import { useStickyState } from '../utils/useStickyState';

const EMPLOYEE_UPLOADS = {
  employees: {
    title: 'New employees',
    menu: 'Create employee records and logins',
    description: 'Every row is checked like the Add Employee form: required fields, valid PAN, Aadhaar and mobile, departments that exist, and no e-mail, PAN or Aadhaar already in use. Employee code is optional: leave it blank for the next free code; a code already used by anyone (including former employees) is refused.',
  },
  'employee-ids': {
    title: 'Statutory IDs',
    menu: 'Set or correct PAN, Aadhaar, UAN and ESI numbers',
    description: 'Fill only the numbers to set or correct; blank cells keep what is on record. Numbers already registered to someone else are refused.',
  },
  'employee-bank': {
    title: 'Salary bank accounts',
    menu: 'Bank change requests for many employees',
    description: 'Each row becomes a bank change request. Payroll keeps using the current account until a different HR user verifies the change on the employee profile.',
  },
} as const;

interface EmployeesPageProps {
  onSelectEmployee: (employeeId: string) => void;
}

export const EmployeesPage: React.FC<EmployeesPageProps> = ({ onSelectEmployee }) => {
  const { user } = useAuth();
  const role = user?.role;
  // HR / admin roles manage the master; other view-all roles (e.g. auditors) read it; managers see
  // their team; everyone else gets the public company directory.
  const isMasterWriter = canWriteMaster(role);
  const seesAll = canViewAllEmployees(role);
  const isManager = role === 'MANAGER';
  const [view, setView] = useStickyState<'master' | 'team' | 'peers' | 'directory'>(
    'employees.view', seesAll ? 'master' : isManager ? 'team' : 'directory'
  );
  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [peers, setPeers] = useState<PeersResponse | null>(null);

  // Bulk import
  const [importKind, setImportKind] = useState<keyof typeof EMPLOYEE_UPLOADS | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [search, setSearch] = useState<string>('');
  const [selectedDept, setSelectedDept] = useState<string>('ALL');
  const [selectedStatus, setSelectedStatus] = useState<string>('ALL');
  const [selectedJobType, setSelectedJobType] = useState<string>('ALL');

  const getJobTypeBadge = (type?: string) => {
    switch (type) {
      case 'INTERN':
        return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">Internship</span>;
      case 'CONTRACT':
        return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Contract</span>;
      case 'PART_TIME':
        return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">Part Time</span>;
      default:
        return <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">Full Time</span>;
    }
  };

  const displayedEmployees = useMemo(() => {
    if (selectedJobType === 'ALL') return employees;
    return employees.filter((e) => e.employmentType === selectedJobType);
  }, [employees, selectedJobType]);
  const shownPeers = useMemo(
    () => (peers?.employees || []).filter((d) => selectedDept === 'ALL' || (d.department || '').toLowerCase() === selectedDept.toLowerCase()),
    [peers, selectedDept],
  );
  const shownCount = view === 'directory' ? directory.length : view === 'peers' ? shownPeers.length : displayedEmployees.length;

  // Probation Custom Modal & Notice State
  const [probationModalEmp, setProbationModalEmp] = useState<Employee | null>(null);
  const [probationMonthsInput, setProbationMonthsInput] = useState<number>(6);
  const [probationNotice, setProbationNotice] = useState<string | null>(null);

  const [isDeptModalOpen, setIsDeptModalOpen] = useState(false);

  // Modal State for Add Employee
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);

  const fetchEmployees = async () => {
    setLoading(true);
    try {
      if (view === 'peers') {
        const [peerRes, deptRes] = await Promise.all([employeeService.getPeers(search), employeeService.getDepartments()]);
        setPeers(peerRes);
        setDepartments(deptRes.departments);
        return;
      }
      if (view === 'directory') {
        const [dirRes, deptRes] = await Promise.all([
          employeeService.getDirectory({ search, department: selectedDept }),
          employeeService.getDepartments(),
        ]);
        setDirectory(dirRes.employees);
        setDepartments(deptRes.departments);
        return;
      }
      const [empRes, deptRes] = await Promise.all([
        employeeService.getEmployees({
          search,
          department: selectedDept,
          status: selectedStatus,
        }),
        employeeService.getDepartments(),
      ]);
      setEmployees(empRes.employees);
      setDepartments(deptRes.departments);
    } catch (err: any) {
      console.error('Failed to load employees:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchEmployees();
  }, [search, selectedDept, selectedStatus, view]);

  const handleCreateEmployee = async (values: EmployeeFormValues) => {
    const { employee, invite } = await employeeService.createEmployee(values as any);
    return { employee, invite };
  };

  const handleDeactivate = async (empId: string, currentStatus: string) => {
    if (!confirm('Are you sure you want to deactivate this employee account?')) return;
    try {
      await employeeService.setEmployeeStatus(empId, currentStatus === 'ACTIVE' ? 'TERMINATED' : 'ACTIVE', false);
      await fetchEmployees();
    } catch (err: any) {
      alert(err.message || 'Error updating status');
    }
  };

  const probationAlerts = useMemo(() => {
    return employees.filter((emp) => {
      if (emp.status !== 'PROBATION') return false;
      const info = getProbationDetails(emp);
      return info.isExpiringSoon || info.isOverdue;
    });
  }, [employees]);

  const handleConfirmPermanent = async (emp: Employee) => {
    try {
      await employeeService.updateProbation(emp._id, { status: 'PERMANENT' });
      setProbationNotice(`${emp.firstName} ${emp.lastName} confirmed as Permanent employee!`);
      await fetchEmployees();
      setTimeout(() => setProbationNotice(null), 4000);
    } catch (err: any) {
      alert(err.message || 'Error updating employee status');
    }
  };

  const handleAdjustProbationMonths = async (emp: Employee, deltaMonths: number) => {
    try {
      const current = emp.probationMonths || 6;
      const newMonths = Math.max(1, current + deltaMonths);
      await employeeService.updateProbation(emp._id, { probationMonths: newMonths });
      setProbationNotice(`Probation duration for ${emp.firstName} ${emp.lastName} adjusted to ${newMonths} months.`);
      await fetchEmployees();
      setTimeout(() => setProbationNotice(null), 4000);
    } catch (err: any) {
      alert(err.message || 'Error adjusting probation period');
    }
  };

  const handleOpenProbationModal = (emp: Employee) => {
    setProbationModalEmp(emp);
    setProbationMonthsInput(emp.probationMonths || 6);
  };

  const handleSaveCustomProbation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!probationModalEmp) return;
    try {
      await employeeService.updateProbation(probationModalEmp._id, {
        probationMonths: probationMonthsInput,
      });
      setProbationNotice(`Probation duration set to ${probationMonthsInput} months for ${probationModalEmp.firstName} ${probationModalEmp.lastName}.`);
      setProbationModalEmp(null);
      await fetchEmployees();
      setTimeout(() => setProbationNotice(null), 4000);
    } catch (err: any) {
      alert(err.message || 'Error updating probation period');
    }
  };

  const handleStatusChange = async (empId: string, newStatus: string) => {
    try {
      await employeeService.setEmployeeStatus(empId, newStatus);
      await fetchEmployees();
    } catch (err: any) {
      alert(err.message || 'Error updating status');
    }
  };

  const getStatusBadge = (emp: Employee) => {
    const status = emp.status;
    if (status === 'PERMANENT' || status === 'ACTIVE') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
          <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
          Permanent
        </span>
      );
    }
    if (status === 'PROBATION') {
      const pInfo = getProbationDetails(emp);
      return (
        <div className="space-y-1">
          <span className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full border ${
            pInfo.isOverdue
              ? 'text-rose-800 bg-rose-50 border-rose-300'
              : pInfo.isExpiringSoon
              ? 'text-amber-900 bg-amber-100 border-amber-300'
              : 'text-amber-800 bg-amber-50 border-amber-200'
          }`}>
            <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            Probation ({pInfo.months} mo)
          </span>
          <span className="text-[10px] text-slate-500 block font-mono">
            Ends: {formatProbationDate(pInfo.endDate)}
            {pInfo.isOverdue ? (
              <strong className="text-rose-600 ml-1 font-bold">(Overdue {Math.abs(pInfo.daysRemaining)}d)</strong>
            ) : pInfo.isExpiringSoon ? (
              <strong className="text-amber-700 ml-1 font-bold">({pInfo.daysRemaining}d left)</strong>
            ) : null}
          </span>
        </div>
      );
    }
    if (status === 'TEMPORARY' || (status as string) === 'CONTRACT') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-1 rounded-full">
          <Calendar className="w-3.5 h-3.5 text-indigo-500" />
          Temporary
        </span>
      );
    }
    if (status === 'TERMINATED') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-full">
          <X className="w-3.5 h-3.5 text-rose-500" />
          Deactivated
        </span>
      );
    }
    return <span className="text-xs text-slate-500">{status}</span>;
  };



  return (
    <div className="space-y-6">
      {/* Header with Title and Role-scoped actions */}
      <div className="bg-primary text-white p-6 rounded-2xl border border-accent/30 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            {view === 'directory' ? 'Employee Directory' : view === 'team' ? 'My Team' : view === 'peers' ? 'Managers on My Level' : 'Employees Management'}
          </h1>
          {view === 'directory' && (
            <p className="text-xs text-slate-200 mt-1">Public contact details of your colleagues.</p>
          )}
          {view === 'peers' && (
            <p className="text-xs text-slate-200 mt-1">
              {peers?.basis === 'REPORTING_MANAGER'
                ? `Managers who, like you, report to ${peers.reportsTo || 'the same manager'}. Work details only.`
                : `Managers in your grade${peers?.level ? ` (${peers.level.code}${peers.level.name ? ` · ${peers.level.name}` : ''})` : ''}. Work details only; pay and personal details stay private.`}
            </p>
          )}
          {view === 'master' && !isMasterWriter && (
            <p className="text-xs text-slate-200 mt-1 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5" /> Read-only access. Bank and identity numbers are masked.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isManager && (
            <div className="flex flex-wrap items-center bg-white/10 rounded-xl p-1 border border-white/20">
              {(['team', 'peers', 'directory'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    view === v ? 'bg-white text-primary' : 'text-white hover:bg-white/10'
                  }`}
                >
                  {v === 'team' ? 'My Team' : v === 'peers' ? 'Same Level' : 'Company Directory'}
                </button>
              ))}
            </div>
          )}
          {isMasterWriter && (
            <details className="relative group">
              <summary className="list-none flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs whitespace-nowrap border border-white/30 [&::-webkit-details-marker]:hidden">
                <Upload className="w-4 h-4" />
                <span>Bulk upload</span>
              </summary>
              <div className="absolute right-0 mt-2 w-72 z-30 bg-white text-slate-800 rounded-xl border border-slate-200 shadow-xl p-1.5">
                {(Object.keys(EMPLOYEE_UPLOADS) as (keyof typeof EMPLOYEE_UPLOADS)[]).map((k) => (
                  <button key={k} type="button"
                    onClick={(e) => { (e.currentTarget.closest('details') as HTMLDetailsElement).open = false; setImportKind(k); }}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-100 cursor-pointer">
                    <span className="block text-xs font-semibold text-slate-900">{EMPLOYEE_UPLOADS[k].title}</span>
                    <span className="block text-[11px] text-slate-500">{EMPLOYEE_UPLOADS[k].menu}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
          {isMasterWriter && (
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs whitespace-nowrap border border-accent"
            >
              <Plus className="w-4 h-4" />
              <span>Add New Employee</span>
            </button>
          )}
        </div>
      </div>

      {/* Probation Action Success Toast Banner */}
      {probationNotice && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 p-4 rounded-xl text-xs font-semibold flex items-center justify-between shadow-2xs animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{probationNotice}</span>
          </div>
          <button onClick={() => setProbationNotice(null)}>
            <X className="w-4 h-4 text-amber-700 hover:text-amber-900 cursor-pointer" />
          </button>
        </div>
      )}

      {/* Probation Review Expiration Alert Banner for HR & Admin */}
      {isMasterWriter && probationAlerts.length > 0 && (
        <div className="bg-amber-50/90 border border-amber-300 rounded-2xl p-5 shadow-xs space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-900 flex items-center justify-center shrink-0">
                <AlertCircle className="w-4 h-4 text-amber-700" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-amber-950">
                  Probation Period Expiration Alerts ({probationAlerts.length} Employee{probationAlerts.length === 1 ? '' : 's'} Due)
                </h3>
                <p className="text-xs text-amber-800 mt-0.5">
                  Initial 6-month probation period is ending soon or overdue. Review employee performance and adjust probation or confirm as Permanent.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            {probationAlerts.map((emp) => {
              const pInfo = getProbationDetails(emp);
              return (
                <div key={emp._id} className="p-3.5 bg-white rounded-xl border border-amber-200 flex flex-col justify-between gap-2 shadow-2xs">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900 text-xs block">{emp.firstName} {emp.lastName} ({emp.employeeCode})</span>
                      <span className="text-[11px] text-slate-500 block">{emp.designation} · {emp.department}</span>
                      <span className="text-[10px] text-slate-400 block font-mono mt-0.5">Joined: {emp.joiningDate} | Ends: {formatProbationDate(pInfo.endDate)}</span>
                    </div>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                      pInfo.isOverdue ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-amber-100 text-amber-900 border-amber-300'
                    }`}>
                      {pInfo.isOverdue ? `Overdue (${Math.abs(pInfo.daysRemaining)}d)` : `${pInfo.daysRemaining} days left`}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100">
                    <button
                      onClick={() => handleConfirmPermanent(emp)}
                      className="flex-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-bold transition cursor-pointer"
                    >
                      Confirm Permanent
                    </button>
                    <button
                      onClick={() => handleAdjustProbationMonths(emp, -1)}
                      className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold cursor-pointer"
                      title="Decrease probation by 1 month"
                    >
                      -1 Mo
                    </button>
                    <button
                      onClick={() => handleAdjustProbationMonths(emp, 1)}
                      className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold cursor-pointer"
                      title="Extend probation by 1 month"
                    >
                      +1 Mo
                    </button>
                    <button
                      onClick={() => handleOpenProbationModal(emp)}
                      className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded text-[11px] font-bold cursor-pointer"
                    >
                      Adjust
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter and Search Bar (Single-line controls with tabular discipline) */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-col md:flex-row items-center justify-between gap-3">
        <div className="w-full md:w-80 relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, ID, email, or role..."
            className="w-full pl-9 pr-4 py-2 text-xs rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-primary/25 transition-colors"
          />
        </div>

        <div className="w-full md:w-auto flex flex-wrap items-center gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 min-w-0">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <span className="font-semibold">Department:</span>
            <select
              value={selectedDept}
              onChange={(e) => setSelectedDept(e.target.value)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none"
            >
              <option value="ALL">All Departments</option>
              {departments.map((d) => (
                <option key={d._id} value={d.name}>
                  {d.name}
                </option>
              ))}
            </select>
            {isMasterWriter && (
              <button
                type="button"
                onClick={() => setIsDeptModalOpen(true)}
                className="px-2 py-1 text-xs font-bold text-indigo-600 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-lg flex items-center gap-1 transition-colors cursor-pointer"
                title="Create New Department"
              >
                <Plus className="w-3 h-3" />
                <span>+ Dept</span>
              </button>
            )}
          </div>

          {(view === 'master' || view === 'team') && (<>
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <span className="font-semibold">Status:</span>
            <select
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none font-medium"
            >
              <option value="ALL">All Statuses</option>
              <option value="PROBATION">Probation</option>
              <option value="PERMANENT">Permanent</option>
              <option value="TEMPORARY">Temporary</option>
              <option value="TERMINATED">Deactivated</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <span className="font-semibold">Job Type:</span>
            <select
              value={selectedJobType}
              onChange={(e) => setSelectedJobType(e.target.value)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none font-medium"
            >
              <option value="ALL">All Job Types</option>
              <option value="FULL_TIME">Full Time</option>
              <option value="INTERN">Internship</option>
              <option value="PART_TIME">Part Time</option>
              <option value="CONTRACT">Contract</option>
            </select>
          </div>
          </>)}

          <span className="text-xs text-slate-400 font-mono tabular-nums ml-auto md:ml-2">
            {shownCount}{' '}
            {shownCount === 1 ? (view === 'peers' ? 'manager' : 'employee') : view === 'peers' ? 'managers' : 'employees'}
          </span>
        </div>
      </div>

      {/* Company directory: public details only (name, department, e-mail, extension) */}
      {view === 'directory' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          {loading ? (
            <div className="py-16 text-center text-xs text-slate-500">
              <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
              Loading directory...
            </div>
          ) : directory.length === 0 ? (
            <div className="py-16 text-center">
              <Users className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <h3 className="text-sm font-bold text-slate-800">No colleagues found</h3>
              <p className="text-xs text-slate-500 mt-1">Try a different name or department.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Department</th>
                    <th className="py-3 px-4">Email</th>
                    <th className="py-3 px-4">Extension</th>
                    <th className="py-3 px-4">Location</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {directory.map((d) => (
                    <tr key={d._id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                            {d.firstName?.[0]}
                            {d.lastName?.[0]}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900">
                              {d.firstName} {d.lastName}
                            </div>
                            <div className="text-[11px] text-slate-500">{d.designation}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700">{d.department || '—'}</td>
                      <td className="py-3 px-4">
                        {d.workEmail ? (
                          <a href={`mailto:${d.workEmail}`} className="text-indigo-700 hover:underline flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5" />
                            {d.workEmail}
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700">
                        {d.extension ? (
                          <span className="flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-slate-400" />
                            {d.extension}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{d.location || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Managers on the same level: work profile, click through to their (work-only) profile */}
      {view === 'peers' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          {loading ? (
            <div className="py-16 text-center text-xs text-slate-500">
              <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
              Loading managers...
            </div>
          ) : shownPeers.length === 0 ? (
            <div className="py-16 text-center">
              <Layers className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <h3 className="text-sm font-bold text-slate-800">No other managers on your level</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                {search || selectedDept !== 'ALL'
                  ? 'Try a different name or department.'
                  : `Managers appear here when they are in the same grade${peers?.level ? ` (${peers.level.code})` : ''} as you. HR sets grades on the employee profile.`}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Manager</th>
                    <th className="py-3 px-4">Department</th>
                    <th className="py-3 px-4">Grade</th>
                    <th className="py-3 px-4">Reports to</th>
                    <th className="py-3 px-4 text-right">Team</th>
                    <th className="py-3 px-4">Contact</th>
                    <th className="py-3 px-4">Location</th>
                    <th className="py-3 px-4" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {shownPeers.map((d) => (
                    <tr key={d._id} className="hover:bg-slate-50/80 cursor-pointer" onClick={() => onSelectEmployee(d._id)}>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-primary/10 text-primary font-bold text-xs flex items-center justify-center shrink-0">
                            {d.firstName?.[0]}
                            {d.lastName?.[0]}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900">{d.firstName} {d.lastName}</div>
                            <div className="text-[11px] text-slate-500">{d.designation}{d.employeeCode ? ` · ${d.employeeCode}` : ''}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {d.department || '—'}
                        {d.subdepartment && <div className="text-[11px] text-slate-400">{d.subdepartment}</div>}
                      </td>
                      <td className="py-3 px-4">
                        {d.grade ? <span className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-700">{d.grade}</span> : '—'}
                      </td>
                      <td className="py-3 px-4 text-slate-700">{d.reportingManagerName || '—'}</td>
                      <td className="py-3 px-4 text-right tabular-nums text-slate-700">{d.directReports} {d.directReports === 1 ? 'direct' : 'directs'}</td>
                      <td className="py-3 px-4">
                        {d.workEmail ? (
                          <a href={`mailto:${d.workEmail}`} onClick={(e) => e.stopPropagation()} className="text-indigo-700 hover:underline flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5" />
                            {d.workEmail}
                          </a>
                        ) : '—'}
                        {d.extension && <div className="text-[11px] text-slate-500 font-mono mt-0.5">Ext. {d.extension}</div>}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{d.location || '—'}</td>
                      <td className="py-3 px-4 text-right"><ChevronRight className="w-4 h-4 text-slate-400 inline" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* High-Density Data Grid */}
      {(view === 'master' || view === 'team') && (
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-xs text-slate-500">
            <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Loading employee directory...
          </div>
        ) : displayedEmployees.length === 0 ? (
          <div className="py-16 text-center">
            <Users className="w-10 h-10 text-slate-300 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-slate-800">No employees found</h3>
            <p className="text-xs text-slate-500 mt-1">
              Try adjusting your search criteria, department, status, or job type filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">Employee</th>
                  <th className="py-3 px-4">Role & Department</th>
                  <th className="py-3 px-4">Reporting Manager</th>
                  <th className="py-3 px-4">Shift & Location</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {displayedEmployees.map((emp) => (
                  <tr
                    key={emp._id}
                    onClick={() => onSelectEmployee(emp._id)}
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                          {emp.firstName[0]}
                          {emp.lastName[0]}
                        </div>
                        <div>
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <span>
                              {emp.firstName} {emp.lastName}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400 font-normal">
                              ({emp.employeeCode})
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-500 truncate block max-w-xs">
                            {emp.workEmail}
                          </span>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="font-medium text-slate-900">{emp.designation}</div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                        <span>
                          {emp.department}
                          {emp.subdepartment && <span className="text-slate-400 font-normal"> · {emp.subdepartment}</span>}
                        </span>
                        {getJobTypeBadge(emp.employmentType)}
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <span className="text-slate-700 font-medium">
                        {emp.reportingManagerName || 'Executive Committee'}
                      </span>
                      {emp.teamRelation && (
                        <span
                          className={`ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                            emp.teamRelation === 'DIRECT'
                              ? 'bg-blue-50 text-blue-700 border-blue-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                          }`}
                        >
                          {emp.teamRelation === 'DIRECT' ? 'Direct' : 'Indirect'}
                        </span>
                      )}
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="text-slate-900">{emp.location}</div>
                      <div className="text-[11px] text-slate-400 font-mono truncate max-w-[140px]">
                        {emp.shift}
                      </div>
                    </td>

                    <td className="py-3.5 px-4">{getStatusBadge(emp)}</td>

                    <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex flex-col sm:flex-row items-end sm:items-center justify-end gap-1.5">
                        {emp.status === 'PROBATION' && isMasterWriter && (
                          <div className="flex items-center gap-1 bg-amber-50/80 p-1 rounded-lg border border-amber-200">
                            <button
                              onClick={() => handleConfirmPermanent(emp)}
                              className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold rounded transition cursor-pointer"
                              title="Promote to Permanent"
                            >
                              Make Permanent
                            </button>
                            <button
                              onClick={() => handleAdjustProbationMonths(emp, -1)}
                              className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-bold rounded border border-slate-200 cursor-pointer"
                              title="Reduce probation by 1 month"
                            >
                              -1 Mo
                            </button>
                            <button
                              onClick={() => handleAdjustProbationMonths(emp, 1)}
                              className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-bold rounded border border-slate-200 cursor-pointer"
                              title="Extend probation by 1 month"
                            >
                              +1 Mo
                            </button>
                          </div>
                        )}

                        <button
                          onClick={() => onSelectEmployee(emp._id)}
                          className="px-2.5 py-1 text-xs font-semibold text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors cursor-pointer"
                        >
                          View Profile
                        </button>

                        {isMasterWriter && (
                          <select
                            value={emp.status === 'ACTIVE' ? 'PERMANENT' : emp.status}
                            onChange={(e) => handleStatusChange(emp._id, e.target.value)}
                            className="text-[11px] font-semibold bg-slate-50 border border-slate-200 rounded px-2 py-1 text-slate-700 focus:outline-none cursor-pointer"
                          >
                            <option value="PROBATION">Probation</option>
                            <option value="PERMANENT">Permanent</option>
                            <option value="TEMPORARY">Temporary</option>
                            <option value="TERMINATED">Deactivated</option>
                          </select>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {/* Modal: Add New Employee (HR / admin roles) */}
      {isAddModalOpen && (
        <EmployeeFormModal
          title="Add New Employee Profile"
          submitLabel="Submit"
          onSubmit={handleCreateEmployee}
          onClose={() => setIsAddModalOpen(false)}
          onDone={() => {
            setIsAddModalOpen(false);
            void fetchEmployees();
          }}
        />
      )}

      {isDeptModalOpen && (
        <QuickAddModal
          kind="department"
          onClose={() => setIsDeptModalOpen(false)}
          onDepartment={(d) => setDepartments((prev) => [...prev, d])}
        />
      )}

      {/* Bulk import employees (HR / admin roles) */}
      {importKind && (
        <BulkUploadDialog
          kind={importKind}
          title={EMPLOYEE_UPLOADS[importKind].title}
          description={EMPLOYEE_UPLOADS[importKind].description}
          options={importKind === 'employees' ? [{ key: 'sendInvites', label: 'E-mail each new employee their account setup link', initial: true }] : []}
          onDone={fetchEmployees}
          onClose={() => setImportKind(null)}
        />
      )}

      {/* Modal: Custom Probation Adjustment */}
      {probationModalEmp && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-600" />
                <h3 className="text-xs font-bold text-slate-900">
                  Adjust Probation Period — {probationModalEmp.firstName} {probationModalEmp.lastName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setProbationModalEmp(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-200 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCustomProbation} className="p-5 space-y-4">
              <div className="p-3 bg-amber-50 border border-amber-200 text-xs text-amber-900 rounded-xl space-y-1">
                <p className="font-bold">Probation Period Summary</p>
                <p className="text-[11px]">Joining Date: <strong className="font-mono">{probationModalEmp.joiningDate}</strong></p>
                <p className="text-[11px]">Current Probation: <strong className="font-mono">{probationModalEmp.probationMonths || 6} Months</strong></p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Set Probation Duration (Months) *</label>
                <div className="flex items-center gap-2 mt-1">
                  <input
                    type="number"
                    required
                    min="1"
                    max="24"
                    value={probationMonthsInput}
                    onChange={(e) => setProbationMonthsInput(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono font-bold focus:outline-none focus:ring-1 focus:ring-primary/25"
                  />
                  <span className="text-xs text-slate-500 shrink-0">Months</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Quick adjust:
                </p>
                <div className="flex items-center gap-1.5 mt-1.5">
                  {[3, 6, 9, 12].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setProbationMonthsInput(m)}
                      className={`px-2.5 py-1 text-xs font-bold rounded-lg border cursor-pointer ${
                        probationMonthsInput === m
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {m} Months
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-3 flex items-center justify-between border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    handleConfirmPermanent(probationModalEmp);
                    setProbationModalEmp(null);
                  }}
                  className="px-3 py-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg transition-colors cursor-pointer"
                >
                  Confirm as Permanent Now
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setProbationModalEmp(null)}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 text-xs font-bold text-white bg-slate-900 hover:bg-primary-hover rounded-lg transition-colors cursor-pointer"
                  >
                    Save Changes
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
