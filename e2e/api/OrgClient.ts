import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

export class OrgClient extends BaseClient {
  departments(): Promise<APIResponse> { return this.get('departments'); }
  createDepartment(name: string, code: string): Promise<APIResponse> { return this.post('departments', { name, code }); }
  locations(): Promise<APIResponse> { return this.get('locations'); }
  createLocation(data: Record<string, unknown>): Promise<APIResponse> { return this.post('locations', data); }
  grades(): Promise<APIResponse> { return this.get('grades'); }
  designations(): Promise<APIResponse> { return this.get('designations'); }
  createDesignation(data: Record<string, unknown>): Promise<APIResponse> { return this.post('designations', data); }
  createGrade(data: Record<string, unknown>): Promise<APIResponse> { return this.post('grades', data); }
  deleteGrade(id: string): Promise<APIResponse> { return this.del(`grades/${encodeURIComponent(id)}`); }
}
