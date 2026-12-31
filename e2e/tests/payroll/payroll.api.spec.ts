/**
 * Payroll — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Payroll" (PAY-01 … PAY-17, PAY-C01 … PAY-C06).
 *
 * Calculations are checked on the payroll preview (nothing is saved) for scratch employees whose salary, state and
 * joining date the test controls. The approve → lock → bank file → statutory files → release chain runs once, in
 * order (`describe.serial`), on the first payroll month that is still open on this backend.
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { employeeData, isoDate, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { auditFor, notified } from '../../utils/checks';
import { newApiContext, sessionFor } from '../../utils/auth';
import { RoleKey } from '../../utils/env';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
const PUNE = 'Pune Innovation Hub (Hinjawadi)';
const BLR = 'Bengaluru Tech Center (Prestige Tech Park)';
const ym = (d: Date) => d.toISOString().slice(0, 7);
const addMonths = (month: string, n: number) => ym(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + n, 1)));
const daysIn = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
const nextFeb = () => { const y = new Date().getUTCMonth() >= 1 ? new Date().getUTCFullYear() + 1 : new Date().getUTCFullYear(); return `${y}-02`; };
const nextMonthNo = (m: number) => { const now = new Date(); const y = now.getUTCMonth() + 1 >= m ? now.getUTCFullYear() + 1 : now.getUTCFullYear(); return `${y}-${String(m).padStart(2, '0')}`; };

async function rowFor(api: Api, month: string, employeeId: string) {
  const res = await api.payroll.preview(month);
  expect(res.status(), await res.text()).toBe(200);
  const b = await body(res);
  return { row: (b.rows as any[]).find((r) => r.employeeId === employeeId), exceptions: (b.exceptions as any[]).filter((e) => e.employeeId === employeeId), all: b };
}
const amt = (list: any[], code: string) => (list.find((x) => x.code === code) || {}).amount ?? 0;

// =========================================================== calculations (preview only)
test.describe('Payroll · API · calculations', () => {
  test('PAY-01 | HR | Salary structure setup: components add up to gross, deductions to the total and net = gross − deductions', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee({ annualSalary: 900000, location: PUNE })).employee;
    const { row } = await rowFor(hr, nextMonthNo(5), e._id);
    expect(row.structure, 'the salary structure used').toBeTruthy();
    expect(row.earnings.map((x: any) => x.code)).toEqual(expect.arrayContaining(['BASIC', 'HRA', 'SPECIAL']));
    const gross = row.earnings.reduce((s: number, x: any) => s + x.amount, 0);
    expect(row.grossSalary).toBeCloseTo(gross, 1);
    expect(row.totalDeductions).toBeCloseTo(row.deductions.reduce((s: number, x: any) => s + x.amount, 0), 1);
    expect(row.netSalary).toBeCloseTo(row.grossSalary - row.totalDeductions, 1);
    expect(row.annualCtc).toBe(900000);
    expect(row.basicSalary).toBe(amt(row.earnings, 'BASIC'));
  });

  test('PAY-01 | HR | Salary structure setup: every active employee is in the month\'s payroll (new joiners included)', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee({ joiningDate: isoDate(-10) })).employee;
    const { all } = await rowFor(hr, ym(new Date()), e._id);
    const inRun = new Set((all.rows as any[]).map((r) => r.employeeId));
    const noPay = new Set((all.exceptions as any[]).filter((x) => /ZERO_PAY|STOPPED/.test(x.type)).map((x) => x.employeeId));
    expect(inRun.has(e._id) || noPay.has(e._id), 'the new joiner has a payslip or an exception').toBeTruthy();
    const list = ((await body(await hr.employees.list())).employees as any[]).filter((x) => !/INACTIVE|EXITED|TERMINATED/.test(x.status || '') && x.annualSalary > 0 && x.joiningDate <= isoDate(0));
    for (const x of list) expect(inRun.has(x._id) || noPay.has(x._id), `${x.firstName} ${x.lastName} (${x.employeeCode})`).toBeTruthy();
  });

  test('PAY-02 | HR | Statutory setup: PF 12% of basic (employer EPS on the ₹15,000 / ₹25,000 ceiling), PT by state and Maharashtra February PT', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const st = (await body(await hr.payroll.settings())).settings.statutory;
    const e = (await createEmployee({ annualSalary: 900000, location: PUNE, gender: 'Male' })).employee;
    const feb = await rowFor(hr, nextFeb(), e._id);
    const pfWage = st.pf.capAtCeiling ? Math.min(feb.row.basicSalary, st.pf.wageCeiling) : feb.row.basicSalary;
    expect(amt(feb.row.deductions, 'PF')).toBe(Math.round(pfWage * st.pf.eeRate / 100));
    const er = feb.row.employerContributions.find((c: any) => c.code === 'PF_ER');
    expect(er.epsWage).toBe(Math.min(feb.row.basicSalary, st.pf.wageCeiling));
    expect(er.eps).toBe(Math.round(er.epsWage * st.pf.epsRate / 100));
    expect(feb.row.state).toBe('MAHARASHTRA');
    expect(amt(feb.row.deductions, 'PT'), 'Maharashtra PT is ₹300 in February').toBe(st.pt.MAHARASHTRA.februaryTop);
    const may = await rowFor(hr, nextMonthNo(5), e._id);
    expect(amt(may.row.deductions, 'PT')).toBe(200);
    const blr = (await createEmployee({ annualSalary: 900000, location: BLR })).employee;
    const k = await rowFor(hr, nextFeb(), blr._id);
    expect(k.row.state).toBe('KARNATAKA');
    expect(amt(k.row.deductions, 'PT'), 'Karnataka PT has no February top-up').toBe(200);
  });

  test('PAY-02 | HR | Statutory setup: ESIC applies up to ₹21,000 gross (0.75% / 3.25%) and not above it', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const st = (await body(await hr.payroll.settings())).settings.statutory;
    const low = (await createEmployee({ annualSalary: 216000, location: PUNE })).employee;
    const high = (await createEmployee({ annualSalary: 900000, location: PUNE })).employee;
    const month = nextMonthNo(5);
    const l = (await rowFor(hr, month, low._id)).row;
    expect(l.grossSalary).toBeLessThanOrEqual(st.esic.grossLimit);
    expect(amt(l.deductions, 'ESIC')).toBe(Math.ceil(l.grossSalary * st.esic.eeRate / 100));
    expect(amt(l.employerContributions, 'ESIC_ER')).toBe(Math.ceil(l.grossSalary * st.esic.erRate / 100));
    expect(amt((await rowFor(hr, month, high._id)).row.deductions, 'ESIC')).toBe(0);
  });

  test('PAY-02 | HR | Statutory setup: LWF is deducted only in the configured months (Maharashtra June / December)', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const lwf = (await body(await hr.payroll.settings())).settings.statutory.lwf.MAHARASHTRA;
    const e = (await createEmployee({ annualSalary: 900000, location: PUNE })).employee;
    expect(amt((await rowFor(hr, nextMonthNo(6), e._id)).row.deductions, 'LWF')).toBe(lwf.ee);
    expect(amt((await rowFor(hr, nextMonthNo(5), e._id)).row.deductions, 'LWF')).toBe(0);
  });

  test('PAY-02 | HR | Statutory setup: TDS is deducted for a salary above the new-regime rebate limit', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee({ annualSalary: 2400000, location: PUNE })).employee;
    const { row } = await rowFor(hr, nextMonthNo(4), e._id); // first month of the financial year: the whole year is projected
    expect(row.taxComputation.regime).toBe('NEW');
    expect(row.taxComputation.projectedTaxable, 'projected taxable salary for the year').toBeGreaterThan(2000000);
    expect(row.tds, 'TDS on ₹24 lakh a year').toBeGreaterThan(0);
  });

  test('PAY-03 | HR | Minimum wages check: a salary below the configured minimum wage blocks the payroll', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const before = (await body(await hr.payroll.settings())).settings.statutory.minimumMonthlyWage;
    const e = (await createEmployee({ annualSalary: 120000, location: PUNE })).employee;
    expect((await hr.payroll.saveSettings({ statutory: { minimumMonthlyWage: 15000 } })).ok()).toBeTruthy();
    try {
      const { exceptions } = await rowFor(hr, nextMonthNo(5), e._id);
      expect(exceptions.find((x) => x.type === 'BELOW_MINIMUM_WAGE')).toMatchObject({ blocking: true, message: 'Monthly gross is below the configured minimum wage.' });
    } finally {
      await hr.payroll.saveSettings({ statutory: { minimumMonthlyWage: before } });
    }
  });

  test('PAY-03 | HR | Minimum wages check: a minimum wage is configured, so low salaries are actually checked', async ({ as }) => {
    const st = (await body(await (await as('HR')).payroll.settings())).settings.statutory;
    expect(st.minimumMonthlyWage, 'minimum monthly wage in payroll settings').toBeGreaterThan(0);
  });

  test('PAY-04 | HR | Payroll inputs: variable pay, arrears, reimbursement and loan EMI are reflected in the payslip', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee({ annualSalary: 900000, location: PUNE })).employee;
    const month = nextMonthNo(5);
    const base = (await rowFor(hr, month, e._id)).row;
    const inputs = [['VARIABLE_PAY', 5000], ['ARREARS', 300], ['REIMBURSEMENT', 1200], ['LOAN_EMI', 700]] as const;
    const ids: string[] = [];
    for (const [kind, amount] of inputs) {
      const res = await hr.payroll.addInput({ employeeId: e._id, month, kind, amount, label: `QA ${kind}` });
      expect(res.status(), await res.text()).toBe(200);
      ids.push((await body(res)).input._id);
    }
    try {
      const row = (await rowFor(hr, month, e._id)).row;
      expect(row.inputIds).toEqual(expect.arrayContaining(ids));
      expect(row.grossSalary).toBeCloseTo(base.grossSalary + 5000 + 300 + 1200, 1);
      expect(row.deductions.find((d: any) => /LOAN|EMI/i.test(d.code + d.name))?.amount).toBe(700);
      const kinds = Object.keys((await body(await hr.payroll.inputs(month))).kinds);
      expect(kinds).toEqual(expect.arrayContaining(['LOP_DAYS', 'OVERTIME', 'ARREARS', 'VARIABLE_PAY', 'REIMBURSEMENT', 'LOAN_EMI']));
      expect(await err(await hr.payroll.addInput({ employeeId: e._id, month, kind: 'VARIABLE_PAY', amount: 0 }))).toBe('Amount must be above zero.');
      expect(await err(await hr.payroll.addInput({ employeeId: e._id, month, kind: 'LOP_DAYS', amount: 1 }))).toMatch(/Manual inputs can be/);
    } finally {
      for (const i of ids) await hr.payroll.deleteInput(i);
    }
  });

  test('PAY-05 | HR | Mid-month joiner / leaver: a joiner on the 15th and a leaver on the 20th are paid for their days only', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const month = addMonths(ym(new Date()), 1);
    const dim = daysIn(month);
    const joiner = (await createEmployee({ annualSalary: 900000, joiningDate: `${month}-15` })).employee;
    const j = (await rowFor(hr, month, joiner._id)).row;
    expect(j).toMatchObject({ employedDays: dim - 14, periodFrom: `${month}-15`, daysInMonth: dim });
    const full = j.earnings.reduce((s: number, x: any) => s + x.full, 0);
    expect(j.grossSalary).toBeCloseTo(full * (dim - 14) / dim, 0);
    const leaver = (await createEmployee({ annualSalary: 900000 })).employee;
    const init = await hr.exits.initiate({ employeeId: leaver._id, separationType: 'RESIGNATION', resignationDate: isoDate(0), lastWorkingDay: `${month}-20`, noticePeriodDays: 30, reason: 'QA proration' });
    expect(init.status(), await init.text()).toBe(201);
    const l = (await rowFor(hr, month, leaver._id)).row;
    expect(l).toMatchObject({ employedDays: 20, periodTo: `${month}-20` });
    expect(l.grossSalary).toBeCloseTo(l.earnings.reduce((s: number, x: any) => s + x.full, 0) * 20 / dim, 0);
    expect((await rowFor(hr, addMonths(month, 1), leaver._id)).row, 'no salary after the last working day').toBeUndefined();
  });

  test('PAY-07 | HR | Pre-run validation: the preview lists exceptions (missing bank / PAN, zero or negative pay, variance) before anything is saved', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee({ annualSalary: 300000, location: PUNE })).employee;
    const month = nextMonthNo(5);
    const neg = await body(await hr.payroll.addInput({ employeeId: e._id, month, kind: 'OTHER_DEDUCTION', amount: 999999, label: 'QA negative net' }));
    try {
      const { all, exceptions } = await rowFor(hr, month, e._id);
      expect(exceptions.map((x) => x.type)).toEqual(expect.arrayContaining(['NEGATIVE_NET', 'MISSING_BANK']));
      expect(exceptions.find((x) => x.type === 'NEGATIVE_NET')).toMatchObject({ blocking: true });
      expect(all.totals).toMatchObject({ headcount: (all.rows as any[]).length });
      const prep = await hr.payroll.prepare(month);
      expect(prep.status(), 'a blocking exception stops the run').toBe(400);
      expect(await err(prep)).toBe('Fix the blocking exceptions before preparing the payroll.');
    } finally {
      await hr.payroll.deleteInput(neg.input._id);
    }
  });

  test('PAY-15 | HR | Full and final settlement: leave encashment, gratuity and notice recovery are worked out and the leaver drops out of later payroll', async ({ as, createEmployee }) => {
    const hr = await as('HR'); const fin = await as('FINANCE');
    const e = (await createEmployee({ annualSalary: 900000, joiningDate: isoDate(-2200) })).employee;
    const init = await hr.exits.initiate({ employeeId: e._id, separationType: 'RESIGNATION', resignationDate: isoDate(-20), lastWorkingDay: isoDate(-1), noticePeriodDays: 30, reason: 'QA F&F' });
    expect(init.status(), await init.text()).toBe(201);
    const sep = (await body(init)).settlement;
    for (const key of ['department', 'itAssets', 'finance', 'admin']) await hr.exits.setClearance(sep._id, key);
    expect((await hr.exits.approve(sep._id)).ok()).toBeTruthy();
    const el = ((await body(await hr.leave.balance(e._id))).balances as any[]).find((b) => b.code === 'EL');
    const s = await body(await fin.payroll.settlementSuggestion(sep._id));
    expect(s.components.leaveEncashmentDays, 'earned leave balance is encashed').toBe(el.available);
    expect(s.components.leaveEncashmentAmount).toBeGreaterThan(0);
    expect(s.components.gratuity, 'six years of service').toBeGreaterThan(0);
    expect(s.components.noticePayShortfallDeduction, '20 of 30 days notice served').toBeGreaterThan(0);
    expect((await rowFor(hr, addMonths(ym(new Date()), 1), e._id)).row, 'blocked from future payroll').toBeUndefined();
  });

  test('PAY-14 | ESS | Tax declaration and proofs: a declaration changes the TDS working; proofs go to HR / Finance for verification', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const essId = (await sessionOf('ESS')).user.employee!._id;
    const windows = (await body(await hr.payroll.settings())).settings;
    try {
      await hr.payroll.setWindows({ declarationWindow: { open: true }, proofWindow: { open: false } });
      const saved = await ess.payroll.saveDeclaration({ regime: 'OLD', items: { '80C': 150000 } });
      expect(saved.status(), await saved.text()).toBe(200);
      const row = (await rowFor(hr, ym(new Date()), essId)).row; // a month of the declaration's financial year
      expect(row.taxComputation).toMatchObject({ regime: 'OLD' });
      expect(row.taxComputation.deductionsConsidered, '80C declared amount is used').toBeGreaterThanOrEqual(150000);
      const closed = await ess.payroll.uploadProof('80C', 150000, files.pdf('80c-proof.pdf'));
      expect(closed.status()).toBe(403);
      expect(await err(closed)).toBe('The proof submission window is closed.');
      await hr.payroll.setWindows({ proofWindow: { open: true } });
      const up = await ess.payroll.uploadProof('80C', 150000, files.pdf('80c-proof.pdf'));
      expect(up.status(), await up.text()).toBe(200);
      const proof = (await body(up)).declaration.items['80C'].proofs.at(-1);
      expect(proof).toMatchObject({ status: 'SUBMITTED', amount: 150000 });
      expect(await notified(hr, /Investment proof to verify/)).toBeTruthy();
      expect((await ess.payroll.verifyProof(essId, proof._id, 'VERIFIED')).status(), 'the employee cannot verify').toBe(403);
      expect(await err(await hr.payroll.verifyProof(essId, proof._id, 'REJECTED'))).toBe('Give the reason for rejecting the proof.');
      const v = await body(await hr.payroll.verifyProof(essId, proof._id, 'VERIFIED'));
      expect(v.declaration.items['80C'].proofs.at(-1)).toMatchObject({ status: 'VERIFIED', verifiedAmount: 150000 });
    } finally {
      await ess.payroll.saveDeclaration({ regime: 'NEW', items: { '80C': 0 } });
      await hr.payroll.setWindows({ declarationWindow: windows.declarationWindow, proofWindow: windows.proofWindow });
    }
  });

  test('PAY-17 | Manager | Access team salary: payroll runs, the register, previews and the team\'s payslips are denied', async ({ as, sessionOf }) => {
    const mgr = await as('MANAGER');
    const essId = (await sessionOf('ESS')).user.employee!._id;
    const month = ym(new Date());
    for (const [what, res] of [
      ['runs', await mgr.payroll.runs()], ['register', await mgr.payroll.register(month)], ['preview', await mgr.payroll.preview(month)],
      ["reportee's payslips", await mgr.payroll.payslips({ employeeId: essId })], ["reportee's Form 16", await mgr.payroll.form16({ employeeId: essId })],
      ['revisions', await mgr.payroll.revisions()], ['inputs', await mgr.payroll.inputs(month)],
    ] as const) expect(res.status(), what).toBe(403);
    const own = (await body(await mgr.payroll.payslips())).payslips as any[];
    for (const p of own) expect(p.employeeId).toBe((await sessionOf('MANAGER')).user.employee!._id);
  });

  test('PAY-C02 | SoD (High) | Payroll user can edit employee master / bank details: the payroll maker cannot change the employee master', async ({ as, createEmployee }) => {
    const hr = await as('HR');
    const e = (await createEmployee()).employee;
    const res = await hr.employees.update(e._id, { designation: 'Changed by payroll maker' });
    expect(res.status(), 'HR prepares payroll, so it should not also edit the employee master').toBe(403);
  });

  test('PAY-C04 | SoD (High) | HR / payroll user changes own salary: own revision and own structure change are blocked', async ({ as, sessionOf }) => {
    const hr = await as('HR');
    const me = (await sessionOf('HR')).user.employee!._id;
    const rev = await hr.payroll.proposeRevision({ employeeId: me, newAnnualSalary: 9999999, effectiveFrom: isoDate(30), reason: 'QA self raise' });
    expect(rev.status()).toBe(403);
    expect(await err(rev)).toBe('You cannot revise your own salary.');
    const structure = ((await body(await hr.payroll.structures())).structures as any[])[0];
    if (structure) {
      const assign = await hr.payroll.assignStructure(structure._id, { employeeIds: [me] });
      expect(assign.status()).toBe(403);
      expect(await err(assign)).toBe('You cannot change your own salary structure.');
    }
    expect((await hr.payroll.addInput({ employeeId: me, month: addMonths(ym(new Date()), 2), kind: 'VARIABLE_PAY', amount: 1000 })).status()).toBe(403);
  });

  for (const role of ['SUPER_ADMIN', 'ADMIN'] as RoleKey[]) {
    test(`PAY-C05 | SoD (High) | Super Admin / Admin (IT) can view salary data: ${role} has no payroll access unless granted`, async ({ as, sessionOf }) => {
      const a = await as(role);
      const essId = (await sessionOf('ESS')).user.employee!._id;
      const month = ym(new Date());
      for (const [what, res] of [['runs', await a.payroll.runs()], ['register', await a.payroll.register(month)], ['preview', await a.payroll.preview(month)],
        ["another employee's payslips", await a.payroll.payslips({ employeeId: essId })]] as const) expect(res.status(), what).toBe(403);
    });
  }

  test('PAY-C06 | SoD (High) | Auditor can run / edit payroll: read-only', async ({ as, createEmployee }) => {
    const au = await as('AUDITOR');
    const e = (await createEmployee()).employee;
    const month = addMonths(ym(new Date()), 3);
    expect((await au.payroll.runs()).status(), 'read').toBe(200);
    for (const [what, res] of [
      ['prepare', await au.payroll.prepare(month)], ['approve', await au.payroll.approve(month)], ['preview', await au.payroll.preview(month)],
      ['add input', await au.payroll.addInput({ employeeId: e._id, month, kind: 'VARIABLE_PAY', amount: 10 })],
      ['revision', await au.payroll.proposeRevision({ employeeId: e._id, newAnnualSalary: 700000, effectiveFrom: isoDate(30), reason: 'x' })],
      ['settings', await au.payroll.saveSettings({ variancePct: 30 })], ['release', await au.payroll.release(month, 'UTR')],
    ] as const) expect(res.status(), what).toBe(403);
  });
});

// =========================================================== run → approve → lock → files → release (serial)
test.describe.serial('Payroll · API · monthly run', () => {
  let hr: Api; let fin: Api; let ess: Api; let sa: Api;
  let month: string; let staff: any; let low: any; let inputId: string;

  test.beforeAll(async () => {
    [hr, fin, ess, sa] = await Promise.all((['HR', 'FINANCE', 'ESS', 'SUPER_ADMIN'] as RoleKey[]).map(async (r) => new Api(await newApiContext((await sessionFor(r)).token))));
    month = await hr.payroll.openMonth();
    const dept = ((await body(await hr.org.departments())).departments as any[])[0].name;
    const mk = async (o: Record<string, unknown>) => {
      const res = await hr.employees.create(employeeData(dept, o));
      expect(res.status(), await res.text()).toBe(201);
      return (await body(res)).employee;
    };
    staff = await mk({ annualSalary: 900000, location: PUNE });
    low = await mk({ annualSalary: 200000, location: PUNE });
    inputId = (await body(await hr.payroll.addInput({ employeeId: staff._id, month, kind: 'VARIABLE_PAY', amount: 2500, label: 'QA run bonus' }))).input._id;
  });
  test.afterAll(async () => {
    const admin = new Api(await newApiContext((await sessionFor('ADMIN')).token));
    for (const e of [staff, low]) if (e) await admin.employees.setStatus(e._id, 'INACTIVE', false).catch(() => undefined);
    for (const a of [hr, fin, ess, sa, admin]) await a?.ctx.dispose();
  });

  test('PAY-08 | Finance | HR prepares the run for Finance', async () => {
    const prep = await hr.payroll.prepare(month);
    expect(prep.status(), await prep.text()).toBe(200);
    expect(await notified(fin, /Payroll waiting for approval/)).toBeTruthy();
  });

  test('PAY-08 | Finance | Approve and lock payroll: Finance approves the register, the month is locked and cannot be prepared again', async () => {
    let run = ((await body(await fin.payroll.runs())).runs as any[]).find((r) => r._id === month);
    expect(run).toMatchObject({ status: 'PENDING_APPROVAL', canApprove: true });
    const ok = await fin.payroll.approve(month);
    expect(ok.status(), await ok.text()).toBe(200);
    expect((await body(ok)).message).toMatch(/approved and locked/);
    run = ((await body(await fin.payroll.runs())).runs as any[]).find((r) => r._id === month);
    expect(run).toMatchObject({ status: 'APPROVED', locked: true });
    const slips = (await body(await fin.payroll.payslips({ month }))).payslips as any[];
    expect(slips.length).toBe(run.totals.headcount);
    expect(slips.every((p) => p.status === 'APPROVED')).toBeTruthy();
    const again = await hr.payroll.prepare(month);
    expect(again.status()).toBe(423);
    expect(await err(again)).toBe(`Payroll for ${month} is approved and locked. Request an unlock first.`);
    expect(await auditFor(sa, month, 'PAYROLL_APPROVED')).not.toHaveLength(0);
  });

  test('PAY-12 | ESS | View payslip: the employee sees only their own approved payslips, with the PDF password', async ({ sessionOf }) => {
    const me = (await sessionOf('ESS')).user.employee!._id;
    const list = (await body(await ess.payroll.payslips())).payslips as any[];
    expect(list.length).toBeGreaterThan(0);
    for (const p of list) { expect(p.employeeId).toBe(me); expect(['APPROVED', 'PAID']).toContain(p.status); }
    const slip = list.find((p) => p.month === month);
    expect(slip, `${month} payslip`).toBeTruthy();
    const detail = await body(await ess.payroll.payslip(slip._id));
    const emp = (await body(await hr.employees.getById(me))).employee;
    const pan = (emp.statutory?.panNumber || '').toUpperCase();
    const dob = (emp.dob || '').slice(0, 10);
    expect(detail.pdfPassword).toBe((pan ? pan.slice(0, 4) : emp.employeeCode) + dob.slice(8, 10) + dob.slice(5, 7));
    expect(detail.pdfPasswordHint).toMatch(/PAN|employee code/);
  });

  test('PAY-13 | ESS | View others\' payslip: another employee\'s payslip by ID or employee ID is denied', async ({ managerEmpId }) => {
    const slips = (await body(await fin.payroll.payslips({ month }))).payslips as any[];
    const other = slips.find((p) => p.employeeId === managerEmpId) || slips.find((p) => p.employeeId === staff._id);
    const byId = await ess.payroll.payslip(other._id);
    expect(byId.status()).toBe(403);
    expect(await err(byId)).toBe('Access denied: you can only view your own payslips.');
    expect((await ess.payroll.payslips({ employeeId: other.employeeId })).status()).toBe(403);
    expect((await ess.payroll.form16({ employeeId: other.employeeId })).status()).toBe(403);
    expect((await ess.payroll.register(month)).status()).toBe(403);
  });

  test('PAY-04 | HR | Payroll inputs: the variable pay input is in the payroll register and marked processed', async () => {
    const slip = ((await body(await fin.payroll.payslips({ month, employeeId: staff._id }))).payslips as any[])[0];
    expect(slip.inputIds).toContain(inputId);
    const input = ((await body(await hr.payroll.inputs(month))).inputs as any[]).find((i) => i._id === inputId);
    expect(input).toMatchObject({ status: 'PROCESSED', amount: 2500 });
  });

  test('PAY-10 | Finance | Bank advice file: one NEFT line per verified account and the total + held equals the payroll net', async () => {
    const res = await fin.payroll.bankAdvice(month);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/text\/csv/);
    const lines = (await res.text()).trim().split(/\r?\n/).map((l) => l.split(','));
    expect(lines[0]).toEqual(['Sr No', 'Employee Code', 'Beneficiary Name', 'Account Number', 'IFSC', 'Amount', 'Payment Mode', 'Narration']);
    const transfers = lines.filter((l) => /^\d+$/.test(l[0]));
    const total = lines.find((l) => l[0] === 'TOTAL')!;
    expect(Number(total[5])).toBeCloseTo(transfers.reduce((s, l) => s + Number(l[5]), 0), 1);
    for (const l of transfers) { expect(l[6]).toBe('NEFT'); expect(l[4]).toMatch(/^[A-Z]{4}0[A-Z0-9]{6}$/); }
    const net = lines.find((l) => l[0].startsWith('PAYROLL NET'))!;
    const slips = (await body(await fin.payroll.payslips({ month }))).payslips as any[];
    expect(Number(net[5])).toBeCloseTo(slips.reduce((s, p) => s + Math.max(0, p.netSalary), 0), 1);
    expect(net[7]).toBe('matches payroll register');
  });

  test('PAY-11 | HR | Statutory files: PF ECR, PF / ESIC sheets, PT and LWF amounts match the payroll register', async () => {
    const slips = (await body(await hr.payroll.payslips({ month }))).payslips as any[];
    const codes = new Set(slips.map((p) => p.employeeCode));
    const pf = await body(await hr.payroll.statutorySheet('pf', month));
    const pfRows = (pf.rows as any[]).filter((r) => codes.has(r.employeeCode));
    expect(pfRows.reduce((s, r) => s + r.employee, 0)).toBe(Math.round(slips.reduce((s, p) => s + (p.providentFund || 0), 0)));
    const ecr = (await (await hr.payroll.statutoryFile('pf-ecr', month)).text()).trim().split('\n');
    expect(ecr.length).toBe((pf.rows as any[]).length);
    expect(ecr[0].split('#~#')).toHaveLength(11);
    const esic = await body(await hr.payroll.statutorySheet('esic', month));
    const esicSlips = slips.filter((p) => p.esic > 0);
    expect((esic.rows as any[]).length).toBeGreaterThanOrEqual(esicSlips.length);
    expect(esicSlips.map((p) => p.employeeCode)).toContain(low.employeeCode);
    const pt = (await (await hr.payroll.statutoryFile('pt', month)).text()).trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
    expect(pt.reduce((s, l) => s + Number(l.at(-1)), 0)).toBe(slips.reduce((s, p) => s + (p.professionalTax || 0), 0));
    const lwf = (await (await hr.payroll.statutoryFile('lwf', month)).text()).trim().split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(','));
    expect(lwf.reduce((s, l) => s + Number(l[3]), 0)).toBe(slips.reduce((s, p) => s + (p.lwf || 0), 0));
  });

  test('PAY-16 | HR | Form 16 / annual reports: Form 16 gross and TDS match the employee\'s approved payslips for the year', async ({ sessionOf }) => {
    const me = (await sessionOf('ESS')).user.employee!._id;
    const fyStart = +month.slice(5, 7) >= 4 ? +month.slice(0, 4) : +month.slice(0, 4) - 1;
    const fy = `${fyStart}-${String(fyStart + 1).slice(2)}`;
    const f16 = await body(await ess.payroll.form16({ fy }));
    const slips = ((await body(await fin.payroll.payslips({ employeeId: me }))).payslips as any[])
      .filter((p) => ['APPROVED', 'PAID'].includes(p.status) && p.month >= `${fyStart}-04` && p.month <= `${fyStart + 1}-03`);
    expect(f16.months).toBe(slips.length);
    expect(f16.partB.grossSalary).toBeCloseTo(slips.reduce((s, p) => s + p.grossSalary, 0), 0);
    expect(f16.partA.totalTds).toBeCloseTo(slips.reduce((s, p) => s + (p.tds || 0), 0), 0);
    expect(f16.partB.providentFund).toBeCloseTo(slips.reduce((s, p) => s + (p.providentFund || 0), 0), 0);
  });

  test('PAY-06 | HR | Arrears for backdated revision: an approved revision from an already-paid month is paid as arrears next month, with PF on the basic part', async () => {
    const next = addMonths(month, 1);
    const prop = await hr.payroll.proposeRevision({ employeeId: staff._id, newAnnualSalary: 1020000, effectiveFrom: `${month}-01`, reason: 'QA backdated increment' });
    expect(prop.status(), await prop.text()).toBe(200);
    const rev = (await body(prop)).revision;
    expect(await err(await hr.payroll.decideRevision(staff._id, rev._id, 'APPROVED')), 'the proposer cannot approve').toMatch(/Maker-checker/);
    expect((await fin.payroll.decideRevision(staff._id, rev._id, 'APPROVED')).ok()).toBeTruthy();
    const { row } = await rowFor(hr, next, staff._id);
    const arrears = ((await body(await hr.payroll.inputs(next))).inputs as any[]).find((i) => i.employeeId === staff._id && i.kind === 'ARREARS' && i.source === 'SALARY_REVISION');
    expect(arrears, 'arrears input for the paid month').toBeTruthy();
    // Arrears = (gross at the new CTC − gross paid at the old CTC) for the paid month, without one-off inputs
    const paid = ((await body(await fin.payroll.payslips({ month, employeeId: staff._id }))).payslips as any[])[0];
    const paidBase = paid.earnings.filter((x: any) => !x.inputId).reduce((t: number, x: any) => t + x.amount, 0);
    const newBase = row.earnings.filter((x: any) => !x.inputId).reduce((t: number, x: any) => t + x.amount, 0);
    expect(row.annualCtc).toBe(1020000);
    expect(arrears.amount).toBeCloseTo(newBase - paidBase, 0);
    expect(arrears.basicPart).toBeGreaterThan(0);
    expect(row.inputIds).toContain(arrears._id);
    expect(amt(row.deductions, 'PF'), 'PF includes the basic part of the arrears').toBe(Math.round((row.basicSalary + arrears.basicPart) * 0.12));
  });

  test('PAY-09 | HR | Edit after lock: inputs cannot change after the lock; an unlock needs a reason, a second person and is logged', async () => {
    const add = await hr.payroll.addInput({ employeeId: staff._id, month, kind: 'VARIABLE_PAY', amount: 100 });
    expect(add.status()).toBe(409);
    expect(await err(add)).toBe(`Payroll for ${month} is locked; this change has to go into a later month.`);
    const del = await hr.payroll.deleteInput(inputId);
    expect(del.status()).toBe(423);
    expect(await err(await hr.payroll.requestUnlock(month, ''))).toBe('Give the reason for unlocking.');
    expect((await hr.payroll.requestUnlock(month, 'QA: correction found after approval')).ok()).toBeTruthy();
    const self = await hr.payroll.approveUnlock(month);
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('Maker-checker: someone other than the requester must approve the unlock.');
    expect((await fin.payroll.approveUnlock(month)).ok()).toBeTruthy();
    expect(((await body(await fin.payroll.runs())).runs as any[]).find((r) => r._id === month).locked).toBe(false);
    expect(JSON.stringify(await auditFor(sa, month, 'PAYROLL_UNLOCKED'))).toContain('QA: correction found after approval');
    // Re-prepare and re-approve (by Finance) so the month is locked again
    expect((await hr.payroll.prepare(month)).ok()).toBeTruthy();
    expect((await fin.payroll.approve(month)).ok()).toBeTruthy();
  });

  test('PAY-C03 | SoD (High) | Payroll processor can release bank payment: only Finance releases, not the HR user who prepared the run', async () => {
    const res = await hr.payroll.release(month, `QA-UTR-${uid()}`);
    expect(res.status(), 'HR prepared this payroll and must not release the payment').toBe(403);
  });
});

// =========================================================== maker-checker on a separate month
test.describe('Payroll · API · maker-checker', () => {
  test('PAY-C01 | SoD (High) | Same user processes AND approves payroll: the HR user who prepared the run cannot approve it', async ({ as }) => {
    const hr = await as('HR');
    const month = await hr.payroll.openMonth();
    const prep = await hr.payroll.prepare(month);
    expect(prep.status(), await prep.text()).toBe(200);
    const self = await hr.payroll.approve(month);
    if (self.status() !== 200) await hr.payroll.reject(month, 'QA clean-up');
    expect(self.status(), 'maker-checker: the preparer must not approve').toBe(403);
  });
});
