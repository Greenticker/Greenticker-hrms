/**
 * Admin — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Admin" (ADM-01 … ADM-14, ADM-C01 … ADM-C05).
 *
 * Security settings changed here (session, MFA, permissions, workflows) are put back in `finally`. Sign-in tests use one
 * scratch employee whose login is activated once and cached (activation links are rate-limited).
 */
import { test, expect } from '../../fixtures/leave';
import { Api, body } from '../../api';
import { employeeData, isoDate, uid } from '../../fixtures/data';
import { auditFor, notified } from '../../utils/checks';
import { AUTH_DIR, newApiContext, sessionFor } from '../../utils/auth';
import { env, RoleKey } from '../../utils/env';
import { acknowledgePendingPolicies } from '../../utils/policies';
import * as fs from 'fs';
import * as path from 'path';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
const jwt = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf-8'));

interface Person { token: string; employeeId: string; userId: string; login: string; password: string }
const PERSON_FILE = path.join(AUTH_DIR, 'admin-person.json');
/** A signed-in scratch employee (cached 10 minutes; activation is rate-limited). */
async function person(): Promise<Person> {
  if (fs.existsSync(PERSON_FILE) && Date.now() - fs.statSync(PERSON_FILE).mtimeMs < 10 * 60_000) {
    const p = JSON.parse(fs.readFileSync(PERSON_FILE, 'utf-8')) as Person;
    const anon = new Api(await newApiContext());
    const res = await anon.auth.login(p.login, p.password);
    const b = res.ok() ? await body(res) : {};
    await anon.ctx.dispose();
    if (b.accessToken) return { ...p, token: b.accessToken };
  }
  const hr = new Api(await newApiContext((await sessionFor('HR')).token));
  const dept = ((await body(await hr.org.departments())).departments as any[])[0].name;
  const created = await body(await hr.employees.create(employeeData(dept)));
  await hr.ctx.dispose();
  const token = /token=([^&]+)/.exec(String(created.invite?.devInviteLink))?.[1];
  if (!token) throw new Error(`Test setup: no invite link: ${JSON.stringify(created).slice(0, 300)}`);
  const anon = new Api(await newApiContext());
  const setup = await body(await anon.auth.setupPassword(decodeURIComponent(token), env.newEmployeePassword));
  await anon.ctx.dispose();
  if (!setup.accessToken) throw new Error(`Test setup: setup-password failed: ${JSON.stringify(setup).slice(0, 300)}`);
  const me = new Api(await newApiContext(setup.accessToken));
  await acknowledgePendingPolicies(me);
  await me.ctx.dispose();
  const p: Person = { token: setup.accessToken, employeeId: created.employee._id, userId: setup.user.id || setup.user._id, login: created.loginId || created.loginEmail, password: env.newEmployeePassword };
  fs.writeFileSync(PERSON_FILE, JSON.stringify(p));
  return p;
}
async function userOf(api: Api, employeeId: string) {
  return ((await body(await api.admin.users())).users as any[]).find((u) => u.employeeId === employeeId);
}

test.describe('Admin · API · users and roles', () => {
  test('ADM-01 | Admin | Create user and assign role: every employee gets one login; the role change is applied after approval', async ({ as, createEmployee }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const e = (await createEmployee()).employee;
    const u = await userOf(admin, e._id);
    expect(u, 'a login is created with the employee record').toMatchObject({ role: 'EMPLOYEE', employeeId: e._id, employeeCode: e.employeeCode, isActive: true });
    const dup = await admin.admin.createUser({ employeeId: e._id, role: 'MANAGER', email: `qa.${uid()}@example.com` });
    expect(dup.status()).toBe(400);
    expect(await err(dup)).toBe(`${e.firstName} ${e.lastName} already has a login; one person, one login.`);
    const req = await body(await admin.admin.changeRole(u._id, 'MANAGER'));
    expect(req).toMatchObject({ pendingApproval: true, user: { role: 'EMPLOYEE', pendingRole: { role: 'MANAGER' } } });
    expect(await notified(sa, /Role change to approve/)).toBeTruthy();
    expect((await admin.admin.approveRole(u._id)).status(), 'Admin cannot approve').toBe(403);
    expect((await body(await sa.admin.approveRole(u._id))).user.role).toBe('MANAGER');
    expect((await auditFor(sa, u._id, 'ROLE_CHANGE_APPROVED'))[0].details?.changes ?? (await auditFor(sa, u._id, 'ROLE_CHANGE_APPROVED'))[0].changes).toBeTruthy();
  });

  test('ADM-02 | Admin | Assign role to self: giving oneself Super Admin / HR / Finance is blocked and logged', async ({ as, sessionOf }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const me = (await sessionOf('ADMIN')).user.id;
    for (const role of ['SUPER_ADMIN', 'HR', 'FINANCE']) {
      const res = await admin.admin.changeRole(me, role);
      expect(res.status(), role).toBe(403);
      expect(await err(res)).toBe('You cannot change your own role. Another Super Admin must do it.');
    }
    expect((await body(await sa.admin.users())).users.find((u: any) => u._id === me).role).toBe('ADMIN');
    expect(await auditFor(sa, me, 'SELF_ROLE_CHANGE_BLOCKED')).not.toHaveLength(0);
  });

  test('ADM-03 | Super Admin | Role and permission setup: module rights work exactly as configured', async ({ as }) => {
    const sa = await as('SUPER_ADMIN'); const acc = await as('ACCOUNTS');
    expect((await acc.assets.register()).status(), 'default: Accounts reads the asset register').toBe(200);
    const set = await sa.admin.setPermissions('ACCOUNTS', { asset: 'NO_ACCESS' });
    expect(set.status(), await set.text()).toBe(200);
    try {
      expect((await acc.assets.register()).status(), 'after NO_ACCESS').toBe(403);
      const m = ((await body(await sa.admin.roles())).matrix as any[]).find((x) => x.module === 'asset');
      expect(m.access.ACCOUNTS).toBe('NO_ACCESS');
      expect(m.defaults.ACCOUNTS).toBe('READ_ONLY');
      expect(await err(await sa.admin.setPermissions('ACCOUNTS', { asset: 'GOD_MODE' }))).toBe('Invalid permission asset=GOD_MODE.');
    } finally {
      await sa.admin.setPermissions('ACCOUNTS', { asset: 'DEFAULT' });
    }
    expect((await acc.assets.register()).status(), 'back to default').toBe(200);
    expect(await auditFor(sa, 'ACCOUNTS', 'ROLE_PERMISSIONS_CHANGED')).not.toHaveLength(0);
  });

  test('ADM-08 | ESS | Privilege escalation via URL / API: admin APIs return 403 for an employee', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    const me = (await sessionOf('ESS')).user.id;
    const calls: [string, Promise<any>][] = [
      ['users', ess.admin.users()], ['settings', ess.admin.settings()], ['roles', ess.admin.roles()],
      ['own role', ess.admin.changeRole(me, 'SUPER_ADMIN')], ['permissions', ess.admin.setPermissions('EMPLOYEE', { payroll: 'READ_WRITE' })],
      ['backup', ess.admin.backup()], ['conflicts', ess.admin.roleConflicts()], ['password policy', ess.admin.saveSection('passwordPolicy', { minLength: 8 })],
      ['audit logs', ess.audit.logs()], ['login history', ess.reports.loginHistory()],
    ];
    for (const [what, p] of calls) expect((await p).status(), what).toBe(403);
  });

  test('ADM-C01 | SoD (High) | Admin assigns roles / rights to self: blocked; others\' role changes need a Super Admin', async ({ as, sessionOf, createEmployee }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const self = await admin.admin.setPermissions('ADMIN', { payroll: 'READ_WRITE' });
    if (self.ok()) await sa.admin.setPermissions('ADMIN', { payroll: 'DEFAULT' }); // put it back before failing
    expect(self.status(), 'Admin must not grant their own role payroll access').toBe(403);
    const e = (await createEmployee()).employee;
    const u = await userOf(admin, e._id);
    const create = await admin.admin.createUser({ employeeId: (await sessionOf('ADMIN')).user.employee!._id, role: 'SUPER_ADMIN' });
    expect((await body(create)).errors).toEqual(expect.arrayContaining(['You cannot create a login for yourself.', 'Only a Super Admin can create Super Admin / Admin logins.']));
    expect((await body(await admin.admin.changeRole(u._id, 'HR'))).pendingApproval, 'an Admin\'s role change waits for a Super Admin').toBe(true);
    await sa.admin.approveRole(u._id, 'REJECTED');
    expect((await userOf(sa, e._id)).role).toBe('EMPLOYEE');
  });

  test('ADM-C02 | SoD (High) | One user holds Super Admin AND payroll approver / Finance role: the conflict report finds none', async ({ as }) => {
    const r = await body(await (await as('AUDITOR')).admin.roleConflicts());
    expect(r.rules).toEqual(expect.arrayContaining(['SUPER_ADMIN + FINANCE', 'SUPER_ADMIN + HR', 'HR + FINANCE']));
    const conflicts = (r.findings as any[]).filter((f) => ['ROLE_CONFLICT', 'MULTIPLE_LOGINS'].includes(f.type));
    expect(conflicts, JSON.stringify(conflicts)).toHaveLength(0);
  });

  test('ADM-C03 | SoD (High) | User created without HR request / employee link: blocked; no ghost logins exist', async ({ as }) => {
    const sa = await as('SUPER_ADMIN');
    const res = await sa.admin.createUser({ role: 'EMPLOYEE', email: `qa.ghost.${uid()}@example.com` });
    expect(res.status()).toBe(400);
    expect(await err(res)).toBe('Every login must be linked to an employee record (no ghost users).');
    const ghosts = ((await body(await sa.admin.roleConflicts())).findings as any[]).filter((f) => f.type === 'NO_EMPLOYEE_LINK');
    expect(ghosts.map((g) => `${g.role}`), 'active logins with no employee record').toHaveLength(0);
  });

  test('ADM-C04 | SoD (High) | Generic / shared logins (e.g. \'admin\', \'hr1\'): new ones are refused and none are active', async ({ as, createEmployee }) => {
    const sa = await as('SUPER_ADMIN');
    const e = (await createEmployee()).employee;
    // Free the employee's login first is not possible (one login per person), so the email rule is checked on its own.
    const res = await sa.admin.createUser({ employeeId: e._id, role: 'HR', email: 'hr1@example.com' });
    expect((await body(res)).errors).toContain('Generic or shared logins (admin@, hr1@, info@ ...) are not allowed; use the person\'s own email.');
    const generic = ((await body(await sa.admin.roleConflicts())).findings as any[]).filter((f) => f.type === 'GENERIC_LOGIN');
    expect(generic.map((g) => `${g.role}: ${String(g.email).replace(/@.*/, '@…')}`), 'active generic logins').toEqual([]);
  });
});

test.describe('Admin · API · security settings', () => {
  test('ADM-04 | Admin | Password policy: weak and reused passwords are rejected; expiry and history are configurable', async ({ as }) => {
    const admin = await as('ADMIN');
    const p = await person();
    const me = new Api(await newApiContext(p.token));
    try {
      const policy = (await body(await admin.admin.settings())).settings?.passwordPolicy ?? (await body(await admin.admin.settings())).passwordPolicy;
      expect(policy).toMatchObject({ minLength: expect.any(Number), expiryDays: expect.any(Number), historyCount: expect.any(Number) });
      const change = (n: string) => me.ctx.post('auth/change-password', { data: { currentPassword: p.password, newPassword: n } });
      const weak = await change('abc');
      expect(weak.status()).toBe(400);
      expect(await err(weak)).toBe(`Password must contain at least ${policy.minLength} characters, an uppercase letter, a digit, a special character.`);
      const reuse = await change(p.password);
      expect((await body(reuse)).errors ?? [await err(reuse)]).toContain(`You cannot reuse any of your last ${policy.historyCount} passwords.`);
      expect(await err(await admin.admin.saveSection('passwordPolicy', { minLength: 6 }))).toBe('Minimum length cannot be below 8.');
      expect(await err(await admin.admin.saveSection('passwordPolicy', { historyCount: 30 }))).toBe('Password history must be 0–24.');
    } finally { await me.ctx.dispose(); }
  });

  test('ADM-05 | Admin | Account lockout: N wrong passwords lock the account; an admin unlocks it', async ({ as }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const p = await person();
    const max = ((await body(await admin.admin.settings())).settings ?? (await body(await admin.admin.settings()))).lockout.maxAttempts as number;
    const anon = new Api(await newApiContext());
    try {
      for (let i = 1; i < max; i++) expect((await anon.auth.login(p.login, 'Wrong-Passw0rd!')).status(), `attempt ${i}`).toBe(401);
      const locked = await anon.auth.login(p.login, 'Wrong-Passw0rd!');
      expect(locked.status()).toBe(423);
      expect(await err(locked)).toMatch(/^Too many failed attempts\. The account is locked for \d+ minutes\.$/);
      expect((await anon.auth.login(p.login, p.password)).status(), 'even the right password is refused while locked').toBe(423);
      expect((await userOf(sa, p.employeeId)).lockedUntil).toBeTruthy();
      const hist = await body(await sa.reports.loginHistory());
      expect((hist.lockouts as any[]).some((r) => r.userId === p.userId && r.reason === 'LOCKED_OUT')).toBeTruthy();
      expect((await body(await admin.admin.unlock(p.userId))).user).toMatchObject({ lockedUntil: null, failedLogins: 0 });
      expect((await anon.auth.login(p.login, p.password)).ok(), 'after unlock').toBeTruthy();
      expect(await auditFor(sa, p.userId, 'ACCOUNT_LOCKED')).not.toHaveLength(0);
    } finally {
      await admin.admin.unlock(p.userId);
      await anon.ctx.dispose();
    }
  });

  test('ADM-06 | Admin | MFA / OTP: with MFA on, sign-in needs the OTP and a wrong OTP is rejected', async ({ as }) => {
    const admin = await as('ADMIN');
    const p = await person();
    const anon = new Api(await newApiContext());
    expect((await body(await admin.admin.setMfa(p.userId, true))).user.mfaEnabled).toBe(true);
    try {
      const first = await body(await anon.auth.login(p.login, p.password));
      expect(first).toMatchObject({ mfaRequired: true, challengeId: expect.any(String) });
      expect(first.accessToken, 'no token before the OTP').toBeUndefined();
      const wrong = await anon.auth.verifyOtp(first.challengeId, first.devOtp === '000000' ? '111111' : '000000');
      expect(wrong.status()).toBe(401);
      expect(await err(wrong)).toBe('Wrong code.');
      test.skip(!first.devOtp, 'E-mail delivery is configured here, so the OTP cannot be read by the test.');
      const ok = await body(await anon.auth.verifyOtp(first.challengeId, first.devOtp));
      expect(ok.accessToken).toBeTruthy();
      expect((await anon.auth.verifyOtp(first.challengeId, first.devOtp)).status(), 'one-time').toBe(400);
    } finally {
      await admin.admin.setMfa(p.userId, false);
      await anon.ctx.dispose();
    }
  });

  test('ADM-07 | Admin | Session timeout: the token expires after the configured idle time', async ({ as }) => {
    const admin = await as('ADMIN');
    const p = await person();
    const before = ((await body(await admin.admin.settings())).settings ?? (await body(await admin.admin.settings()))).session;
    expect(await err(await admin.admin.saveSection('session', { idleTimeoutMinutes: 0 }))).toBe('Idle timeout must be 1–240 minutes.');
    expect((await admin.admin.saveSection('session', { idleTimeoutMinutes: 7 })).ok()).toBeTruthy();
    const anon = new Api(await newApiContext());
    try {
      const login = await body(await anon.auth.login(p.login, p.password));
      expect(login.idleTimeoutMinutes).toBe(7);
      const claims = jwt(login.accessToken);
      expect(claims.exp - claims.iat, 'token lifetime = idle timeout').toBe(7 * 60);
      expect((await body(await anon.admin.publicSettings())).session?.idleTimeoutMinutes ?? 7).toBe(7);
    } finally {
      await admin.admin.saveSection('session', before);
      await anon.ctx.dispose();
    }
  });

  test('ADM-09 | Admin | Company settings: financial year, currency and email templates are saved and validated', async ({ as }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const before = ((await body(await admin.admin.settings())).settings ?? (await body(await admin.admin.settings()))).company;
    expect(await err(await admin.admin.saveSection('company', { financialYearStartMonth: 13 }))).toBe('Financial year must start in month 1–12.');
    expect(await err(await admin.admin.saveSection('company', { emailTemplates: { leaveApproved: { subject: '' } } }))).toBe('Template leaveApproved needs a subject.');
    try {
      const subject = `QA leave approved ${uid()}`;
      const res = await admin.admin.saveSection('company', { currency: 'INR', financialYearStartMonth: 4, emailTemplates: { leaveApproved: { subject, body: 'Hi {name}' } } });
      expect(res.status(), await res.text()).toBe(200);
      const now = ((await body(await sa.admin.settings())).settings ?? (await body(await sa.admin.settings()))).company;
      expect(now).toMatchObject({ currency: 'INR', financialYearStartMonth: 4 });
      expect(now.emailTemplates.leaveApproved.subject).toBe(subject);
      expect((await (await as('HR')).admin.saveSection('company', { currency: 'USD' })).status(), 'HR cannot change company settings').toBe(403);
    } finally {
      await admin.admin.saveSection('company', { emailTemplates: before.emailTemplates });
    }
  });

  test('ADM-10 | Super Admin | Workflow configuration: a two-level leave workflow sends the request to the next-level manager', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const sa = await as('SUPER_ADMIN'); const ess = await as('ESS'); const mgr = await as('MANAGER'); const top = await as('ADMIN');
    expect(await err(await sa.admin.saveSection('workflows', { leave: { levels: 3 } }))).toBe('Leave approval can have 1 or 2 levels.');
    expect((await sa.admin.saveSection('workflows', { leave: { levels: 2 } })).ok()).toBeTruthy();
    try {
      const [d] = await futureDates([2], essEmpId);
      const applied = await body(await ess.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason: 'QA two-level workflow' }));
      const leave = applied.leave ?? applied.request;
      trackLeave(leave._id);
      const l1 = (await body(await mgr.leave.decide(leave._id, 'APPROVED'))).leave;
      expect(l1).toMatchObject({ status: 'PENDING', level: 2, approverId: 'emp_admin_01', level1ApprovedBy: 'Arjun Khanna' });
      expect(await notified(top, /Leave to approve \(level 2\)/, d)).toBeTruthy();
      expect((await body(await top.leave.decide(leave._id, 'APPROVED'))).leave.status).toBe('APPROVED');
    } finally {
      await sa.admin.saveSection('workflows', { leave: { levels: 1 } });
    }
  });

  test('ADM-11 | Admin | Exit user deactivation: the login is disabled once the last working day has passed', async ({ as, createEmployee }) => {
    const hr = await as('HR'); const sa = await as('SUPER_ADMIN');
    const e = (await createEmployee()).employee;
    const sep = (await body(await hr.exits.initiate({ employeeId: e._id, separationType: 'RESIGNATION', resignationDate: isoDate(-30), lastWorkingDay: isoDate(-1), noticePeriodDays: 29, reason: 'QA deactivation' }))).settlement;
    expect((await userOf(sa, e._id)).isActive, 'still active before the exit is approved').toBe(true);
    for (const key of ['department', 'itAssets', 'finance', 'admin']) await hr.exits.setClearance(sep._id, key);
    expect((await hr.exits.approve(sep._id)).ok()).toBeTruthy();
    const u = await userOf(sa, e._id);
    expect(u).toMatchObject({ isActive: false, employeeStatus: 'EXITED' });
    const login = await (new Api(await newApiContext())).auth.login(e.employeeCode, env.newEmployeePassword);
    expect([401, 403]).toContain(login.status());
  });

  test('ADM-12 | Super Admin | Integrations: connections test and secrets are stored but never shown', async ({ as }) => {
    const sa = await as('SUPER_ADMIN');
    const secret = `qa-secret-${uid()}`;
    expect((await sa.admin.saveSection('integrations', { bank: { apiKey: secret } })).ok()).toBeTruthy();
    const settings = JSON.stringify(await body(await sa.admin.settings()));
    expect(settings, 'the key is never returned').not.toContain(secret);
    for (const name of ['biometric', 'bank', 'erp', 'email']) {
      const res = await sa.admin.testIntegration(name);
      expect(res.status(), `${name}: ${await res.text()}`).toBeLessThan(500);
      expect(JSON.stringify(await body(res))).not.toContain(secret);
    }
    const log = (await auditFor(sa, 'integrations', 'SYSTEM_SETTINGS_CHANGED'))[0];
    expect(JSON.stringify(log)).not.toContain(secret);
  });

  test('ADM-13 | Super Admin | Backup and restore: a backup restores fully on the test server; the audit trail is kept', async ({ as }) => {
    const sa = await as('SUPER_ADMIN'); const admin = await as('ADMIN');
    expect((await admin.admin.backup()).status(), 'only Super Admin').toBe(403);
    const res = await sa.admin.backup();
    expect(res.status()).toBe(200);
    const backup = await body(res);
    expect(backup._meta.format).toBe('vetan-hrms-backup-v1');
    const employees = (await body(await sa.employees.list({ limit: 1000 } as any))).employees?.length;
    expect(await err(await sa.admin.restore({ backup }))).toBe('Type RESTORE to confirm; this replaces all current data.');
    expect(await err(await sa.admin.restore({ confirm: 'RESTORE', backup: { hello: 1 } }))).toBe('This is not an HRMS backup file.');
    const restored = await sa.admin.restore({ confirm: 'RESTORE', backup });
    expect(restored.status(), await restored.text()).toBe(200);
    expect((await body(await sa.employees.list({ limit: 1000 } as any))).employees?.length).toBe(employees);
    expect(await auditFor(sa, 'backup', 'BACKUP_TAKEN')).not.toHaveLength(0);
  });

  test('ADM-14 | Super Admin | Settings change log: each setting change is logged with old and new value', async ({ as }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const before = ((await body(await admin.admin.settings())).settings ?? (await body(await admin.admin.settings()))).lockout;
    const next = before.lockMinutes === 31 ? 32 : 31;
    await admin.admin.saveSection('lockout', { lockMinutes: next });
    try {
      const log = (await auditFor(sa, 'lockout', 'SYSTEM_SETTINGS_CHANGED'))[0];
      const changes = log.details?.changes ?? log.changes ?? log.metadata?.changes;
      expect(changes).toEqual([{ field: 'lockout.lockMinutes', oldValue: before.lockMinutes, newValue: next }]);
      expect(log.userEmail).toBeTruthy();
    } finally {
      await admin.admin.saveSection('lockout', { lockMinutes: before.lockMinutes });
    }
  });

  test('ADM-C05 | SoD (High) | Approver changes the workflow that governs own approvals: only Super Admin, with a log', async ({ as }) => {
    const sa = await as('SUPER_ADMIN');
    for (const role of ['MANAGER', 'HR', 'FINANCE'] as RoleKey[]) {
      expect((await (await as(role)).admin.saveSection('workflows', { leave: { levels: 1 } })).status(), role).toBe(403);
    }
    const admin = await (await as('ADMIN')).admin.saveSection('workflows', { leave: { levels: 1 }, expense: { levels: 2 } });
    expect(admin.status(), 'an Admin (an approver of asset requests) cannot change workflows either').toBe(403);
    expect((await sa.admin.saveSection('workflows', { leave: { levels: 1 } })).ok()).toBeTruthy();
  });
});
