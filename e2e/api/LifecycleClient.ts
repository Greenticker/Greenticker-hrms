import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

export interface LifecycleEvent {
  employeeId: string; eventType: 'PROMOTION' | 'TRANSFER' | 'DESIGNATION_CHANGE' | string;
  effectiveDate: string; newValue: string; reason: string; previousValue?: string;
}

export class LifecycleClient extends BaseClient {
  events(q?: Query): Promise<APIResponse> { return this.get('lifecycle/events', q); }
  record(e: LifecycleEvent): Promise<APIResponse> { return this.post('lifecycle/events', e); }
}
