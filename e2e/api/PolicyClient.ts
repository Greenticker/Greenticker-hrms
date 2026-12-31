import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';
import type { UploadFile } from './DocumentClient';

const id = (v: string) => encodeURIComponent(v);

/** /policies/* (draft → approval → publish, versions, acknowledgements, view-only files). Endpoints only. */
export class PolicyClient extends BaseClient {
  list(status?: string): Promise<APIResponse> { return this.get('policies', { status }); }
  pendingCount(): Promise<APIResponse> { return this.get('policies/pending-count'); }
  one(policyId: string): Promise<APIResponse> { return this.get(`policies/${id(policyId)}`); }
  acknowledge(policyId: string, signature = 'QA automation'): Promise<APIResponse> { return this.post(`policies/${id(policyId)}/acknowledge`, { signature }); }
  create(data: Record<string, unknown>, file?: UploadFile): Promise<APIResponse> {
    if (!file) return this.post('policies', data);
    const form: Record<string, any> = { policyPdf: file };
    for (const [k, v] of Object.entries(data)) form[k] = Array.isArray(v) ? v.join(',') : String(v);
    return this.multipart('policies', form);
  }
  edit(policyId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`policies/${id(policyId)}`, data); }
  submit(policyId: string): Promise<APIResponse> { return this.post(`policies/${id(policyId)}/submit`); }
  approve(policyId: string, decision: 'APPROVED' | 'REJECTED' = 'APPROVED', comment?: string): Promise<APIResponse> {
    return this.post(`policies/${id(policyId)}/approve`, { decision, comment });
  }
  newVersion(policyId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`policies/${id(policyId)}/new-version`, data); }
  remove(policyId: string): Promise<APIResponse> { return this.del(`policies/${id(policyId)}`); }
  file(policyId: string, download = false): Promise<APIResponse> { return this.get(`policies/${id(policyId)}/file`, { download }); }
  acknowledgements(policyId: string): Promise<APIResponse> { return this.get(`policies/${id(policyId)}/acknowledgements`); }
  editAck(policyId: string, ackId: string): Promise<APIResponse> { return this.put(`policies/${id(policyId)}/acknowledgements/${id(ackId)}`, { acknowledgedAt: '2020-01-01' }); }
  deleteAck(policyId: string, ackId: string): Promise<APIResponse> { return this.del(`policies/${id(policyId)}/acknowledgements/${id(ackId)}`); }
}
