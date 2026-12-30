import { APIResponse } from '@playwright/test';
import { BaseClient, body } from './BaseClient';

export class PayrollClient extends BaseClient {
  runs(): Promise<APIResponse> { return this.get('payroll/runs'); }
  prepare(month: string): Promise<APIResponse> { return this.post('payroll/run', { month }); }
  approve(month: string): Promise<APIResponse> { return this.post('payroll/approve', { month }); }
  reject(month: string, comment = 'Rejected by QA automation cleanup'): Promise<APIResponse> { return this.post('payroll/reject', { month, comment }); }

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
