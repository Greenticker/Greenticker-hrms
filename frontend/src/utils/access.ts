import { HRMS_ACCESS_MATRIX } from '../types/rbac';

// Official role matrix (Roles PDF). Must match backend/app/auth/module_access.py.
// The legacy ADMIN role is not in the matrix and keeps full access everywhere.
export type ModuleId =
  | 'core_hr' | 'asset' | 'employee_adv_loan' | 'report_analytics' | 'audit_log' | 'ticketing'
  | 'announcements' | 'leave' | 'attendance' | 'self_onboarding' | 'payroll' | 'recruitment'
  | 'performance' | 'learning' | 'insurance' | 'timesheet' | 'exit_mgmt' | 'accounting' | 'expense_claims' | 'policies'
  | 'system_config';

export type AccessLevel = 'READ_WRITE' | 'READ_ONLY' | 'NO_ACCESS';

// The signed-in user's role settings from Admin > Roles (user.roleSettings): module -> access.
// Set by AuthContext. A module without a setting keeps the access the app gives the role by default.
let roleSettings: Partial<Record<ModuleId, AccessLevel>> = {};
export const setRoleSettings = (s: Partial<Record<string, string>> | undefined) => {
  roleSettings = (s || {}) as Partial<Record<ModuleId, AccessLevel>>;
};

/**
 * Does `role` pass a check that lists `roles` for `module`, with the role settings applied?
 * Mirrors module_allows in backend/app/auth/role_sets.py: NO_ACCESS removes the role, READ_ONLY
 * removes it from changes and adds it to views, READ_WRITE adds it. grant=false (approval steps)
 * only ever removes.
 */
export const moduleAllows = (role: string | undefined, roles: readonly string[], module: ModuleId, mode: 'read' | 'write' = 'read', grant = true): boolean => {
  const listed = !!role && roles.includes(role);
  const setting = role ? roleSettings[module] : undefined;
  if (!setting) return listed;
  if (setting === 'NO_ACCESS' || (setting === 'READ_ONLY' && mode === 'write')) return false;
  return listed || grant;
};

/** A role list bound to a module: `.includes(role)` applies the role settings (see moduleAllows). */
export class ModuleRoles extends Array<string> {
  static get [Symbol.species]() { return Array; }
  module!: ModuleId;
  mode!: 'read' | 'write';
  grant!: boolean;
  includes(role: string): boolean {
    return moduleAllows(role, Array.from(this.values()), this.module, this.mode, this.grant);
  }
}
export const moduleRoles = (module: ModuleId, roles: readonly string[], mode: 'read' | 'write' = 'read', grant = true): ModuleRoles => {
  const list = new ModuleRoles();
  list.push(...roles);
  Object.assign(list, { module, mode, grant });
  return list;
};

const accessOf = (role: string | undefined, module: ModuleId): string => {
  if (!role) return 'NO_ACCESS';
  if (role === 'ADMIN') return module === 'payroll' ? 'NO_ACCESS' : 'READ_WRITE';
  // IT role manages company assets only (record, update status, register & depreciation).
  if (role === 'IT') return module === 'asset' ? 'READ_WRITE' : 'NO_ACCESS';
  const item = HRMS_ACCESS_MATRIX.find((m) => m.id === module);
  return (item?.access as Record<string, string> | undefined)?.[role] ?? 'NO_ACCESS';
};

/** May this role change data in the module? (role settings applied) */
export const canWrite = (role: string | undefined, module: ModuleId) =>
  moduleAllows(role, accessOf(role, module) === 'READ_WRITE' && role ? [role] : [], module, 'write');

/** May this role view the module? (role settings applied) */
export const canRead = (role: string | undefined, module: ModuleId) =>
  moduleAllows(role, accessOf(role, module) !== 'NO_ACCESS' && role ? [role] : [], module, 'read');

/** Roles that create / edit employee master data, org masters and employee documents. Mirrors MASTER_WRITE_ROLES in backend/app/auth/employee_access.py. */
export const MASTER_WRITE_ROLES = moduleRoles('core_hr', ['ADMIN', 'SUPER_ADMIN', 'ADMIN_1', 'HR'], 'write');

/** Roles that see the whole employee master (employee:view_all). */
export const VIEW_ALL_EMPLOYEE_ROLES = moduleRoles('core_hr', ['ADMIN', 'SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'FINANCE', 'HR', 'ACCOUNTS', 'AUDITORS', 'IT']);

export const canWriteMaster = (role: string | undefined) => !!role && MASTER_WRITE_ROLES.includes(role);

/** Roles that may only look, never change anything (auditors). The API enforces this too. */
export const isReadOnlyRole = (role: string | undefined) => role === 'AUDITORS';
export const canViewAllEmployees = (role: string | undefined) => !!role && VIEW_ALL_EMPLOYEE_ROLES.includes(role);

/** Readable message from an API error, including the per-field list the backend sends as `errors`. */
export const apiErrorMessages = (err: any, fallback = 'Something went wrong.'): string[] => {
  const list = err?.data?.errors;
  if (Array.isArray(list) && list.length > 0) return list.map(String);
  return [err?.message || fallback];
};
