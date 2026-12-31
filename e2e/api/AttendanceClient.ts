import { APIRequestContext, APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);
type UploadFile = { name: string; mimeType: string; buffer: Buffer };

/** /attendance/*, /shifts and the biometric device endpoints. Endpoints only. */
export class AttendanceClient extends BaseClient {
  constructor(ctx: APIRequestContext) { super(ctx); }
  list(q?: Query): Promise<APIResponse> { return this.get('attendance', q); }
  myMonth(month?: string, employeeId?: string): Promise<APIResponse> { return this.get('attendance/my-month', { month, employeeId }); }
  checkIn(location?: Record<string, unknown>): Promise<APIResponse> { return this.post('attendance/check-in', { location }); }
  checkOut(location?: Record<string, unknown>): Promise<APIResponse> { return this.post('attendance/check-out', { location }); }
  /** HR correction of a record (not for one's own). */
  regularize(recordId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`attendance/${id(recordId)}/regularize`, data); }
  editRecord(recordId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`attendance/${id(recordId)}`, data); }
  settings(): Promise<APIResponse> { return this.get('attendance/settings'); }
  saveSettings(data: Record<string, unknown>): Promise<APIResponse> { return this.put('attendance/settings', data); }
  setPolicyList(list: 'exempt' | 'payroll', changes: { employeeId: string; value: boolean }[]): Promise<APIResponse> {
    return this.put(`attendance/policy-lists/${list}`, { changes });
  }

  // requests: REGULARIZATION | OVERTIME | COMP_OFF
  raise(data: Record<string, unknown>): Promise<APIResponse> { return this.post('attendance/requests', data); }
  requests(scope: 'mine' | 'approvals' | 'team' | 'all' = 'mine', status?: string): Promise<APIResponse> { return this.get('attendance/requests', { scope, status }); }
  decide(reqId: string, decision: string, comment?: string): Promise<APIResponse> { return this.post(`attendance/requests/${id(reqId)}/decide`, { decision, comment }); }

  // month lock / finalise
  locks(): Promise<APIResponse> { return this.get('attendance/locks'); }
  lock(month: string): Promise<APIResponse> { return this.post('attendance/lock', { month }); }
  requestUnlock(month: string, reason?: string): Promise<APIResponse> { return this.post('attendance/unlock-request', { month, reason }); }
  approveUnlock(month: string): Promise<APIResponse> { return this.post(`attendance/unlock/${id(month)}/approve`); }
  summary(month: string): Promise<APIResponse> { return this.get('attendance/summary', { month }); }
  finalize(month: string, dryRun = false): Promise<APIResponse> { return this.post('attendance/finalize', { month, dryRun }); }

  // devices
  devices(): Promise<APIResponse> { return this.get('attendance/devices'); }
  addDevice(data: Record<string, unknown>): Promise<APIResponse> { return this.post('attendance/devices', data); }
  devicePunches(deviceKey: string, punches: { employeeCode: string; timestamp: string }[]): Promise<APIResponse> {
    return this.ctx.post('attendance/device-punches', { data: { punches }, headers: { 'X-Device-Key': deviceKey } });
  }
  uploadPunches(file: UploadFile): Promise<APIResponse> { return this.multipart('attendance/device-punches/upload', { file }); }

  // shifts
  shifts(): Promise<APIResponse> { return this.get('shifts'); }
  createShift(data: Record<string, unknown>): Promise<APIResponse> { return this.post('shifts', data); }
  updateShift(shiftId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`shifts/${id(shiftId)}`, data); }
  bulkAssignShifts(rows: Record<string, unknown>[], dryRun = false): Promise<APIResponse> { return this.post('shifts/bulk-assign', { rows, dryRun }); }
}
