import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

/** "Add New Employee Profile" dialog on the Employees page (HR / admin). */
export class EmployeeFormPage extends BasePage {
  readonly openButton: Locator; readonly dialog: Locator; readonly errors: Locator; readonly submit: Locator;
  readonly createdDialog: Locator;
  constructor(page: Page) {
    super(page);
    this.openButton = page.getByRole('button', { name: 'Add New Employee' });
    this.dialog = page.getByRole('dialog', { name: 'Add New Employee Profile' });
    this.errors = this.dialog.getByRole('alert');
    this.submit = this.dialog.getByRole('button', { name: 'Submit', exact: true });
    this.createdDialog = page.getByRole('dialog', { name: 'Employee created' });
  }
  get employeeCode(): Locator { return this.dialog.getByLabel('Employee Code *'); }
  field(label: 'First Name *' | 'Last Name *' | 'Work Email' | 'Personal Email Address *' | 'Mobile Number *' | 'Joining Date *' | 'Department *' | 'Designation *' | 'Annual CTC (₹ INR) *' | string): Locator {
    return this.fieldNextTo(this.dialog, label);
  }
  async fill(v: { firstName?: string; lastName?: string; workEmail?: string; personalEmail?: string; phone?: string; joiningDate?: string; department?: string; annualSalary?: number }): Promise<void> {
    if (v.firstName !== undefined) await this.field('First Name *').fill(v.firstName);
    if (v.lastName !== undefined) await this.field('Last Name *').fill(v.lastName);
    if (v.workEmail !== undefined) await this.field('Work Email').fill(v.workEmail);
    if (v.personalEmail !== undefined) await this.field('Personal Email Address *').fill(v.personalEmail);
    if (v.phone !== undefined) await this.field('Mobile Number *').fill(v.phone);
    if (v.joiningDate !== undefined) await this.field('Joining Date *').fill(v.joiningDate);
    if (v.department !== undefined) await this.field('Department *').selectOption(v.department);
    if (v.annualSalary !== undefined) await this.field('Annual CTC (₹ INR) *').fill(String(v.annualSalary));
  }
  /** Picks the first real designation offered for the chosen department (select or free text). */
  async chooseDesignation(fallback = 'QA Test Engineer'): Promise<void> {
    const f = this.field('Designation *');
    if ((await f.evaluate((el) => el.tagName)) === 'SELECT') {
      const values = await f.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
      await f.selectOption(values[0]);
    } else {
      await f.fill(fallback);
    }
  }
  async isMissing(label: string): Promise<boolean> {
    return this.field(label).evaluate((el) => (el as HTMLInputElement).validity.valueMissing);
  }
}
