import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

/** Sidebar "Employees": Company Directory for ESS, My Team for managers, Employees Management for HR. */
export class EmployeesPage extends BasePage {
  readonly heading: Locator; readonly search: Locator; readonly table: Locator;
  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { level: 1 });
    this.search = page.getByPlaceholder('Search by name, ID, email, or role...');
    this.table = page.getByRole('table').first();
  }
  async open(): Promise<void> { await this.gotoHash('employees'); }
  viewSwitch(name: 'My Team' | 'Same Level' | 'Company Directory'): Locator { return this.page.getByRole('button', { name, exact: true }); }
  columnHeaders(): Locator { return this.table.getByRole('columnheader'); }
  rowFor(text: string): Locator { return this.table.getByRole('row').filter({ hasText: text }); }
  rows(): Locator { return this.table.getByRole('row'); }
}
