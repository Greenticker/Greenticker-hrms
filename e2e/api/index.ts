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
import { RecruitmentClient } from './RecruitmentClient';
import { NotificationClient } from './NotificationClient';
import { LeaveClient } from './LeaveClient';
import { PerformanceClient } from './PerformanceClient';
import { AttendanceClient } from './AttendanceClient';
import { FinanceClient } from './FinanceClient';
import { BenefitsClient } from './BenefitsClient';
import { AssetClient } from './AssetClient';
import { HelpdeskClient } from './HelpdeskClient';
import { AdminClient } from './AdminClient';
import { ReportClient } from './ReportClient';

/** Every API client bound to one signed-in user. */
export class Api {
  readonly auth: AuthClient; readonly employees: EmployeeClient; readonly org: OrgClient; readonly documents: DocumentClient;
  readonly lifecycle: LifecycleClient; readonly exits: ExitClient; readonly audit: AuditClient; readonly payroll: PayrollClient;
  readonly policies: PolicyClient; readonly bulk: BulkClient; readonly recruitment: RecruitmentClient;
  readonly notifications: NotificationClient; readonly leave: LeaveClient; readonly performance: PerformanceClient;
  readonly attendance: AttendanceClient; readonly finance: FinanceClient; readonly benefits: BenefitsClient; readonly assets: AssetClient; readonly helpdesk: HelpdeskClient; readonly admin: AdminClient; readonly reports: ReportClient;
  constructor(readonly ctx: APIRequestContext) {
    this.auth = new AuthClient(ctx); this.employees = new EmployeeClient(ctx); this.org = new OrgClient(ctx);
    this.documents = new DocumentClient(ctx); this.lifecycle = new LifecycleClient(ctx); this.exits = new ExitClient(ctx);
    this.audit = new AuditClient(ctx); this.payroll = new PayrollClient(ctx); this.policies = new PolicyClient(ctx); this.bulk = new BulkClient(ctx);
    this.recruitment = new RecruitmentClient(ctx); this.notifications = new NotificationClient(ctx);
    this.leave = new LeaveClient(ctx); this.performance = new PerformanceClient(ctx);
    this.attendance = new AttendanceClient(ctx); this.finance = new FinanceClient(ctx); this.benefits = new BenefitsClient(ctx); this.assets = new AssetClient(ctx); this.helpdesk = new HelpdeskClient(ctx); this.admin = new AdminClient(ctx); this.reports = new ReportClient(ctx);
  }
}
export { body } from './BaseClient';
