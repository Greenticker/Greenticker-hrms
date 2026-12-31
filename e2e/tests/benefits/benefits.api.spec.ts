/**
 * Employee Benefits — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Employee Benefits" (BEN-01 … BEN-11, BEN-C01 … BEN-C04).
 *
 * Dependents and claims are added by the seeded ESS account (enrolled in Group Mediclaim). Tests that need the
 * enrolment window open it for the test and restore it afterwards.
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { employeeData, isoDate, uid } from '../../fixtures/data';
import { auditFor, notified } from '../../utils/checks';
import { env, RoleKey } from '../../utils/env';
import { AUTH_DIR, newApiContext, sessionFor } from '../../utils/auth';
import { acknowledgePendingPolicies } from '../../utils/policies';
import * as fs from 'fs';
import * as path from 'path';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
const GMC = 'benpol_gmc';
const TOPUP = 'benpol_topup';
const yearsAgo = (n: number, extraDays = 0) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - n); d.setUTCDate(d.getUTCDate() - extraDays); return d.toISOString().slice(0, 10); };

async function withWindow(hr: Api, open: boolean, fn: () => Promise<void>) {
  const before = (await body(await hr.benefits.policies())).settings.enrollmentWindow;
  expect((await hr.benefits.saveSettings({ enrollmentWindow: { open } })).ok()).toBeTruthy();
  try { await fn(); } finally { await hr.benefits.saveSettings({ enrollmentWindow: before }); }
}
async function gmcOf(api: Api) {
  return ((await body(await api.benefits.me())).enrollments as any[]).find((e) => e.policyId === GMC);
}

/**
 * A signed-in scratch member with their own medical policy (grade-restricted, so nobody else is enrolled in it).
 * Activating a login is rate-limited, so the member is cached for 10 minutes and shared by the dependent tests.
 */
interface Member { token: string; employeeId: string; employeeCode: string; policyId: string }
const MEMBER_FILE = path.join(AUTH_DIR, 'benefits-member.json');
async function member(): Promise<{ m: Member; api: Api }> {
  if (fs.existsSync(MEMBER_FILE) && Date.now() - fs.statSync(MEMBER_FILE).mtimeMs < 10 * 60_000) {
    const m = JSON.parse(fs.readFileSync(MEMBER_FILE, 'utf-8')) as Member;
    const api = new Api(await newApiContext(m.token));
    if ((await api.benefits.me()).ok()) return { m, api };
    await api.ctx.dispose();
  }
  const hr = new Api(await newApiContext((await sessionFor('HR')).token));
  const grade = `QB${uid().slice(-5).toUpperCase()}`;
  const pol = await hr.benefits.savePolicy({ type: 'GMC', name: `QA Mediclaim ${grade}`, insurer: 'QA Insurer', policyNumber: `QA/GMC/${grade}`, sumInsured: 300000,
    premiumAnnual: 6000, validFrom: isoDate(-200), validTo: isoDate(160), eligibleGrades: [grade], maxDependents: 12 });
  if (pol.status() !== 201) throw new Error(`Test setup: policy create returned ${pol.status()}: ${await pol.text()}`);
  const policyId = (await body(pol)).policy._id as string;
  const dept = ((await body(await hr.org.departments())).departments as any[])[0].name;
  const created = await body(await hr.employees.create(employeeData(dept, { grade })));
  const token = /token=([^&]+)/.exec(String(created.invite?.devInviteLink))?.[1];
  if (!token) throw new Error(`Test setup: no invite link for the scratch member: ${JSON.stringify(created).slice(0, 300)}`);
  const anon = new Api(await newApiContext());
  const setup = await body(await anon.auth.setupPassword(decodeURIComponent(token), env.newEmployeePassword));
  await anon.ctx.dispose(); await hr.ctx.dispose();
  const m: Member = { token: setup.accessToken, employeeId: created.employee._id, employeeCode: created.employee.employeeCode, policyId };
  if (!m.token) throw new Error(`Test setup: setup-password failed: ${JSON.stringify(setup).slice(0, 300)}`);
  const api = new Api(await newApiContext(m.token));
  await acknowledgePendingPolicies(api);
  fs.writeFileSync(MEMBER_FILE, JSON.stringify(m));
  return { m, api };
}

test.describe('Employee Benefits · API', () => {
  test('BEN-01 | HR | Setup insurance policies: GMC, GPA and GTL are saved with insurer, policy number, sum insured, premium and validity', async ({ as }) => {
    const hr = await as('HR');
    const list = (await body(await hr.benefits.policies())).policies as any[];
    for (const t of ['GMC', 'GPA', 'GTL']) {
      const p = list.find((x) => x.type === t);
      expect(p, t).toBeTruthy();
      expect(p.insurer).toBeTruthy(); expect(p.policyNumber).toBeTruthy();
      expect(p.sumInsured).toBeGreaterThan(0); expect(p.premiumAnnual).toBeGreaterThanOrEqual(0);
      expect(p.validTo > p.validFrom).toBeTruthy();
    }
    const bad = await hr.benefits.savePolicy({ type: 'GMC', name: 'QA', insurer: 'QA', policyNumber: 'X', sumInsured: 0, premiumAnnual: 1, validFrom: '2027-04-01', validTo: '2026-04-01' });
    expect(bad.status()).toBe(400);
    expect((await body(bad)).errors).toEqual(['Sum insured must be above zero and premium not negative.', 'Valid-to must be after valid-from.']);
    expect(await err(await hr.benefits.savePolicy({ type: 'DENTAL', name: 'QA', insurer: 'QA', policyNumber: 'X', sumInsured: 1, premiumAnnual: 1, validFrom: '2026-04-01', validTo: '2027-03-31' }))).toMatch(/Type must be one of GMC, GPA, GTL, TOPUP/);
  });

  test('BEN-01 | HR | Setup insurance policies: grade eligibility decides who is enrolled', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const tag = uid();
    const res = await hr.benefits.savePolicy({ type: 'GPA', name: `QA Senior Cover ${tag}`, insurer: 'QA Insurer', policyNumber: `QA/${tag}`, sumInsured: 100000, premiumAnnual: 100,
      validFrom: isoDate(-10), validTo: isoDate(300), eligibleGrades: [`QG${tag.slice(-4)}`], maxDependents: 0 });
    expect(res.status(), await res.text()).toBe(201);
    const pol = (await body(res)).policy;
    try {
      const inGrade = (await createEmployee({ grade: `QG${tag.slice(-4)}` })).employee;
      const outGrade = (await createEmployee({ grade: 'QZ' })).employee;
      const has = async (empId: string) => ((await body(await hr.benefits.enrollments(empId))).enrollments as any[]).some((e) => e.policyId === pol._id);
      expect(await has(inGrade._id), 'eligible grade is enrolled').toBeTruthy();
      expect(await has(outGrade._id), 'other grade is not enrolled').toBeFalsy();
    } finally {
      await hr.benefits.savePolicy({ active: false }, pol._id);
    }
  });

  test('BEN-02 | HR | Auto-enroll new joiner: a new employee is enrolled in every mandatory policy from the joining date', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const joining = isoDate(-3);
    const e = (await createEmployee({ joiningDate: joining })).employee;
    const rows = (await body(await hr.benefits.enrollments(e._id))).enrollments as any[];
    const mandatory = ((await body(await hr.benefits.policies())).policies as any[]).filter((p) => !p.optional && p.active !== false && !(p.eligibleGrades || []).length);
    for (const p of mandatory) {
      const en = rows.find((r) => r.policyId === p._id);
      expect(en, p.name).toBeTruthy();
      expect(en).toMatchObject({ status: 'ACTIVE', coverageStart: joining > p.validFrom ? joining : p.validFrom, enrolledBy: 'AUTO (joiner)' });
    }
  });

  test('BEN-06 | ESS | Download e-card / policy: the employee gets their own e-card with own dependents only', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    const me = await body(await ess.benefits.me());
    const gmc = (me.enrollments as any[]).find((e) => e.policyId === GMC);
    const card = (await body(await ess.benefits.ecard(gmc._id))).ecard;
    expect(card).toMatchObject({ cardNumber: gmc.eCardNumber, member: gmc.employeeName, policyNumber: gmc.policy.policyNumber });
    for (const d of card.dependents) expect((gmc.dependents as any[]).some((x) => x.name === d.name && x.status === 'ACTIVE')).toBeTruthy();
    for (const e of me.enrollments as any[]) expect(e.employeeId).toBe((await sessionOf('ESS')).user.employee!._id);
  });

  test('BEN-07 | ESS | View others\' benefits: another employee\'s enrolments, e-card and claims are denied', async ({ as, managerEmpId }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const other = await ess.benefits.enrollments(managerEmpId);
    expect(other.status()).toBe(403);
    expect(await err(other)).toBe('Access denied: benefits and medical details are visible only to the employee and HR.');
    const theirs = ((await body(await hr.benefits.enrollments(managerEmpId))).enrollments as any[])[0];
    expect((await ess.benefits.ecard(theirs._id)).status()).toBe(403);
    expect((await ess.benefits.claims(managerEmpId)).status()).toBe(403);
  });

  test('BEN-07 | ESS | View others\' benefits: the employee\'s own claim list holds only their own claims', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    const me = (await sessionOf('ESS')).user.employee!._id;
    const claims = (await body(await ess.benefits.claims())).claims as any[];
    for (const c of claims) expect(c.employeeId, `claim ${c.claimNumber || c._id} (${c.patientName})`).toBe(me);
  });

  test('BEN-09 | ESS | Claim intimation and tracking: the employee and HR see the claim and its status; others do not', async ({ as }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const res = await ess.benefits.intimateClaim({ policyId: GMC, patientName: 'QA Patient', relation: 'SELF', hospitalName: 'QA Hospital', amountRequested: 12000, admissionDate: isoDate(-2) });
    expect(res.status(), await res.text()).toBe(201);
    const c = (await body(res)).claim;
    expect(c).toMatchObject({ status: 'INTIMATED' });
    expect(await err(await ess.benefits.intimateClaim({ policyId: GMC, amountRequested: 1 }))).toBe('Patient and hospital are required.');
    expect((await hr.benefits.updateClaim(c._id, 'BOGUS')).status()).toBe(400);
    expect((await hr.benefits.updateClaim(c._id, 'UNDER_REVIEW', 'QA review')).ok()).toBeTruthy();
    expect(((await body(await ess.benefits.claims())).claims as any[]).find((x) => x._id === c._id)).toMatchObject({ status: 'UNDER_REVIEW' });
    expect(await notified(ess, /Insurance claim update/, c.claimNumber)).toBeTruthy();
    for (const role of ['MANAGER', 'FINANCE', 'ACCOUNTS'] as RoleKey[]) {
      const seen = ((await body(await (await as(role)).benefits.claims())).claims as any[]).some((x) => x._id === c._id);
      expect(seen, `${role} must not see the employee's medical claim`).toBeFalsy();
    }
  });

  test('BEN-10 | HR | Exit - end coverage: the exit sets the coverage end date and the employee is on the insurer deletion list', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee()).employee;
    const lwd = isoDate(10);
    const init = await hr.exits.initiate({ employeeId: e._id, separationType: 'RESIGNATION', resignationDate: isoDate(0), lastWorkingDay: lwd, noticePeriodDays: 10, reason: 'QA benefits exit' });
    expect(init.status(), await init.text()).toBe(201);
    const sep = (await body(init)).settlement;
    for (const key of ['department', 'itAssets', 'finance', 'admin']) await hr.exits.setClearance(sep._id, key);
    expect((await hr.exits.approve(sep._id)).ok()).toBeTruthy();
    const rows = (await body(await hr.benefits.enrollments(e._id))).enrollments as any[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r, r.policyType).toMatchObject({ coverageEnd: lwd, status: 'ENDING', endReason: 'EXIT' });
    const del = (await body(await hr.benefits.insurerFile('deletion', lwd.slice(0, 7)))).rows as any[];
    expect(del.filter((r) => r.employeeCode === e.employeeCode && r.relation === 'SELF').length).toBe(rows.length);
    const member = ((await body(await hr.benefits.exitedMembers())).members as any[]).find((m) => m.employeeCode === e.employeeCode);
    expect(member).toMatchObject({ coverageEnd: lwd });
    expect(member.policy).toBeTruthy();
  });

  test('BEN-11 | HR | Insurer data file: the addition file lists every life enrolled that month (employee and dependents)', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const month = isoDate(0).slice(0, 7);
    const e = (await createEmployee({ joiningDate: `${month}-01` })).employee;
    const enrolled = ((await body(await hr.benefits.enrollments(e._id))).enrollments as any[]).filter((r) => r.coverageStart.startsWith(month));
    const add = (await body(await hr.benefits.insurerFile('addition', month))).rows as any[];
    const mine = add.filter((r) => r.employeeCode === e.employeeCode);
    expect(mine.length).toBe(enrolled.length);
    for (const r of mine) expect(r).toMatchObject({ action: 'ADD', relation: 'SELF', effectiveDate: `${month}-01` });
    expect((await (await as('ESS')).benefits.insurerFile('addition', month)).status()).toBe(403);
  });

  test('BEN-C02 | SoD (High) | HR approves own dependents / claims: HR cannot verify own dependents or process own claims', async ({ as, sessionOf }) => {
    const hr = await as('HR');
    const me = (await sessionOf('HR')).user.employee!._id;
    const verify = await hr.benefits.verifyDependent(me, GMC, 'dep_any', 'APPROVED');
    expect(verify.status()).toBe(403);
    expect(await err(verify)).toBe('You cannot verify your own dependents; another HR user must do it.');
    expect(((await body(await hr.benefits.enrollments(me))).enrollments as any[]).flatMap((e) => e.dependents).every((d: any) => !d.canVerify), 'no Verify button on own dependents').toBeTruthy();
    const own = await hr.benefits.intimateClaim({ policyId: GMC, patientName: 'QA HR Self', hospitalName: 'QA Hospital', amountRequested: 5000 });
    expect(own.status(), await own.text()).toBe(201);
    const upd = await hr.benefits.updateClaim((await body(own)).claim._id, 'APPROVED');
    expect(upd.status()).toBe(403);
    expect(await err(upd)).toBe('You cannot process your own claim; another HR user must do it.');
  });

  test('BEN-C03 | SoD (High) | Manager can see medical claim details: a manager cannot open a reportee\'s benefits or claims', async ({ as, essEmpId }) => {
    const mgr = await as('MANAGER');
    expect((await mgr.benefits.enrollments(essEmpId)).status()).toBe(403);
    expect((await mgr.benefits.claims(essEmpId)).status()).toBe(403);
    const visible = ((await body(await mgr.benefits.claims())).claims as any[]).filter((c) => c.employeeId === essEmpId);
    expect(visible).toHaveLength(0);
  });

  test('BEN-C04 | SoD (High) | Finance changes coverage / sum insured: Finance cannot edit policies, only record premium payments', async ({ as }) => {
    const fin = await as('FINANCE');
    const res = await fin.benefits.savePolicy({ sumInsured: 99999999 }, GMC);
    expect(res.status()).toBe(403);
    expect((await fin.benefits.saveSettings({ enrollmentWindow: { open: true } })).status()).toBe(403);
    expect((await fin.benefits.premiums()).status(), 'premium payments are Finance\'s').toBe(200);
    expect(((await body(await (await as('HR')).benefits.policies())).policies as any[]).find((p) => p._id === GMC).sumInsured).not.toBe(99999999);
  });
});

// ============================================================ dependents (one scratch member, in this order)
test.describe('Employee Benefits · API · dependents', () => {
  let hr: Api; let mem: { m: Member; api: Api };
  const mine = async () => ((await body(await mem.api.benefits.me())).enrollments as any[]).find((e) => e.policyId === mem.m.policyId);
  test.beforeAll(async () => {
    hr = new Api(await newApiContext((await sessionFor('HR')).token));
    mem = await member();
  });
  test.afterAll(async () => { await hr?.ctx.dispose(); await mem?.api.ctx.dispose(); });

  test('BEN-04 | ESS | Add dependent outside window: without a life event the dependent is refused while the window is closed', async () => {
    await withWindow(hr, false, async () => {
      const res = await mem.api.benefits.addDependent({ policyId: mem.m.policyId, name: `QA Spouse ${uid()}`, relation: 'SPOUSE', dob: yearsAgo(30), gender: 'Female' });
      expect(res.status(), `Window closed and no life event, yet: ${await res.text()}`).toBe(400);
    });
  });

  test('BEN-05 | ESS | Life event change: a newborn added within the allowed days is sent to HR for approval', async () => {
    await withWindow(hr, false, async () => {
      const res = await mem.api.benefits.addDependent({ policyId: mem.m.policyId, name: `QA Newborn ${uid()}`, relation: 'CHILD', dob: isoDate(-5), gender: 'Male', lifeEvent: 'BIRTH', eventDate: isoDate(-5) });
      expect(res.status(), await res.text()).toBe(201);
      const dep = ((await body(res)).enrollment.dependents as any[]).at(-1);
      expect(dep).toMatchObject({ addedVia: 'LIFE_EVENT', lifeEvent: 'BIRTH', eventDate: isoDate(-5) });
      expect(await notified(hr, /Dependent added/, dep.name)).toBeTruthy();
      expect(dep.status, 'a life-event dependent waits for HR verification').toBe('PENDING_VERIFICATION');
    });
  });

  test('BEN-05 | ESS | Life event change: a life event older than the allowed days is refused', async () => {
    const days = (await body(await hr.benefits.policies())).settings.lifeEventDays as number;
    await withWindow(hr, false, async () => {
      const res = await mem.api.benefits.addDependent({ policyId: mem.m.policyId, name: `QA Late ${uid()}`, relation: 'CHILD', dob: isoDate(-(days + 20)), lifeEvent: 'BIRTH', eventDate: isoDate(-(days + 20)) });
      expect(res.status(), `Birth ${days + 20} days ago (limit ${days}), yet: ${await res.text()}`).toBe(400);
    });
  });

  test('BEN-C01 | SoD (High) | Employee adds dependents without HR verification: a new dependent is not active until HR verifies it', async () => {
    await withWindow(hr, true, async () => {
      const res = await mem.api.benefits.addDependent({ policyId: mem.m.policyId, name: `QA Child ${uid()}`, relation: 'CHILD', dob: yearsAgo(4), gender: 'Female' });
      expect(res.status(), await res.text()).toBe(201);
      const dep = ((await body(res)).enrollment.dependents as any[]).at(-1);
      const card = (await body(await mem.api.benefits.ecard((await mine())._id))).ecard;
      expect(dep.status, 'HR verification required before cover starts').toBe('PENDING_VERIFICATION');
      expect(card.dependents.map((d: any) => d.name), 'unverified dependent is not on the e-card').not.toContain(dep.name);
    });
  });

  test('BEN-03 | ESS | Add dependents in enrollment window: valid dependents are saved; invalid relation, age, duplicate spouse and the maximum are refused', async () => {
    await withWindow(hr, true, async () => {
      const en = await mine();
      expect(en, 'member is enrolled in their grade policy').toBeTruthy();
      const pol = ((await body(await hr.benefits.policies())).policies as any[]).find((p) => p._id === mem.m.policyId);
      const add = (d: Record<string, unknown>) => mem.api.benefits.addDependent({ policyId: mem.m.policyId, gender: 'Male', ...d });
      const ok = await add({ name: `QA Parent ${uid()}`, relation: 'PARENT', dob: yearsAgo(60) });
      expect(ok.status(), await ok.text()).toBe(201);
      expect(((await body(ok)).enrollment.dependents as any[]).at(-1)).toMatchObject({ relation: 'PARENT', addedVia: 'WINDOW' });
      expect(await err(await add({ name: 'QA Old Child', relation: 'CHILD', dob: yearsAgo(pol.childMaxAge + 1, 5) }))).toBe(`Children are covered up to age ${pol.childMaxAge}.`);
      expect(await err(await add({ name: 'QA Old Parent', relation: 'PARENT', dob: yearsAgo(pol.parentMaxAge + 1, 5) }))).toBe(`Parents are covered up to age ${pol.parentMaxAge}.`);
      expect(await err(await add({ name: 'QA', relation: 'CHILD', dob: isoDate(5) }))).toBe('Date of birth cannot be in the future.');
      expect(await err(await add({ name: 'QA', relation: 'FRIEND', dob: yearsAgo(30) }))).toBe(`${pol.name} covers: ${pol.allowedRelations.join(', ')}.`);
      const spouses = ((await mine()).dependents as any[]).filter((d) => d.relation === 'SPOUSE' && d.status !== 'REJECTED').length;
      if (!spouses) expect((await add({ name: `QA Spouse ${uid()}`, relation: 'SPOUSE', dob: yearsAgo(30) })).status()).toBe(201);
      expect(await err(await add({ name: 'QA Second Spouse', relation: 'SPOUSE', dob: yearsAgo(31) }))).toBe('A spouse is already covered.');
      let current = ((await mine()).dependents as any[]).filter((d) => d.status !== 'REJECTED').length;
      while (current < pol.maxDependents) {
        expect((await add({ name: `QA Fill ${uid()}`, relation: 'CHILD', dob: yearsAgo(3) })).status()).toBe(201);
        current += 1;
      }
      expect(await err(await add({ name: 'QA One Too Many', relation: 'CHILD', dob: yearsAgo(2) }))).toBe(`${pol.name} allows at most ${pol.maxDependents} dependent(s).`);
    });
  });

  test('BEN-08 | HR | Top-up / parental premium deduction: opting into the top-up adds the monthly premium to payroll', async () => {
    const policy = ((await body(await hr.benefits.policies())).policies as any[]).find((p) => p._id === TOPUP);
    let res = await mem.api.benefits.optTopup(TOPUP);
    if (res.status() === 409) test.skip(true, 'The cached member already opted in on an earlier run.');
    expect(res.status(), await res.text()).toBe(201);
    const en = (await body(res)).enrollment;
    const monthly = Math.round(policy.premiumAnnual / 12 * 100) / 100;
    expect(en).toMatchObject({ monthlyPremium: monthly, status: 'ACTIVE', policyType: 'TOPUP' });
    expect(en.premiumMonths.length, `Opted in, but no month between the first open payroll month and the policy end (${policy.validTo}) carries a premium`).toBeGreaterThan(0);
    expect(en.premiumMonths.at(-1)).toBe(policy.validTo.slice(0, 7));
    const first = en.premiumMonths[0];
    const input = ((await body(await hr.payroll.inputs(first))).inputs as any[]).find((i) => i.employeeId === mem.m.employeeId && i.kind === 'INSURANCE_PREMIUM');
    expect(input).toMatchObject({ amount: monthly, source: 'BENEFITS' });
    const slip = ((await body(await hr.payroll.preview(first))).rows as any[]).find((r) => r.employeeId === mem.m.employeeId);
    expect(slip.inputIds, 'premium deducted in that month\'s payroll').toContain(input._id);
    res = await mem.api.benefits.optTopup(TOPUP);
    expect(res.status(), 'opted once only').toBe(409);
  });
});
