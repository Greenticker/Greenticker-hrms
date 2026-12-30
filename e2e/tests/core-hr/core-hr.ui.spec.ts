/**
 * Core HR — UI tests (browser). Data is prepared through the API; the browser checks what each role can see and do.
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Core HR".
 */
import { test, expect } from '../../fixtures/test';
import { body } from '../../api';
import { bankChangeData, isoDate, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { env } from '../../utils/env';
import { LoginPage } from '../../pages/LoginPage';
import { EmployeesPage } from '../../pages/EmployeesPage';
import { EmployeeProfilePage } from '../../pages/EmployeeProfilePage';
import { EmployeeFormPage } from '../../pages/EmployeeFormPage';
import { AuditLogPage } from '../../pages/AuditLogPage';

const MASKED = /[•*X]{4,}/;

test.describe('Core HR · UI', () => {
  // ---------------------------------------------------------------- CHR-01
  test('CHR-01 | ESS | View own profile: signing in through the login form and opening My Profile shows only own details', async ({ page, sessionOf }) => {
    const creds = env.credentials('ESS');
    const me = (await sessionOf('ESS')).user;
    const login = new LoginPage(page);
    await login.open();
    await login.login(creds.email, creds.password);
    await expect(login.submit).toBeHidden();
    const profile = new EmployeeProfilePage(page);
    await profile.open(me.employee!._id);
    await expect(profile.name).toContainText(`${me.firstName}`);
    for (const t of ['Personal Information', 'Employment & Org', 'Bank & Statutory', 'Documents & Lifecycle'] as const) await expect(profile.tab(t)).toBeVisible();
    await expect(profile.editButton).toHaveText(/Edit Personal Info/);
  });

  test('CHR-01 | ESS | View own profile: the Employees menu opens the public directory, not the employee master', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('ESS')).token);
    const employees = new EmployeesPage(page);
    await employees.open();
    await expect(employees.heading).toHaveText('Employee Directory');
    await expect(page.getByRole('button', { name: 'Add New Employee' })).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-02
  test('CHR-02 | ESS | Update allowed personal fields: the edit form offers mobile, e-mail and emergency contact, and points address changes to a request', async ({ page, sessionOf, signInUi }) => {
    const s = await sessionOf('ESS');
    await signInUi(page, s.token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(s.user.employee!._id);
    await profile.editButton.click();
    await expect(profile.editField('Personal Phone')).toBeEditable();
    await expect(profile.editField('Alternate Phone')).toBeEditable();
    await expect(profile.editField('Personal Email')).toBeEditable();
    for (const k of ['name', 'relationship', 'phone'] as const) await expect(profile.emergency(k)).toBeEditable();
    await expect(page.getByText(/use Request change under Addresses/i)).toBeVisible();
  });

  // ---------------------------------------------------------------- CHR-03
  test('CHR-03 | ESS | Try editing restricted fields: DOJ, designation, grade, salary and PAN are not offered in the edit form', async ({ page, sessionOf, signInUi }) => {
    const s = await sessionOf('ESS');
    await signInUi(page, s.token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(s.user.employee!._id);
    await profile.editButton.click();
    await expect(profile.restrictedNote).toBeVisible();
    for (const label of ['Department', 'Designation', 'Grade', 'PAN', 'Aadhaar', 'Annual CTC (₹)', 'Date of Joining', 'Joining Date']) {
      await expect(profile.editDialog.getByText(label, { exact: true }), `${label} must not be editable`).toHaveCount(0);
    }
  });

  // ---------------------------------------------------------------- CHR-04
  test("CHR-04 | ESS | Access another employee's profile by changing the ID in the URL: no data of the other employee is shown", async ({ page, sessionOf, signInUi, createEmployee }) => {
    const other = await createEmployee();
    await signInUi(page, (await sessionOf('ESS')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(other.employee._id);
    await expect(profile.notFound).toBeVisible();
    await expect(page.getByText(other.employee.lastName)).toHaveCount(0);
    await expect(page.getByText(other.payload.phone as string)).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-05
  test('CHR-05 | ESS | Employee directory: columns are only Name, Department, Email, Extension, Location', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('ESS')).token);
    const employees = new EmployeesPage(page);
    await employees.open();
    await expect(employees.columnHeaders()).toHaveText(['Name', 'Department', 'Email', 'Extension', 'Location']);
  });

  test('CHR-05 | ESS | Employee directory: searching a colleague shows public info only (no DOB, address, salary, PAN, Aadhaar, bank)', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const colleague = await createEmployee({ currentAddress: { line: `${uid()} Secret Lane`, city: 'Pune', state: 'MH', postalCode: '411001', country: 'India' } });
    await signInUi(page, (await sessionOf('ESS')).token);
    const employees = new EmployeesPage(page);
    await employees.open();
    await employees.search.fill(colleague.employee.lastName);
    const row = employees.rowFor(colleague.employee.lastName);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(colleague.payload.department as string);
    for (const secret of [colleague.payload.panNumber, colleague.payload.aadhaarNumber, colleague.payload.dob, colleague.payload.phone, 'Secret Lane', '600000', '6,00,000']) {
      await expect(row).not.toContainText(String(secret));
    }
  });

  // ---------------------------------------------------------------- CHR-06
  test('CHR-06 | Manager | View team members: My Team lists the reportee and shows no salary or bank column', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const mgr = await sessionOf('MANAGER');
    const reportee = await createEmployee({ reportingManagerId: mgr.user.employee!._id });
    await signInUi(page, mgr.token);
    const employees = new EmployeesPage(page);
    await employees.open();
    await expect(employees.heading).toHaveText('My Team');
    await employees.search.fill(reportee.employee.lastName);
    await expect(employees.rowFor(reportee.employee.lastName)).toHaveCount(1);
    await expect(employees.columnHeaders()).not.toContainText(['Salary']);
    await expect(employees.table).not.toContainText(/CTC|Account Number|IFSC/);
  });

  test("CHR-06 | Manager | View team members: a reportee's profile has no Bank & Statutory tab and no salary", async ({ page, sessionOf, signInUi, createEmployee }) => {
    const mgr = await sessionOf('MANAGER');
    const reportee = await createEmployee({ reportingManagerId: mgr.user.employee!._id });
    await signInUi(page, mgr.token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(reportee.employee._id);
    await expect(profile.name).toContainText(reportee.employee.lastName);
    await expect(profile.tab('Bank & Statutory')).toHaveCount(0);
    await expect(page.getByText(/Annual CTC|6,00,000/)).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-07
  test('CHR-07 | Manager | Edit reportee master data: no edit button on a reportee profile', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const mgr = await sessionOf('MANAGER');
    const reportee = await createEmployee({ reportingManagerId: mgr.user.employee!._id });
    await signInUi(page, mgr.token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(reportee.employee._id);
    await expect(profile.name).toContainText(reportee.employee.lastName);
    await expect(profile.editButton).toHaveCount(0);
    await expect(profile.docUpload).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-08
  test('CHR-08 | HR | Create new employee: the form pre-fills an Employee ID', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('HR')).token);
    await new EmployeesPage(page).open();
    const form = new EmployeeFormPage(page);
    await form.openButton.click();
    await expect(form.dialog).toBeVisible();
    await expect(form.employeeCode).toHaveValue(/^[A-Z]+-\d+$/);
  });

  test('CHR-08 | HR | Create new employee: saving with a mandatory field missing is blocked with a validation error', async ({ page, sessionOf, signInUi, department }) => {
    await signInUi(page, (await sessionOf('HR')).token);
    await new EmployeesPage(page).open();
    const form = new EmployeeFormPage(page);
    await form.openButton.click();
    const tag = uid();
    await form.fill({ firstName: 'Qa', personalEmail: `qa.${tag.toLowerCase()}@example.test`, phone: '9876501234', joiningDate: isoDate(0), department, annualSalary: 500000 });
    await form.submit.click();
    expect(await form.isMissing('Last Name *')).toBe(true);
    await expect(form.dialog).toBeVisible();
    await expect(form.createdDialog).toHaveCount(0);
  });

  test('CHR-08 | HR | Create new employee: a duplicate e-mail is blocked with an error in the form', async ({ page, sessionOf, signInUi, createEmployee, department }) => {
    const existing = await createEmployee();
    await signInUi(page, (await sessionOf('HR')).token);
    await new EmployeesPage(page).open();
    const form = new EmployeeFormPage(page);
    await form.openButton.click();
    await form.fill({ firstName: 'Qa', lastName: `Dup${uid()}`, workEmail: existing.payload.workEmail as string, personalEmail: `dup.${uid().toLowerCase()}@example.test`, phone: '9876501235', joiningDate: isoDate(0), department, annualSalary: 500000 });
    await form.chooseDesignation();
    await form.submit.click();
    await expect(form.errors).toContainText(/already|in use|exists/i);
    await expect(form.createdDialog).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-10
  test('CHR-10 | HR | Transfer / promotion / designation change: the profile lifecycle shows the change with its effective date and old value', async ({ page, as, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    const newTitle = `UI Lead QA ${uid()}`;
    expect((await (await as('HR')).lifecycle.record({ employeeId: emp.employee._id, eventType: 'DESIGNATION_CHANGE', effectiveDate: isoDate(0), newValue: newTitle, reason: 'QA UI check' })).status()).toBe(201);
    await signInUi(page, (await sessionOf('HR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.tab('Documents & Lifecycle').click();
    await expect(page.getByText(newTitle).first()).toBeVisible();
    await expect(page.getByText(emp.payload.designation as string).first()).toBeVisible();
  });

  // ---------------------------------------------------------------- CHR-11
  test('CHR-11 | HR | Upload employee documents: a wrong file type is rejected in the form', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('HR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.tab('Documents & Lifecycle').click();
    const exe = files.exe('payload.exe');
    await profile.docFile.setInputFiles({ name: exe.name, mimeType: exe.mimeType, buffer: exe.buffer });
    await profile.docUpload.click();
    await expect(profile.docStatus).toHaveText('Only PDF, JPG, PNG, DOC or DOCX files can be uploaded.');
  });

  test('CHR-11 | HR | Upload employee documents: an oversize file is rejected in the form', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('HR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.tab('Documents & Lifecycle').click();
    const big = files.oversizedPdf();
    await profile.docFile.setInputFiles({ name: big.name, mimeType: big.mimeType, buffer: big.buffer });
    await profile.docUpload.click();
    await expect(profile.docStatus).toHaveText('The file is larger than the 4 MB limit.');
  });

  test('CHR-11 | HR | Upload employee documents: an allowed file is saved and listed for HR and that employee only', async ({ page, as, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('HR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.tab('Documents & Lifecycle').click();
    const title = `UI offer letter ${uid()}`;
    const pdf = files.pdf('offer.pdf');
    await profile.docTitle.fill(title);
    await profile.docCategory.selectOption('EMPLOYMENT');
    await profile.docFile.setInputFiles({ name: pdf.name, mimeType: pdf.mimeType, buffer: pdf.buffer });
    await profile.docUpload.click();
    await expect(profile.docStatus).toHaveText('Document uploaded. It is visible to HR and to this employee only.');
    await expect(profile.documentRow(title).first()).toBeVisible();
    const hr = await as('HR');
    const doc = ((await body(await hr.documents.list({ employeeId: emp.employee._id }))).documents as any[]).find((d) => d.title === title);
    expect(doc).toBeTruthy();
    await hr.documents.remove(doc._id);
  });

  // ---------------------------------------------------------------- CHR-13
  test('CHR-13 | Admin | Org structure setup: the new department appears in the Add Employee department list', async ({ page, as, sessionOf, signInUi }) => {
    const tag = uid();
    const name = `QA UI Dept ${tag}`;
    expect((await (await as('ADMIN')).org.createDepartment(name, `U${tag.slice(-6)}`)).status()).toBe(201);
    await signInUi(page, (await sessionOf('ADMIN')).token);
    await new EmployeesPage(page).open();
    const form = new EmployeeFormPage(page);
    await form.openButton.click();
    await expect(form.field('Department *').locator('option', { hasText: name })).toHaveCount(1);
  });

  // ---------------------------------------------------------------- CHR-14
  test('CHR-14 | Auditor | View employee master: profile is read-only with PAN and Aadhaar masked', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('AUDITOR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await expect(profile.name).toContainText(emp.employee.lastName);
    await expect(profile.editButton).toHaveCount(0);
    await expect(profile.docUpload).toHaveCount(0);
    await profile.tab('Bank & Statutory').click();
    await expect(profile.tileValue('Permanent Account Number (PAN)')).toHaveText(MASKED);
    await expect(profile.tileValue('Aadhaar Card Number')).toHaveText(MASKED);
    await expect(page.getByText(emp.payload.panNumber as string)).toHaveCount(0);
    await expect(page.getByText(emp.payload.aadhaarNumber as string)).toHaveCount(0);
  });

  test('CHR-14 | Auditor | View employee master: bank account number masked on the profile', async ({ page, as, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    const bank = bankChangeData('QA Holder');
    expect((await (await as('HR')).employees.requestBankChange(emp.employee._id, bank)).status()).toBe(200);
    expect((await (await as('HR2')).employees.reviewBankChange(emp.employee._id, 'APPROVED')).status()).toBe(200);
    await signInUi(page, (await sessionOf('AUDITOR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.tab('Bank & Statutory').click();
    await expect(profile.tileValue('Account Number')).toHaveText(MASKED);
    await expect(page.getByText(bank.accountNumber)).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-15
  test('CHR-15 | Super Admin | Audit trail of master changes: the audit page shows old value, new value, user, date-time and IP', async ({ page, as, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    const newTitle = `UI audited ${uid()}`;
    expect((await (await as('HR')).employees.update(emp.employee._id, { designation: newTitle })).status()).toBe(200);
    await signInUi(page, (await sessionOf('SUPER_ADMIN')).token);
    const audit = new AuditLogPage(page);
    await audit.open();
    await expect(audit.columnHeaders()).toHaveText(['When', 'User', 'Action', 'Module', 'Record', 'IP', 'Old → new']);
    await audit.filter({ userEmail: env.credentials('HR').email, action: 'EMPLOYEE_UPDATED' });
    const row = audit.rowsWith(newTitle);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(env.credentials('HR').email);
    await expect(row).toContainText(emp.payload.designation as string);
    await expect(row.getByRole('cell').nth(5)).toHaveText(/\d+\.\d+\.\d+\.\d+|::1|[0-9a-f:]+/i);
    await expect(row.getByRole('cell').first()).not.toBeEmpty();
  });

  // ---------------------------------------------------------------- CHR-C01
  test('CHR-C01 | SoD (High) | Payroll prepared by HR: the same HR user is not offered an active "Approve and lock"', async ({ page, as, sessionOf, signInUi, createEmployee }) => {
    await createEmployee();
    const hr = await as('HR');
    const month = await hr.payroll.openMonth();
    const prep = await hr.payroll.prepare(month);
    expect(prep.status(), `setup: prepare payroll ${month}`).toBe(200);
    try {
      await signInUi(page, (await sessionOf('HR')).token);
      await page.goto(`${env.baseUrl}/#/payroll/run`);
      await page.getByLabel('Month', { exact: true }).fill(month);
      const approve = page.getByRole('button', { name: 'Approve and lock', exact: true });
      await expect(page.getByRole('button', { name: 'Prepare again', exact: true })).toBeVisible(); // run is pending approval
      if (await approve.count()) await expect(approve, 'the preparer can click Approve and lock').toBeDisabled();
    } finally {
      await (await as('FINANCE')).payroll.reject(month);
    }
  });

  // ---------------------------------------------------------------- CHR-C03
  test('CHR-C03 | SoD (High) | HR user opens own record: only personal info can be edited, not salary, grade or designation', async ({ page, sessionOf, signInUi }) => {
    const s = await sessionOf('HR');
    await signInUi(page, s.token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(s.user.employee!._id);
    await expect(profile.editButton).toHaveText(/Edit Personal Info/);
    await profile.editButton.click();
    await expect(profile.restrictedNote).toBeVisible();
    for (const label of ['Department', 'Designation', 'Grade', 'Annual CTC (₹)', 'PAN', 'Aadhaar']) await expect(profile.editDialog.getByText(label, { exact: true })).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-C04
  test("CHR-C04 | SoD (High) | Manager opens a reportee's profile: salary, PAN, Aadhaar and medical data are not shown", async ({ page, sessionOf, signInUi, createEmployee }) => {
    const mgr = await sessionOf('MANAGER');
    const reportee = await createEmployee({ reportingManagerId: mgr.user.employee!._id, bloodGroup: 'AB-' });
    await signInUi(page, mgr.token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(reportee.employee._id);
    await expect(profile.name).toContainText(reportee.employee.lastName);
    await expect(profile.tab('Bank & Statutory')).toHaveCount(0);
    for (const t of [reportee.payload.panNumber, reportee.payload.aadhaarNumber, 'AB-', '6,00,000']) await expect(page.getByText(String(t), { exact: true })).toHaveCount(0);
  });

  // ---------------------------------------------------------------- CHR-C05
  test('CHR-C05 | SoD (High) | Auditor is read-only everywhere: no Add / Edit / Upload controls on the employee master and profile', async ({ page, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('AUDITOR')).token);
    await new EmployeesPage(page).open();
    await expect(page.getByRole('button', { name: 'Add New Employee' })).toHaveCount(0);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await expect(profile.name).toContainText(emp.employee.lastName);
    await expect(profile.editButton).toHaveCount(0);
    await expect(profile.docUpload).toHaveCount(0);
    await expect(page.getByRole('button', { name: /request bank account change/i })).toHaveCount(0);
  });

  test('CHR-C05 | SoD (High) | Auditor is read-only everywhere: the audit page has no edit or delete controls', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('AUDITOR')).token);
    const audit = new AuditLogPage(page);
    await audit.open();
    await expect(audit.heading).toBeVisible();
    await expect(audit.table).toBeVisible();
    await expect(audit.editOrDeleteControls()).toHaveCount(0);
  });
});
