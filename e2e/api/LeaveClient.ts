import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);

/** /leave/*, /holidays and the payroll inputs leave feeds into. Endpoints only. */
export class LeaveClient extends BaseClient {
  types(): Promise<APIResponse> { return this.get('leave/types'); }
  saveType(data: Record<string, unknown>, typeId?: string): Promise<APIResponse> {
    return typeId ? this.put(`leave/types/${id(typeId)}`, data) : this.post('leave/types', data);
  }
  balance(employeeId?: string): Promise<APIResponse> { return this.get('leave/balance', { employeeId }); }
  requests(q?: Query): Promise<APIResponse> { return this.get('leave/requests', q); }
  request(leaveId: string): Promise<APIResponse> { return this.get(`leave/requests/${id(leaveId)}`); }
  calendar(month?: string): Promise<APIResponse> { return this.get('leave/calendar', { month }); }
  apply(data: Record<string, unknown>): Promise<APIResponse> { return this.post('leave/apply', data); }
  decide(leaveId: string, status: 'APPROVED' | 'REJECTED' | 'CANCELLED' | string, comment?: string): Promise<APIResponse> {
    return this.put(`leave/${id(leaveId)}/status`, { status, comment });
  }
  edit(leaveId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`leave/requests/${id(leaveId)}`, data); }
  setDelegate(data: Record<string, unknown>): Promise<APIResponse> { return this.put('leave/delegate', data); }
  delegate(): Promise<APIResponse> { return this.get('leave/delegate'); }
  adjust(employeeId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`leave/balance/${id(employeeId)}/adjust`, data); }
  adjustments(employeeId?: string): Promise<APIResponse> { return this.get('leave/adjustments', { employeeId }); }
  yearEnd(data: Record<string, unknown>): Promise<APIResponse> { return this.post('leave/year-end', data); }

  holidays(q?: Query): Promise<APIResponse> { return this.get('holidays', q); }
  createHoliday(data: Record<string, unknown>): Promise<APIResponse> { return this.post('holidays', data); }
  deleteHoliday(holidayId: string): Promise<APIResponse> { return this.del(`holidays/${id(holidayId)}`); }

  payrollInputs(month: string): Promise<APIResponse> { return this.get('payroll/inputs', { month }); }
}
