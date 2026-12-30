import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class EmployeeProfilePage extends BasePage {
  readonly name: Locator; readonly editButton: Locator; readonly notFound: Locator;
  readonly editDialog: Locator; readonly editErrors: Locator; readonly saveButton: Locator; readonly restrictedNote: Locator;
  readonly docTitle: Locator; readonly docCategory: Locator; readonly docFile: Locator; readonly docUpload: Locator; readonly docStatus: Locator;
  constructor(page: Page) {
    super(page);
    this.name = page.getByRole('heading', { level: 1 });
    this.editButton = page.getByRole('button', { name: /edit (personal info|employee record)/i });
    this.notFound = page.getByText('Employee record not found');
    this.editDialog = page.locator('form').filter({ has: page.getByText('Emergency Contact', { exact: true }) });
    this.editErrors = this.editDialog.getByRole('alert');
    this.saveButton = this.editDialog.getByRole('button', { name: /save/i });
    this.restrictedNote = page.getByText('Date of joining, designation, grade, salary and PAN / Aadhaar can only be changed by HR.');
    this.docTitle = page.getByLabel('Document title');
    this.docCategory = page.getByLabel('Document category');
    this.docFile = page.getByLabel('Document file');
    this.docUpload = page.getByRole('button', { name: 'Upload', exact: true });
    this.docStatus = page.locator('form').filter({ has: page.getByLabel('Document file') }).getByRole('status');
  }
  async open(employeeId: string): Promise<void> { await this.gotoHash(`employee/${encodeURIComponent(employeeId)}`); }
  tab(label: 'Personal Information' | 'Employment & Org' | 'Bank & Statutory' | 'Documents & Lifecycle'): Locator {
    return this.page.getByRole('button', { name: label, exact: true });
  }
  editField(label: 'Personal Phone' | 'Alternate Phone' | 'Personal Email' | 'Department' | 'PAN' | 'Aadhaar' | 'Annual CTC (₹)' | string): Locator {
    return this.fieldNextTo(this.editDialog, label);
  }
  emergency(k: 'name' | 'relationship' | 'phone'): Locator { return this.editDialog.getByLabel(`Emergency contact ${k}`); }
  /** The value shown under a label tile on the profile (e.g. "Permanent Account Number (PAN)"). */
  tileValue(label: string): Locator { return this.page.getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]'); }
  documentRow(title: string): Locator { return this.page.getByText(title, { exact: false }); }
}
