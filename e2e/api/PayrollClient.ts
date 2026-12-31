import { APIResponse } from '@playwright/test';
import { BaseClient, Query, body } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);
type UploadFile = { name: string; mimeType: string; buffer: Buffer };

export class PayrollClient extends BaseClient {
  runs(): Promise<APIResponse> { return this.get('payroll/runs'); }
  prepare(month: string): Promise<APIResponse> { return this.post('payroll/run', { month }); }
  approve(month: string): Promise<APIResponse> { return this.post('payroll/approve', { month }); }
  reject(month: string, comment = 'Rejected by QA automation cleanup'): Promise<APIResponse> { return this.post('payroll/reject', { month, comment }); }
  preview(month: string): Promise<APIResponse> { return this.post('payroll/preview', { month }); }
  requestUnlock(month: string, reason?: string): Promise<APIResponse> { return this.post('payroll/unlock-request', { month, reason }); }
  approveUnlock(month: string): Promise<APIResponse> { return this.post(`payroll/unlock/${id(month)}/approve`); }
  settings(): Promise<APIResponse> { return this.get('payroll/settings'); }
  saveSettings(data: Record<string, unknown>): Promise<APIResponse> { return this.put('payroll/settings', data); }
  structures(): Promise<APIResponse> { return this.get('payroll/structures'); }
  assignStructure(structureId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`payroll/structures/${id(structureId)}/assign`, data); }
  inputs(month: string): Promise<APIResponse> { return this.get('payroll/inputs', { month }); }
  addInput(data: Record<string, unknown>): Promise<APIResponse> { return this.post('payroll/inputs', data); }
  deleteInput(inputId: string): Promise<APIResponse> { return this.del(`payroll/inputs/${id(inputId)}`); }
  register(month: string): Promise<APIResponse> { return this.get('payroll/register', { month }); }
  bankAdvice(month: string): Promise<APIResponse> { return this.get('payroll/bank-advice', { month }); }
  release(month: string, reference?: string): Promise<APIResponse> { return this.post('payroll/release', { month, reference }); }
  statutoryFile(kind: 'pf-ecr' | 'pt' | 'lwf', month: string): Promise<APIResponse> { return this.get(`payroll/statutory/${kind}`, { month }); }
  statutorySheet(kind: 'pf' | 'esic', month: string): Promise<APIResponse> { return this.get(`payroll/statutory-sheet/${kind}`, { month }); }
  form16(q?: Query): Promise<APIResponse> { return this.get('payroll/form16', q); }
  payslips(q?: Query): Promise<APIResponse> { return this.get('payroll/payslips', q); }
  payslip(slipId: string): Promise<APIResponse> { return this.get(`payroll/payslips/${id(slipId)}`); }
  revisions(status?: string): Promise<APIResponse> { return this.get('payroll/salary-revisions', { status }); }
  proposeRevision(data: Record<string, unknown>): Promise<APIResponse> { return this.post('payroll/salary-revisions', data); }
  decideRevision(employeeId: string, revisionId: string, decision: string, comment?: string): Promise<APIResponse> {
    return this.post(`payroll/salary-revisions/${id(employeeId)}/${id(revisionId)}/decide`, { decision, comment });
  }
  // income tax declarations
  myDeclaration(): Promise<APIResponse> { return this.get('tax/declarations/me'); }
  saveDeclaration(data: Record<string, unknown>): Promise<APIResponse> { return this.put('tax/declarations/me', data); }
  uploadProof(section: string, amount: number, file: UploadFile): Promise<APIResponse> {
    return this.multipart('tax/declarations/me/proofs', { section, amount: String(amount), file });
  }
  declarations(): Promise<APIResponse> { return this.get('tax/declarations'); }
  verifyProof(employeeId: string, proofId: string, decision: string, comment?: string): Promise<APIResponse> {
    return this.post(`tax/declarations/${id(employeeId)}/proofs/${id(proofId)}/verify`, { decision, comment });
  }
  setWindows(data: Record<string, unknown>): Promise<APIResponse> { return this.put('tax/windows', data); }
  // F&F
  settlementSuggestion(sepId: string): Promise<APIResponse> { return this.get(`full-final/${id(sepId)}/settlement-suggestion`); }

  /** The first month from the current one onwards that has no approved / paid / locked run, so a test can prepare it. */
  async openMonth(): Promise<string> {
    const runs: any[] = (await body(await this.runs())).runs || [];
    const busy = new Set(runs.filter((r) => r.locked || ['APPROVED', 'PAID'].includes(r.status)).map((r) => r._id));
    const d = new Date();
    for (let i = 0; i < 36; i++) {
      const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i, 1)).toISOString().slice(0, 7);
      if (!busy.has(m)) return m;
    }
    throw new Error('No open payroll month in the next 36 months.');
  }
}
