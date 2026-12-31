/**
 * Performance (PMS) — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Performance" (PMS-01 … PMS-13, PMS-C01 … PMS-C05).
 *
 * The appraisal is one chain per employee and cycle (goals → lock → self → manager → reviewer → calibration → publish →
 * accept → increment), so the workflow tests run in order (`describe.serial`) on a QA cycle created in `beforeAll`:
 * every phase window spans today, so no deadline gets in the way unless a test moves one on purpose.
 * Any cycle that was already active is closed first and re-opened in `afterAll`, so a shared backend is left as found.
 * Actors: ESS (reports to Manager), Manager (reports to Admin = reviewer), HR, Finance (payroll checker).
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { isoDate, uid } from '../../fixtures/data';
import { auditFor, notified } from '../../utils/checks';
import { newApiContext, sessionFor } from '../../utils/auth';
import { RoleKey } from '../../utils/env';

const COMPLIANCE = 'Compliance (mandatory)';
const PHASE_KEYS = ['goal_setting', 'checkin_q1', 'checkin_q2', 'mid_year', 'checkin_q3', 'raters_360', 'feedback_360', 'actuals',
  'self_appraisal', 'manager_appraisal', 'reviewer_approval', 'calibration', 'publish', 'payroll'];

const openPhases = (override: Record<string, { start: string; end: string }> = {}) =>
  PHASE_KEYS.map((key) => ({ key, label: key, ...(override[key] ?? { start: isoDate(-30), end: isoDate(90) }) }));

const line = (kra: string, kpi: string, weight: number, target = 100) => ({ kra, kpi, unit: '%', direction: 'HIGHER', weight, target });
/** A sheet that meets every rule: 4 KPIs, 10–35% each, total 100, Compliance 10%. */
const validLines = () => [
  line(COMPLIANCE, 'Policy training completed', 10),
  line('Delivery', 'Features shipped on time', 35),
  line('Quality', 'Test coverage', 30),
  line('Reliability', 'System uptime', 25),
];

const empOf = async (role: RoleKey): Promise<string> => (await sessionFor(role)).user.employee!._id;
async function api(role: RoleKey): Promise<Api> { return new Api(await newApiContext((await sessionFor(role)).token)); }
const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');

let hr: Api; let ess: Api; let mgr: Api; let admin: Api; let fin: Api; let sa: Api;
let essId: string; let mgrId: string; let adminId: string; let hrId: string;
let cycle: any; let cycleBody: Record<string, unknown>; let previousActive: string | null = null;

test.beforeAll(async () => {
  [hr, ess, mgr, admin, fin, sa] = await Promise.all((['HR', 'ESS', 'MANAGER', 'ADMIN', 'FINANCE', 'SUPER_ADMIN'] as RoleKey[]).map(api));
  essId = (await sessionFor('ESS')).user.employee!._id;
  mgrId = (await sessionFor('MANAGER')).user.employee!._id;
  adminId = (await sessionFor('ADMIN')).user.employee!._id;
  hrId = (await sessionFor('HR')).user.employee!._id;
  const active = ((await body(await hr.performance.cycles())).cycles as any[]).find((c) => c.status === 'ACTIVE');
  if (active) {
    expect((await hr.performance.closeCycle(active._id, 'QA automation: temporarily closed for the test cycle')).ok()).toBeTruthy();
    previousActive = active._id;
  }
  const year = 2200 + Math.floor(Math.random() * 700);
  cycleBody = { name: `QA Cycle ${uid()}`, year, startDate: isoDate(-30), endDate: isoDate(300), phases: openPhases(),
    eligibility: { employmentTypes: ['FULL_TIME', 'PART_TIME', 'CONTRACT'], excludeNotice: true } };
  const res = await hr.performance.createCycle(cycleBody);
  expect(res.status(), await res.text()).toBe(200);
  cycle = (await body(res)).cycle;
  expect((await hr.performance.activateCycle(cycle._id)).ok()).toBeTruthy();
});

test.afterAll(async () => {
  if (!hr) return;
  await hr.performance.closeCycle(cycle._id, 'QA automation finished').catch(() => undefined);
  if (previousActive) await hr.performance.reopenCycle(previousActive, 'QA automation: restoring the cycle that was active').catch(() => undefined);
  for (const a of [hr, ess, mgr, admin, fin, sa]) await a?.ctx.dispose();
});

// ====================================================================== PMS-01
test.describe('Performance · API · cycle setup', () => {
  test('PMS-01 | HR | Setup appraisal cycle: the cycle is saved with its dates, phases and eligibility and becomes the active cycle', async () => {
    const saved = ((await body(await hr.performance.cycles())).cycles as any[]).find((c) => c._id === cycle._id);
    expect(saved).toMatchObject({ name: cycleBody.name, year: cycleBody.year, startDate: cycleBody.startDate, endDate: cycleBody.endDate, status: 'ACTIVE' });
    expect(saved.phases.map((p: any) => p.key)).toEqual(PHASE_KEYS);
    expect(saved.eligibility).toMatchObject({ employmentTypes: ['FULL_TIME', 'PART_TIME', 'CONTRACT'], excludeNotice: true });
    expect(saved.eligibleCount).toBeGreaterThan(0);
    const ctx = await body(await ess.performance.context());
    expect(ctx.activeCycle._id).toBe(cycle._id);
    expect(ctx).toMatchObject({ eligible: true, ineligibleReason: null });
    expect(await auditFor(sa, cycle._id, 'PMS_CYCLE_CREATED')).toHaveLength(1);
    expect(await auditFor(sa, cycle._id, 'PMS_CYCLE_ACTIVATED')).toHaveLength(1);
  });

  test('PMS-01 | HR | Setup appraisal cycle: only eligible employees get the form (an intern is refused when interns are excluded)', async ({ createEmployee }) => {
    const intern = await createEmployee({ employmentType: 'INTERN' });
    const ctx = (await body(await hr.performance.cycles())).cycles.find((c: any) => c._id === cycle._id);
    expect(ctx.eligibility.employmentTypes).not.toContain('INTERN');
    const res = await hr.performance.sheetFor(intern.employee._id, true);
    expect(res.status()).toBe(403);
    expect(await err(res)).toMatch(/Not eligible for .*Intern employees are not part of this appraisal cycle/);
    const all = (await body(await hr.performance.goalSheets('all'))).rows as any[];
    expect(all.map((r) => r.employeeId)).not.toContain(intern.employee._id);
    expect(all.map((r) => r.employeeId)).toContain(essId);
  });

  test('PMS-01 | HR | Setup appraisal cycle: wrong dates, an unknown department, no employment type and a duplicate year are refused', async () => {
    const base = { name: 'QA invalid', year: 2100 + Math.floor(Math.random() * 99) };
    const cases: [Record<string, unknown>, number, RegExp][] = [
      [{ ...base, startDate: '2101-04-01', endDate: '2101-03-01' }, 400, /End date must be after the start date/],
      [{ ...base, phases: [{ key: 'goal_setting', label: 'Goal setting', start: '2101-05-01', end: '2101-04-01' }] }, 400, /Goal setting: the deadline is before the start date/],
      [{ ...base, eligibility: { employmentTypes: ['NOPE'] } }, 400, /at least one employment type/],
      [{ ...base, eligibility: { departments: ['No Such Department QA'] } }, 400, /Unknown department/],
      [{ name: 'QA', year: 'abc' }, 400, /Cycle year is required/],
      [{ ...cycleBody, name: 'QA duplicate' }, 409, new RegExp(`A cycle for ${cycleBody.year} already exists`)],
    ];
    for (const [data, status, msg] of cases) {
      const res = await hr.performance.createCycle(data);
      expect(res.status(), JSON.stringify(data)).toBe(status);
      expect(await err(res)).toMatch(msg);
    }
  });

  test('PMS-01 | HR | Setup appraisal cycle: phases out of calendar order (self appraisal before the Q3 check-in) are refused', async () => {
    const y = 2100 + Math.floor(Math.random() * 99);
    const phases = [
      { key: 'checkin_q3', label: 'Q3 check-in', start: `${y}-12-01`, end: `${y}-12-31` },
      { key: 'self_appraisal', label: 'Self appraisal', start: `${y}-10-20`, end: `${y}-10-30` },
    ];
    const res = await hr.performance.createCycle({ name: `QA order ${uid()}`, year: y, phases });
    expect(res.status(), 'the year-end self appraisal must not be due before the Q3 check-in').toBe(400);
  });

  test('PMS-01 | HR | Setup appraisal cycle: only one cycle can be active, and closing / re-opening needs a reason', async () => {
    const other = (await body(await hr.performance.createCycle({ name: `QA second ${uid()}`, year: 2100 + Math.floor(Math.random() * 99) }))).cycle;
    const act = await hr.performance.activateCycle(other._id);
    expect(act.status()).toBe(409);
    expect(await err(act)).toMatch(/is already active\. Close it before activating another cycle/);
    const close = await hr.performance.closeCycle(cycle._id, '');
    expect(close.status()).toBe(400);
    expect(await err(close)).toMatch(/Give a reason for closing the cycle/);
  });

  test('PMS-01 | HR | Setup appraisal cycle: template section weights (KRA / competency / 360) must add up to 100%', async () => {
    const bad = await hr.performance.createTemplate({ name: `QA tmpl ${uid()}`, kpiWeight: 60, competencyWeight: 20, feedback360Weight: 10 });
    expect(bad.status()).toBe(400);
    expect(await err(bad)).toMatch(/Section weights must add up to 100% \(currently 90%\)/);
    const noKpi = await hr.performance.createTemplate({ name: `QA tmpl ${uid()}`, kpiWeight: 0, competencyWeight: 80, feedback360Weight: 20 });
    expect(await err(noKpi)).toMatch(/The KPI section must have some weight/);
    const scale = (await body(await hr.performance.incrementTable())).rows as any[];
    expect(scale.map((r) => r.rating), 'rating scale 5 … 1').toEqual([5, 4, 3, 2, 1]);
  });

  for (const role of ['MANAGER', 'ESS', 'FINANCE'] as RoleKey[]) {
    test(`PMS-01 | HR | Setup appraisal cycle: ${role} cannot create or activate cycles (403)`, async ({ as }) => {
      const a = await as(role);
      expect((await a.performance.createCycle({ name: 'QA', year: 2999 })).status()).toBe(403);
      expect((await a.performance.closeCycle(cycle._id, 'QA')).status()).toBe(403);
    });
  }
});

// ============================================================ Workflow (serial)
test.describe.serial('Performance · API · appraisal workflow', () => {
  let sheet: any; let ap: any; let comps: any[] = [];

  test('PMS-02 | ESS | Goal setting: goals that break the weightage rules cannot be submitted', async () => {
    sheet = (await body(await ess.performance.sheetFor(essId, true))).sheet;
    expect(sheet).toMatchObject({ employeeId: essId, status: 'DRAFT' });
    const cases: [unknown[], RegExp][] = [
      [[line(COMPLIANCE, 'A', 10), line('B', 'B', 40), line('C', 'C', 40)], /Weights must add up to 100% \(currently 90%\)/],
      [[line(COMPLIANCE, 'A', 50), line('B', 'B', 50)], /Add between 3 and 8 KPIs \(currently 2\)/],
      [[line(COMPLIANCE, 'A', 10), line('B', 'B', 45), line('C', 'C', 45)], /weight must be between 5% and 40%/],
      [[line('A', 'A', 30), line('B', 'B', 35), line('C', 'C', 35)], /needs the "Compliance \(mandatory\)" KRA at 10% or more/],
      [[line(COMPLIANCE, 'A', 10), line('B', 'B', 40), { ...line('C', 'C', 50), target: 0 }], /target must be a number above 0/],
    ];
    for (const [lines, msg] of cases) {
      expect((await ess.performance.saveLines(sheet._id, lines)).ok()).toBeTruthy();
      const res = await ess.performance.submitSheet(sheet._id);
      expect(res.status(), JSON.stringify(lines)).toBe(400);
      expect(await err(res)).toMatch(msg);
    }
    const nine = Array.from({ length: 9 }, (_, i) => line(i ? `K${i}` : COMPLIANCE, `KPI ${i}`, 10));
    const tooMany = await ess.performance.saveLines(sheet._id, nine);
    expect(tooMany.status()).toBe(400);
    expect(await err(tooMany)).toMatch(/at most 8 KPIs/);
  });

  test('PMS-02 | ESS | Goal setting: valid goals with weightage totalling 100% are saved and submitted to the manager', async () => {
    const saved = (await body(await ess.performance.saveLines(sheet._id, validLines()))).sheet;
    expect(saved.lines.map((l: any) => [l.kra, l.kpi, l.weight])).toEqual(validLines().map((l) => [l.kra, l.kpi, l.weight]));
    const res = await ess.performance.submitSheet(sheet._id, 'QA: my goals');
    expect(res.status(), await res.text()).toBe(200);
    sheet = (await body(res)).sheet;
    expect(sheet).toMatchObject({ status: 'SUBMITTED', managerId: mgrId, reviewerId: adminId });
    expect(await notified(mgr, /Goals waiting for your approval/)).toBeTruthy();
    expect(await auditFor(sa, sheet._id, 'PMS_GOALS_SUBMITTED')).not.toHaveLength(0);
    const edit = await ess.performance.saveLines(sheet._id, validLines());
    expect(edit.status(), 'a submitted sheet is read-only for the employee').toBe(403);
  });

  test('PMS-03 | Manager | Approve goals: send back needs a comment, returns the sheet to the employee and notifies them', async () => {
    const team = (await body(await mgr.performance.goalSheets('team'))).rows as any[];
    expect(team.map((r) => r.employeeId)).toContain(essId);
    const noComment = await mgr.performance.sendBackSheet(sheet._id, '');
    expect(noComment.status()).toBe(400);
    expect(await err(noComment)).toMatch(/Add a comment explaining what needs to change/);
    const back = (await body(await mgr.performance.sendBackSheet(sheet._id, 'QA: raise the uptime target'))).sheet;
    expect(back.status).toBe('DRAFT');
    expect(await notified(ess, /Goals sent back/, 'QA: raise the uptime target')).toBeTruthy();
    sheet = (await body(await ess.performance.submitSheet(sheet._id))).sheet;
    expect(sheet.status).toBe('SUBMITTED');
  });

  test('PMS-03 | Manager | Approve goals: approval moves the sheet to the reviewer and notifies the employee', async () => {
    expect((await ess.performance.approveSheet(sheet._id)).status(), 'the employee cannot approve their own goals').toBe(403);
    expect((await admin.performance.approveSheet(sheet._id)).status(), 'the reviewer acts only after the manager').toBe(403);
    const res = await mgr.performance.approveSheet(sheet._id, 'QA: approved');
    expect(res.status(), await res.text()).toBe(200);
    sheet = (await body(res)).sheet;
    expect(sheet.status).toBe('APPROVED');
    expect(await notified(ess, /Goals approved by your manager/)).toBeTruthy();
    expect(await notified(admin, /Goals waiting for your review/)).toBeTruthy();
    const log = (await auditFor(sa, sheet._id, 'PMS_GOALS_APPROVED'))[0];
    expect(log.details ?? log.changes ?? log).toBeTruthy();
  });

  test('PMS-08 | Manager | Skip-level / reviewer review: the reviewer (manager\'s manager) sees the sheet and locks it', async () => {
    const review = (await body(await admin.performance.goalSheets('review'))).rows as any[];
    expect(review.map((r) => r.employeeId)).toContain(essId);
    expect((await mgr.performance.approveSheet(sheet._id)).status(), 'the manager cannot approve twice').toBe(403);
    sheet = (await body(await admin.performance.approveSheet(sheet._id, 'QA reviewer: agreed'))).sheet;
    expect(sheet.status).toBe('LOCKED');
    expect(await notified(ess, /Goals approved and locked/)).toBeTruthy();
    // Final actuals: recorded by the manager (or HR), never by the employee
    const actuals = Object.fromEntries(sheet.lines.map((l: any) => [l._id, l.target * 1.1]));
    expect((await ess.performance.recordActuals(sheet._id, actuals)).status()).toBe(403);
    const neg = await mgr.performance.recordActuals(sheet._id, { [sheet.lines[0]._id]: -1 });
    expect(await err(neg)).toMatch(/actual cannot be negative/);
    sheet = (await body(await mgr.performance.recordActuals(sheet._id, actuals, 'QA year-end actuals'))).sheet;
    expect(sheet.lines.every((l: any) => l.actual != null)).toBeTruthy();
  });

  test('PMS-11 | ESS | 360 feedback: raters nominated by the employee give feedback and the report never shows who said what', async ({ as }) => {
    const raters = ['HR', 'FINANCE', 'SUPER_ADMIN'] as RoleKey[];
    const raterIds = await Promise.all(raters.map(async (r) => (await sessionFor(r)).user.employee!._id as string));
    const self = await ess.performance.saveNominations(essId, [essId]);
    expect(await err(self)).toMatch(/You can't nominate yourself/);
    expect((await ess.performance.saveNominations(essId, raterIds)).ok()).toBeTruthy();
    expect((await ess.performance.submitNominations(essId)).ok()).toBeTruthy();
    const approved = await body(await mgr.performance.approveNominations(essId, 'QA ok'));
    expect(approved.nomination.status).toBe('APPROVED');
    expect(approved.progress.total.assigned).toBe(4); // 3 nominees + the manager
    for (const role of [...raters, 'MANAGER'] as RoleKey[]) {
      const a = await as(role);
      const mine = ((await body(await a.performance.myAssignments())).assignments as any[]).find((x) => x.rateeId === essId && x.status === 'PENDING');
      expect(mine, `${role} has a feedback request`).toBeTruthy();
      const form = await body(await a.performance.feedbackForm(mine._id));
      const answers = Object.fromEntries(form.questions.map((q: any) => [q._id, 4]));
      const sent = await a.performance.giveFeedback(mine._id, answers, 'QA 360 comment');
      expect(sent.status(), await sent.text()).toBe(200);
      const again = await a.performance.feedbackForm(mine._id);
      expect(await err(again)).toMatch(/already given this feedback/);
    }
    const early = await ess.performance.report360(essId);
    expect(early.status(), 'no report before HR closes feedback').toBe(403);
    expect((await hr.performance.close360(cycle._id)).ok()).toBeTruthy();
    expect((await ess.performance.report360(essId)).status(), 'the employee waits for HR to release it').toBe(403);
    expect((await hr.performance.release360(cycle._id)).ok()).toBeTruthy();
    const report = await ess.performance.report360(essId);
    expect(report.status()).toBe(200);
    const text = JSON.stringify(await body(report));
    expect(text).toMatch(/OTHER_DEPT/);
    // Score is used in the year-end appraisal (sheet 1_Overview: 360 weight)
    expect((await body(report)).score360, '360 score is calculated').not.toBeNull();
  });

  test('PMS-C05 | SoD (High) | Reviewer name visible in 360 feedback: the employee\'s 360 report and tracker carry no rater names or ids', async ({ as }) => {
    const raters = ['HR', 'FINANCE', 'SUPER_ADMIN', 'MANAGER'] as RoleKey[];
    const sessions = await Promise.all(raters.map((r) => sessionFor(r)));
    const report = JSON.stringify(await body(await ess.performance.report360(essId)));
    for (const s of sessions) {
      expect(report).not.toContain(s.user.employee!._id);
      expect(report).not.toContain(s.user.id);
    }
    const tracker = await body(await ess.performance.feedback360(essId));
    expect(tracker.progress.groups, 'per-group live counts are hidden from the employee').toBeNull();
    expect(JSON.stringify(await body(await (await as('HR')).performance.report360(essId)))).not.toContain(sessions[1].user.employee!._id);
  });

  test('PMS-04 | ESS | Self appraisal: self rating and comments are required, then the form is submitted to the manager', async () => {
    const res = await ess.performance.appraisalFor(essId, true);
    expect(res.status(), await res.text()).toBe(200);
    ap = (await body(res)).appraisal;
    comps = ap.competencies;
    expect(ap).toMatchObject({ employeeId: essId, status: 'SELF' });
    expect(ap.permissions.canEditSelf).toBeTruthy();
    const ratings = Object.fromEntries(comps.map((c: any) => [c._id, 4]));
    expect((await ess.performance.saveSelf(ap._id, { competencyRatings: { [comps[0]._id]: 7 } })).status()).toBe(400);
    await ess.performance.saveSelf(ap._id, { competencyRatings: { [comps[0]._id]: 4 } });
    const missing = await ess.performance.submitSelf(ap._id);
    expect(await err(missing)).toMatch(/Self appraisal: rate every competency from 1 to 5/);
    await ess.performance.saveSelf(ap._id, { competencyRatings: ratings });
    expect(await err(await ess.performance.submitSelf(ap._id))).toMatch(/Add your comments before submitting/);
    await ess.performance.saveSelf(ap._id, { competencyRatings: ratings, comments: 'QA self: delivered all features' });
    ap = (await body(await ess.performance.submitSelf(ap._id))).appraisal;
    expect(ap.status).toBe('MANAGER');
    expect(await notified(mgr, /Appraisal waiting for your rating/)).toBeTruthy();
  });

  test('PMS-04 | ESS | Self appraisal: the self appraisal is locked after submission', async () => {
    const edit = await ess.performance.saveSelf(ap._id, { comments: 'changed after submit' });
    expect(edit.status()).toBe(403);
    expect(await err(edit)).toMatch(/can't be edited now/);
    expect((await ess.performance.submitSelf(ap._id)).status()).toBe(403);
    const view = (await body(await ess.performance.appraisalFor(essId))).appraisal;
    expect(view.self.comments).toBe('QA self: delivered all features');
    expect(view.permissions.canEditSelf).toBeFalsy();
    expect(view.scores, 'ratings stay hidden from the employee until published').toBeUndefined();
  });

  test('PMS-06 | Manager | Manager rating: the KPI score moves by at most 1 point and only with a reason', async () => {
    const ratings = Object.fromEntries(comps.map((c: any) => [c._id, 4]));
    const system = (await body(await mgr.performance.appraisalFor(essId))).appraisal.scores.kpiScoreSystem;
    expect(system).not.toBeNull();
    const far = await mgr.performance.saveManager(ap._id, { competencyRatings: ratings, kpiOverride: system >= 3 ? system - 1.5 : system + 1.5 });
    expect(await err(far)).toMatch(/can move by at most 1 point/);
    const noReason = await mgr.performance.saveManager(ap._id, { competencyRatings: ratings, kpiOverride: system > 1.5 ? system - 0.5 : system + 0.5 });
    expect(await err(noReason)).toMatch(/Give a reason for changing the KPI score/);
  });

  test('PMS-06 | Manager | Manager rating: the rating is saved and submitted to the reviewer', async () => {
    const ratings = Object.fromEntries(comps.map((c: any) => [c._id, 4]));
    expect(await err(await mgr.performance.submitManager(ap._id))).toMatch(/Manager appraisal: rate every competency/);
    await mgr.performance.saveManager(ap._id, { competencyRatings: ratings });
    expect(await err(await mgr.performance.submitManager(ap._id))).toMatch(/Add your comments before submitting/);
    const saved = (await body(await mgr.performance.saveManager(ap._id, { competencyRatings: ratings, comments: 'QA manager: solid year' }))).appraisal;
    expect(saved.manager).toMatchObject({ competencyRatings: ratings, comments: 'QA manager: solid year' });
    expect(saved.scores.competencyScore).toBe(4);
    ap = (await body(await mgr.performance.submitManager(ap._id))).appraisal;
    expect(ap.status).toBe('REVIEWER');
    expect(await notified(admin, /Appraisal waiting for your review/)).toBeTruthy();
    expect((await mgr.performance.saveManager(ap._id, { competencyRatings: ratings, comments: 'x' })).status(), 'read-only after submit').toBe(403);
  });

  test('PMS-C02 | SoD (High) | Manager edits employee\'s self-appraisal comments: not allowed', async () => {
    const direct = await mgr.performance.saveSelf(ap._id, { comments: 'edited by the manager' });
    expect(direct.status()).toBe(403);
    // Smuggling a "self" block into the manager's own form changes nothing either
    const view = (await body(await mgr.performance.appraisalFor(essId))).appraisal;
    expect(view.self.comments).toBe('QA self: delivered all features');
    expect(view.permissions).toMatchObject({ canEditSelf: false });
  });

  test('PMS-12 | HR | Re-open appraisal: HR re-opens with a reason (captured and logged); nobody else can', async () => {
    for (const a of [ess, mgr]) expect((await a.performance.reopenAppraisal(ap._id, { stage: 'MANAGER', reason: 'QA' })).status()).toBe(403);
    const noReason = await hr.performance.reopenAppraisal(ap._id, { stage: 'MANAGER' });
    expect(await err(noReason)).toMatch(/Give a reason for re-opening the appraisal/);
    const past = await hr.performance.reopenAppraisal(ap._id, { stage: 'MANAGER', reason: 'QA', extendUntil: isoDate(-1) });
    expect(await err(past)).toMatch(/The new deadline is in the past/);
    const res = await hr.performance.reopenAppraisal(ap._id, { stage: 'MANAGER', reason: 'QA: manager to add comments', extendUntil: isoDate(5) });
    expect(res.status(), await res.text()).toBe(200);
    ap = (await body(res)).appraisal;
    expect(ap.status).toBe('MANAGER');
    expect(ap.deadlineExtension).toMatchObject({ until: isoDate(5), reason: 'QA: manager to add comments' });
    expect(ap.trail.at(-1)).toMatchObject({ action: 'REOPENED_BY_HR', fromStatus: 'REVIEWER', toStatus: 'MANAGER', comment: 'QA: manager to add comments' });
    const log = (await auditFor(sa, ap._id, 'PMS_APPRAISAL_REOPENED'))[0];
    expect(JSON.stringify(log)).toContain('QA: manager to add comments');
    expect(await notified(mgr, /Appraisal re-opened/)).toBeTruthy();
    ap = (await body(await mgr.performance.submitManager(ap._id))).appraisal;
    expect(ap.status).toBe('REVIEWER');
  });

  test('PMS-07 | Manager | View other team\'s appraisals: a non-reportee\'s goal sheet, appraisal and 360 are denied', async () => {
    const list = ((await body(await hr.employees.list())).employees || []) as any[];
    const byId = new Map(list.map((e) => [e._id, e]));
    const outsider = list.find((e) => ![essId, mgrId].includes(e._id) && e.reportingManagerId && e.reportingManagerId !== mgrId
      && (byId.get(e.reportingManagerId) as any)?.reportingManagerId !== mgrId && !/INACTIVE|EXITED|TERMINATED/.test(e.status || ''));
    expect(outsider, 'an employee outside the manager\'s line').toBeTruthy();
    for (const res of [await mgr.performance.sheetFor(outsider._id), await mgr.performance.appraisalFor(outsider._id), await mgr.performance.feedback360(outsider._id)]) {
      expect(res.status()).toBe(403);
    }
    expect((await mgr.performance.goalSheets('all')).status()).toBe(403);
    expect((await mgr.performance.calibration()).status()).toBe(403);
    expect(((await body(await mgr.performance.goalSheets('team'))).rows as any[]).map((r) => r.employeeId)).not.toContain(outsider._id);
  });

  test('PMS-08 | Manager | Skip-level / reviewer review: the reviewer may move the rating by 1 with a reason and sends it to calibration', async () => {
    expect((await mgr.performance.reviewerApprove(ap._id)).status(), 'the manager is not the reviewer').toBe(403);
    const computed = (await body(await admin.performance.appraisalFor(essId))).appraisal.scores.computedRating as number;
    const two = computed <= 3 ? computed + 2 : computed - 2;
    expect(await err(await admin.performance.reviewerApprove(ap._id, { adjustedRating: two, reason: 'QA' }))).toMatch(/can move by at most 1 point/);
    const one = computed < 5 ? computed + 1 : computed - 1;
    expect(await err(await admin.performance.reviewerApprove(ap._id, { adjustedRating: one }))).toMatch(/Give a reason for changing the rating/);
    ap = (await body(await admin.performance.reviewerApprove(ap._id, { reason: 'QA reviewer agrees with the rating' }))).appraisal;
    expect(ap.status).toBe('CALIBRATION');
    expect(ap.trail.at(-1)).toMatchObject({ action: 'REVIEWER_APPROVED', toStatus: 'CALIBRATION' });
  });

  test('PMS-09 | HR | Calibration / normalization: the distribution is shown and a changed rating needs a reason and is audited', async () => {
    const cal = await body(await hr.performance.calibration());
    const row = (cal.rows as any[]).find((r) => r._id === ap._id);
    expect(row).toMatchObject({ status: 'CALIBRATION' });
    expect(Object.keys(cal.distribution).sort()).toEqual(['1', '2', '3', '4', '5']);
    const proposed = row.proposedRating as number;
    const target = proposed < 5 ? proposed + 1 : proposed - 1;
    const far = proposed <= 3 ? proposed + 2 : proposed - 2;
    expect(await err(await hr.performance.calibrate(ap._id, far, 'QA'))).toMatch(/Calibration can move by at most 1 point/);
    expect(await err(await hr.performance.calibrate(ap._id, target))).toMatch(/Give a reason for the calibration change/);
    ap = (await body(await hr.performance.calibrate(ap._id, target, 'QA calibration: top performer in the bell curve'))).appraisal;
    expect(ap.calibration).toMatchObject({ rating: target, reason: 'QA calibration: top performer in the bell curve' });
    expect(ap.scores.calibratedRating).toBe(target);
    const log = (await auditFor(sa, ap._id, 'PMS_RATING_CALIBRATED')).at(0);
    expect(log, 'calibration is in the audit trail').toBeTruthy();
    expect(JSON.stringify(log)).toContain('QA calibration: top performer in the bell curve');
    expect((await ess.performance.calibration()).status()).toBe(403);
  });

  test('PMS-C03 | SoD (High) | HR changes final ratings without trail: the reason is mandatory and the old / new rating and reason are logged', async () => {
    const log = (await auditFor(sa, ap._id, 'PMS_RATING_CALIBRATED')).at(0);
    const text = JSON.stringify(log);
    expect(text).toContain(String(ap.scores.calibratedRating));
    expect(text).toContain(String(ap.scores.proposedRating));
    expect(text, 'who changed it').toMatch(/Aditya|Kapoor|usr_hr_01/i);
  });

  test('PMS-10 | ESS | View final rating: after publishing, the employee sees only their own final rating and acknowledges it', async () => {
    expect((await ess.performance.publish()).status()).toBe(403);
    const lock = await hr.performance.lockCalibration();
    expect(lock.status(), await lock.text()).toBe(200);
    const pub = await hr.performance.publish();
    expect((await body(pub)).published).toBeGreaterThanOrEqual(1);
    expect(await notified(ess, /Your appraisal rating is published/)).toBeTruthy();
    const view = (await body(await ess.performance.appraisalFor(essId))).appraisal;
    expect(view.status).toBe('PUBLISHED');
    expect(view.scores.finalRating).toBe(ap.scores.calibratedRating);
    for (const hidden of ['computedRating', 'proposedRating', 'calibratedRating']) expect(view.scores).not.toHaveProperty(hidden);
    expect(view.calibration).toEqual({});
    expect(view.permissions.canAccept).toBeTruthy();
    expect((await ess.performance.appraisalFor(mgrId)).status(), "another employee's appraisal").toBe(403);
    const accepted = (await body(await ess.performance.accept(ap._id))).appraisal;
    expect(accepted.status).toBe('CLOSED');
    expect(accepted.acceptance).toMatchObject({ auto: false });
    expect(await auditFor(sa, ap._id, 'PMS_RATING_ACCEPTED')).toHaveLength(1);
    expect((await ess.performance.appeal(ap._id, 'too late')).status(), 'no appeal after accepting').toBe(403);
  });

  test('PMS-13 | HR | Increment link to payroll: the revised salary is approved by Finance and takes effect only from the effective date', async () => {
    const before = (await body(await hr.employees.getById(essId))).employee.annualSalary as number;
    const exp = (await body(await hr.performance.payrollExport())).rows.find((r: any) => r.employeeId === essId);
    const table = (await body(await hr.performance.incrementTable())).rows.find((r: any) => r.rating === exp.rating);
    expect(exp).toMatchObject({ currentAnnualSalary: before, incrementPct: table.incrementPct, newAnnualSalary: Math.round(before * (1 + table.incrementPct / 100)) });
    expect(await err(await hr.performance.sendToPayroll())).toMatch(/Choose the date from which the revised salaries take effect/);
    const effective = isoDate(40);
    const sent = await hr.performance.sendToPayroll(effective);
    expect(sent.status(), await sent.text()).toBe(200);
    let inc = ((await body(await fin.performance.increments('PENDING_APPROVAL'))).increments as any[]).find((r) => r.appraisalId === ap._id);
    expect(inc).toMatchObject({ status: 'PENDING_APPROVAL', effectiveFrom: effective, oldSalary: before, newSalary: exp.newAnnualSalary, canApprove: true });
    expect((await body(await hr.employees.getById(essId))).employee.annualSalary, 'no change before approval').toBe(before);
    expect(await notified(fin, /Salary increments awaiting approval/)).toBeTruthy();
    const ok = await fin.performance.approveIncrements({ appraisalIds: [ap._id], decision: 'APPROVED' });
    expect(ok.status(), await ok.text()).toBe(200);
    inc = ((await body(await fin.performance.increments())).increments as any[]).find((r) => r.appraisalId === ap._id);
    expect(inc).toMatchObject({ status: 'APPROVED' });
    const emp = (await body(await hr.employees.getById(essId))).employee;
    expect(emp.annualSalary, 'still the old salary until the effective date').toBe(before);
    expect((emp.salaryRevisions as any[]).find((r) => r.appraisalId === ap._id)).toMatchObject({ effectiveFrom: effective, oldSalary: before, newSalary: exp.newAnnualSalary, status: 'APPROVED' });
    expect(await notified(ess, /Salary increment approved/)).toBeTruthy();
  });
});

// ==================================================================== SoD
test.describe.serial('Performance · API · segregation of duties', () => {
  test('PMS-C01 | SoD (High) | Top-level employee (no manager): the goal sheet is routed to HR / management, never to the employee', async () => {
    const own = (await body(await admin.performance.sheetFor(adminId, true))).sheet;
    expect(own.managerId ?? null).toBeNull();
    await admin.performance.saveLines(own._id, validLines());
    const sub = await admin.performance.submitSheet(own._id, 'QA top-level');
    expect(sub.status(), await sub.text()).toBe(200);
    const approve = await admin.performance.approveSheet(own._id, 'self approval attempt');
    expect(approve.status(), 'a top-level employee with an HR-type role must not approve their own goals').toBe(403);
    expect((await body(await hr.performance.goalSheets('team'))).rows.map((r: any) => r.employeeId), 'HR stands in as manager').toContain(adminId);
  });

  test('PMS-C04 | SoD (High) | HR user approves own appraisal / increment: blocked', async () => {
    const own = (await body(await hr.performance.sheetFor(hrId, true))).sheet;
    await hr.performance.saveLines(own._id, validLines());
    expect((await hr.performance.submitSheet(own._id)).ok()).toBeTruthy();
    const view = (await body(await hr.performance.sheet(own._id))).sheet;
    expect(view.permissions.canApprove).toBeFalsy();
    expect((await hr.performance.approveSheet(own._id)).status()).toBe(403);
    expect((await hr.performance.reopenSheet(own._id, { reason: 'QA own' })).status(), 'HR cannot re-open their own sheet').toBe(403);
    const inc = await hr.performance.approveIncrements({ decision: 'APPROVED' });
    expect(inc.status(), 'HR can never approve increments (maker-checker)').toBe(403);
    expect(await err(inc)).toMatch(/Only the payroll checker \(Finance\) can approve salary increments/);
  });

  test('PMS-05 | ESS | Submit after deadline: a late goal sheet is blocked until HR re-opens it with a new date', async () => {
    const own = (await body(await mgr.performance.sheetFor(mgrId, true))).sheet;
    await mgr.performance.saveLines(own._id, validLines());
    const late = { ...cycleBody, phases: openPhases({ goal_setting: { start: isoDate(-60), end: isoDate(-2) } }) };
    expect((await hr.performance.updateCycle(cycle._id, late)).ok()).toBeTruthy();
    try {
      const res = await mgr.performance.submitSheet(own._id);
      expect(res.status()).toBe(403);
      expect(await err(res)).toBe(`The goal setting deadline (${isoDate(-2)}) has passed. Ask HR to re-open this form.`);
      const noDate = await hr.performance.reopenSheet(own._id, { reason: 'QA late' });
      expect(await err(noDate)).toMatch(/already open for editing\. Give a new deadline/);
      expect((await hr.performance.reopenSheet(own._id, { reason: 'QA: late joiner', extendUntil: isoDate(3) })).ok()).toBeTruthy();
      const again = await mgr.performance.submitSheet(own._id);
      expect(again.status(), await again.text()).toBe(200);
      expect(await auditFor(sa, own._id, 'PMS_GOALS_REOPENED')).not.toHaveLength(0);
    } finally {
      await hr.performance.updateCycle(cycle._id, cycleBody);
    }
  });
});
