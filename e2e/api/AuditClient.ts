import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

export class AuditClient extends BaseClient {
  logs(q?: Query): Promise<APIResponse> { return this.get('audit-logs', q); }
  editLog(id: string): Promise<APIResponse> { return this.put(`audit-logs/${encodeURIComponent(id)}`, { action: 'TAMPERED' }); }
  patchLog(id: string): Promise<APIResponse> { return this.patch(`audit-logs/${encodeURIComponent(id)}`, { action: 'TAMPERED' }); }
  deleteLog(id: string): Promise<APIResponse> { return this.del(`audit-logs/${encodeURIComponent(id)}`); }
  deleteAll(): Promise<APIResponse> { return this.del('audit-logs'); }
}
