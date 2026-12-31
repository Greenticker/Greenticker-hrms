import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);
type UploadFile = { name: string; mimeType: string; buffer: Buffer };

/** /finance/* (GL, journals, periods, bank reconciliation, payment batches, loans) and /expenses. Endpoints only. */
export class FinanceClient extends BaseClient {
  settings(): Promise<APIResponse> { return this.get('finance/settings'); }
  glMappings(): Promise<APIResponse> { return this.get('finance/gl-mappings'); }
  proposeMapping(data: Record<string, unknown>): Promise<APIResponse> { return this.post('finance/gl-mappings/changes', data); }
  decideMapping(changeId: string, decision: string, comment?: string): Promise<APIResponse> {
    return this.post(`finance/gl-mappings/changes/${id(changeId)}/decide`, { decision, comment });
  }
  payrollJournal(month: string): Promise<APIResponse> { return this.post('finance/journals/payroll', { month }); }
  manualJournal(data: Record<string, unknown>): Promise<APIResponse> { return this.post('finance/journals', data); }
  provisions(month: string): Promise<APIResponse> { return this.post('finance/provisions', { month }); }
  journals(month?: string): Promise<APIResponse> { return this.get('finance/journals', { month }); }
  approveJournal(jid: string): Promise<APIResponse> { return this.post(`finance/journals/${id(jid)}/approve`); }
  rejectJournal(jid: string, reason?: string): Promise<APIResponse> { return this.post(`finance/journals/${id(jid)}/reject`, { reason, comment: reason }); }
  reverseJournal(jid: string, reason = 'QA reversal'): Promise<APIResponse> { return this.post(`finance/journals/${id(jid)}/reverse`, { reason }); }
  exportJournal(jid: string, format: 'tally' | 'csv'): Promise<APIResponse> { return this.get(`finance/journals/${id(jid)}/export`, { format }); }
  periods(): Promise<APIResponse> { return this.get('finance/periods'); }
  closePeriod(month: string): Promise<APIResponse> { return this.post(`finance/periods/${id(month)}/close`); }
  reopenPeriod(month: string, reason?: string): Promise<APIResponse> { return this.post(`finance/periods/${id(month)}/reopen`, { reason }); }
  bankRecon(month: string, file: UploadFile): Promise<APIResponse> { return this.multipart('finance/bank-recon', { month, file }); }
  // expense claims
  claims(q?: Record<string, string>): Promise<APIResponse> { return this.get('expenses', q); }
  claim(claimId: string): Promise<APIResponse> { return this.get(`expenses/${id(claimId)}`); }
  submitClaim(fields: Record<string, string>, receipt?: UploadFile): Promise<APIResponse> {
    return receipt ? this.multipart('expenses', { ...fields, receipt }) : this.post('expenses', fields);
  }
  managerDecision(claimId: string, decision: string, comment?: string): Promise<APIResponse> {
    return this.put(`expenses/${id(claimId)}/manager-decision`, { decision, comment });
  }
  financeDecision(claimId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`expenses/${id(claimId)}/finance-decision`, data); }
  prepareBatch(claimIds: string[]): Promise<APIResponse> { return this.post('finance/payment-batches', { claimIds }); }
  batches(): Promise<APIResponse> { return this.get('finance/payment-batches'); }
  releaseBatch(bid: string, reference?: string): Promise<APIResponse> { return this.post(`finance/payment-batches/${id(bid)}/release`, { reference }); }
  // loans
  loans(employeeId?: string): Promise<APIResponse> { return this.get('finance/loans', { employeeId }); }
  sanctionLoan(data: Record<string, unknown>): Promise<APIResponse> { return this.post('finance/loans', data); }
}
