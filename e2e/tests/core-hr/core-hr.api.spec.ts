/**
 * Core HR — API tests (APIRequestContext).
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Core HR", CHR-01 … CHR-15 and CHR-C01 … CHR-C05.
 */
import { test, expect } from '../../fixtures/test';
import { body } from '../../api';
import { bankChangeData, employeeData, isoDate, pan, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';

/** Fields that must never reach an employee outside HR / payroll (sheet: CHR-05, CHR-06, CHR-C04). */
const DIRECTORY_FIELDS = ['_id', 'employeeCode', 'firstName', 'lastName', 'department', 'designation', 'workEmail', 'extension', 'location'];
const SALARY_BANK_FIELDS = ['annualSalary', 'bankInfo', 'salaryStructure'];
const SENSITIVE_FIELDS = ['annualSalary', 'bankInfo', 'statutory', 'salaryStructure', 'bloodGroup', 'medicalConditions', 'medicalHistory', 'disability', 'allergies'];
const MASK = /[•*X]/;

test.describe('Core HR · API', () => {
  // ---------------------------------------------------------------- CHR-01
  test('CHR-01 | ESS | View own profile: GET /employees is scoped to SELF and returns only the own record', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    const me = (await sessionOf('ESS')).user;
    const res = await ess.employees.list();
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.scope).toBe('SELF');
    expect(b.employees.length).toBe(1);
    expect(b.employees[0]._id).toBe(me.employee?._id);
  });

  test('CHR-01 | ESS | View own profile: own personal, job and document details are returned with FULL access', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    const ownId = (await sessionOf('ESS')).user.employee!._id;
    const res = await ess.employees.getById(ownId);
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.accessLevel).toBe('SELF');
    expect(b.employee._id).toBe(ownId);
    expect(b.employee.sensitiveAccess).toBe('FULL');
    for (const f of ['firstName', 'lastName', 'department', 'designation', 'joiningDate', 'employeeCode']) expect(b.employee[f], `job/personal field ${f}`).toBeTruthy();
    const docs = await body(await ess.documents.list());
    expect(Array.isArray(docs.documents)).toBeTruthy();
    for (const d of docs.documents) expect(d.employeeId, `document ${d._id} belongs to the employee`).toBe(ownId);
  });

  // ---------------------------------------------------------------- CHR-02
  test('CHR-02 | ESS | Update allowed personal fields: mobile and emergency contact are saved and audited with old/new values', async ({ createEmployee, activate, as }) => {
    const ess = await activate(await createEmployee());
    const id = ess.employee._id;
    const newPhone = `9${Date.now().toString().slice(-9)}`;
    const emergency = { name: `Kin ${uid()}`, relationship: 'Sibling', phone: '9123456780' };
    const res = await ess.api.employees.update(id, { phone: newPhone, emergencyContact: emergency });
    expect(res.status()).toBe(200);
    const saved = (await body(await ess.api.employees.getById(id))).employee;
    expect(saved.phone).toBe(newPhone);
    expect(saved.emergencyContact).toMatchObject(emergency);
    const logs = (await body(await (await as('SUPER_ADMIN')).audit.logs({ entityId: id, action: 'EMPLOYEE_UPDATED' }))).logs;
    expect(logs.length).toBeGreaterThan(0);
    const entry = logs[0];
    expect(entry.userEmail?.toLowerCase()).toBe(ess.session.user.email.toLowerCase());
    const phoneChange = entry.details.changes.find((c: any) => c.field === 'phone');
    expect(phoneChange).toBeTruthy();
    expect(String(phoneChange.newValue)).toContain(newPhone.slice(-4));
    expect(entry.details.changes.some((c: any) => c.field.startsWith('emergencyContact.'))).toBeTruthy();
  });

  test('CHR-02 | ESS | Update allowed personal fields: an address change is not saved directly and must go to HR with proof', async ({ createEmployee, activate }) => {
    const ess = await activate(await createEmployee());
    const id = ess.employee._id;
    const address = { line: `${uid()} QA Street`, city: 'Pune', state: 'Maharashtra', postalCode: '411001', country: 'India' };
    const direct = await ess.api.employees.update(id, { currentAddress: address });
    expect(direct.status()).toBe(403);
    expect((await body(direct)).error).toMatch(/request|proof|HR/i);
    const req = await ess.api.employees.requestPersonalChange(id, { currentAddress: address }, files.pdf('address-proof.pdf'));
    expect(req.status()).toBe(200);
    const after = (await body(await ess.api.employees.getById(id))).employee;
    expect(after.pendingPersonalChange?.status).toBe('PENDING');
    expect(after.currentAddress?.line).not.toBe(address.line);
  });

  // ---------------------------------------------------------------- CHR-03
  const restricted: [string, (dept: string) => Record<string, unknown>][] = [
    ['date of joining', () => ({ joiningDate: '2020-01-01' })],
    ['designation', () => ({ designation: 'Chief Everything Officer' })],
    ['grade', () => ({ grade: 'L9' })],
    ['salary', () => ({ annualSalary: 99999999 })],
    ['PAN', () => ({ panNumber: pan() })],
  ];
  for (const [label, change] of restricted) {
    // Uses the seeded ESS account: every call must be refused, so its record is never changed.
    test(`CHR-03 | ESS | Try editing restricted fields: ${label} cannot be changed by the employee (403, value unchanged)`, async ({ as, sessionOf, department }) => {
      const ess = await as('ESS');
      const id = (await sessionOf('ESS')).user.employee!._id;
      const before = (await body(await ess.employees.getById(id))).employee;
      const payload = change(department);
      const res = await ess.employees.update(id, payload);
      expect(res.status()).toBe(403);
      const after = (await body(await ess.employees.getById(id))).employee;
      const key = Object.keys(payload)[0];
      if (key === 'panNumber') expect(after.statutory?.panNumber).toBe(before.statutory?.panNumber);
      else expect(after[key]).toEqual(before[key]);
    });
  }

  test('CHR-03 | ESS | Try editing restricted fields: the profile reports canEditMaster=false and canEditSalary=false', async ({ as, sessionOf }) => {
    const ownId = (await sessionOf('ESS')).user.employee!._id;
    const b = await body(await (await as('ESS')).employees.getById(ownId));
    expect(b.canEditMaster).toBe(false);
    expect(b.canEditSalary).toBe(false);
  });

  // ---------------------------------------------------------------- CHR-04
  test("CHR-04 | ESS | Access another employee's profile by ID: 403 and no data of the other employee", async ({ as, createEmployee }) => {
    const other = await createEmployee();
    const res = await (await as('ESS')).employees.getById(other.employee._id);
    expect(res.status()).toBe(403);
    const text = await res.text();
    expect(text).not.toContain(other.employee.lastName);
    expect(text).not.toContain(other.payload.panNumber as string);
    expect((await body(res)).employee).toBeUndefined();
  });

  test("CHR-04 | ESS | Access another employee's profile by ID: editing it is refused (403)", async ({ as, createEmployee }) => {
    const other = await createEmployee();
    const res = await (await as('ESS')).employees.update(other.employee._id, { phone: '9000000001' });
    expect(res.status()).toBe(403);
  });

  test("CHR-04 | ESS | Access another employee's profile by ID: their documents are not listed or downloadable", async ({ as, createEmployee }) => {
    const other = await createEmployee();
    const hr = await as('HR');
    const up = await hr.documents.upload(other.employee._id, files.pdf(), `QA private ${uid()}`);
    expect(up.status()).toBe(201);
    const docId = (await body(up)).document._id;
    const ess = await as('ESS');
    const listed = (await body(await ess.documents.list({ employeeId: other.employee._id }))).documents;
    expect(listed.map((d: any) => d._id)).not.toContain(docId);
    expect((await ess.documents.download(docId)).status()).toBe(403);
    await hr.documents.remove(docId);
  });

  // ---------------------------------------------------------------- CHR-05
  test('CHR-05 | ESS | Employee directory: only public fields are returned (name, dept, designation, email, extension, location)', async ({ as }) => {
    const res = await (await as('ESS')).employees.directory();
    expect(res.status()).toBe(200);
    const rows = (await body(res)).employees;
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) {
      for (const k of Object.keys(r)) expect(DIRECTORY_FIELDS, `unexpected directory field "${k}"`).toContain(k);
      for (const k of ['dob', 'currentAddress', 'permanentAddress', 'annualSalary', 'statutory', 'bankInfo', 'panNumber', 'aadhaarNumber', 'phone', 'personalEmail']) expect(r[k]).toBeUndefined();
    }
  });

  test('CHR-05 | ESS | Employee directory: searching a colleague returns them with public info only', async ({ as, createEmployee }) => {
    const colleague = await createEmployee();
    const res = await (await as('ESS')).employees.directory({ search: colleague.employee.lastName });
    const rows = (await body(res)).employees;
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ firstName: colleague.employee.firstName, lastName: colleague.employee.lastName, department: colleague.payload.department });
    expect(JSON.stringify(rows[0])).not.toContain(colleague.payload.panNumber as string);
    expect(JSON.stringify(rows[0])).not.toContain(colleague.payload.aadhaarNumber as string);
  });

  // ---------------------------------------------------------------- CHR-06
  test('CHR-06 | Manager | View team members: list is scoped to TEAM and contains only direct / indirect reportees', async ({ as, sessionOf, createEmployee }) => {
    const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
    const reportee = await createEmployee({ reportingManagerId: mgrId });
    const b = await body(await (await as('MANAGER')).employees.list());
    expect(b.scope).toBe('TEAM');
    const ids = b.employees.map((e: any) => e._id);
    expect(ids).toContain(reportee.employee._id);
    const all = (await body(await (await as('HR')).employees.list())).employees as any[];
    const byId = new Map(all.map((e) => [e._id, e]));
    const reportsTo = (id: string): boolean => {
      for (let cur = byId.get(id), hops = 0; cur && hops < 20; cur = byId.get(cur.reportingManagerId), hops++) if (cur.reportingManagerId === mgrId) return true;
      return false;
    };
    for (const id of ids) if (id !== mgrId) expect(reportsTo(id), `employee ${id} is not a reportee of the manager`).toBeTruthy();
  });

  test('CHR-06 | Manager | View team members: no salary or bank details are returned for reportees', async ({ as, sessionOf, createEmployee }) => {
    const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
    const reportee = await createEmployee({ reportingManagerId: mgrId });
    const mgr = await as('MANAGER');
    const list = (await body(await mgr.employees.list())).employees as any[];
    for (const e of list.filter((x) => x._id !== mgrId)) for (const f of SALARY_BANK_FIELDS) expect(e[f], `${f} of ${e.employeeCode}`).toBeUndefined();
    const one = await body(await mgr.employees.getById(reportee.employee._id));
    expect(one.accessLevel).toBe('TEAM');
    for (const f of SALARY_BANK_FIELDS) expect(one.employee[f]).toBeUndefined();
  });

  test("CHR-06 | Manager | View team members: a reportee's documents list shows only that reportee's documents", async ({ as, sessionOf, createEmployee }) => {
    // Sheet remark (23 Dec): the manager's OWN documents appeared inside a reportee's Documents tab.
    const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
    const reportee = await createEmployee({ reportingManagerId: mgrId });
    const docs = (await body(await (await as('MANAGER')).documents.list({ employeeId: reportee.employee._id }))).documents as any[];
    for (const d of docs) expect(d.employeeId, `document "${d.title}" belongs to someone else`).toBe(reportee.employee._id);
  });

  // ---------------------------------------------------------------- CHR-07
  test('CHR-07 | Manager | Edit reportee master data: the API reports read-only (canEdit=false)', async ({ as, sessionOf, createEmployee }) => {
    const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
    const reportee = await createEmployee({ reportingManagerId: mgrId });
    const b = await body(await (await as('MANAGER')).employees.getById(reportee.employee._id));
    expect(b.canEdit).toBe(false);
    expect(b.canEditMaster).toBe(false);
  });

  for (const [label, change] of [['designation', { designation: 'Edited by manager' }], ['mobile', { phone: '9000000002' }], ['department', { department: 'Finance' }]] as const) {
    test(`CHR-07 | Manager | Edit reportee master data: changing ${label} is refused (403, value unchanged)`, async ({ as, sessionOf, createEmployee }) => {
      const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
      const reportee = await createEmployee({ reportingManagerId: mgrId });
      const res = await (await as('MANAGER')).employees.update(reportee.employee._id, change);
      expect(res.status()).toBe(403);
      const after = (await body(await (await as('HR')).employees.getById(reportee.employee._id))).employee;
      const key = Object.keys(change)[0];
      expect(after[key]).toBe(reportee.employee[key] ?? reportee.payload[key]);
    });
  }

  // ---------------------------------------------------------------- CHR-08
  test('CHR-08 | HR | Create new employee: all mandatory fields saves the employee and an Employee ID is auto-generated', async ({ as, department }) => {
    const hr = await as('HR');
    const data = employeeData(department);
    const res = await hr.employees.create(data);
    expect(res.status()).toBe(201);
    const b = await body(res);
    expect(b.employee.employeeCode).toMatch(/^[A-Z]+-\d+$/);
    expect(b.loginId).toBeTruthy();
    const all = (await body(await hr.employees.list())).employees as any[];
    expect(all.filter((e) => e.employeeCode === b.employee.employeeCode).length).toBe(1);
    await (await as('ADMIN')).employees.setStatus(b.employee._id, 'INACTIVE', false);
  });

  for (const field of ['firstName', 'lastName', 'phone', 'department', 'designation', 'joiningDate']) {
    test(`CHR-08 | HR | Create new employee: missing ${field} gives a validation error and nothing is saved`, async ({ as, department }) => {
      const hr = await as('HR');
      const data: Record<string, unknown> = employeeData(department);
      delete data[field];
      const res = await hr.employees.create(data);
      expect(res.status()).toBe(400);
      const b = await body(res);
      expect([b.error, ...(b.errors || [])].join(' ')).not.toBe('');
      const found = (await body(await hr.employees.list({ search: data.lastName as string }))).employees as any[];
      expect(found.filter((e) => e.personalEmail === data.personalEmail).length).toBe(0);
    });
  }

  for (const dup of ['PAN', 'Aadhaar', 'work email', 'employee code'] as const) {
    test(`CHR-08 | HR | Create new employee: duplicate ${dup} is blocked`, async ({ as, createEmployee, department }) => {
      const first = await createEmployee();
      const overrides: Record<string, unknown> = {
        PAN: { panNumber: first.payload.panNumber },
        Aadhaar: { aadhaarNumber: first.payload.aadhaarNumber },
        'work email': { workEmail: first.payload.workEmail },
        'employee code': { employeeCode: first.employee.employeeCode },
      }[dup];
      const data = employeeData(department, overrides);
      const res = await (await as('HR')).employees.create(data);
      const b = await body(res);
      if (res.status() === 201) await (await as('ADMIN')).employees.setStatus(b.employee._id, 'INACTIVE', false);
      expect(res.status(), `duplicate ${dup} was accepted`).toBe(400);
      expect([b.error, ...(b.errors || [])].join(' ').toLowerCase()).toMatch(/already|duplicate|in use|exists/);
    });
  }

  // ---------------------------------------------------------------- CHR-09
  test('CHR-09 | HR | Bulk import employees: valid rows imported, row-wise errors for bad rows, no partial records', async ({ as, department }) => {
    const hr = await as('HR');
    const good = employeeData(department);
    const badPan = employeeData(department, { panNumber: 'NOTAPAN' });
    const noDept = employeeData(department, { department: `Nope ${uid()}` });
    const dupAadhaar = employeeData(department, { aadhaarNumber: good.aadhaarNumber });
    const header = ['First name', 'Last name', 'Work email', 'Personal email', 'Mobile', 'Department', 'Designation', 'Date of joining', 'PAN', 'Aadhaar'];
    const row = (e: any) => [e.firstName, e.lastName, e.workEmail, e.personalEmail, e.phone, e.department, e.designation, e.joiningDate, e.panNumber, e.aadhaarNumber];
    const csv = files.csv([header, row(good), row(badPan), row(noDept), row(dupAadhaar)]);

    const dry = await body(await hr.bulk.upload('employees', csv, true));
    expect(dry.summary).toMatchObject({ total: 4, valid: 1, failed: 3, saved: 0, dryRun: true });

    const res = await hr.bulk.upload('employees', csv, false);
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.summary).toMatchObject({ total: 4, valid: 1, failed: 3, saved: 1, dryRun: false });
    const byRow = (n: number) => b.results.find((r: any) => r.row === n);
    const rows = b.results.map((r: any) => r.row).sort((x: number, y: number) => x - y);
    expect(byRow(rows[0]).status).toBe('SAVED');
    for (const n of rows.slice(1)) {
      expect(byRow(n).status).toBe('FAILED');
      expect(byRow(n).errors.length).toBeGreaterThan(0);
    }
    expect(byRow(rows[1]).errors.join(' ')).toMatch(/PAN/i);
    expect(byRow(rows[2]).errors.join(' ')).toMatch(/department/i);
    expect(byRow(rows[3]).errors.join(' ')).toMatch(/Aadhaar|row/i);

    const all = (await body(await hr.employees.list())).employees as any[];
    const saved = all.filter((e) => e.lastName === good.lastName);
    expect(saved.length).toBe(1);
    for (const bad of [badPan, noDept, dupAadhaar]) expect(all.filter((e) => e.lastName === bad.lastName).length).toBe(0);
    await (await as('ADMIN')).employees.setStatus(saved[0]._id, 'INACTIVE', false);
  });

  // ---------------------------------------------------------------- CHR-10
  test('CHR-10 | HR | Designation change: history kept with effective date and the old value is not lost', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const hr = await as('HR');
    const newTitle = `Senior QA ${uid()}`;
    const res = await hr.lifecycle.record({ employeeId: emp.employee._id, eventType: 'DESIGNATION_CHANGE', effectiveDate: isoDate(0), newValue: newTitle, reason: 'QA automation' });
    expect(res.status()).toBe(201);
    const events = (await body(await hr.lifecycle.events({ employeeId: emp.employee._id }))).events as any[];
    const ev = events.find((e) => e.newValue === newTitle);
    expect(ev).toBeTruthy();
    expect(ev.previousValue).toBe(emp.payload.designation);
    expect(ev.effectiveDate).toBe(isoDate(0));
    expect((await body(await hr.employees.getById(emp.employee._id))).employee.designation).toBe(newTitle);
  });

  test('CHR-10 | HR | Transfer: department change kept in history with effective date and the old department', async ({ as, createEmployee, department }) => {
    const emp = await createEmployee();
    const hr = await as('HR');
    const depts = ((await body(await hr.org.departments())).departments as any[]).map((d) => d.name).filter((n) => n !== department);
    expect(depts.length, 'needs a second department').toBeGreaterThan(0);
    const res = await hr.lifecycle.record({ employeeId: emp.employee._id, eventType: 'TRANSFER', effectiveDate: isoDate(0), newValue: depts[0], reason: 'QA automation transfer' });
    expect(res.status()).toBe(201);
    const ev = ((await body(await hr.lifecycle.events({ employeeId: emp.employee._id }))).events as any[]).find((e) => e.eventType === 'TRANSFER');
    expect(ev).toMatchObject({ previousValue: department, newValue: depts[0], effectiveDate: isoDate(0) });
    expect((await body(await hr.employees.getById(emp.employee._id))).employee.department).toBe(depts[0]);
  });

  test('CHR-10 | HR | Promotion: a second change keeps both entries in the history', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const hr = await as('HR');
    const t1 = `Lead QA ${uid()}`, t2 = `Principal QA ${uid()}`;
    expect((await hr.lifecycle.record({ employeeId: emp.employee._id, eventType: 'PROMOTION', effectiveDate: isoDate(0), newValue: t1, reason: 'QA promotion 1' })).status()).toBe(201);
    expect((await hr.lifecycle.record({ employeeId: emp.employee._id, eventType: 'PROMOTION', effectiveDate: isoDate(0), newValue: t2, reason: 'QA promotion 2' })).status()).toBe(201);
    const events = (await body(await hr.lifecycle.events({ employeeId: emp.employee._id }))).events as any[];
    const promos = events.filter((e) => e.eventType === 'PROMOTION');
    expect(promos.map((e) => e.newValue)).toEqual(expect.arrayContaining([t1, t2]));
    expect(promos.find((e) => e.newValue === t2).previousValue).toBe(t1);
  });

  // ---------------------------------------------------------------- CHR-11
  test('CHR-11 | HR | Upload employee documents: an allowed type (PDF) is saved', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const hr = await as('HR');
    const title = `Offer letter ${uid()}`;
    const res = await hr.documents.upload(emp.employee._id, files.pdf('offer-letter.pdf'), title);
    expect(res.status()).toBe(201);
    const doc = (await body(res)).document;
    expect(doc).toMatchObject({ employeeId: emp.employee._id, title });
    await hr.documents.remove(doc._id);
  });

  test('CHR-11 | HR | Upload employee documents: a wrong file type is rejected', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const res = await (await as('HR')).documents.upload(emp.employee._id, files.exe(), `Bad type ${uid()}`);
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/not an allowed file type/i);
  });

  test('CHR-11 | HR | Upload employee documents: an oversize file (> 4 MB) is rejected', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const res = await (await as('HR')).documents.upload(emp.employee._id, files.oversizedPdf(), `Too big ${uid()}`);
    expect([400, 413]).toContain(res.status());
    expect(await res.text()).toMatch(/too large|larger|4 ?MB/i);
  });

  test('CHR-11 | HR | Upload employee documents: visible only to HR and that employee', async ({ as, createEmployee, activate }) => {
    const owner = await activate(await createEmployee());
    const hr = await as('HR');
    const up = await hr.documents.upload(owner.employee._id, files.pdf('id-proof.pdf'), `ID proof ${uid()}`, 'IDENTITY');
    expect(up.status()).toBe(201);
    const docId = (await body(up)).document._id;
    expect(((await body(await owner.api.documents.list())).documents as any[]).map((d) => d._id)).toContain(docId);
    expect((await owner.api.documents.download(docId)).status()).toBe(200);
    expect(((await body(await hr.documents.list({ employeeId: owner.employee._id }))).documents as any[]).map((d) => d._id)).toContain(docId);
    for (const role of ['ESS', 'MANAGER', 'FINANCE'] as const) {
      const other = await as(role);
      expect(((await body(await other.documents.list({ employeeId: owner.employee._id }))).documents as any[]).map((d) => d._id), `${role} list`).not.toContain(docId);
      expect((await other.documents.download(docId)).status(), `${role} download`).toBe(403);
    }
    await hr.documents.remove(docId);
  });

  // ---------------------------------------------------------------- CHR-12
  test('CHR-12 | HR | Employee exit: F&F triggered, login disabled after LWD, record retained', async ({ as, createEmployee, activate, sessionOf }) => {
    const leaver = await activate(await createEmployee());
    const hr = await as('HR');
    const init = await hr.exits.initiate({
      employeeId: leaver.employee._id, separationType: 'RESIGNATION', resignationDate: isoDate(-31), lastWorkingDay: isoDate(-1), noticePeriodDays: 30, reason: 'QA automation exit',
    });
    expect(init.status(), JSON.stringify(await body(init)).slice(0, 300)).toBe(201);
    const sep = (await body(init)).settlement;
    for (const key of ['department', 'itAssets', 'finance', 'admin']) expect((await hr.exits.setClearance(sep._id, key)).status(), `clearance ${key}`).toBe(200);
    const appr = await hr.exits.approve(sep._id);
    expect(appr.status()).toBe(200);
    expect((await body(appr)).settlement?.fnf?.status ?? (await body(appr)).fnf?.status).toBe('INITIATED');
    // Exits whose LWD has passed are closed on the next sign-in by anyone
    await sessionOf('HR');
    const relogin = await hr.auth.login(leaver.loginEmail, process.env.NEW_EMPLOYEE_PASSWORD!);
    expect([401, 403]).toContain(relogin.status());
    expect((await leaver.api.employees.getById(leaver.employee._id)).status()).toBe(401);
    const record = await hr.employees.getById(leaver.employee._id);
    expect(record.status()).toBe(200);
    expect((await body(record)).employee.status).toBe('EXITED');
  });

  // ---------------------------------------------------------------- CHR-13
  test('CHR-13 | Admin | Org structure setup: department, location and grade masters are created', async ({ as }) => {
    const admin = await as('ADMIN');
    const tag = uid();
    const dept = await admin.org.createDepartment(`QA Dept ${tag}`, `Q${tag.slice(-6)}`);
    expect(dept.status()).toBe(201);
    expect((await body(dept)).department).toMatchObject({ name: `QA Dept ${tag}` });
    const loc = await admin.org.createLocation({ name: `QA Location ${tag}`, city: 'Pune' });
    expect(loc.status()).toBe(201);
    expect((await body(loc)).location).toMatchObject({ name: `QA Location ${tag}` });
    const grade = await admin.org.createGrade({ code: `Q${tag.slice(-5)}`, name: `QA Grade ${tag}`, rank: 1 });
    expect(grade.status()).toBe(201);
    const gradeId = (await body(grade)).grade._id;
    expect(((await body(await admin.org.departments())).departments as any[]).some((d) => d.name === `QA Dept ${tag}`)).toBeTruthy();
    expect(((await body(await admin.org.locations())).locations as any[]).some((l) => l.name === `QA Location ${tag}`)).toBeTruthy();
    expect(((await body(await admin.org.grades())).grades as any[]).some((g) => g._id === gradeId)).toBeTruthy();
    await admin.org.deleteGrade(gradeId);
  });

  test('CHR-13 | Admin | Org structure setup: a duplicate department is refused (409)', async ({ as, department }) => {
    const res = await (await as('ADMIN')).org.createDepartment(department, `D${uid().slice(-6)}`);
    expect(res.status()).toBe(409);
  });

  test('CHR-13 | Admin | Org structure setup: circular reporting A->B and B->A is blocked', async ({ as, createEmployee }) => {
    const a = await createEmployee();
    const b = await createEmployee({ reportingManagerId: a.employee._id });
    const res = await (await as('ADMIN')).employees.update(a.employee._id, { reportingManagerId: b.employee._id });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/circular/i);
    expect((await body(await (await as('HR')).employees.getById(a.employee._id))).employee.reportingManagerId ?? null).not.toBe(b.employee._id);
  });

  // ---------------------------------------------------------------- CHR-14
  test('CHR-14 | Auditor | View employee master: read-only access with PAN and Aadhaar masked', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const b = await body(await (await as('AUDITOR')).employees.getById(emp.employee._id));
    expect(b.canEdit).toBe(false);
    expect(b.canEditMaster).toBe(false);
    expect(b.employee.sensitiveAccess).toBe('MASKED');
    const st = b.employee.statutory || {};
    expect(st.panNumber).toBeUndefined();
    expect(st.aadhaarNumber).toBeUndefined();
    expect(st.panMasked).toMatch(MASK);
    expect(st.aadhaarMasked).toMatch(MASK);
    expect(JSON.stringify(b)).not.toContain(emp.payload.panNumber as string);
    expect(JSON.stringify(b)).not.toContain(emp.payload.aadhaarNumber as string);
  });

  test('CHR-14 | Auditor | View employee master: bank account number masked', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const bank = bankChangeData(`${emp.employee.firstName} ${emp.employee.lastName}`);
    const hr = await as('HR');
    expect((await hr.employees.requestBankChange(emp.employee._id, bank)).status()).toBe(200);
    expect((await (await as('HR2')).employees.reviewBankChange(emp.employee._id, 'APPROVED')).status()).toBe(200);
    const b = await body(await (await as('AUDITOR')).employees.getById(emp.employee._id));
    expect(b.employee.bankInfo?.accountNumber).toBeUndefined();
    expect(b.employee.bankInfo?.accountNumberMasked).toMatch(MASK);
    expect(JSON.stringify(b)).not.toContain(bank.accountNumber);
  });

  test('CHR-14 | Auditor | View employee master: edit and delete are refused', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const auditor = await as('AUDITOR');
    expect((await auditor.employees.update(emp.employee._id, { designation: 'Changed by auditor' })).status()).toBe(403);
    expect((await auditor.employees.setStatus(emp.employee._id, 'INACTIVE', false)).status()).toBe(403);
    expect((await auditor.ctx.delete(`employees/${emp.employee._id}`)).ok()).toBeFalsy();
  });

  // ---------------------------------------------------------------- CHR-15
  test('CHR-15 | Super Admin | Audit trail of master changes: old value, new value, user, date-time and IP are logged', async ({ as, sessionOf, createEmployee }) => {
    const emp = await createEmployee();
    const newTitle = `Audited QA ${uid()}`;
    const started = Date.now();
    expect((await (await as('HR')).employees.update(emp.employee._id, { designation: newTitle })).status()).toBe(200);
    const logs = (await body(await (await as('SUPER_ADMIN')).audit.logs({ entityId: emp.employee._id, action: 'EMPLOYEE_UPDATED' }))).logs as any[];
    const entry = logs.find((l) => (l.details?.changes || []).some((c: any) => c.field === 'designation' && c.newValue === newTitle));
    expect(entry, 'audit entry for the designation change').toBeTruthy();
    const change = entry.details.changes.find((c: any) => c.field === 'designation');
    expect(change.oldValue).toBe(emp.payload.designation);
    expect(change.newValue).toBe(newTitle);
    expect(entry.userEmail.toLowerCase()).toBe((await sessionOf('HR')).user.email.toLowerCase());
    expect(Date.parse(entry.timestamp)).toBeGreaterThanOrEqual(started - 60_000);
    expect(entry.ipAddress).toBeTruthy();
    expect(entry.ipAddress).not.toBe('system');
  });

  test('CHR-15 | Super Admin | Audit trail of master changes: log entries cannot be edited or deleted, even by Super Admin', async ({ as }) => {
    const sa = await as('SUPER_ADMIN');
    const latest = ((await body(await sa.audit.logs({ limit: 1 }))).logs as any[])[0];
    expect(latest).toBeTruthy();
    expect((await sa.audit.editLog(latest._id)).status()).toBe(403);
    expect((await sa.audit.patchLog(latest._id)).status()).toBe(403);
    expect((await sa.audit.deleteLog(latest._id)).status()).toBe(403);
    expect((await sa.audit.deleteAll()).status()).toBe(403);
    const again = ((await body(await sa.audit.logs({ entityId: latest.entityId }))).logs as any[]).find((l) => l._id === latest._id);
    expect(again).toMatchObject({ action: latest.action, timestamp: latest.timestamp });
  });

  // ---------------------------------------------------------------- CHR-C01
  test("CHR-C01 | SoD (High) | HR creates an employee and prepares payroll: the same HR user cannot approve that payroll", async ({ as, createEmployee }) => {
    await createEmployee();
    const hr = await as('HR');
    const month = await hr.payroll.openMonth();
    const prep = await hr.payroll.prepare(month);
    expect(prep.status(), `setup: prepare payroll ${month}: ${(await prep.text()).slice(0, 300)}`).toBe(200);
    const approve = await hr.payroll.approve(month);
    const approved = approve.ok();
    if (!approved) await (await as('FINANCE')).payroll.reject(month);
    expect(approve.status(), 'maker approved their own payroll (no separate checker)').toBe(403);
  });

  // ---------------------------------------------------------------- CHR-C02
  test('CHR-C02 | SoD (High) | Employee changes own bank account: goes to HR verification before payroll uses it', async ({ as, createEmployee, activate }) => {
    const ess = await activate(await createEmployee());
    const id = ess.employee._id;
    const before = (await body(await ess.api.employees.getById(id))).employee.bankInfo || null;
    const bank = bankChangeData(`${ess.employee.firstName} ${ess.employee.lastName}`);
    const req = await ess.api.employees.requestBankChange(id, bank);
    expect(req.status()).toBe(200);
    expect((await body(req)).message).toMatch(/until HR verifies/i);
    const pending = (await body(await ess.api.employees.getById(id))).employee;
    expect(pending.pendingBankChange?.status).toBe('PENDING');
    expect(pending.bankInfo || null).toEqual(before);
    expect((await ess.api.employees.reviewBankChange(id, 'APPROVED')).status()).toBe(403);
    expect((await (await as('HR')).employees.reviewBankChange(id, 'APPROVED')).status()).toBe(200);
    const applied = (await body(await ess.api.employees.getById(id))).employee;
    expect(applied.bankInfo?.accountNumberMasked?.slice(-4)).toBe(bank.accountNumber.slice(-4));
  });

  test('CHR-C02 | SoD (High) | Bank change requested by HR for an employee cannot be verified by the same HR user', async ({ as, createEmployee }) => {
    const emp = await createEmployee();
    const hr = await as('HR');
    expect((await hr.employees.requestBankChange(emp.employee._id, bankChangeData('QA Holder'))).status()).toBe(200);
    expect((await hr.employees.reviewBankChange(emp.employee._id, 'APPROVED')).status()).toBe(403);
  });

  // ---------------------------------------------------------------- CHR-C03
  for (const [label, change] of [['salary', { annualSalary: 9999999 }], ['grade', { grade: 'L9' }], ['designation', { designation: 'Self-promoted' }]] as const) {
    test(`CHR-C03 | SoD (High) | HR user edits own record: ${label} change is refused`, async ({ as, sessionOf }) => {
      const hrEmpId = (await sessionOf('HR')).user.employee?._id;
      expect(hrEmpId, 'HR account must be linked to an employee record').toBeTruthy();
      const hr = await as('HR');
      const before = (await body(await hr.employees.getById(hrEmpId!))).employee;
      const res = await hr.employees.update(hrEmpId!, change);
      expect(res.status()).toBe(403);
      const key = Object.keys(change)[0];
      expect((await body(await hr.employees.getById(hrEmpId!))).employee[key]).toEqual(before[key]);
    });
  }

  test('CHR-C03 | SoD (High) | HR user edits own record: own status change and own lifecycle event are refused', async ({ as, sessionOf }) => {
    const hrEmpId = (await sessionOf('HR')).user.employee!._id;
    const hr = await as('HR');
    expect((await hr.employees.setStatus(hrEmpId, 'ACTIVE')).status()).toBe(403);
    expect((await hr.lifecycle.record({ employeeId: hrEmpId, eventType: 'PROMOTION', effectiveDate: isoDate(0), newValue: 'Head of HR', reason: 'self' })).status()).toBe(403);
  });

  test('CHR-C03 | SoD (High) | HR user edits own record: the profile reports canEditMaster=false on own record', async ({ as, sessionOf }) => {
    const hrEmpId = (await sessionOf('HR')).user.employee!._id;
    const b = await body(await (await as('HR')).employees.getById(hrEmpId));
    expect(b.accessLevel).toBe('SELF');
    expect(b.canEditMaster).toBe(false);
  });

  // ---------------------------------------------------------------- CHR-C04
  test("CHR-C04 | SoD (High) | Manager opens a reportee: salary, PAN, Aadhaar, bank and medical data are hidden", async ({ as, sessionOf, createEmployee }) => {
    const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
    const reportee = await createEmployee({ reportingManagerId: mgrId, bloodGroup: 'O+' });
    const res = await (await as('MANAGER')).employees.getById(reportee.employee._id);
    expect(res.status()).toBe(200);
    const b = await body(res);
    for (const f of SENSITIVE_FIELDS) expect(b.employee[f], f).toBeUndefined();
    const text = JSON.stringify(b);
    expect(text).not.toContain(reportee.payload.panNumber as string);
    expect(text).not.toContain(reportee.payload.aadhaarNumber as string);
  });

  test('CHR-C04 | SoD (High) | Manager team list: sensitive fields hidden for every reportee', async ({ as, sessionOf }) => {
    const mgrId = (await sessionOf('MANAGER')).user.employee!._id;
    const list = (await body(await (await as('MANAGER')).employees.list())).employees as any[];
    for (const e of list.filter((x) => x._id !== mgrId)) for (const f of SENSITIVE_FIELDS) expect(e[f], `${f} of ${e.employeeCode}`).toBeUndefined();
  });

  // ---------------------------------------------------------------- CHR-C05
  const auditorWrites: [string, (api: any, ctx: { empId: string; dept: string }) => Promise<any>][] = [
    ['create employee (POST /employees)', (a, c) => a.employees.create(employeeData(c.dept))],
    ['edit employee (PUT /employees/{id})', (a, c) => a.employees.update(c.empId, { designation: 'Auditor edit' })],
    ['change status (PATCH /employees/{id}/status)', (a, c) => a.employees.setStatus(c.empId, 'INACTIVE', false)],
    ['create department (POST /departments)', (a) => a.org.createDepartment(`Aud ${uid()}`, `A${uid().slice(-6)}`)],
    ['create grade (POST /grades)', (a) => a.org.createGrade({ code: `A${uid().slice(-5)}`, name: `Aud ${uid()}`, rank: 1 })],
    ['upload document (POST /documents)', (a, c) => a.documents.upload(c.empId, files.pdf(), 'Auditor upload')],
    ['record lifecycle event (POST /lifecycle/events)', (a, c) => a.lifecycle.record({ employeeId: c.empId, eventType: 'PROMOTION', effectiveDate: isoDate(0), newValue: 'X', reason: 'auditor' })],
    ['initiate exit (POST /full-final)', (a, c) => a.exits.initiate({ employeeId: c.empId, separationType: 'RESIGNATION', resignationDate: isoDate(0), lastWorkingDay: isoDate(30), noticePeriodDays: 30, reason: 'auditor' })],
    ['request bank change for someone (POST /employees/{id}/bank-change)', (a, c) => a.employees.requestBankChange(c.empId, bankChangeData('Aud'))],
    ['prepare payroll (POST /payroll/run)', (a) => a.payroll.prepare(isoDate(0).slice(0, 7))],
    ['approve payroll (POST /payroll/approve)', (a) => a.payroll.approve(isoDate(0).slice(0, 7))],
    ['bulk import (POST /bulk/employees)', (a) => a.bulk.upload('employees', files.csv([['First name'], ['X']]), true)],
    ['edit audit log (PUT /audit-logs/{id})', (a) => a.audit.editLog('any')],
    ['delete audit log (DELETE /audit-logs/{id})', (a) => a.audit.deleteLog('any')],
  ];
  for (const [label, call] of auditorWrites) {
    test(`CHR-C05 | SoD (High) | Auditor is read-only everywhere: ${label} is refused`, async ({ as, createEmployee, department }) => {
      const emp = await createEmployee();
      const res = await call(await as('AUDITOR'), { empId: emp.employee._id, dept: department });
      if (res.status() === 201 && label.startsWith('create employee')) await (await as('ADMIN')).employees.setStatus((await body(res)).employee._id, 'INACTIVE', false);
      expect(res.status(), `${label}: ${(await res.text()).slice(0, 200)}`).toBe(403);
    });
  }

  test('CHR-C05 | SoD (High) | Auditor is read-only everywhere: read access to the employee master and audit log works', async ({ as }) => {
    const auditor = await as('AUDITOR');
    const list = await auditor.employees.list();
    expect(list.status()).toBe(200);
    expect((await body(list)).scope).toBe('ALL');
    const logs = await auditor.audit.logs({ limit: 5 });
    expect(logs.status()).toBe(200);
    expect((await body(logs)).immutable).toBe(true);
  });
});
