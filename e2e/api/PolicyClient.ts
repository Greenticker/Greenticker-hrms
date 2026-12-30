import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

export class PolicyClient extends BaseClient {
  list(): Promise<APIResponse> { return this.get('policies'); }
  pendingCount(): Promise<APIResponse> { return this.get('policies/pending-count'); }
  acknowledge(id: string): Promise<APIResponse> { return this.post(`policies/${encodeURIComponent(id)}/acknowledge`, { signature: 'QA automation' }); }
}
