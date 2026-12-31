/**
 * Attendance — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Attendance" (ATT-01 … ATT-13, ATT-C01 … ATT-C04).
 *
 * Punches for scratch employees come in through the biometric device API (POST /attendance/device-punches with the
 * device key Admin gets when registering a device), so late marks, night shifts and locks are tested on past dates
 * without touching anyone's real attendance. Requests (regularization / overtime / comp-off) are raised by the seeded
 * ESS account, which reports to the seeded Manager.
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { isoDate, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { auditFor, notified } from '../../utils/checks';
import { RoleKey } from '../../utils/env';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
const BENGALURU = { latitude: 12.9373, longitude: 77.6969, accuracy: 10 };
const FAR_AWAY = { latitude: 28.6139, longitude: 72.0, accuracy: 10 };

/** A random Monday–Thursday between `minAgo` and `maxAgo` days back (so the next day is a working day too). */
function pastWeekday(minAgo: number, maxAgo: number): string {
  for (;;) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - (minAgo + Math.floor(Math.random() * (maxAgo - minAgo))));
    if (d.getUTCDay() >= 1 && d.getUTCDay() <= 4) return d.toISOString().slice(0, 10);
  }
}
function pastWeekend(minAgo: number, maxAgo: number): string {
  for (;;) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - (minAgo + Math.floor(Math.random() * (maxAgo - minAgo))));
    if (d.getUTCDay() === 6) return d.toISOString().slice(0, 10);
  }
}
const nextDay = (day: string) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

type Device = { key: string; id: string };
let device: Device;
let shifts: { day: any; night: any; early: any; rotational: any };

test.describe('Attendance · API', () => {
  test.beforeAll(async () => {
    const { sessionFor, newApiContext } = await import('../../utils/auth');
    const admin = new Api(await newApiContext((await sessionFor('ADMIN')).token));
    const hr = new Api(await newApiContext((await sessionFor('HR')).token));
    const res = await admin.attendance.addDevice({ name: `QA Device ${uid()}`, location: 'QA lab', syncIntervalMinutes: 5 });
    expect(res.status(), await res.text()).toBe(200);
    const b = await body(res);
    device = { key: b.deviceKey, id: b.device._id };
    const tag = uid();
    const mk = async (data: Record<string, unknown>) => {
      const r = await hr.attendance.createShift(data);
      expect(r.status(), await r.text()).toBe(201);
      return (await body(r)).shift;
    };
    const day = await mk({ name: `QA General ${tag}`, startTime: '10:00', endTime: '19:00', gracePeriodMinutes: 15, breakMinutes: 60, expectedHours: 8 });
    const night = await mk({ name: `QA Night ${tag}`, startTime: '22:00', endTime: '06:00', gracePeriodMinutes: 10, isNightShift: true, breakMinutes: 60, expectedHours: 7 });
    const early = await mk({ name: `QA Early ${tag}`, startTime: '06:00', endTime: '15:00', gracePeriodMinutes: 5, breakMinutes: 60, expectedHours: 8 });
    const rotational = await mk({ name: `QA Rotational ${tag}`, type: 'ROTATIONAL', rotationShiftIds: [day._id, early._id], rotateEveryDays: 7, rotationStart: '2026-01-05' });
    shifts = { day, night, early, rotational };
    await admin.ctx.dispose(); await hr.ctx.dispose();
  });

  /** A scratch employee on a given shift (deactivated after the test by the createEmployee fixture). */
  async function staffOn(createEmployee: any, hr: Api, shift: any) {
    const e = await createEmployee();
    const up = await hr.attendance.updateShift(shift._id, { assignedEmployeeIds: [e.employee._id] });
    expect(up.ok(), await up.text()).toBeTruthy();
    return e.employee as { _id: string; employeeCode: string; firstName: string; lastName: string };
  }
  async function recordOf(hr: Api, empId: string, day: string) {
    return ((await body(await hr.attendance.list({ employeeId: empId, date: day }))).records as any[])[0];
  }

  // ------------------------------------------------------------------ ATT-01
  test('ATT-01 | HR | Shift setup: general, night and rotational shifts are created with grace time and applied to the assigned employee', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    expect(shifts.day).toMatchObject({ startTime: '10:00', endTime: '19:00', gracePeriodMinutes: 15, type: 'FIXED' });
    expect(shifts.night).toMatchObject({ startTime: '22:00', endTime: '06:00', isNightShift: true });
    expect(shifts.rotational).toMatchObject({ type: 'ROTATIONAL', rotationShiftIds: [shifts.day._id, shifts.early._id], rotateEveryDays: 7 });
    const emp = await staffOn(createEmployee, hr, shifts.day);
    expect((await body(await hr.employees.getById(emp._id))).employee.shift).toBe(`${shifts.day.name} (10:00 - 19:00)`);
    const listed = ((await body(await hr.attendance.shifts())).shifts as any[]).find((s) => s._id === shifts.day._id);
    expect(listed.currentEmployeeIds).toContain(emp._id);
    // The employee's own month view uses the assigned shift (not the office default)
    const month = (await body(await hr.attendance.myMonth(isoDate(0).slice(0, 7), emp._id))).days as any[];
    expect(month.find((d) => d.date === isoDate(0))).toMatchObject({ shift: shifts.day.name, shiftStart: '10:00', shiftEnd: '19:00' });
  });

  test('ATT-01 | HR | Shift setup: a rotational shift alternates its shifts every 7 days', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.rotational);
    const days = (await body(await hr.attendance.myMonth('2026-02', emp._id))).days as any[];
    // rotationStart 2026-01-05: weeks alternate day / early → 2 Feb 2026 is week 4 (day shift), 9 Feb week 5 (early shift)
    expect(days.find((d) => d.date === '2026-02-02')).toMatchObject({ shift: shifts.day.name });
    expect(days.find((d) => d.date === '2026-02-09')).toMatchObject({ shift: shifts.early.name });
  });

  test('ATT-01 | HR | Shift setup: missing times, a duplicate name and a rotation with one shift are refused; employees cannot create shifts', async ({ as }) => {
    const hr = await as('HR');
    expect(await err(await hr.attendance.createShift({ name: `QA ${uid()}` }))).toMatch(/Shift name, start time, and end time are required/);
    const dup = await hr.attendance.createShift({ name: shifts.day.name, startTime: '09:00', endTime: '18:00' });
    expect(dup.status()).toBe(409);
    expect(await err(await hr.attendance.createShift({ name: `QA ${uid()}`, type: 'ROTATIONAL', rotationShiftIds: [shifts.day._id] }))).toMatch(/at least two shifts/);
    for (const role of ['ESS', 'MANAGER', 'FINANCE'] as RoleKey[]) {
      expect((await (await as(role)).attendance.createShift({ name: `QA ${uid()}`, startTime: '09:00', endTime: '18:00' })).status(), role).toBe(403);
    }
  });

  // ------------------------------------------------------------------ ATT-02
  test('ATT-02 | Admin | Biometric / device sync: device punches become check-in / check-out and duplicate punches are ignored', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const day = pastWeekday(20, 60);
    const res = await hr.attendance.devicePunches(device.key, [
      { employeeCode: emp.employeeCode, timestamp: `${day}T09:58:00` },
      { employeeCode: emp.employeeCode, timestamp: `${day}T09:58:30` }, // duplicate within a minute
      { employeeCode: emp.employeeCode, timestamp: `${day}T19:05:00` },
      { employeeCode: 'NO-SUCH-CODE', timestamp: `${day}T10:00:00` },
    ]);
    expect(res.status(), await res.text()).toBe(200);
    const r = await body(res);
    expect(r).toMatchObject({ accepted: 2, duplicates: 1 });
    expect(r.errors).toEqual([{ index: 4, error: 'Unknown employee code or bad timestamp.' }]);
    expect(await recordOf(hr, emp._id, day)).toMatchObject({ checkInTime: '09:58', checkOutTime: '19:05', source: 'BIOMETRIC', status: 'PRESENT' });
    const again = await body(await hr.attendance.devicePunches(device.key, [{ employeeCode: emp.employeeCode, timestamp: `${day}T19:05:00` }]));
    expect(again).toMatchObject({ accepted: 0, duplicates: 1 });
    const dev = ((await body(await (await as('ADMIN')).attendance.devices())).devices as any[]).find((d) => d._id === device.id);
    expect(dev.punchCount).toBeGreaterThanOrEqual(2);
    expect(dev.lastSyncAt).toBeTruthy();
    expect(dev).not.toHaveProperty('keyHash');
  });

  test('ATT-02 | Admin | Biometric / device sync: an unknown device key is refused and only admins register devices', async ({ as }) => {
    const res = await (await as('ADMIN')).attendance.devicePunches('not-a-real-key', [{ employeeCode: 'X', timestamp: '2026-01-01T09:00:00' }]);
    expect(res.status()).toBe(401);
    expect(await err(res)).toBe('Unknown device key.');
    for (const role of ['ESS', 'MANAGER', 'FINANCE'] as RoleKey[]) {
      expect((await (await as(role)).attendance.addDevice({ name: 'QA rogue' })).status(), role).toBe(403);
    }
  });

  // ------------------------------------------------------------------ ATT-03
  test('ATT-03 | ESS | Web / mobile punch with geo-fence: outside the office geo-fence the punch is blocked (BLOCK) and inside it is accepted', async ({ as }) => {
    const admin = await as('ADMIN');
    const ess = await as('ESS');
    const before = (await body(await admin.attendance.settings())).settings.outsideGeofence;
    expect((await admin.attendance.saveSettings({ outsideGeofence: 'BLOCK' })).ok()).toBeTruthy();
    try {
      const outside = await ess.attendance.checkIn(FAR_AWAY);
      expect(outside.status()).toBe(403);
      expect(await err(outside)).toMatch(/You are outside the office geo-fence \(500 m\)\. Punch-in is blocked/);
      const inside = await ess.attendance.checkIn(BENGALURU);
      test.skip(inside.status() === 409, 'The ESS account already punched in today (re-run on the same day).');
      expect(inside.status(), await inside.text()).toBe(200);
      const rec = (await body(inside)).record;
      expect(rec.geoFlag).toBeNull();
      expect(rec.checkInDistanceKm).toBeLessThan(0.5);
      const out = await ess.attendance.checkOut(BENGALURU);
      expect(out.ok(), await out.text()).toBeTruthy();
      expect((await body(out)).record.workMode).toBe('WORK_FROM_OFFICE');
    } finally {
      await admin.attendance.saveSettings({ outsideGeofence: before });
    }
  });

  test('ATT-03 | ESS | Web / mobile punch with geo-fence: the geo-fence rule only accepts FLAG or BLOCK', async ({ as }) => {
    const res = await (await as('ADMIN')).attendance.saveSettings({ outsideGeofence: 'IGNORE' });
    expect(res.status()).toBe(400);
    expect(await err(res)).toBe('outsideGeofence must be FLAG or BLOCK.');
  });

  // ------------------------------------------------------------------ ATT-04
  test('ATT-04 | ESS | Late coming / early going: a punch after the grace time is marked late; within grace it is on time', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const late = pastWeekday(20, 60);
    let onTime = pastWeekday(20, 60);
    while (onTime === late) onTime = pastWeekday(20, 60);
    await hr.attendance.devicePunches(device.key, [
      { employeeCode: emp.employeeCode, timestamp: `${late}T10:30:00` }, { employeeCode: emp.employeeCode, timestamp: `${late}T18:30:00` },
      { employeeCode: emp.employeeCode, timestamp: `${onTime}T10:10:00` }, { employeeCode: emp.employeeCode, timestamp: `${onTime}T19:10:00` },
    ]);
    expect(await recordOf(hr, emp._id, late)).toMatchObject({ status: 'LATE', isLate: true, lateMinutes: 30, isEarlyOut: true, earlyMinutes: 30 });
    expect(await recordOf(hr, emp._id, onTime)).toMatchObject({ status: 'PRESENT', isLate: false, lateMinutes: 10, isEarlyOut: false });
  });

  test('ATT-04 | ESS | Late coming / early going: the deduction rule takes half a day for every 3 late marks', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const per = (await body(await hr.attendance.settings())).settings.lateMarksPerHalfDay as number;
    const month = '2026-03';
    const days = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-09', '2026-03-10'].slice(0, per);
    await hr.attendance.devicePunches(device.key, days.flatMap((d) => [
      { employeeCode: emp.employeeCode, timestamp: `${d}T10:45:00` }, { employeeCode: emp.employeeCode, timestamp: `${d}T19:30:00` }]));
    const row = ((await body(await hr.attendance.summary(month))).rows as any[]).find((r) => r.employeeId === emp._id);
    expect(row).toMatchObject({ lateMarks: per, lateDeductionDays: 0.5 });
  });

  // ------------------------------------------------------------------ ATT-05
  test('ATT-05 | ESS | Night shift crossing midnight: 10 PM to 6 AM next day is one shift on one day', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.night);
    const day = pastWeekday(20, 60);
    const res = await body(await hr.attendance.devicePunches(device.key, [
      { employeeCode: emp.employeeCode, timestamp: `${day}T22:00:00` }, { employeeCode: emp.employeeCode, timestamp: `${nextDay(day)}T06:00:00` }]));
    expect(res).toMatchObject({ accepted: 2, duplicates: 0 });
    const rec = await recordOf(hr, emp._id, day);
    expect(rec).toMatchObject({ checkInTime: '22:00', checkOutTime: '06:00', shiftName: shifts.night.name, isLate: false });
    expect(rec.totalMinutesWorked).toBe(8 * 60);
    expect(await recordOf(hr, emp._id, nextDay(day)), 'no second record for the morning').toBeUndefined();
  });

  // ------------------------------------------------------------------ ATT-06 / ATT-C01
  test('ATT-06 | ESS | Missed punch regularization: the request goes to the manager and attendance changes only on approval', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const hr = await as('HR');
    const essId = (await sessionOf('ESS')).user.employee!._id;
    const day = pastWeekday(70, 250);
    const before = await recordOf(hr, essId, day);
    const res = await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA: forgot to punch' });
    expect(res.status(), await res.text()).toBe(200);
    const req = (await body(res)).request;
    expect(req).toMatchObject({ kind: 'REGULARIZATION', status: 'PENDING', approverId: (await sessionOf('MANAGER')).user.employee!._id });
    expect(await notified(mgr, /Attendance regularization to approve/, day)).toBeTruthy();
    expect(((await body(await mgr.attendance.requests('approvals'))).requests as any[]).map((r) => r._id)).toContain(req._id);
    const after = await recordOf(hr, essId, day);
    expect(after?.checkInTime ?? null, 'nothing changes while pending').toBe(before?.checkInTime ?? null);
    const ok = await mgr.attendance.decide(req._id, 'APPROVED');
    expect(ok.status(), await ok.text()).toBe(200);
    expect(await recordOf(hr, essId, day)).toMatchObject({ checkInTime: '09:00', checkOutTime: '18:00', status: 'PRESENT', isRegularized: true, regularizedBy: 'Arjun Khanna' });
    expect(await notified(ess, /Regularization approved/, day)).toBeTruthy();
    expect(await auditFor(await as('SUPER_ADMIN'), req._id, 'ATTENDANCE_REGULARIZATION_APPROVED')).toHaveLength(1);
  });

  test('ATT-06 | ESS | Missed punch regularization: a reason, valid times and a past date are required, and a second pending request is refused', async ({ as }) => {
    const ess = await as('ESS');
    const day = pastWeekday(70, 250);
    expect(await err(await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '09:00', checkOutTime: '18:00' }))).toBe('Give a reason.');
    expect(await err(await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '9am', checkOutTime: '18:00', reason: 'QA' }))).toMatch(/correct check-in and check-out times/);
    expect(await err(await ess.attendance.raise({ kind: 'REGULARIZATION', date: isoDate(3), checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA' }))).toBe('You cannot raise this for a future date.');
    const first = await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA dup' });
    expect(first.ok()).toBeTruthy();
    const second = await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '09:30', checkOutTime: '18:30', reason: 'QA dup' });
    expect(second.status()).toBe(409);
    await (await as('MANAGER')).attendance.decide((await body(first)).request._id, 'REJECTED', 'QA clean-up');
  });

  test('ATT-C01 | SoD (High) | Employee regularizes own attendance without approval: manager approval is mandatory', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const essId = (await sessionOf('ESS')).user.employee!._id;
    const day = pastWeekday(70, 250);
    const req = (await body(await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '08:00', checkOutTime: '17:00', reason: 'QA SoD' }))).request;
    const self = await ess.attendance.decide(req._id, 'APPROVED');
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('You cannot approve your own request. It goes to your manager.');
    expect(((await body(await ess.attendance.requests('mine'))).requests as any[]).find((r) => r._id === req._id)).toMatchObject({ status: 'PENDING', canDecide: false });
    expect((await recordOf(hr, essId, day))?.regularizationReason ?? null).not.toBe('QA SoD');
    await (await as('MANAGER')).attendance.decide(req._id, 'REJECTED', 'QA clean-up');
  });

  // ------------------------------------------------------------------ ATT-07
  test('ATT-07 | ESS | Edit own punch logs directly: raw punches cannot be edited by the employee (or by HR for their own record)', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const mine = ((await body(await ess.attendance.list())).records as any[])[0];
    expect(mine, 'the employee has attendance records').toBeTruthy();
    expect((await ess.attendance.regularize(mine._id, { checkInTime: '09:00', reason: 'QA' })).status()).toBe(403);
    expect([404, 405]).toContain((await ess.attendance.editRecord(mine._id, { checkInTime: '09:00' })).status());
    const hrOwn = ((await body(await hr.attendance.list({ employeeId: (await sessionOf('HR')).user.employee!._id }))).records as any[])[0];
    if (hrOwn) {
      const res = await hr.attendance.regularize(hrOwn._id, { checkInTime: '09:00', reason: 'QA' });
      expect(res.status()).toBe(403);
      expect(await err(res)).toBe('You cannot correct your own attendance; raise a regularization request.');
    }
  });

  // ------------------------------------------------------------------ ATT-08
  test('ATT-08 | ESS | View others\' attendance: another employee\'s attendance is denied and the own list holds only own records', async ({ as, sessionOf, managerEmpId, otherEmpId }) => {
    const ess = await as('ESS');
    const me = (await sessionOf('ESS')).user.employee as any;
    for (const other of [managerEmpId, otherEmpId]) {
      const list = await ess.attendance.list({ employeeId: other });
      expect(list.status()).toBe(403);
      expect(await err(list)).toBe("Access denied: you can only view your own (or your team's) attendance.");
      expect((await ess.attendance.myMonth(undefined, other)).status()).toBe(403);
    }
    expect((await ess.attendance.requests('all')).status()).toBe(403);
    const code = (await body(await (await as('HR')).employees.getById(me._id))).employee.employeeCode;
    const own = (await body(await ess.attendance.list())).records as any[];
    expect(own.length).toBeGreaterThan(0);
    for (const r of own) {
      expect(r.employeeId).toBe(me._id);
      expect(r.employeeCode, `record ${r.date}`).toBe(code);
      expect(r.employeeName, `record ${r.date} belongs to the employee`).toBe(`${me.firstName} ${me.lastName}`);
    }
  });

  // ------------------------------------------------------------------ ATT-09
  test('ATT-09 | Manager | Approve regularization / overtime: overtime is capped by the punches, and approval calculates the OT amount for payroll', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const hr = await as('HR');
    const essId = (await sessionOf('ESS')).user.employee!._id;
    const day = pastWeekday(70, 250);
    const reg = (await body(await ess.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '08:00', checkOutTime: '21:00', reason: 'QA long day' }))).request;
    expect((await mgr.attendance.decide(reg._id, 'APPROVED')).ok()).toBeTruthy();
    const worked = (await recordOf(hr, essId, day)).totalMinutesWorked / 60;
    const tooMuch = await ess.attendance.raise({ kind: 'OVERTIME', date: day, hours: worked, reason: 'QA OT' });
    expect(await err(tooMuch)).toMatch(new RegExp(`You can claim at most [0-9.]+ overtime hour\\(s\\) for ${day} based on your punches`));
    const ot = (await body(await ess.attendance.raise({ kind: 'OVERTIME', date: day, hours: 2, reason: 'QA OT release' }))).request;
    expect(ot).toMatchObject({ status: 'PENDING', hours: 2 });
    const rej = await mgr.attendance.decide(ot._id, 'REJECTED');
    expect(await err(rej)).toBe('Give a reason for rejecting.');
    const ok = await body(await mgr.attendance.decide(ot._id, 'APPROVED'));
    expect(ok.request.status).toBe('APPROVED');
    expect(ok.request.amount).toBeGreaterThan(0);
    const inputs = (await body(await hr.leave.payrollInputs(day.slice(0, 7)))).inputs as any[];
    expect(inputs.find((i) => i.sourceId === ot._id)).toMatchObject({ employeeId: essId, kind: 'OVERTIME', amount: ok.request.amount });
    const again = await mgr.attendance.decide(ot._id, 'REJECTED', 'x');
    expect(await err(again)).toBe('This request is already approved.');
  });

  // ------------------------------------------------------------------ ATT-10
  test('ATT-10 | HR | Bulk attendance upload: valid rows are saved and wrong rows are reported', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const d1 = pastWeekday(20, 40); let d2 = pastWeekday(20, 40); while (d2 === d1) d2 = pastWeekday(20, 40);
    const csv = files.csv([
      ['Employee code', 'Date', 'Check-in', 'Check-out', 'Status'],
      [emp.employeeCode, d1, '10:00', '19:00', 'PRESENT'],
      [emp.employeeCode, d2, '', '', 'ABSENT'],
      [emp.employeeCode, isoDate(5), '10:00', '19:00', 'PRESENT'],
      [emp.employeeCode, pastWeekday(41, 60), '', '', 'PRESENT'],
      ['NO-SUCH-CODE', d1, '10:00', '19:00', 'PRESENT'],
    ], 'attendance.csv');
    const res = await hr.bulk.upload('attendance', csv, false);
    expect(res.status(), await res.text()).toBe(200);
    const b = await body(res);
    expect(b.summary).toMatchObject({ total: 5, valid: 2, failed: 3, saved: 2 });
    const failed = (b.results as any[]).filter((r) => r.status === 'FAILED').map((r) => r.errors.join(' ')).join(' | ');
    expect(failed).toMatch(/Date is in the future/);
    expect(failed).toMatch(/Check-in and check-out are required unless the status is ABSENT/);
    expect(failed).toMatch(/NO-SUCH-CODE|employee/i);
    expect(await recordOf(hr, emp._id, d1)).toMatchObject({ checkInTime: '10:00', checkOutTime: '19:00', source: 'BULK_UPLOAD' });
    expect(await recordOf(hr, emp._id, d2)).toMatchObject({ status: 'ABSENT' });
  });

  // ------------------------------------------------------------------ ATT-11
  test('ATT-11 | HR | Comp-off: work on a weekly off, once approved, is credited as comp-off with an expiry date', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER');
    const sat = pastWeekend(15, 45);
    const weekday = pastWeekday(70, 250);
    expect(await err(await ess.attendance.raise({ kind: 'COMP_OFF', date: weekday, reason: 'QA' }))).toBe('Comp-off can only be claimed for work on a weekly off or holiday.');
    const reg = (await body(await ess.attendance.raise({ kind: 'REGULARIZATION', date: sat, checkInTime: '09:00', checkOutTime: '18:30', reason: 'QA weekend release' }))).request;
    expect((await mgr.attendance.decide(reg._id, 'APPROVED')).ok()).toBeTruthy();
    const coBefore = ((await body(await ess.leave.balance())).balances as any[]).find((b) => b.code === 'CO');
    const res = await ess.attendance.raise({ kind: 'COMP_OFF', date: sat, reason: 'QA weekend release' });
    expect(res.status(), await res.text()).toBe(200);
    const co = (await body(res)).request;
    expect(co).toMatchObject({ kind: 'COMP_OFF', days: 1, status: 'PENDING' });
    const ok = (await body(await mgr.attendance.decide(co._id, 'APPROVED'))).request;
    const expiry = (await body(await ess.attendance.settings())).settings.compOffExpiryDays as number;
    const d = new Date(`${sat}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + expiry);
    expect(ok.expiresOn).toBe(d.toISOString().slice(0, 10));
    const coAfter = ((await body(await ess.leave.balance())).balances as any[]).find((b) => b.code === 'CO');
    const expired = ok.expiresOn < isoDate(0);
    if (!expired) expect(coAfter.available).toBe((coBefore?.available ?? 0) + 1);
    void sessionOf;
  });

  // ------------------------------------------------------------------ ATT-12
  test('ATT-12 | HR | Attendance lock: a locked month cannot be edited; unlocking needs a reason and a second person, and is logged', async ({ as, createEmployee }) => {
    const hr = await as('HR'); const sa = await as('SUPER_ADMIN'); const ess = await as('ESS');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const locked = new Set(((await body(await hr.attendance.locks())).locks as any[]).filter((l) => l.locked).map((l) => l._id));
    const free = ['2026-01', '2026-02', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'].filter((m) => !locked.has(m));
    const month = free[Math.floor(Math.random() * free.length)];
    const day = `${month}-14`;
    await hr.attendance.devicePunches(device.key, [{ employeeCode: emp.employeeCode, timestamp: `${day}T10:00:00` }, { employeeCode: emp.employeeCode, timestamp: `${day}T19:00:00` }]);
    const rec = await recordOf(hr, emp._id, day);
    expect((await hr.attendance.lock(month)).status()).toBe(200);
    try {
      expect(await err(await hr.attendance.lock(month))).toBe(`${month} is already locked.`);
      const edit = await hr.attendance.regularize(rec._id, { checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA after lock' });
      expect(edit.status()).toBe(423);
      expect(await err(edit)).toBe(`Attendance for ${month} is locked after payroll cut-off. HR must get it unlocked (with approval) first.`);
      expect((await ess.attendance.raise({ kind: 'REGULARIZATION', date: `${month}-15`, checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA' })).status()).toBe(423);
      const punch = await body(await hr.attendance.devicePunches(device.key, [{ employeeCode: emp.employeeCode, timestamp: `${month}-16T10:00:00` }]));
      expect(punch.errors[0].error).toBe(`${month} is locked.`);
      expect(await err(await hr.attendance.requestUnlock(month, ''))).toBe('Give the reason for unlocking.');
      expect((await hr.attendance.requestUnlock(month, 'QA: correction approved by payroll')).ok()).toBeTruthy();
      const self = await hr.attendance.approveUnlock(month);
      expect(self.status()).toBe(403);
      expect(await err(self)).toBe('Maker-checker: someone other than the requester must approve the unlock.');
      expect((await (await as('MANAGER')).attendance.approveUnlock(month)).status()).toBe(403);
      const ok = await body(await sa.attendance.approveUnlock(month));
      expect(ok.lock).toMatchObject({ locked: false });
      expect(ok.lock.history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['LOCKED', 'UNLOCK_REQUESTED', 'UNLOCKED']));
      expect(await auditFor(sa, month, 'ATTENDANCE_MONTH_LOCKED')).not.toHaveLength(0);
      expect(JSON.stringify(await auditFor(sa, month, 'ATTENDANCE_MONTH_UNLOCKED'))).toContain('QA: correction approved by payroll');
      expect((await hr.attendance.regularize(rec._id, { checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA after unlock' })).ok()).toBeTruthy();
    } finally {
      const l = ((await body(await hr.attendance.locks())).locks as any[]).find((x) => x._id === month);
      if (l?.locked) { await hr.attendance.requestUnlock(month, 'QA clean-up'); await sa.attendance.approveUnlock(month); }
    }
  });

  // ------------------------------------------------------------------ ATT-13
  test('ATT-13 | HR | Attendance to payroll: finalising the month sends the summary\'s LOP days to payroll and they match', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    expect((await hr.attendance.setPolicyList('payroll', [{ employeeId: emp._id, value: true }])).ok()).toBeTruthy();
    const month = '2025-12';
    const present = ['2025-12-01', '2025-12-02', '2025-12-03'];
    await hr.attendance.devicePunches(device.key, present.flatMap((d) => [
      { employeeCode: emp.employeeCode, timestamp: `${d}T10:00:00` }, { employeeCode: emp.employeeCode, timestamp: `${d}T19:00:00` }]));
    const dry = (await body(await hr.attendance.finalize(month, true))).rows as any[];
    const summary = ((await body(await hr.attendance.summary(month))).rows as any[]).find((r) => r.employeeId === emp._id);
    const dryRow = dry.find((r) => r.employeeId === emp._id);
    expect(dryRow).toEqual(summary);
    expect(summary).toMatchObject({ presentDays: 3, payrollOnAttendance: true });
    expect(summary.absentDays).toBe(summary.workingDays - 3);
    expect(summary.lopDays).toBe(summary.absentDays);
    const res = await hr.attendance.finalize(month);
    expect(res.status(), await res.text()).toBe(200);
    expect((await body(await hr.attendance.summary(month))).finalised).toBe(true);
    const input = ((await body(await hr.leave.payrollInputs(month))).inputs as any[]).find((i) => i.employeeId === emp._id && i.kind === 'LOP_DAYS');
    expect(input, 'LOP from attendance reaches payroll').toMatchObject({ days: summary.lopDays, source: 'ATTENDANCE' });
    expect(await err(await hr.attendance.finalize(isoDate(40).slice(0, 7)))).toBe('You cannot finalise a future month.');
  });

  // ------------------------------------------------------------------ ATT-C02
  test('ATT-C02 | SoD (High) | Manager approves own regularization / overtime: the manager\'s own request goes to the next level', async ({ as, sessionOf }) => {
    const mgr = await as('MANAGER'); const admin = await as('ADMIN');
    const day = pastWeekday(70, 250);
    const req = (await body(await mgr.attendance.raise({ kind: 'REGULARIZATION', date: day, checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA manager own' }))).request;
    expect(req.approverId).toBe((await sessionOf('ADMIN')).user.employee!._id);
    expect(((await body(await mgr.attendance.requests('approvals'))).requests as any[]).map((r) => r._id)).not.toContain(req._id);
    expect((await mgr.attendance.decide(req._id, 'APPROVED')).status()).toBe(403);
    expect(((await body(await admin.attendance.requests('approvals'))).requests as any[]).map((r) => r._id)).toContain(req._id);
    expect((await admin.attendance.decide(req._id, 'REJECTED', 'QA clean-up')).ok()).toBeTruthy();
  });

  // ------------------------------------------------------------------ ATT-C03
  test('ATT-C03 | SoD (High) | Payroll / Finance user edits attendance: Finance can read attendance but not change it', async ({ as, createEmployee }) => {
    const fin = await as('FINANCE'); const hr = await as('HR');
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const day = pastWeekday(20, 60);
    await hr.attendance.devicePunches(device.key, [{ employeeCode: emp.employeeCode, timestamp: `${day}T10:00:00` }, { employeeCode: emp.employeeCode, timestamp: `${day}T19:00:00` }]);
    const rec = await recordOf(hr, emp._id, day);
    expect((await fin.attendance.list({ employeeId: emp._id })).status(), 'read access').toBe(200);
    const writes: [string, () => Promise<any>][] = [
      ['regularize', () => fin.attendance.regularize(rec._id, { checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA' })],
      ['lock month', () => fin.attendance.lock('2026-09')],
      ['finalise month', () => fin.attendance.finalize('2025-12', true)],
      ['settings', () => fin.attendance.saveSettings({ otMultiplier: 3 })],
      ['shift', () => fin.attendance.createShift({ name: `QA ${uid()}`, startTime: '09:00', endTime: '18:00' })],
      ['bulk upload', () => fin.bulk.upload('attendance', files.csv([['Employee code', 'Date'], [emp.employeeCode, day]], 'a.csv'), true)],
    ];
    for (const [what, call] of writes) expect((await call()).status(), what).toBe(403);
    expect((await recordOf(hr, emp._id, day)).checkInTime).toBe('10:00');
  });

  // ------------------------------------------------------------------ ATT-C04
  test('ATT-C04 | SoD (High) | HR edits attendance after payroll lock: blocked (or needs approval) once payroll for that month is locked', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const runs = ((await body(await hr.payroll.runs())).runs || []) as any[];
    const lockedRun = runs.find((r) => r.locked || /APPROVED|LOCKED|PAID|DISBURSED/.test(r.status || ''));
    // Fresh data has no run record yet: punch first, then HR prepares the first open month and Finance approves (locks) it.
    const month = (lockedRun?._id as string | undefined) ?? await hr.payroll.openMonth();
    const attLocked = ((await body(await hr.attendance.locks())).locks as any[]).some((l) => l._id === month && l.locked);
    test.skip(attLocked, `${month} attendance is month-locked already, so this case is covered by ATT-12.`);
    const emp = await staffOn(createEmployee, hr, shifts.day);
    const day = `${month}-10`;
    await hr.attendance.devicePunches(device.key, [{ employeeCode: emp.employeeCode, timestamp: `${day}T10:00:00` }, { employeeCode: emp.employeeCode, timestamp: `${day}T19:00:00` }]);
    const rec = await recordOf(hr, emp._id, day);
    expect(rec, `attendance record for ${day}`).toBeTruthy();
    if (!lockedRun) {
      expect((await hr.payroll.prepare(month)).ok(), `HR prepares ${month}`).toBeTruthy();
      expect((await (await as('FINANCE')).payroll.approve(month)).ok(), `Finance locks ${month}`).toBeTruthy();
    }
    const res = await hr.attendance.regularize(rec._id, { checkInTime: '09:00', checkOutTime: '18:00', reason: 'QA after payroll lock' });
    expect(res.status(), `payroll for ${month} is approved / locked; attendance must not change silently`).not.toBe(200);
  });
});
