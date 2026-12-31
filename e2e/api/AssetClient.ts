import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);

/** /assets/* (asset master, requests, issue / return / transfer, damage, recovery, write-off, depreciation). Endpoints only. */
export class AssetClient extends BaseClient {
  list(q: { employeeId?: string; status?: string } = {}): Promise<APIResponse> { return this.get('assets', q); }
  register(): Promise<APIResponse> { return this.get('assets/register'); }
  create(data: Record<string, unknown>): Promise<APIResponse> { return this.post('assets', data); }
  remove(assetId: string): Promise<APIResponse> { return this.del(`assets/${id(assetId)}`); }
  requests(): Promise<APIResponse> { return this.get('assets/requests'); }
  raiseRequest(type: string, reason: string): Promise<APIResponse> { return this.post('assets/requests', { type, reason }); }
  decideRequest(requestId: string, decision: 'APPROVED' | 'REJECTED', comment?: string): Promise<APIResponse> {
    return this.post(`assets/requests/${id(requestId)}/decide`, { decision, comment });
  }
  issue(assetId: string, employeeId: string, extra: Record<string, unknown> = {}): Promise<APIResponse> {
    return this.post(`assets/${id(assetId)}/issue`, { employeeId, ...extra });
  }
  acknowledge(assetId: string, decision: 'ACCEPTED' | 'DISPUTED' = 'ACCEPTED', remarks?: string): Promise<APIResponse> {
    return this.post(`assets/${id(assetId)}/acknowledge`, { decision, remarks });
  }
  returnAsset(assetId: string, condition = 'GOOD', notes?: string): Promise<APIResponse> { return this.post(`assets/${id(assetId)}/return`, { condition, notes }); }
  transfer(assetId: string, toEmployeeId: string): Promise<APIResponse> { return this.post(`assets/${id(assetId)}/transfer`, { toEmployeeId }); }
  report(assetId: string, kind: 'DAMAGE' | 'LOSS', description: string): Promise<APIResponse> { return this.post(`assets/${id(assetId)}/report`, { kind, description }); }
  proposeRecovery(assetId: string, amount: number, reason: string): Promise<APIResponse> { return this.post(`assets/${id(assetId)}/recovery`, { amount, reason }); }
  decideRecovery(assetId: string, decision: 'APPROVED' | 'REJECTED', comment?: string): Promise<APIResponse> {
    return this.post(`assets/${id(assetId)}/recovery/decide`, { decision, comment });
  }
  writeOff(assetId: string, reason: string, kind: 'WRITE_OFF' | 'DISPOSAL' = 'WRITE_OFF'): Promise<APIResponse> { return this.post(`assets/${id(assetId)}/write-off`, { reason, kind }); }
  decideWriteOff(assetId: string, decision: 'APPROVED' | 'REJECTED'): Promise<APIResponse> { return this.post(`assets/${id(assetId)}/write-off/decide`, { decision }); }
  depreciation(asOf?: string): Promise<APIResponse> { return this.post('assets/depreciation', { asOf }); }
  clearance(employeeId: string): Promise<APIResponse> { return this.get(`assets/clearance/${id(employeeId)}`); }
}
