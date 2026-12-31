/**
 * Finance & Accounting — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Finance & Accounting" (FIN-01 … FIN-12, FIN-C01 … FIN-C05).
 *
 * Journals are built from an approved payroll month that has no payroll journal yet (the latest one on this backend).
 * Accounts prepares, Finance approves / releases (maker-checker). Period close is tested on an old, otherwise unused month.
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { bankChangeData, isoDate, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { auditFor, notified } from '../../utils/checks';
import { newApiContext, sessionFor } from '../../utils/auth';
import { RoleKey } from '../../utils/env';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;

async function claimData(overrides: Record<string, string> = {}) {
  return { title: `QA travel ${uid()}`, category: 'TRAVEL', amount: '888', expenseDate: isoDate(-5), billNumber: `QA-BILL-${uid()}`, description: 'QA automation', ...overrides };
}

// ============================================================ expense claims
test.describe('Finance · API · reimbursements', () => {
  test('FIN-04 | ESS | Submit reimbursement claim: a claim with its bill is submitted to the manager', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    const res = await ess.finance.submitClaim(await claimData(), files.pdf('bill.pdf'));
    expect(res.status(), await res.text()).toBe(201);
    const c = (await body(res)).claim;
    expect(c).toMatchObject({ status: 'PENDING_MANAGER', amount: 888, category: 'TRAVEL', approverId: (await sessionOf('MANAGER')).user.employee!._id });
    expect(c.claimNumber).toMatch(/^CLM-\d{4}-\d{4}$/);
    expect(c.receipt.fileName).toBe('bill.pdf');
    expect(await notified(await as('MANAGER'), /Expense claim to approve/)).toBeTruthy();
  });

  test('FIN-04 | ESS | Submit reimbursement claim: amounts above the category limit, a missing bill and future dates are refused', async ({ as }) => {
    const ess = await as('ESS');
    const limit = (await body(await ess.finance.settings())).settings.claimLimits.FOOD as number;
    const over = await ess.finance.submitClaim(await claimData({ category: 'FOOD', amount: String(limit + 1) }), files.pdf('bill.pdf'));
    expect(over.status()).toBe(400);
    expect(await err(over)).toBe(`₹${(limit + 1).toLocaleString('en-IN')} is above the Food limit of ₹${limit.toLocaleString('en-IN')} per claim.`);
    expect(await err(await ess.finance.submitClaim(await claimData()))).toBe('Attach the bill / invoice (PDF, JPG or PNG). A claim cannot be submitted without it.');
    expect(await err(await ess.finance.submitClaim(await claimData(), files.csv([['x']], 'bill.csv')))).toBe('The bill must be a PDF, JPG or PNG file.');
    expect(await err(await ess.finance.submitClaim(await claimData({ expenseDate: isoDate(3) }), files.pdf()))).toBe('The expense date cannot be in the future.');
    expect(await err(await ess.finance.submitClaim(await claimData({ billNumber: '' }), files.pdf()))).toBe('Bill / invoice number is required.');
  });

  test('FIN-05 | Manager | Approve reimbursement: the manager\'s approval sends the claim to Finance for verification', async ({ as }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const fin = await as('FINANCE');
    const c = (await body(await ess.finance.submitClaim(await claimData(), files.pdf()))).claim;
    expect((await fin.finance.financeDecision(c._id, { decision: 'VERIFIED' })).status(), 'Finance waits for the manager').toBe(409);
    expect(await err(await mgr.finance.managerDecision(c._id, 'REJECTED'))).toBe('Give a reason for rejecting.');
    const ok = await body(await mgr.finance.managerDecision(c._id, 'APPROVED'));
    expect(ok.claim.status).toBe('PENDING_FINANCE');
    expect(ok.claim.canFinanceDecide).toBeFalsy();
    expect(((await body(await fin.finance.claims())).claims as any[]).find((x) => x._id === c._id)).toMatchObject({ status: 'PENDING_FINANCE', canFinanceDecide: true });
  });

  test('FIN-06 | Finance | Verify and pay claim: paid once only (batch released once) and a duplicate bill number is flagged', async ({ as }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const fin = await as('FINANCE'); const acc = await as('ACCOUNTS');
    const data = await claimData();
    const c = (await body(await ess.finance.submitClaim(data, files.pdf()))).claim;
    await mgr.finance.managerDecision(c._id, 'APPROVED');
    const v = await body(await fin.finance.financeDecision(c._id, { decision: 'VERIFIED', paymentMode: 'BANK' }));
    expect(v.claim).toMatchObject({ status: 'VERIFIED', paymentMode: 'BANK', verifiedBy: 'Priya Sharma' });
    const batch = (await body(await acc.finance.prepareBatch([c._id]))).batch;
    expect(batch).toMatchObject({ status: 'PREPARED', total: 888, count: 1 });
    expect((await acc.finance.prepareBatch([c._id])).status(), 'a claim goes into one batch only').toBe(400);
    expect(await err(await fin.finance.releaseBatch(batch._id))).toBe('Give the bank payment reference.');
    expect((await fin.finance.releaseBatch(batch._id, `QA-UTR-${uid()}`)).ok()).toBeTruthy();
    const again = await fin.finance.releaseBatch(batch._id, 'QA-UTR-2');
    expect(again.status()).toBe(409);
    expect(await err(again)).toBe('This batch has already been released.');
    // Same bill number again → flagged and Finance must confirm it
    const dup = await ess.finance.submitClaim({ ...(await claimData()), billNumber: data.billNumber }, files.pdf());
    expect((await body(dup)).warning).toMatch(new RegExp(`Bill number ${data.billNumber} already used`));
    const d = (await body(dup)).claim;
    await mgr.finance.managerDecision(d._id, 'APPROVED');
    const blocked = await fin.finance.financeDecision(d._id, { decision: 'VERIFIED', paymentMode: 'BANK' });
    expect(blocked.status()).toBe(409);
    expect(await err(blocked)).toMatch(/^Duplicate bill: /);
    await fin.finance.financeDecision(d._id, { decision: 'REJECTED', comment: 'QA duplicate' });
  });

  test('FIN-06 | Finance | Verify and pay claim: a claim paid through payroll becomes a reimbursement payroll input', async ({ as, sessionOf }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const fin = await as('FINANCE');
    const c = (await body(await ess.finance.submitClaim(await claimData({ amount: '777' }), files.pdf()))).claim;
    await mgr.finance.managerDecision(c._id, 'APPROVED');
    const v = (await body(await fin.finance.financeDecision(c._id, { decision: 'VERIFIED', paymentMode: 'PAYROLL' }))).claim;
    expect(v).toMatchObject({ status: 'PAYROLL_QUEUED', paymentMode: 'PAYROLL' });
    const input = ((await body(await fin.payroll.inputs(v.payrollMonth))).inputs as any[]).find((i) => i.sourceId === `expense:${c._id}`);
    expect(input).toMatchObject({ kind: 'REIMBURSEMENT', amount: 777, employeeId: (await sessionOf('ESS')).user.employee!._id });
  });

  test('FIN-C03 | SoD (High) | Employee approves own reimbursement: the claim goes to another approver', async ({ as }) => {
    const ess = await as('ESS'); const fin = await as('FINANCE');
    const c = (await body(await ess.finance.submitClaim(await claimData(), files.pdf()))).claim;
    const self = await ess.finance.managerDecision(c._id, 'APPROVED');
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('You cannot approve your own claim.');
    // A Finance user's own claim (no manager) goes to Finance, and they cannot verify it themself
    const own = (await body(await fin.finance.submitClaim(await claimData(), files.pdf()))).claim;
    if (own.status === 'PENDING_FINANCE') {
      const v = await fin.finance.financeDecision(own._id, { decision: 'VERIFIED' });
      expect(v.status()).toBe(403);
      expect(await err(v)).toBe('You cannot verify your own claim; another Finance user must do it.');
    } else {
      expect((await fin.finance.managerDecision(own._id, 'APPROVED')).status()).toBe(403);
    }
  });

  test('FIN-C02 | SoD (High) | Same user prepares AND releases payment: Accounts prepares, only a different Finance user releases', async ({ as }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const fin = await as('FINANCE'); const acc = await as('ACCOUNTS');
    const c = (await body(await ess.finance.submitClaim(await claimData(), files.pdf()))).claim;
    await mgr.finance.managerDecision(c._id, 'APPROVED');
    await fin.finance.financeDecision(c._id, { decision: 'VERIFIED', paymentMode: 'BANK' });
    const batch = (await body(await acc.finance.prepareBatch([c._id]))).batch;
    expect((await acc.finance.releaseBatch(batch._id, 'QA')).status(), 'Accounts cannot release').toBe(403);
    const listed = ((await body(await fin.finance.batches())).batches as any[]).find((b) => b._id === batch._id);
    expect(listed.canRelease).toBeTruthy();
    expect((await fin.finance.releaseBatch(batch._id, `QA-UTR-${uid()}`)).ok()).toBeTruthy();
  });
});

// ============================================================ GL, journals, periods (serial)
test.describe.serial('Finance · API · accounting', () => {
  let acc: Api; let fin: Api; let hr: Api; let sa: Api;
  let month: string; let jv: any; let prov: any;

  test.beforeAll(async () => {
    [acc, fin, hr, sa] = await Promise.all((['ACCOUNTS', 'FINANCE', 'HR', 'SUPER_ADMIN'] as RoleKey[]).map(async (r) => new Api(await newApiContext((await sessionFor(r)).token))));
    const runs = ((await body(await fin.payroll.runs())).runs as any[]).filter((r) => ['APPROVED', 'PAID'].includes(r.status));
    const journals = (await body(await acc.finance.journals())).journals as any[];
    const closed = new Set(((await body(await acc.finance.periods())).periods as any[]).filter((p) => p.closed || p.status === 'CLOSED').map((p) => p._id || p.month));
    month = runs.map((r) => r._id).find((m) => !closed.has(m) && !journals.some((j) => j.month === m && j.type === 'PAYROLL' && ['DRAFT', 'POSTED'].includes(j.status)));
  });
  test.afterAll(async () => { for (const a of [acc, fin, hr, sa]) await a?.ctx.dispose(); });

  test('FIN-01 | Accounts | GL mapping: every pay component is mapped to a GL account; a mapping change waits for approval', async () => {
    const m = await body(await acc.finance.glMappings());
    const codes = (m.mappings as any[]).map((x) => x.component);
    for (const c of ['BASIC', 'HRA', 'SPECIAL', 'PF', 'ESIC', 'PT', 'TDS', 'LWF', 'NET_PAY', 'PF_ER', 'ESIC_ER', 'LOAN_EMI', 'REIMBURSEMENT', 'ARREARS']) expect(codes, c).toContain(c);
    for (const x of m.mappings as any[]) { expect(x.glCode, x.component).toMatch(/^\d{4}$/); expect(['DR', 'CR']).toContain(x.side); }
    const comp = `QA_${uid()}`;
    expect(await err(await acc.finance.proposeMapping({ component: comp }))).toBe('Component, GL code and GL name are required.');
    const res = await acc.finance.proposeMapping({ component: comp, glCode: '5999', glName: 'QA expense', side: 'DR' });
    expect(res.status()).toBe(201);
    const change = (await body(res)).change;
    expect(change).toMatchObject({ status: 'PENDING', component: comp });
    expect((await acc.finance.proposeMapping({ component: comp, glCode: '5998', glName: 'x' })).status(), 'one pending change per component').toBe(409);
    expect((await acc.finance.decideMapping(change._id, 'APPROVED')).status(), 'Accounts cannot approve').toBe(403);
    expect((await fin.finance.decideMapping(change._id, 'APPROVED')).ok()).toBeTruthy();
    expect(((await body(await acc.finance.glMappings())).mappings as any[]).find((x) => x.component === comp)).toMatchObject({ glCode: '5999' });
  });

  test('FIN-C05 | SoD (High) | User changes GL mapping AND posts entries: a mapping change needs another person\'s approval', async () => {
    const comp = `QA_${uid()}`;
    const change = (await body(await fin.finance.proposeMapping({ component: comp, glCode: '5997', glName: 'QA', side: 'DR' }))).change;
    const self = await fin.finance.decideMapping(change._id, 'APPROVED');
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('Maker-checker: you cannot approve a GL mapping change you requested.');
    expect(await auditFor(sa, comp, 'GL_MAPPING_CHANGE_REQUESTED')).not.toHaveLength(0);
  });

  test('FIN-02 | Accounts | Payroll JV posting: after the payroll lock the JV balances and carries salary expense, statutory payables and net pay', async () => {
    test.skip(!month, 'No approved payroll month without a journal on this backend.');
    const res = await acc.finance.payrollJournal(month);
    expect(res.status(), await res.text()).toBe(201);
    jv = (await body(res)).journal;
    expect(jv).toMatchObject({ number: `JV-PAY-${month}`, type: 'PAYROLL', status: 'DRAFT' });
    expect(jv.totalDebit).toBeCloseTo(jv.totalCredit, 2);
    const slips = (await body(await fin.payroll.payslips({ month }))).payslips as any[];
    const gl = (code: string, side: 'debit' | 'credit') => sum((jv.lines as any[]).filter((l) => l.glCode === code).map((l) => l[side]));
    expect(gl('2201', 'credit'), 'net pay payable').toBeCloseTo(sum(slips.map((p) => Math.max(0, p.netSalary))), 0);
    expect(gl('2103', 'credit'), 'PT payable').toBeCloseTo(sum(slips.map((p) => p.professionalTax || 0)), 0);
    expect(gl('2105', 'credit'), 'TDS payable').toBeCloseTo(sum(slips.map((p) => p.tds || 0)), 0);
    const employer = sum(slips.flatMap((p) => (p.employerContributions || []).map((c: any) => c.amount)));
    expect(jv.totalDebit, 'Dr = gross + employer contributions').toBeCloseTo(sum(slips.map((p) => p.grossSalary)) + employer, 0);
    expect((await acc.finance.payrollJournal(month)).status(), 'one payroll JV per month').toBe(409);
    expect(await notified(fin, /Payroll journal to approve/)).toBeTruthy();
  });

  test('FIN-03 | Accounts | Cost center allocation: the JV is split by department and each cost centre matches its payroll', async () => {
    test.skip(!jv, 'No payroll journal.');
    const slips = (await body(await fin.payroll.payslips({ month }))).payslips as any[];
    for (const cc of jv.costCenters as any[]) {
      const mine = slips.filter((p) => (p.department || 'Unassigned') === cc.costCenter);
      expect(cc.headcount, cc.costCenter).toBe(mine.length);
      expect(cc.gross, cc.costCenter).toBeCloseTo(sum(mine.map((p) => p.grossSalary)), 0);
      expect(cc.net, cc.costCenter).toBeCloseTo(sum(mine.map((p) => p.netSalary)), 0);
      const lines = (jv.lines as any[]).filter((l) => l.costCenter === cc.costCenter);
      expect(sum(lines.map((l) => l.debit)), `${cc.costCenter} Dr = Cr`).toBeCloseTo(sum(lines.map((l) => l.credit)), 0);
    }
    expect(new Set(jv.costCenters.map((c: any) => c.costCenter)).size).toBe(new Set(slips.map((p) => p.department || 'Unassigned')).size);
  });

  test('FIN-C01 | SoD (High) | Same user creates AND approves / posts JV: the creator cannot approve it; Finance posts it', async () => {
    test.skip(!jv, 'No payroll journal.');
    expect((await acc.finance.approveJournal(jv._id)).status(), 'Accounts (creator) cannot approve').toBe(403);
    const manual = await fin.finance.manualJournal({ month, narration: 'QA', lines: [{ glCode: '5101', debit: 1 }, { glCode: '2201', credit: 1 }] });
    expect(manual.status(), 'Finance cannot create journals (only approve)').toBe(403);
    const ok = await fin.finance.approveJournal(jv._id);
    expect(ok.status(), await ok.text()).toBe(200);
    expect((await body(ok)).journal?.status ?? 'POSTED').toBe('POSTED');
  });

  test('FIN-11 | Accounts | Export to ERP / Tally: the posted JV exports as Tally XML and CSV with matching totals', async () => {
    test.skip(!jv, 'No payroll journal.');
    const xml = await acc.finance.exportJournal(jv._id, 'tally');
    expect(xml.status()).toBe(200);
    const text = await xml.text();
    expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?><ENVELOPE><HEADER><TALLYREQUEST>Import Data<\/TALLYREQUEST>/);
    const amounts = [...text.matchAll(/<ALLLEDGERENTRIES\.LIST><LEDGERNAME>[^<]*<\/LEDGERNAME><ISDEEMEDPOSITIVE>\w+<\/ISDEEMEDPOSITIVE><AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].map((m) => Number(m[1]));
    expect(amounts.length).toBe(jv.lines.length);
    expect(sum(amounts), 'Tally voucher nets to zero').toBeCloseTo(0, 1);
    const csv = (await (await acc.finance.exportJournal(jv._id, 'csv')).text()).trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
    expect(sum(csv.map((l) => Number(l[5])))).toBeCloseTo(jv.totalDebit, 1);
    expect(sum(csv.map((l) => Number(l[6])))).toBeCloseTo(jv.totalCredit, 1);
  });

  test('FIN-08 | Accounts | Month-end provisions: bonus, gratuity and leave encashment are provided for, balance and auto-reverse', async () => {
    test.skip(!month, 'No approved payroll month.');
    const res = await acc.finance.provisions(month);
    expect(res.status(), await res.text()).toBe(201);
    prov = (await body(res)).journal;
    expect(prov).toMatchObject({ number: `JV-PROV-${month}`, type: 'PROVISION', status: 'DRAFT', reversible: true });
    expect(prov.totalDebit).toBeCloseTo(prov.totalCredit, 2);
    const slips = (await body(await fin.payroll.payslips({ month }))).payslips as any[];
    const basic = sum(slips.map((p) => (p.earnings || []).find((e: any) => e.code === 'BASIC')?.amount || 0));
    expect(prov.totalDebit).toBeCloseTo(basic * 0.0833 + basic * 0.0481 + basic / 26 * 1.25, -1);
    expect((await fin.finance.approveJournal(prov._id)).ok()).toBeTruthy();
    const rev = await acc.finance.reverseJournal(prov._id);
    expect(rev.ok(), await rev.text()).toBeTruthy();
    const reversal = ((await body(await acc.finance.journals())).journals as any[]).find((j) => j.reversalOf === prov._id);
    expect(reversal, 'reversal journal').toBeTruthy();
    expect(reversal.totalDebit).toBeCloseTo(prov.totalDebit, 2);
    expect((await acc.finance.reverseJournal(prov._id)).status(), 'reversed once only').toBe(409);
    if (reversal.status === 'DRAFT') await fin.finance.approveJournal(reversal._id);
  });

  test('FIN-09 | Accounts | Bank reconciliation of salary: matched, failed, unpaid and unexpected bank lines are listed', async ({ as, essEmpId }) => {
    const transfers = async (m: string) => (await (await fin.payroll.bankAdvice(m)).text()).trim().split(/\r?\n/).map((l) => l.split(',')).filter((l) => /^\d+$/.test(l[0]));
    let reconMonth = month;
    if (!reconMonth) {
      reconMonth = await hr.payroll.openMonth();
      expect((await hr.payroll.prepare(reconMonth)).ok(), 'HR prepares').toBeTruthy();
      expect((await fin.payroll.approve(reconMonth)).ok(), 'Finance approves').toBeTruthy();
    }
    let advice = await transfers(reconMonth);
    if (!advice.length) {
      // Salaries without a verified bank account are held, not transferred: the employee files a bank change and HR verifies it.
      const ess = await as('ESS');
      expect((await ess.employees.requestBankChange(essEmpId, bankChangeData('Rohan Verma'))).ok(), 'bank change request').toBeTruthy();
      expect((await hr.employees.reviewBankChange(essEmpId, 'APPROVED')).ok(), 'HR verifies').toBeTruthy();
      advice = await transfers(reconMonth);
    }
    expect(advice.length, `salary transfers in the ${reconMonth} bank advice: ${(await (await fin.payroll.bankAdvice(reconMonth!)).text()).slice(0, 300).replace(/\d{6,}/g, '#')}`).toBeGreaterThan(0);
    const month_ = reconMonth!;
    const [first, ...rest] = advice;
    const head = ['Account number', 'Amount', 'Status', 'Reference'];
    // 1) paid line + a line the payroll does not know
    let res = await acc.finance.bankRecon(month_, files.csv([head, [first[3], first[5], 'SUCCESS', 'QAUTR1'], ['999988887777', '12345', 'SUCCESS', 'QAUTR3']], 'statement.csv'));
    expect(res.status(), await res.text()).toBe(200);
    let r = (await body(res)).recon;
    expect(r.summary).toMatchObject({ expected: advice.length, matched: 1, failed: 0, unmatched: rest.length, unexpected: 1 });
    expect(r.matched[0]).toMatchObject({ accountNumber: first[3], reference: 'QAUTR1' });
    expect(r.unexpected[0]).toMatchObject({ accountNumber: '999988887777', amount: 12345 });
    // 2) the bank returned the transfer
    res = await acc.finance.bankRecon(month_, files.csv([head, [first[3], first[5], 'FAILED', 'QAUTR2']], 'statement2.csv'));
    r = (await body(res)).recon;
    expect(r.summary).toMatchObject({ matched: 0, failed: 1, unmatched: rest.length, unexpected: 0 });
    expect(r.failed[0]).toMatchObject({ accountNumber: first[3], reason: 'Bank status FAILED' });
    // 3) nothing for the employee in the statement
    res = await acc.finance.bankRecon(month_, files.csv([head, ['999988887777', '1', 'SUCCESS', 'X']], 'statement3.csv'));
    expect((await body(res)).recon.unmatched.map((u: any) => u.accountNumber)).toContain(first[3]);
    const bad = await acc.finance.bankRecon(month_, files.csv([['Account number', 'Amount'], ['12', '-5']], 'bad.csv'));
    expect(bad.status()).toBe(400);
    expect(await err(bad)).toMatch(/row\(s\) of the statement have errors/);
  });

  test('FIN-10 | Accounts | Period close: posting into a closed period is blocked until Finance re-opens it with a reason', async () => {
    const periods = new Set(((await body(await acc.finance.periods())).periods as any[]).map((p) => p._id || p.month));
    const old = Array.from({ length: 12 }, (_, i) => `2023-${String(i + 1).padStart(2, '0')}`).find((m) => !periods.has(m))!;
    const lines = [{ glCode: '5101', glName: 'Basic', costCenter: 'QA', debit: 100 }, { glCode: '2201', glName: 'Net pay', costCenter: 'QA', credit: 100 }];
    expect((await acc.finance.closePeriod(old)).ok()).toBeTruthy();
    try {
      expect((await acc.finance.closePeriod(old)).status()).toBe(409);
      const post = await acc.finance.manualJournal({ month: old, narration: 'QA after close', lines });
      expect(post.status()).toBe(423);
      expect(await err(post)).toBe(`Accounting period ${old} is closed; posting is blocked.`);
      expect((await acc.finance.reopenPeriod(old, 'QA')).status(), 'Accounts cannot re-open').toBe(403);
      expect(await err(await fin.finance.reopenPeriod(old, ''))).toBe('Give the reason for reopening.');
    } finally {
      await fin.finance.reopenPeriod(old, 'QA automation re-open');
    }
    const ok = await acc.finance.manualJournal({ month: old, narration: 'QA after re-open', lines });
    expect(ok.status(), await ok.text()).toBe(201);
    await fin.finance.rejectJournal((await body(ok)).journal._id, 'QA clean-up');
    expect(await err(await acc.finance.manualJournal({ month: old, lines: [{ glCode: '5101', debit: 100 }, { glCode: '2201', credit: 90 }] }))).toMatch(/must equal credit/);
  });
});

// ============================================================ loans and access
test.describe('Finance · API · loans and access', () => {
  test('FIN-07 | Finance | Employee loan / advance: a sanctioned loan creates monthly EMIs in payroll and the outstanding balance', async ({ as, createEmployee }) => {
    const fin = await as('FINANCE');
    const e = (await createEmployee({ annualSalary: 900000 })).employee;
    const start = await fin.payroll.openMonth();
    expect(await err(await fin.finance.sanctionLoan({ employeeId: e._id, principal: 12000, tenureMonths: 61 }))).toBe('Amount must be above zero and the tenure 1–60 months.');
    const res = await fin.finance.sanctionLoan({ employeeId: e._id, principal: 12000, tenureMonths: 3, startMonth: start, reason: 'QA advance' });
    expect(res.status(), await res.text()).toBe(201);
    const loan = (await body(res)).loan;
    expect(loan).toMatchObject({ emi: 4000, outstanding: 12000, recovered: 0, status: 'ACTIVE' });
    expect(loan.schedule.map((s: any) => s.emi)).toEqual([4000, 4000, 4000]);
    const input = ((await body(await fin.payroll.inputs(loan.startMonth))).inputs as any[]).find((i) => i.employeeId === e._id && i.kind === 'LOAN_EMI');
    expect(input).toMatchObject({ amount: 4000, source: 'LOAN' });
    const slip = ((await body(await fin.payroll.preview(loan.startMonth))).rows as any[]).find((r) => r.employeeId === e._id);
    expect(slip.inputIds, 'EMI is deducted in that month\'s payroll').toContain(input._id);
    expect((await (await as('ESS')).finance.loans(e._id)).status()).toBe(403);
    expect((await (await as('HR')).finance.sanctionLoan({ employeeId: e._id, principal: 1000, tenureMonths: 1 })).status(), 'only Finance sanctions').toBe(403);
  });

  test('FIN-12 | Finance | View individual salary detail: Finance sees the register for approval, Accounts only department totals, and neither edits salaries', async ({ as, sessionOf }) => {
    const fin = await as('FINANCE'); const acc = await as('ACCOUNTS');
    const month = ((await body(await fin.payroll.runs())).runs as any[]).find((r) => ['APPROVED', 'PAID'].includes(r.status))?._id;
    test.skip(!month, 'No approved payroll.');
    const fr = await body(await fin.payroll.register(month));
    const ar = await body(await acc.payroll.register(month));
    expect(JSON.stringify(fr)).toContain('employeeCode');
    expect(JSON.stringify(ar), 'Accounts sees no individual salaries').not.toMatch(/employeeCode|employeeName/);
    const essId = (await sessionOf('ESS')).user.employee!._id;
    expect((await fin.employees.update(essId, { annualSalary: 1 })).status(), 'Finance cannot edit the employee master').toBe(403);
    expect((await acc.payroll.payslips({ employeeId: essId })).status(), 'Accounts cannot open payslips').toBe(403);
  });

  test('FIN-C04 | SoD (High) | Accounts edits payroll register: Accounts is read-only on payroll', async ({ as, createEmployee }) => {
    const acc = await as('ACCOUNTS');
    const e = (await createEmployee()).employee;
    const month = await (await as('HR')).payroll.openMonth();
    for (const [what, res] of [
      ['prepare', await acc.payroll.prepare(month)], ['approve', await acc.payroll.approve(month)],
      ['input', await acc.payroll.addInput({ employeeId: e._id, month, kind: 'VARIABLE_PAY', amount: 10 })],
      ['revision', await acc.payroll.proposeRevision({ employeeId: e._id, newAnnualSalary: 1, effectiveFrom: isoDate(30), reason: 'x' })],
      ['release', await acc.payroll.release(month, 'x')],
    ] as const) expect(res.status(), what).toBe(403);
    expect((await acc.payroll.runs()).status(), 'can read runs').toBe(200);
  });
});
