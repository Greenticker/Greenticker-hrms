/**
 * Leave — API tests. Every rule in the Expected Result column is checked against the backend directly.
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Leave" (LV-01 … LV-16, LV-C01 … LV-C04).
 * Leave is applied by the seeded ESS account (reports to the seeded Manager) on random future weeks; every test leave is cancelled afterwards.
 */
import { test, expect } from '../../fixtures/leave';
import { Api, body } from '../../api';
import { isoDate, uid } from '../../fixtures/data';
import { RoleKey } from '../../utils/env';

const reason = 'QA automation leave';

async function balanceOf(api: Api, code: string, employeeId?: string): Promise<{ total: number; used: number; pending: number; available: number | null; adjusted: number }> {
  const rows = (await body(await api.leave.balance(employeeId))).balances as any[];
  const row = rows.find((r) => r.code === code);
  if (!row) throw new Error(`No ${code} balance row`);
  return row;
}

async function notified(api: Api, title: RegExp, about: string): Promise<boolean> {
  const list = ((await body(await api.notifications.list())).notifications || []) as any[];
  return list.some((n) => title.test(n.title) && String(n.message).includes(about));
}

async function auditFor(api: Api, entityId: string, action: string): Promise<any[]> {
  return ((await body(await api.audit.logs({ entityId, action }))).logs || []) as any[];
}

test.describe('Leave · API', () => {
  // ---------------------------------------------------------------- LV-01
  test('LV-01 | HR | Configure leave types: a new leave type with entitlement, carry forward and encashment rules is saved', async ({ as }) => {
    const hr = await as('HR');
    const code = `Q${uid().slice(-5)}`;
    const res = await hr.leave.saveType({ code, name: `QA Leave ${code}`, annualEntitlement: 6, carryForwardMax: 3, encashable: true, encashMax: 2, allowHalfDay: true, maxBackdatedDays: 2, gender: 'ANY', minServiceDays: 30, sandwich: false, excessPolicy: 'BLOCK', paid: true });
    expect(res.status()).toBe(200);
    const t = (await body(res)).type;
    try {
      expect(t).toMatchObject({ code, annualEntitlement: 6, carryForwardMax: 3, encashable: true, encashMax: 2, maxBackdatedDays: 2, minServiceDays: 30, active: true });
      const listed = ((await body(await hr.leave.types())).types as any[]).find((x) => x.code === code);
      expect(listed, 'listed with the leave types').toBeTruthy();
      expect(await balanceOf(await as('ESS'), code), 'every employee gets the entitlement').toMatchObject({ total: 6, used: 0 });
      expect(await auditFor(await as('SUPER_ADMIN'), t._id, 'LEAVE_TYPE_CREATED')).toHaveLength(1);
    } finally {
      await hr.leave.saveType({ name: t.name, active: false }, t._id);
    }
  });

  test('LV-01 | HR | Configure leave types: a type limited to female employees is refused for a male employee', async ({ as, essEmpId, futureDates }) => {
    const hr = await as('HR');
    const code = `Q${uid().slice(-5)}`;
    const t = (await body(await hr.leave.saveType({ code, name: `QA Female ${code}`, annualEntitlement: 5, gender: 'FEMALE' }))).type;
    try {
      const [d] = await futureDates([1], essEmpId);
      const res = await (await as('ESS')).leave.apply({ leaveType: code, startDate: d, endDate: d, reason });
      expect(res.status()).toBe(400);
      expect((await body(res)).error).toMatch(/only available to female employees/);
    } finally { await hr.leave.saveType({ name: t.name, active: false }, t._id); }
  });

  test('LV-01 | HR | Configure leave types: a type limited to contract staff is refused for a full-time employee', async ({ as, essEmpId, futureDates }) => {
    const hr = await as('HR');
    const code = `Q${uid().slice(-5)}`;
    const t = (await body(await hr.leave.saveType({ code, name: `QA Contract ${code}`, annualEntitlement: 5, employmentTypes: ['CONTRACT'] }))).type;
    try {
      const [d] = await futureDates([2], essEmpId);
      const res = await (await as('ESS')).leave.apply({ leaveType: code, startDate: d, endDate: d, reason });
      expect(res.status()).toBe(400);
      expect((await body(res)).error).toMatch(/not available for full time employees/);
    } finally { await hr.leave.saveType({ name: t.name, active: false }, t._id); }
  });

  test('LV-01 | HR | Configure leave types: invalid rules and duplicate codes are refused', async ({ as }) => {
    const hr = await as('HR');
    const tooMany = await hr.leave.saveType({ code: `Q${uid().slice(-5)}`, name: 'QA too many days', annualEntitlement: 500 });
    expect(tooMany.status()).toBe(400);
    expect((await body(tooMany)).error).toMatch(/annualEntitlement must be between 0 and 400/);
    const dup = await hr.leave.saveType({ code: 'CL', name: 'Casual again' });
    expect(dup.status()).toBe(409);
    expect((await body(dup)).error).toMatch(/Leave type CL already exists/);
    const badGender = await hr.leave.saveType({ code: `Q${uid().slice(-5)}`, name: 'QA gender', gender: 'OTHER' });
    expect(badGender.status()).toBe(400);
  });

  test('LV-01 | HR | Configure leave types: the standard types carry the configured rules (CL, SL, EL, ML, PTL, LOP)', async ({ as }) => {
    const types = ((await body(await (await as('ESS')).leave.types())).types as any[]);
    const by = (c: string) => types.find((t) => t.code === c);
    expect(by('CL')).toMatchObject({ annualEntitlement: 12, allowHalfDay: true, maxBackdatedDays: 3, paid: true });
    expect(by('SL')).toMatchObject({ annualEntitlement: 10, carryForwardMax: 5, maxBackdatedDays: 15 });
    expect(by('EL')).toMatchObject({ annualEntitlement: 15, carryForwardMax: 30, encashable: true, encashMax: 15, minServiceDays: 90, sandwich: true, allowHalfDay: false });
    expect(by('ML')).toMatchObject({ gender: 'FEMALE', minServiceDays: 80 });
    expect(by('PTL')).toMatchObject({ gender: 'MALE' });
    expect(by('LOP')).toMatchObject({ paid: false });
  });

  for (const role of ['MANAGER', 'ESS', 'FINANCE'] as RoleKey[]) {
    test(`LV-01 | HR | Configure leave types: ${role} cannot change leave types (403)`, async ({ as }) => {
      expect((await (await as(role)).leave.saveType({ code: `Q${uid().slice(-5)}`, name: 'nope' })).status()).toBe(403);
    });
  }

  // ---------------------------------------------------------------- LV-02
  test('LV-02 | HR | Holiday calendar: employees see holidays of their own location (and company-wide ones) only', async ({ as, sessionOf, essEmpId }) => {
    const hr = await as('HR');
    const locations = ((await body(await hr.org.locations())).locations || []) as any[];
    const own = (await body(await hr.employees.getById(essEmpId))).employee.location;
    const other = locations.find((l) => l.name && l.name !== own)?.name;
    test.skip(!other, 'Needs a second location');
    const date = isoDate(400 + Math.floor(Math.random() * 300));
    const tag = uid();
    expect(locations.map((l) => l.name), `The employee's work location "${own}" must exist in the location master so HR can give it holidays`).toContain(own);
    const mine = (await body(await hr.leave.createHoliday({ name: `QA Own ${tag}`, date, type: 'MANDATORY', locations: [own] }))).holiday;
    const theirs = (await body(await hr.leave.createHoliday({ name: `QA Other ${tag}`, date, type: 'MANDATORY', locations: [other] }))).holiday;
    const everyone = (await body(await hr.leave.createHoliday({ name: `QA All ${tag}`, date, type: 'RESTRICTED' }))).holiday;
    try {
      const seen = (((await body(await (await as('ESS')).leave.holidays())).holidays) as any[]).map((h) => h._id);
      expect(seen, 'own location').toContain(mine._id);
      expect(seen, 'company-wide').toContain(everyone._id);
      expect(seen, `${other} holiday`).not.toContain(theirs._id);
      expect((await sessionOf('ESS')).user.email).toBeTruthy();
    } finally {
      for (const h of [mine, theirs, everyone]) await hr.leave.deleteHoliday(h._id);
    }
  });

  test('LV-02 | HR | Holiday calendar: the same holiday twice on a date is refused and the type must be Mandatory or Restricted', async ({ as }) => {
    const hr = await as('HR');
    const date = isoDate(500 + Math.floor(Math.random() * 200));
    const name = `QA Dup ${uid()}`;
    const first = (await body(await hr.leave.createHoliday({ name, date }))).holiday;
    try {
      const dup = await hr.leave.createHoliday({ name: name.toLowerCase(), date });
      expect(dup.status()).toBe(409);
      const badType = await hr.leave.createHoliday({ name: `${name} x`, date, type: 'OPTIONAL' });
      expect(badType.status()).toBe(400);
      expect((await body(badType)).error).toMatch(/MANDATORY or RESTRICTED/);
    } finally { await hr.leave.deleteHoliday(first._id); }
  });

  test('LV-02 | HR | Holiday calendar: a holiday on a working day is not counted as leave', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const hr = await as('HR');
    const [mon, , wed] = await futureDates([0, 1, 2], essEmpId);
    const hol = (await body(await hr.leave.createHoliday({ name: `QA Midweek ${uid()}`, date: wed }))).holiday;
    try {
      const res = await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: mon, endDate: wed, reason });
      expect(res.status()).toBe(201);
      const l = (await body(res)).leave;
      trackLeave(l._id);
      expect(l.daysCount, 'Mon-Wed with a Wednesday holiday').toBe(2);
    } finally { await hr.leave.deleteHoliday(hol._id); }
  });

  // ---------------------------------------------------------------- LV-03
  test('LV-03 | ESS | Apply leave within balance: 2 days CL go to the manager and show as pending in the balance', async ({ as, essEmpId, managerEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const before = await balanceOf(ess, 'CL');
    const [s, e] = await futureDates([1, 2], essEmpId);
    const res = await ess.leave.apply({ leaveType: 'CL', startDate: s, endDate: e, reason });
    expect(res.status()).toBe(201);
    const l = (await body(res)).leave;
    trackLeave(l._id);
    expect(l).toMatchObject({ status: 'PENDING', daysCount: 2, paidDays: 2, lopDays: 0, approverId: managerEmpId, employeeId: essEmpId });
    const after = await balanceOf(ess, 'CL');
    expect(after.pending).toBe(before.pending + 2);
    expect(after.available).toBe((before.available as number) - 2);
    expect(after.used, 'not deducted until approved').toBe(before.used);
    expect(await notified(await as('MANAGER'), /Leave request to approve/, `${s} to ${e}`), 'manager notified').toBe(true);
    const queue = ((await body(await (await as('MANAGER')).leave.requests({ scope: 'approvals' }))).requests as any[]).map((r) => r._id);
    expect(queue).toContain(l._id);
  });

  test('LV-03 | ESS | Apply leave within balance: a leave without a reason or with the end before the start is refused', async ({ as, essEmpId, futureDates }) => {
    const ess = await as('ESS');
    const [s, e] = await futureDates([1, 2], essEmpId);
    const noReason = await ess.leave.apply({ leaveType: 'CL', startDate: s, endDate: e });
    expect(noReason.status()).toBe(400);
    expect((await body(noReason)).error).toMatch(/reason/);
    const backwards = await ess.leave.apply({ leaveType: 'CL', startDate: e, endDate: s, reason });
    expect(backwards.status()).toBe(400);
    expect((await body(backwards)).error).toMatch(/End date cannot be before the start date/);
  });

  // ---------------------------------------------------------------- LV-04
  test('LV-04 | ESS | Apply leave beyond balance: more days than the balance are blocked', async ({ as, essEmpId, futureDates }) => {
    const ess = await as('ESS');
    const available = (await balanceOf(ess, 'SL')).available as number;
    const offsets = Array.from({ length: Math.ceil(available + 1) }, (_, i) => Math.floor(i / 5) * 7 + (i % 5));
    const dates = await futureDates([offsets[0], offsets[offsets.length - 1]], essEmpId);
    const res = await ess.leave.apply({ leaveType: 'SL', startDate: dates[0], endDate: dates[1], reason });
    expect(res.status()).toBe(400);
    const b = await body(res);
    expect(b.error).toMatch(new RegExp(`Only ${available} day\\(s\\) of Sick Leave available`));
    expect((await balanceOf(ess, 'SL')).available, 'nothing reserved').toBe(available);
  });

  test('LV-04 | ESS | Apply leave beyond balance: with "apply the extra days as loss of pay" the excess becomes LOP', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const available = (await balanceOf(ess, 'SL')).available as number;
    const want = Math.floor(available) + 2;
    const offsets = Array.from({ length: want }, (_, i) => Math.floor(i / 5) * 7 + (i % 5));
    const [s, e] = await futureDates([offsets[0], offsets[offsets.length - 1]], essEmpId);
    const res = await ess.leave.apply({ leaveType: 'SL', startDate: s, endDate: e, reason, convertExcessToLop: true });
    expect(res.status()).toBe(201);
    const l = (await body(res)).leave;
    trackLeave(l._id);
    expect(l.daysCount).toBe(want);
    expect(l.paidDays).toBe(available);
    expect(l.lopDays).toBe(want - available);
  });

  // ---------------------------------------------------------------- LV-05
  test('LV-05 | ESS | Half day and overlapping leave: a half day counts 0.5 and the other half of the same day is allowed', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [d] = await futureDates([3], essEmpId);
    const first = await ess.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, isHalfDay: true, halfDaySession: 'FIRST_HALF', reason });
    expect(first.status()).toBe(201);
    const a = (await body(first)).leave;
    trackLeave(a._id);
    expect(a).toMatchObject({ daysCount: 0.5, isHalfDay: true, halfDaySession: 'FIRST_HALF' });
    const second = await ess.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, isHalfDay: true, halfDaySession: 'SECOND_HALF', reason });
    expect(second.status()).toBe(201);
    trackLeave((await body(second)).leave._id);
  });

  test('LV-05 | ESS | Half day and overlapping leave: a request on dates already applied is blocked (409)', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [mon, , wed, thu] = await futureDates([0, 1, 2, 3], essEmpId);
    const first = (await body(await ess.leave.apply({ leaveType: 'CL', startDate: mon, endDate: wed, reason }))).leave;
    trackLeave(first._id);
    const overlap = await ess.leave.apply({ leaveType: 'SL', startDate: wed, endDate: thu, reason });
    expect(overlap.status()).toBe(409);
    expect((await body(overlap)).error).toMatch(new RegExp(`pending leave from ${mon} to ${wed} that overlaps`));
    const sameHalf = await ess.leave.apply({ leaveType: 'CL', startDate: mon, endDate: mon, isHalfDay: true, halfDaySession: 'FIRST_HALF', reason });
    expect(sameHalf.status(), 'half day inside a full-day leave').toBe(409);
  });

  test('LV-05 | ESS | Half day and overlapping leave: half days are refused where the type does not allow them or span two dates', async ({ as, essEmpId, futureDates }) => {
    const ess = await as('ESS');
    const [d, d2] = await futureDates([1, 2], essEmpId);
    const el = await ess.leave.apply({ leaveType: 'EL', startDate: d, endDate: d, isHalfDay: true, halfDaySession: 'FIRST_HALF', reason });
    expect(el.status()).toBe(400);
    expect((await body(el)).error).toMatch(/Half days are not allowed for Earned/);
    const span = await ess.leave.apply({ leaveType: 'CL', startDate: d, endDate: d2, isHalfDay: true, halfDaySession: 'FIRST_HALF', reason });
    expect(span.status()).toBe(400);
    const noSession = await ess.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, isHalfDay: true, reason });
    expect(noSession.status()).toBe(400);
    expect((await body(noSession)).error).toMatch(/first or second half/);
  });

  // ---------------------------------------------------------------- LV-06
  test('LV-06 | ESS | Sandwich rule / holidays: EL from Friday to Monday counts the weekend (sandwich rule on)', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const [fri, mon] = await futureDates([4, 7], essEmpId);
    const res = await (await as('ESS')).leave.apply({ leaveType: 'EL', startDate: fri, endDate: mon, reason });
    expect(res.status()).toBe(201);
    const l = (await body(res)).leave;
    trackLeave(l._id);
    expect(l.daysCount, 'Fri + Sat + Sun + Mon').toBe(4);
  });

  test('LV-06 | ESS | Sandwich rule / holidays: CL from Friday to Monday does not count the weekend (sandwich rule off)', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const [fri, mon] = await futureDates([4, 7], essEmpId);
    const res = await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: fri, endDate: mon, reason });
    expect(res.status()).toBe(201);
    const l = (await body(res)).leave;
    trackLeave(l._id);
    expect(l.daysCount, 'Fri + Mon').toBe(2);
  });

  test('LV-06 | ESS | Sandwich rule / holidays: a leave on a weekend only is refused as no leave is needed', async ({ as, essEmpId, futureDates }) => {
    const [sat, sun] = await futureDates([5, 6], essEmpId);
    const res = await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: sat, endDate: sun, reason });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/weekly offs \/ holidays only/);
  });

  // ---------------------------------------------------------------- LV-07
  test('LV-07 | ESS | Backdated leave: sick leave older than 15 days is blocked', async ({ as, essEmpId, pastWeekday }) => {
    const d = await pastWeekday(16, 40, essEmpId);
    const res = await (await as('ESS')).leave.apply({ leaveType: 'SL', startDate: d, endDate: d, reason });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Sick Leave can be applied at most 15 day\(s\) in the past/);
  });

  test('LV-07 | ESS | Backdated leave: casual leave older than 3 days is blocked', async ({ as, essEmpId, pastWeekday }) => {
    const d = await pastWeekday(4, 20, essEmpId);
    const res = await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Casual Leave can be applied at most 3 day\(s\) in the past/);
  });

  test('LV-07 | ESS | Backdated leave: sick leave within the 15-day window is accepted', async ({ as, essEmpId, pastWeekday, trackLeave }) => {
    const d = await pastWeekday(2, 14, essEmpId);
    const res = await (await as('ESS')).leave.apply({ leaveType: 'SL', startDate: d, endDate: d, reason });
    expect(res.status()).toBe(201);
    trackLeave((await body(res)).leave._id);
  });

  // ---------------------------------------------------------------- LV-08
  test('LV-08 | Manager | Approve / reject leave: approving updates the status, deducts the balance and notifies the employee', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [s, e] = await futureDates([1, 2], essEmpId);
    const l = (await body(await ess.leave.apply({ leaveType: 'CL', startDate: s, endDate: e, reason }))).leave;
    trackLeave(l._id);
    const before = await balanceOf(ess, 'CL');
    const res = await (await as('MANAGER')).leave.decide(l._id, 'APPROVED', 'Enjoy');
    expect(res.status()).toBe(200);
    expect((await body(res)).leave).toMatchObject({ status: 'APPROVED', reviewerCapacity: 'Reporting manager' });
    const after = await balanceOf(ess, 'CL');
    expect(after.used).toBe(before.used + 2);
    expect(after.pending).toBe(before.pending - 2);
    expect(await notified(ess, /Leave approved/, `${s} to ${e}`)).toBe(true);
    expect(await auditFor(await as('SUPER_ADMIN'), l._id, 'LEAVE_APPROVED')).toHaveLength(1);
  });

  test('LV-08 | Manager | Approve / reject leave: rejecting needs a comment, keeps the balance and tells the employee why', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [d] = await futureDates([3], essEmpId);
    const l = (await body(await ess.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    const before = await balanceOf(ess, 'CL');
    const mgr = await as('MANAGER');
    const noComment = await mgr.leave.decide(l._id, 'REJECTED');
    expect(noComment.status()).toBe(400);
    expect((await body(noComment)).error).toMatch(/reason for rejecting/);
    const res = await mgr.leave.decide(l._id, 'REJECTED', 'Release week, please move it');
    expect((await body(res)).leave).toMatchObject({ status: 'REJECTED', rejectionReason: 'Release week, please move it' });
    const after = await balanceOf(ess, 'CL');
    expect(after.used).toBe(before.used);
    expect(after.pending).toBe(before.pending - 1);
    expect(await notified(ess, /Leave rejected/, 'Release week, please move it')).toBe(true);
  });

  test('LV-08 | Manager | Approve / reject leave: a decided request cannot be decided again', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const [d] = await futureDates([2], essEmpId);
    const l = (await body(await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    const mgr = await as('MANAGER');
    await mgr.leave.decide(l._id, 'APPROVED');
    const again = await mgr.leave.decide(l._id, 'REJECTED', 'changed my mind');
    expect(again.status()).toBe(400);
    expect((await body(again)).error).toMatch(/already approved/);
  });

  // ---------------------------------------------------------------- LV-09
  test('LV-09 | ESS | Cancel approved leave: cancelling a future approved leave restores the balance and notifies the manager', async ({ as, sessionOf, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [s, e] = await futureDates([0, 1], essEmpId);
    const l = (await body(await ess.leave.apply({ leaveType: 'CL', startDate: s, endDate: e, reason }))).leave;
    trackLeave(l._id);
    await (await as('MANAGER')).leave.decide(l._id, 'APPROVED');
    const approved = await balanceOf(ess, 'CL');
    const res = await ess.leave.decide(l._id, 'CANCELLED', 'Plans changed');
    expect(res.status()).toBe(200);
    const me = (await sessionOf('ESS')).user;
    expect((await body(res)).leave).toMatchObject({ status: 'CANCELLED', cancelledBy: `${me.firstName} ${me.lastName}` });
    expect((await balanceOf(ess, 'CL')).used, 'balance restored').toBe(approved.used - 2);
    expect(await notified(await as('MANAGER'), /Leave cancelled/, `cancelled their approved leave from ${s} to ${e}`)).toBe(true);
  });

  test('LV-09 | ESS | Cancel approved leave: someone else (the manager) cannot cancel the employee\'s leave', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const [d] = await futureDates([4], essEmpId);
    const l = (await body(await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    const res = await (await as('MANAGER')).leave.decide(l._id, 'CANCELLED');
    expect(res.status()).toBe(403);
  });

  // ---------------------------------------------------------------- LV-10
  test('LV-10 | Manager | Delegation when approver absent: the delegate receives the request and can approve it as delegate', async ({ as, sessionOf, essEmpId, futureDates, trackLeave }) => {
    const mgr = await as('MANAGER');
    const finEmp = (await sessionOf('FINANCE')).user.employee?._id;
    test.skip(!finEmp, 'Finance user has no employee record to act as delegate');
    expect((await mgr.leave.setDelegate({ delegateId: finEmp, from: isoDate(0), until: isoDate(5) })).status()).toBe(200);
    try {
      const [d] = await futureDates([1], essEmpId);
      const l = (await body(await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
      trackLeave(l._id);
      const fin = await as('FINANCE');
      expect(await notified(fin, /as delegate/, ''), 'delegate notified').toBe(true);
      const queue = ((await body(await fin.leave.requests({ scope: 'approvals' }))).requests as any[]).find((r) => r._id === l._id);
      expect(queue?.canDecide).toBe(true);
      const res = await fin.leave.decide(l._id, 'APPROVED');
      expect(res.status()).toBe(200);
      expect((await body(res)).leave.reviewerCapacity).toMatch(/^Delegate of /);
    } finally {
      await mgr.leave.setDelegate({ delegateId: null });
    }
  });

  test('LV-10 | Manager | Delegation when approver absent: a delegation cannot be to oneself or end before it starts', async ({ as, managerEmpId, essEmpId }) => {
    const mgr = await as('MANAGER');
    const self = await mgr.leave.setDelegate({ delegateId: managerEmpId, until: isoDate(3) });
    expect(self.status()).toBe(400);
    const backwards = await mgr.leave.setDelegate({ delegateId: essEmpId, from: isoDate(5), until: isoDate(1) });
    expect(backwards.status()).toBe(400);
    expect((await body(backwards)).error).toMatch(/'Until' is before 'from'/);
  });

  // ---------------------------------------------------------------- LV-11
  test('LV-11 | Manager | Team leave calendar: the manager sees only their own team', async ({ as, sessionOf, essEmpId, managerEmpId, futureDates, trackLeave }) => {
    const [d] = await futureDates([2], essEmpId);
    const l = (await body(await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    const cal = await body(await (await as('MANAGER')).leave.calendar(d.slice(0, 7)));
    expect(cal.scope).toBe('TEAM');
    const people = (cal.people as [string, string][]).map(([id]) => id);
    expect(people, 'a direct report').toContain(essEmpId);
    expect(people, 'not the manager themself').not.toContain(managerEmpId);
    expect(people, 'HR is not in this team').not.toContain((await sessionOf('HR')).user.employee!._id);
    // everyone listed reports to the manager, directly or through someone in the list
    const hr = await as('HR');
    for (const id of people) {
      const boss = (await body(await hr.employees.getById(id))).employee.reportingManagerId;
      expect([managerEmpId, ...people], `${id} reports into the team`).toContain(boss);
    }
    expect((cal.entries as any[]).some((e) => e.employeeId === essEmpId && e.startDate === d)).toBe(true);
    expect((cal.entries as any[]).every((e) => people.includes(e.employeeId)), 'no leave from outside the team').toBe(true);
  });

  test('LV-11 | Manager | Team leave calendar: an employee without reports sees only themself', async ({ as, essEmpId }) => {
    const cal = await body(await (await as('ESS')).leave.calendar());
    expect(cal.scope).toBe('SELF');
    expect((cal.people as [string, string][]).map(([id]) => id)).toEqual([essEmpId]);
  });

  // ---------------------------------------------------------------- LV-12
  test("LV-12 | ESS | View others' leave balance: another employee's balance is denied (403)", async ({ as, managerEmpId, otherEmpId }) => {
    const ess = await as('ESS');
    for (const id of [managerEmpId, otherEmpId]) {
      const res = await ess.leave.balance(id);
      expect(res.status(), id).toBe(403);
    }
  });

  test("LV-12 | ESS | View others' leave balance: another employee's requests, single request and the all-leave list are denied (403)", async ({ as, managerEmpId, otherEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    expect((await ess.leave.requests({ employeeId: managerEmpId })).status()).toBe(403);
    expect((await ess.leave.requests({ scope: 'all' })).status()).toBe(403);
    expect((await ess.leave.adjustments(managerEmpId)).status()).toBe(403);
    const [d] = await futureDates([3], otherEmpId);
    const theirs = await (await as('HR')).leave.apply({ targetEmployeeId: otherEmpId, leaveType: 'CL', startDate: d, endDate: d, reason });
    expect(theirs.status()).toBe(201);
    const id = (await body(theirs)).leave._id;
    trackLeave(id);
    expect((await ess.leave.request(id)).status()).toBe(403);
  });

  // ---------------------------------------------------------------- LV-13
  test('LV-13 | HR | Maternity / special leave eligibility: maternity leave for a male employee is blocked', async ({ as, essEmpId, futureDates }) => {
    const [s, e] = await futureDates([0, 4], essEmpId);
    const res = await (await as('HR')).leave.apply({ targetEmployeeId: essEmpId, leaveType: 'ML', startDate: s, endDate: e, reason });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Maternity Leave is only available to female employees/);
  });

  test('LV-13 | HR | Maternity / special leave eligibility: maternity leave before 80 days of service is blocked', async ({ as, createEmployee, futureDates }) => {
    const emp = (await createEmployee({ gender: 'Female', joiningDate: isoDate(-30) })).employee;
    const [s, e] = await futureDates([0, 4], emp._id);
    const res = await (await as('HR')).leave.apply({ targetEmployeeId: emp._id, leaveType: 'ML', startDate: s, endDate: e, reason });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Maternity Leave needs at least 80 days of service/);
  });

  test('LV-13 | HR | Maternity / special leave eligibility: an eligible employee can be given maternity leave', async ({ as, createEmployee, futureDates, trackLeave }) => {
    const emp = (await createEmployee({ gender: 'Female', joiningDate: isoDate(-400) })).employee;
    const [s, e] = await futureDates([0, 4], emp._id);
    const res = await (await as('HR')).leave.apply({ targetEmployeeId: emp._id, leaveType: 'ML', startDate: s, endDate: e, reason });
    expect(res.status()).toBe(201);
    const l = (await body(res)).leave;
    trackLeave(l._id);
    expect(l).toMatchObject({ leaveType: 'ML', appliedOnBehalfBy: expect.any(String) });
  });

  test('LV-13 | HR | Maternity / special leave eligibility: paternity leave for a female employee is blocked', async ({ as, createEmployee, futureDates }) => {
    const emp = (await createEmployee({ gender: 'Female' })).employee;
    const [d] = await futureDates([1], emp._id);
    const res = await (await as('HR')).leave.apply({ targetEmployeeId: emp._id, leaveType: 'PTL', startDate: d, endDate: d, reason });
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/only available to male employees/);
  });

  // ---------------------------------------------------------------- LV-14
  test('LV-14 | HR | Manual balance adjustment: an adjustment with a reason is saved with the user who made it and audited', async ({ as, sessionOf, essEmpId }) => {
    const hr = await as('HR');
    const before = await balanceOf(hr, 'CL', essEmpId);
    const why = `Comp for weekend release ${uid()}`;
    const res = await hr.leave.adjust(essEmpId, { leaveType: 'CL', days: 2, reason: why });
    expect(res.status()).toBe(200);
    try {
      const after = await balanceOf(hr, 'CL', essEmpId);
      expect(after.total).toBe(before.total + 2);
      expect(after.adjusted).toBe(before.adjusted + 2);
      const adj = ((await body(await hr.leave.adjustments(essEmpId))).adjustments as any[]).find((a) => a.reason === why);
      const me = (await sessionOf('HR')).user;
      expect(adj).toMatchObject({ leaveType: 'CL', days: 2, by: `${me.firstName} ${me.lastName}` });
      const logs = await auditFor(await as('SUPER_ADMIN'), essEmpId, 'LEAVE_BALANCE_ADJUSTED');
      const log = logs.find((l) => l.details?.reason === why);
      expect(log, 'audit entry').toBeTruthy();
      expect(log.userEmail).toBe(me.email);
      expect(await notified(await as('ESS'), /Leave balance adjusted/, why)).toBe(true);
    } finally {
      await hr.leave.adjust(essEmpId, { leaveType: 'CL', days: -2, reason: `QA cleanup of ${why}` });
    }
  });

  test('LV-14 | HR | Manual balance adjustment: an adjustment without a reason, of zero days, or making the balance negative is refused', async ({ as, essEmpId }) => {
    const hr = await as('HR');
    const noReason = await hr.leave.adjust(essEmpId, { leaveType: 'CL', days: 1 });
    expect(noReason.status()).toBe(400);
    expect((await body(noReason)).error).toMatch(/reason is required/);
    expect((await hr.leave.adjust(essEmpId, { leaveType: 'CL', days: 0, reason: 'zero' })).status()).toBe(400);
    const negative = await hr.leave.adjust(essEmpId, { leaveType: 'CL', days: -365, reason: 'too much' });
    expect(negative.status()).toBe(400);
    expect((await body(negative)).error).toMatch(/negative/);
  });

  test('LV-14 | HR | Manual balance adjustment: managers and employees cannot adjust balances (403)', async ({ as, essEmpId, managerEmpId }) => {
    expect((await (await as('MANAGER')).leave.adjust(essEmpId, { leaveType: 'CL', days: 1, reason: 'x' })).status()).toBe(403);
    expect((await (await as('ESS')).leave.adjust(managerEmpId, { leaveType: 'CL', days: 1, reason: 'x' })).status()).toBe(403);
  });

  // ---------------------------------------------------------------- LV-15
  test('LV-15 | HR | Year-end process: the preview carries forward, encashes and lapses each balance as per the type rules', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = (await createEmployee({ joiningDate: isoDate(-500) })).employee;
    // EL: 15 + 40 adjusted = 55 remaining -> carry 30, encash 15, lapse 10. SL: 10 -> carry 5, lapse 5. CL: 12 -> lapse 12.
    await hr.leave.adjust(emp._id, { leaveType: 'EL', days: 40, reason: 'QA year-end set-up' });
    const res = await hr.leave.yearEnd({ dryRun: true });
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.dryRun).toBe(true);
    const row = (code: string) => (b.rows as any[]).find((r) => r.employeeId === emp._id && r.leaveType === code);
    expect(row('EL')).toMatchObject({ remaining: 55, carryForward: 30, encash: 15, lapse: 10 });
    expect(row('EL').encashAmount, 'encashment is paid at daily basic').toBeGreaterThan(0);
    expect(row('SL')).toMatchObject({ remaining: 10, carryForward: 5, encash: 0, lapse: 5 });
    expect(row('CL')).toMatchObject({ remaining: 12, carryForward: 0, encash: 0, lapse: 12 });
    expect((await balanceOf(hr, 'EL', emp._id)).total, 'a preview changes nothing').toBe(55);
  });

  test('LV-15 | HR | Year-end process: running it resets entitlements plus carry forward and sends encashment to payroll', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = (await createEmployee({ joiningDate: isoDate(-500) })).employee;
    await hr.leave.adjust(emp._id, { leaveType: 'EL', days: 40, reason: 'QA year-end set-up' });
    const payoutMonth = `20${30 + Math.floor(Math.random() * 9)}-0${1 + Math.floor(Math.random() * 9)}`;
    const res = await hr.leave.yearEnd({ dryRun: false, payoutMonth });
    expect(res.status()).toBe(200);
    expect((await balanceOf(hr, 'EL', emp._id))).toMatchObject({ total: 15 + 30, used: 0 });
    expect((await balanceOf(hr, 'SL', emp._id))).toMatchObject({ total: 10 + 5 });
    expect((await balanceOf(hr, 'CL', emp._id))).toMatchObject({ total: 12 });
    const inputs = ((await body(await hr.leave.payrollInputs(payoutMonth))).inputs as any[]).filter((i) => i.employeeId === emp._id);
    expect(inputs.find((i) => i.kind === 'LEAVE_ENCASHMENT'), 'encashment in payroll').toMatchObject({ days: 15, source: 'LEAVE_YEAR_END' });
    expect(await auditFor(await as('SUPER_ADMIN'), 'yearEnd', 'LEAVE_YEAR_END_PROCESSED')).not.toHaveLength(0);
  });

  test('LV-15 | HR | Year-end process: managers and employees cannot run it (403)', async ({ as }) => {
    for (const role of ['MANAGER', 'ESS'] as RoleKey[]) expect((await (await as(role)).leave.yearEnd({ dryRun: true })).status(), role).toBe(403);
  });

  // ---------------------------------------------------------------- LV-16
  test('LV-16 | HR | LOP to payroll: approved loss-of-pay days reach payroll for that month and leave it again when cancelled', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [s, e] = await futureDates([1, 2], essEmpId);
    const l = (await body(await ess.leave.apply({ leaveType: 'LOP', startDate: s, endDate: e, reason }))).leave;
    trackLeave(l._id);
    expect(l).toMatchObject({ paidDays: 0, lopDays: 2 });
    const hr = await as('HR');
    const lopFor = async () => ((await body(await hr.leave.payrollInputs(s.slice(0, 7)))).inputs as any[]).filter((i) => i.employeeId === essEmpId && i.kind === 'LOP_DAYS' && String(i.sourceId).startsWith(l._id));
    expect(await lopFor(), 'nothing before approval').toHaveLength(0);
    await (await as('MANAGER')).leave.decide(l._id, 'APPROVED');
    const rows = await lopFor();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ days: 2, source: 'LEAVE' });
    await ess.leave.decide(l._id, 'CANCELLED', 'not needed');
    expect(await lopFor(), 'removed when the leave is cancelled').toHaveLength(0);
  });

  // ---------------------------------------------------------------- LV-C01
  test('LV-C01 | SoD (High) | Manager approves own leave: the manager\'s leave goes to their own manager and self-approval is refused', async ({ as, managerEmpId, futureDates, trackLeave }) => {
    const mgr = await as('MANAGER');
    const [d] = await futureDates([2], managerEmpId);
    const l = (await body(await mgr.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    const bossId = (await body(await (await as('HR')).employees.getById(managerEmpId))).employee.reportingManagerId;
    expect(l.approverId, 'next-level manager').toBe(bossId);
    expect(l.approverId).not.toBe(managerEmpId);
    const queue = ((await body(await mgr.leave.requests({ scope: 'approvals' }))).requests as any[]).map((r) => r._id);
    expect(queue, 'not in own approval inbox').not.toContain(l._id);
    const res = await mgr.leave.decide(l._id, 'APPROVED');
    expect(res.status()).toBe(403);
    expect((await body(res)).error).toMatch(/cannot approve or reject your own leave/);
  });

  test('LV-C01 | SoD (High) | Manager approves own leave: HR cannot approve their own leave either', async ({ as, sessionOf, futureDates, trackLeave }) => {
    const hrEmp = (await sessionOf('HR')).user.employee!._id;
    const hr = await as('HR');
    const [d] = await futureDates([3], hrEmp);
    const l = (await body(await hr.leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    expect((await hr.leave.decide(l._id, 'APPROVED')).status()).toBe(403);
  });

  // ---------------------------------------------------------------- LV-C02
  test('LV-C02 | SoD (High) | HR adjusts own leave balance: HR cannot adjust their own balance', async ({ as, sessionOf }) => {
    const hrEmp = (await sessionOf('HR')).user.employee!._id;
    const hr = await as('HR');
    const before = await balanceOf(hr, 'CL');
    const res = await hr.leave.adjust(hrEmp, { leaveType: 'CL', days: 5, reason: 'Giving myself leave' });
    expect(res.status()).toBe(403);
    expect((await body(res)).error).toMatch(/cannot adjust your own leave balance/);
    expect((await balanceOf(hr, 'CL')).total).toBe(before.total);
  });

  // ---------------------------------------------------------------- LV-C03
  test('LV-C03 | SoD (High) | Employee edits leave dates after approval: the change goes back for fresh approval', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const ess = await as('ESS');
    const [mon, tue, wed] = await futureDates([0, 1, 2], essEmpId);
    const l = (await body(await ess.leave.apply({ leaveType: 'CL', startDate: mon, endDate: tue, reason }))).leave;
    trackLeave(l._id);
    await (await as('MANAGER')).leave.decide(l._id, 'APPROVED');
    const usedApproved = (await balanceOf(ess, 'CL')).used;
    const res = await ess.leave.edit(l._id, { endDate: wed });
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.needsApproval).toBe(true);
    expect(b.leave).toMatchObject({ status: 'PENDING', endDate: wed, daysCount: 3, reviewedBy: null });
    expect(b.leave.history.map((h: any) => h.action)).toContain('CHANGED_AFTER_APPROVAL');
    expect((await balanceOf(ess, 'CL')).used, 'approved days released until re-approved').toBe(usedApproved - 2);
    expect(await notified(await as('MANAGER'), /approval needed again/, `${mon} - ${wed}`)).toBe(true);
  });

  test('LV-C03 | SoD (High) | Employee edits leave dates after approval: nobody else can edit the employee\'s leave', async ({ as, essEmpId, futureDates, trackLeave }) => {
    const [d] = await futureDates([1], essEmpId);
    const l = (await body(await (await as('ESS')).leave.apply({ leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    for (const role of ['MANAGER', 'HR'] as RoleKey[]) expect((await (await as(role)).leave.edit(l._id, { reason: 'edited' })).status(), role).toBe(403);
  });

  // ---------------------------------------------------------------- LV-C04
  test('LV-C04 | SoD (High) | Manager approves leave of non-reportee: the manager cannot see or decide another team\'s request', async ({ as, createEmployee, futureDates, trackLeave }) => {
    const emp = (await createEmployee()).employee;
    const [d] = await futureDates([2], emp._id);
    const l = (await body(await (await as('HR')).leave.apply({ targetEmployeeId: emp._id, leaveType: 'CL', startDate: d, endDate: d, reason }))).leave;
    trackLeave(l._id);
    const mgr = await as('MANAGER');
    expect((await mgr.leave.request(l._id)).status(), 'open by id').toBe(403);
    const queue = ((await body(await mgr.leave.requests({ scope: 'approvals' }))).requests as any[]).map((r) => r._id);
    expect(queue).not.toContain(l._id);
    const res = await mgr.leave.decide(l._id, 'APPROVED');
    expect(res.status()).toBe(403);
    expect((await body(res)).error).toMatch(/not the approver/);
  });
});
