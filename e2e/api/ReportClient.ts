import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);

/** /reports/*, report schedules, login history and audit reviews. Endpoints only (audit-log reads are in AuditClient). */
export class ReportClient extends BaseClient {
  catalog(): Promise<APIResponse> { return this.get('reports'); }
  run(key: string, q?: Query): Promise<APIResponse> { return this.get(`reports/${id(key)}`, q); }
  export(key: string, q?: Query): Promise<APIResponse> { return this.get(`reports/${id(key)}/export`, q); }
  schedules(): Promise<APIResponse> { return this.get('reports-schedules'); }
  schedule(data: Record<string, unknown>): Promise<APIResponse> { return this.post('reports-schedules', data); }
  runSchedule(scheduleId: string): Promise<APIResponse> { return this.post(`reports-schedules/${id(scheduleId)}/run`); }
  deleteSchedule(scheduleId: string): Promise<APIResponse> { return this.del(`reports-schedules/${id(scheduleId)}`); }
  loginHistory(q?: Query): Promise<APIResponse> { return this.get('audit/login-history', q); }
  reviews(): Promise<APIResponse> { return this.get('audit/reviews'); }
  signReview(from: string, to: string, findings: string): Promise<APIResponse> { return this.post('audit/reviews', { from, to, findings }); }
}
