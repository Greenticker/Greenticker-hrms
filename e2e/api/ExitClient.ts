import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

export interface ExitRequest {
  employeeId: string; separationType: string; resignationDate: string; lastWorkingDay: string; noticePeriodDays: number; reason: string;
}

export class ExitClient extends BaseClient {
  list(): Promise<APIResponse> { return this.get('full-final'); }
  initiate(data: ExitRequest): Promise<APIResponse> { return this.post('full-final', data); }
  setClearance(sepId: string, key: string, remarks = 'Cleared by QA automation'): Promise<APIResponse> {
    return this.put(`full-final/${encodeURIComponent(sepId)}/clearances/${key}`, { cleared: true, remarks });
  }
  approve(sepId: string, comment = 'Approved by QA automation'): Promise<APIResponse> {
    return this.post(`full-final/${encodeURIComponent(sepId)}/approve`, { comment });
  }
}
