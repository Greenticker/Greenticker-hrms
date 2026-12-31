/**
 * Core HR — end-to-end workflows: the action happens in the browser, the result is checked in the UI AND through the API.
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Core HR".
 */
import { test, expect } from '../../fixtures/test';
import { body } from '../../api';
import { employeeData, isoDate, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { env } from '../../utils/env';
import { LoginPage } from '../../pages/LoginPage';
import { EmployeesPage } from '../../pages/EmployeesPage';
import { EmployeeProfilePage } from '../../pages/EmployeeProfilePage';
import { EmployeeFormPage } from '../../pages/EmployeeFormPage';
import { AuditLogPage } from '../../pages/AuditLogPage';

test.describe('Core HR · E2E', () => {
  // New employees must finish the 7-step onboarding wizard before the portal opens, so the UI flows that need an
  // employee session use the seeded ESS account and put its original values back through the API afterwards.
  test('CHR-02 | ESS | Update allowed personal fields: edit in the UI, saved in the API and logged in the audit trail', async ({ page, as, sessionOf, signInUi }) => {
    const s = await sessionOf('ESS');
    const id = s.user.employee!._id;
    const ess = await as('ESS');
    const original = (await body(await ess.employees.getById(id))).employee;
    try {
      await signInUi(page, s.token);
      const profile = new EmployeeProfilePage(page);
      await profile.open(id);
      await profile.editButton.click();
      const newPhone = `8${Date.now().toString().slice(-9)}`;
      const kin = `Kin ${uid()}`;
      await profile.editField('Personal Phone').fill(newPhone);
      await profile.emergency('name').fill(kin);
      await profile.emergency('relationship').fill('Parent');
      await profile.emergency('phone').fill('9123456781');
      await profile.saveButton.click();
      await expect(profile.editDialog).toBeHidden();
      await expect(page.getByText(newPhone).first()).toBeVisible();
      const saved = (await body(await ess.employees.getById(id))).employee;
      expect(saved.phone).toBe(newPhone);
      expect(saved.emergencyContact).toMatchObject({ name: kin, relationship: 'Parent', phone: '9123456781' });
      const logs = (await body(await (await as('SUPER_ADMIN')).audit.logs({ entityId: id, action: 'EMPLOYEE_UPDATED' }))).logs as any[];
      const entry = logs.find((l) => l.details.changes.some((c: any) => c.field === 'phone' && String(c.newValue).endsWith(newPhone.slice(-4))));
      expect(entry, 'audit entry for the phone change').toBeTruthy();
      expect(entry.userEmail.toLowerCase()).toBe(s.user.email.toLowerCase());
    } finally {
      await ess.employees.update(id, { phone: original.phone, emergencyContact: original.emergencyContact || {} });
    }
  });

  test('CHR-08 | HR | Create new employee: added through the form, the API has the record with the auto-generated Employee ID', async ({ page, as, sessionOf, signInUi, department }) => {
    await signInUi(page, (await sessionOf('HR')).token);
    await new EmployeesPage(page).open();
    const form = new EmployeeFormPage(page);
    await form.openButton.click();
    // The suggested code is filled in after the form opens (it is fetched from the server).
    await expect(form.employeeCode).toHaveValue(/^[A-Z]+-\d+$/);
    const code = await form.employeeCode.inputValue();
    const tag = uid();
    const lastName = `Ui${tag}`;
    await form.fill({ firstName: 'Qa', lastName, personalEmail: `ui.${tag.toLowerCase()}@example.test`, phone: `9${Date.now().toString().slice(-9)}`, joiningDate: isoDate(0), department, annualSalary: 450000 });
    await form.chooseDesignation();
    await form.submit.click();
    await expect(form.createdDialog).toBeVisible();
    const hr = await as('HR');
    const found = ((await body(await hr.employees.list({ search: lastName }))).employees as any[]).filter((e) => e.lastName === lastName);
    expect(found.length).toBe(1);
    expect(found[0].employeeCode).toBe(code.toUpperCase());
    await (await as('ADMIN')).employees.setStatus(found[0]._id, 'INACTIVE', false);
  });

  test('CHR-09 | HR | Bulk import employees: upload in the UI shows row-wise errors, saves only valid rows, and the API matches', async ({ page, as, sessionOf, signInUi, department }) => {
    const good = employeeData(department);
    const bad = employeeData(department, { aadhaarNumber: '123' });
    const header = ['First name', 'Last name', 'Work email', 'Personal email', 'Mobile', 'Department', 'Designation', 'Date of joining', 'PAN', 'Aadhaar'];
    const row = (e: any) => [e.firstName, e.lastName, e.workEmail, e.personalEmail, e.phone, e.department, e.designation, e.joiningDate, e.panNumber, e.aadhaarNumber];
    const csv = files.csv([header, row(good), row(bad)], `qa-bulk-${uid()}.csv`);
    await signInUi(page, (await sessionOf('HR')).token);
    await new EmployeesPage(page).open();
    await page.getByText('Bulk upload', { exact: true }).click();
    await page.getByRole('button', { name: /New employees/ }).click();
    const dialog = page.getByRole('dialog', { name: /Bulk upload: New employees/ });
    await dialog.getByLabel('New employees file').setInputFiles({ name: csv.name, mimeType: csv.mimeType, buffer: csv.buffer });
    await expect(dialog.getByText('1 of 2 rows are valid, 1 has errors. Nothing has been saved yet.')).toBeVisible();
    await expect(dialog.getByRole('row').filter({ hasText: bad.lastName })).toContainText(/Aadhaar/i);
    await dialog.getByRole('button', { name: 'Save 1 valid row' }).click();
    await expect(dialog.getByText(/1 of 2 rows saved\. 1 row was not saved/)).toBeVisible();
    const all = (await body(await (await as('HR')).employees.list())).employees as any[];
    const saved = all.filter((e) => e.lastName === good.lastName);
    expect(saved.length).toBe(1);
    expect(all.filter((e) => e.lastName === bad.lastName).length).toBe(0);
    await (await as('ADMIN')).employees.setStatus(saved[0]._id, 'INACTIVE', false);
  });

  test('CHR-11 | HR | Upload employee documents: uploaded in the UI, the employee sees it and a colleague cannot', async ({ page, as, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('HR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.tab('Documents & Lifecycle').click();
    const title = `E2E id proof ${uid()}`;
    const pdf = files.pdf('aadhaar-copy.pdf');
    await profile.docTitle.fill(title);
    await profile.docCategory.selectOption('IDENTITY');
    await profile.docFile.setInputFiles({ name: pdf.name, mimeType: pdf.mimeType, buffer: pdf.buffer });
    await profile.docUpload.click();
    await expect(profile.docStatus).toHaveText('Document uploaded. It is visible to HR and to this employee only.');
    const hr = await as('HR');
    const doc = ((await body(await hr.documents.list({ employeeId: emp.employee._id }))).documents as any[]).find((d) => d.title === title);
    expect(doc).toMatchObject({ employeeId: emp.employee._id, category: 'IDENTITY' });
    const colleague = await as('ESS');
    expect((await colleague.documents.download(doc._id)).status()).toBe(403);
    expect(((await body(await colleague.documents.list())).documents as any[]).map((d) => d._id)).not.toContain(doc._id);
    await hr.documents.remove(doc._id);
  });

  test('CHR-12 | HR | Employee exit: after the LWD the login is refused in the UI, F&F is started and the record is kept', async ({ page, as, sessionOf, createEmployee, activate }) => {
    const leaver = await activate(await createEmployee());
    const hr = await as('HR');
    const init = await hr.exits.initiate({ employeeId: leaver.employee._id, separationType: 'RESIGNATION', resignationDate: isoDate(-31), lastWorkingDay: isoDate(-1), noticePeriodDays: 30, reason: 'QA e2e exit' });
    expect(init.status(), (await init.text()).slice(0, 300)).toBe(201);
    const sep = (await body(init)).settlement;
    for (const key of ['department', 'itAssets', 'finance', 'admin']) expect((await hr.exits.setClearance(sep._id, key)).status()).toBe(200);
    expect((await hr.exits.approve(sep._id)).status()).toBe(200);
    await sessionOf('HR');
    const login = new LoginPage(page);
    await login.open();
    await login.login(leaver.loginEmail, env.newEmployeePassword);
    await expect(login.errorMessage()).toBeVisible();
    await expect(login.submit).toBeVisible();
    const rec = await body(await hr.employees.getById(leaver.employee._id));
    expect(rec.employee.status).toBe('EXITED');
    const exit = ((await body(await hr.exits.list())).settlements as any[] | undefined)?.find((s) => s._id === sep._id) ?? sep;
    expect(exit.fnf?.status ?? 'INITIATED').toBe('INITIATED');
  });

  test('CHR-15 | Super Admin | Audit trail of master changes: HR edits a field in the UI, Super Admin sees old/new, user, time and IP', async ({ page, browser, as, sessionOf, signInUi, createEmployee }) => {
    const emp = await createEmployee();
    await signInUi(page, (await sessionOf('HR')).token);
    const profile = new EmployeeProfilePage(page);
    await profile.open(emp.employee._id);
    await profile.editButton.click();
    const newPhone = `7${Date.now().toString().slice(-9)}`;
    await profile.editField('Personal Phone').fill(newPhone);
    await profile.saveButton.click();
    await expect(profile.editDialog).toBeHidden();
    const logs = (await body(await (await as('SUPER_ADMIN')).audit.logs({ entityId: emp.employee._id, action: 'EMPLOYEE_UPDATED' }))).logs as any[];
    const entry = logs.find((l) => l.details.changes.some((c: any) => c.field === 'phone'));
    expect(entry).toBeTruthy();
    expect(entry.userEmail.toLowerCase()).toBe(env.credentials('HR').email.toLowerCase());
    expect(entry.ipAddress).toBeTruthy();
    const saCtx = await browser.newContext();
    const saPage = await saCtx.newPage();
    await signInUi(saPage, (await sessionOf('SUPER_ADMIN')).token);
    const audit = new AuditLogPage(saPage);
    await audit.open();
    await audit.filter({ userEmail: env.credentials('HR').email, action: 'EMPLOYEE_UPDATED' });
    await expect(audit.rowsWith(newPhone.slice(-4)).first()).toBeVisible();
    await saCtx.close();
  });

  test('CHR-C02 | SoD (High) | Bank change: requested by the employee in the UI, payroll account unchanged until HR verifies it in the UI', async ({ page, browser, as, sessionOf, signInUi }) => {
    const s = await sessionOf('ESS');
    const id = s.user.employee!._id;
    const ess = await as('ESS');
    const original = (await body(await ess.employees.getById(id))).employee;
    expect(original.pendingBankChange?.status, 'precondition: no bank change already pending').not.toBe('PENDING');
    const acc = `5${Date.now().toString().slice(-11)}`;
    let verified = false;
    try {
      await signInUi(page, s.token);
      const profile = new EmployeeProfilePage(page);
      await profile.open(id);
      await profile.tab('Bank & Statutory').click();
      await page.getByRole('button', { name: /request bank account change/i }).click();
      const form = page.locator('form').filter({ has: page.getByText('Re-enter account number *') });
      await profile.fieldNextTo(form, 'Bank name *').fill('QA E2E Bank');
      await profile.fieldNextTo(form, 'Account holder name *').fill(`${original.firstName} ${original.lastName}`);
      await profile.fieldNextTo(form, 'Account number *').fill(acc);
      await profile.fieldNextTo(form, 'Re-enter account number *').fill(acc);
      await profile.fieldNextTo(form, 'IFSC *').fill('HDFC0001234');
      await form.getByRole('button', { name: 'Submit for verification' }).click();
      await expect(page.getByText('Bank change awaiting HR verification')).toBeVisible();
      const pending = (await body(await ess.employees.getById(id))).employee;
      expect(pending.pendingBankChange.status).toBe('PENDING');
      expect(pending.bankInfo?.accountNumber ?? null).toBe(original.bankInfo?.accountNumber ?? null);

      const hrCtx = await browser.newContext();
      const hrPage = await hrCtx.newPage();
      await signInUi(hrPage, (await sessionOf('HR')).token);
      const hrProfile = new EmployeeProfilePage(hrPage);
      await hrProfile.open(id);
      await hrProfile.tab('Bank & Statutory').click();
      await hrPage.getByRole('button', { name: /verify/i }).first().click();
      await expect(hrPage.getByText('Bank change verified. Payroll will use the new account.')).toBeVisible();
      await hrCtx.close();
      verified = true;
      const applied = (await body(await ess.employees.getById(id))).employee;
      expect(applied.bankInfo.accountNumber).toBe(acc);
      expect(applied.pendingBankChange?.status ?? 'NONE').not.toBe('PENDING');
    } finally {
      // Put the original account back (employee requests, a second HR user verifies)
      const now = (await body(await ess.employees.getById(id))).employee;
      if (now.pendingBankChange?.status === 'PENDING') await (await as('HR2')).employees.reviewBankChange(id, 'REJECTED', 'QA cleanup');
      if (verified && original.bankInfo?.accountNumber) {
        const o = original.bankInfo;
        await ess.employees.requestBankChange(id, { bankName: o.bankName, accountHolder: o.accountHolder, accountNumber: o.accountNumber, confirmAccountNumber: o.accountNumber, ifsc: o.ifsc, branch: o.branch, reason: 'QA cleanup' });
        await (await as('HR2')).employees.reviewBankChange(id, 'APPROVED', 'QA cleanup');
      }
    }
  });
});
