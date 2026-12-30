import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

export interface NewEmployee {
  firstName: string; lastName: string; phone: string; department: string; designation: string; joiningDate: string;
  workEmail?: string; personalEmail?: string; employeeCode?: string; panNumber?: string; aadhaarNumber?: string;
  reportingManagerId?: string; status?: string; probationMonths?: number; annualSalary?: number; gender?: string; dob?: string;
  bankInfo?: Record<string, string>; [k: string]: unknown;
}

export class EmployeeClient extends BaseClient {
  list(q?: Query): Promise<APIResponse> { return this.get('employees', q); }
  directory(q?: Query): Promise<APIResponse> { return this.get('employees/directory', q); }
  getById(id: string): Promise<APIResponse> { return this.get(`employees/${encodeURIComponent(id)}`); }
  codeCheck(code?: string): Promise<APIResponse> { return this.get('employees/code-check', { code }); }
  create(data: Partial<NewEmployee>): Promise<APIResponse> { return this.post('employees', data); }
  update(id: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`employees/${encodeURIComponent(id)}`, data); }
  setStatus(id: string, status: string, isActive?: boolean): Promise<APIResponse> {
    return this.patch(`employees/${encodeURIComponent(id)}/status`, { status, ...(isActive === undefined ? {} : { isActive }) });
  }
  requestBankChange(id: string, data: Record<string, unknown>): Promise<APIResponse> {
    return this.post(`employees/${encodeURIComponent(id)}/bank-change`, data);
  }
  reviewBankChange(id: string, decision: 'APPROVED' | 'REJECTED', comment = 'QA automation review'): Promise<APIResponse> {
    return this.post(`employees/${encodeURIComponent(id)}/bank-change/review`, { decision, comment });
  }
  requestPersonalChange(id: string, changes: Record<string, unknown>, proof: { name: string; mimeType: string; buffer: Buffer }): Promise<APIResponse> {
    return this.multipart(`employees/${encodeURIComponent(id)}/personal-change`, { changes: JSON.stringify(changes), proof });
  }
}
