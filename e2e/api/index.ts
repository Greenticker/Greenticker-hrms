import { APIRequestContext } from '@playwright/test';
import { AuthClient } from './AuthClient';
import { EmployeeClient } from './EmployeeClient';
import { OrgClient } from './OrgClient';
import { DocumentClient } from './DocumentClient';
import { LifecycleClient } from './LifecycleClient';
import { ExitClient } from './ExitClient';
import { AuditClient } from './AuditClient';
import { PayrollClient } from './PayrollClient';
import { PolicyClient } from './PolicyClient';
import { BulkClient } from './BulkClient';

/** Every API client bound to one signed-in user. */
export class Api {
  readonly auth: AuthClient; readonly employees: EmployeeClient; readonly org: OrgClient; readonly documents: DocumentClient;
  readonly lifecycle: LifecycleClient; readonly exits: ExitClient; readonly audit: AuditClient; readonly payroll: PayrollClient;
  readonly policies: PolicyClient; readonly bulk: BulkClient;
  constructor(readonly ctx: APIRequestContext) {
    this.auth = new AuthClient(ctx); this.employees = new EmployeeClient(ctx); this.org = new OrgClient(ctx);
    this.documents = new DocumentClient(ctx); this.lifecycle = new LifecycleClient(ctx); this.exits = new ExitClient(ctx);
    this.audit = new AuditClient(ctx); this.payroll = new PayrollClient(ctx); this.policies = new PolicyClient(ctx); this.bulk = new BulkClient(ctx);
  }
}
export { body } from './BaseClient';
