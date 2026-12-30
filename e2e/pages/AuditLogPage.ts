import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class AuditLogPage extends BasePage {
  readonly heading: Locator; readonly userFilter: Locator; readonly actionFilter: Locator; readonly filterButton: Locator; readonly table: Locator;
  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: 'Audit logs' });
    this.userFilter = page.getByLabel('userEmail');
    this.actionFilter = page.getByLabel('action');
    this.filterButton = page.getByRole('button', { name: 'Filter', exact: true });
    this.table = page.getByRole('table').first();
  }
  async open(): Promise<void> { await this.gotoHash('audit_logs'); }
  async filter(opts: { userEmail?: string; action?: string }): Promise<void> {
    if (opts.userEmail !== undefined) await this.userFilter.fill(opts.userEmail);
    if (opts.action !== undefined) await this.actionFilter.fill(opts.action);
    await this.filterButton.click();
  }
  columnHeaders(): Locator { return this.table.getByRole('columnheader'); }
  rowsWith(text: string): Locator { return this.table.getByRole('row').filter({ hasText: text }); }
  editOrDeleteControls(): Locator { return this.page.getByRole('button', { name: /^(edit|delete|remove)$/i }); }
}
