import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);

/** /benefits/* (insurance policies, enrolments, dependents, claims, insurer files). Endpoints only. */
export class BenefitsClient extends BaseClient {
  policies(): Promise<APIResponse> { return this.get('benefits/policies'); }
  savePolicy(data: Record<string, unknown>, policyId?: string): Promise<APIResponse> {
    return policyId ? this.put(`benefits/policies/${id(policyId)}`, data) : this.post('benefits/policies', data);
  }
  saveSettings(data: Record<string, unknown>): Promise<APIResponse> { return this.put('benefits/settings', data); }
  me(): Promise<APIResponse> { return this.get('benefits/me'); }
  addDependent(data: Record<string, unknown>): Promise<APIResponse> { return this.post('benefits/me/dependents', data); }
  optTopup(policyId: string): Promise<APIResponse> { return this.post('benefits/me/topup', { policyId }); }
  ecard(enrollmentId: string): Promise<APIResponse> { return this.get(`benefits/ecard/${id(enrollmentId)}`); }
  enrollments(employeeId?: string): Promise<APIResponse> { return this.get('benefits/enrollments', { employeeId }); }
  verifyDependent(empId: string, policyId: string, depId: string, decision: string, comment?: string): Promise<APIResponse> {
    return this.post(`benefits/enrollments/${id(empId)}/${id(policyId)}/dependents/${id(depId)}/verify`, { decision, comment });
  }
  processExit(empId: string, coverageEnd?: string): Promise<APIResponse> { return this.post(`benefits/exit/${id(empId)}`, { coverageEnd }); }
  insurerFile(kind: 'addition' | 'deletion', month?: string): Promise<APIResponse> { return this.get('benefits/insurer-file', { kind, month }); }
  exitedMembers(): Promise<APIResponse> { return this.get('benefits/exited-members'); }
  claims(employeeId?: string): Promise<APIResponse> { return this.get('benefits/claims', { employeeId }); }
  intimateClaim(data: Record<string, unknown>): Promise<APIResponse> { return this.post('benefits/claims', data); }
  updateClaim(claimId: string, status: string, remarks?: string): Promise<APIResponse> { return this.put(`benefits/claims/${id(claimId)}/status`, { status, remarks }); }
  premiums(): Promise<APIResponse> { return this.get('benefits/premium-payments'); }
}
