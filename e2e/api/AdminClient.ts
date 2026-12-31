import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);

/** /admin/* (users, roles and permissions, security settings, integrations, backup) and /rbac. Endpoints only. */
export class AdminClient extends BaseClient {
  settings(): Promise<APIResponse> { return this.get('admin/settings'); }
  publicSettings(): Promise<APIResponse> { return this.get('settings/public'); }
  saveSection(section: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`admin/settings/${id(section)}`, data); }
  testIntegration(name: string): Promise<APIResponse> { return this.post(`admin/integrations/${id(name)}/test`); }
  roles(): Promise<APIResponse> { return this.get('admin/roles'); }
  setPermissions(role: string, data: Record<string, string>): Promise<APIResponse> { return this.put(`admin/roles/${id(role)}/permissions`, data); }
  resetPermissions(role: string): Promise<APIResponse> { return this.post(`admin/roles/${id(role)}/reset`); }
  users(): Promise<APIResponse> { return this.get('admin/users'); }
  createUser(data: Record<string, unknown>): Promise<APIResponse> { return this.post('admin/users', data); }
  changeRole(userId: string, role: string): Promise<APIResponse> { return this.put(`admin/users/${id(userId)}/role`, { role }); }
  approveRole(userId: string, decision: 'APPROVED' | 'REJECTED' = 'APPROVED'): Promise<APIResponse> { return this.post(`admin/users/${id(userId)}/role/approve`, { decision }); }
  setStatus(userId: string, isActive: boolean): Promise<APIResponse> { return this.put(`admin/users/${id(userId)}/status`, { isActive }); }
  unlock(userId: string): Promise<APIResponse> { return this.post(`admin/users/${id(userId)}/unlock`); }
  setMfa(userId: string, enabled: boolean): Promise<APIResponse> { return this.put(`admin/users/${id(userId)}/mfa`, { enabled }); }
  roleConflicts(): Promise<APIResponse> { return this.get('admin/role-conflicts'); }
  backup(): Promise<APIResponse> { return this.get('admin/backup'); }
  restore(data: Record<string, unknown>): Promise<APIResponse> { return this.post('admin/restore', data); }
}
