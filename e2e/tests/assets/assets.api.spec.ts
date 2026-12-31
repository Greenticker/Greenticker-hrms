/**
 * Asset Management — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Asset Management" (AST-01 … AST-12, AST-C01 … AST-C04).
 *
 * Admin records assets and Super Admin issues them (the recorder may not issue). Every asset a test issues is returned again.
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { isoDate, uid } from '../../fixtures/data';
import { auditFor, notified } from '../../utils/checks';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');

function assetData(overrides: Record<string, unknown> = {}) {
  const tag = uid().slice(-8).toUpperCase();
  return { type: 'LAPTOP', name: 'QA ThinkPad T14', assetTag: `QA-LT-${tag}`, serialNumber: `QASN${tag}`, vendor: 'QA Vendor Pvt Ltd',
    invoiceNumber: `INV-${tag}`, cost: 90000, purchaseDate: isoDate(-365), depreciationMethod: 'SLM', usefulLifeYears: 3, ...overrides };
}
async function recorded(admin: Api, overrides: Record<string, unknown> = {}) {
  const res = await admin.assets.create(assetData(overrides));
  expect(res.status(), await res.text()).toBe(201);
  return (await body(res)).asset;
}
async function issued(admin: Api, sa: Api, employeeId: string, overrides: Record<string, unknown> = {}) {
  const a = await recorded(admin, overrides);
  const res = await sa.assets.issue(a._id, employeeId);
  expect(res.status(), await res.text()).toBe(200);
  return (await body(res)).asset;
}

test.describe('Asset Management · API', () => {
  test('AST-01 | Admin | Create asset master: laptop, phone and SIM are recorded with tag, serial, vendor, cost and purchase date', async ({ as }) => {
    const admin = await as('ADMIN');
    for (const type of ['LAPTOP', 'PHONE', 'SIM']) {
      const data = assetData({ type, name: `QA ${type}`, cost: type === 'SIM' ? 0 : 25000 });
      const a = await recorded(admin, data);
      expect(a).toMatchObject({ type, assetTag: data.assetTag, serialNumber: data.serialNumber, vendor: data.vendor, cost: data.cost,
        purchaseDate: data.purchaseDate, status: 'IN_STOCK', employeeId: null, bookValue: data.cost });
      expect(a.history[0]).toMatchObject({ action: 'RECORDED' });
      expect(await auditFor(await as('SUPER_ADMIN'), a._id, 'ASSET_RECORDED')).not.toHaveLength(0);
    }
  });

  test('AST-01 | Admin | Create asset master: a duplicate serial number or tag is blocked, and invalid details are refused', async ({ as }) => {
    const admin = await as('ADMIN');
    const a = await recorded(admin);
    const dupSerial = await admin.assets.create(assetData({ serialNumber: a.serialNumber.toLowerCase() }));
    expect(dupSerial.status()).toBe(409);
    expect(await err(dupSerial)).toBe(`Serial number ${a.serialNumber.toLowerCase()} already exists in the asset master.`);
    const dupTag = await admin.assets.create(assetData({ assetTag: a.assetTag }));
    expect(dupTag.status()).toBe(409);
    expect(await err(dupTag)).toBe(`Asset tag ${a.assetTag} already exists.`);
    const bad = await admin.assets.create(assetData({ type: 'SPACESHIP', cost: -1, purchaseDate: isoDate(3) }));
    expect(bad.status()).toBe(400);
    expect((await body(bad)).errors).toEqual(['Choose a valid asset type.', 'Cost cannot be negative.', 'Purchase date cannot be in the future.']);
    expect(await err(await admin.assets.create(assetData({ cost: '' })))).toBe('Give the purchase cost and purchase date (YYYY-MM-DD).');
    expect((await (await as('ESS')).assets.create(assetData())).status(), 'employees cannot record assets').toBe(403);
  });

  test('AST-02 | ESS | Request asset: the request goes to the manager, then to Admin / IT', async ({ as, managerEmpId }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER');
    expect(await err(await ess.assets.raiseRequest('LAPTOP', ''))).toBe('Choose the asset type and give a reason.');
    const res = await ess.assets.raiseRequest('MONITOR', `QA second screen ${uid()}`);
    expect(res.status()).toBe(201);
    const r = (await body(res)).request;
    expect(r).toMatchObject({ status: 'PENDING_MANAGER', approverId: managerEmpId, type: 'MONITOR' });
    expect(await notified(mgr, /Asset request to approve/, r.reason)).toBeTruthy();
    const forAdmin = ((await body(await (await as('ADMIN')).assets.requests())).requests as any[]).find((x) => x._id === r._id);
    expect(forAdmin.canFulfil, 'Admin cannot fulfil before the manager approves').toBeFalsy();
  });

  test('AST-03 | Manager | Approve asset request: the status is updated and Admin is notified; rejection needs a reason', async ({ as }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const admin = await as('ADMIN');
    const r = (await body(await ess.assets.raiseRequest('HEADSET', `QA calls ${uid()}`))).request;
    expect(await err(await mgr.assets.decideRequest(r._id, 'REJECTED'))).toBe('Give a reason for rejecting.');
    expect((await admin.assets.decideRequest(r._id, 'APPROVED')).status(), 'only the manager decides').toBe(403);
    const ok = await mgr.assets.decideRequest(r._id, 'APPROVED');
    expect(ok.status()).toBe(200);
    expect((await body(ok)).request.status).toBe('PENDING_ISSUE');
    expect(await notified(admin, /Approved asset request to fulfil/)).toBeTruthy();
    expect(await notified(ess, /Asset request approved/)).toBeTruthy();
    const r2 = (await body(await ess.assets.raiseRequest('CHAIR', `QA chair ${uid()}`))).request;
    expect((await body(await mgr.assets.decideRequest(r2._id, 'REJECTED', 'QA not needed'))).request.status).toBe('REJECTED');
    expect((await mgr.assets.decideRequest(r2._id, 'APPROVED')).status(), 'decided once').toBe(403);
  });

  test('AST-04 | Admin | Issue asset: the asset is Issued against the approved request and the employee is asked to acknowledge', async ({ as, essEmpId }) => {
    const ess = await as('ESS'); const mgr = await as('MANAGER'); const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const r = (await body(await ess.assets.raiseRequest('LAPTOP', `QA dev laptop ${uid()}`))).request;
    await mgr.assets.decideRequest(r._id, 'APPROVED');
    const a = await recorded(admin);
    try {
      const res = await sa.assets.issue(a._id, essEmpId, { requestId: r._id, condition: 'NEW' });
      expect(res.status(), await res.text()).toBe(200);
      const i = (await body(res)).asset;
      expect(i).toMatchObject({ status: 'ALLOCATED', employeeId: essEmpId, ackStatus: 'PENDING', issueCondition: 'NEW', issuedDate: isoDate(0) });
      expect(((await body(await ess.assets.requests())).requests as any[]).find((x) => x._id === r._id)).toMatchObject({ status: 'FULFILLED', assetId: a._id });
      expect(await notified(ess, /Please acknowledge your asset/, a.assetTag)).toBeTruthy();
      expect((await sa.assets.issue(a._id, essEmpId)).status(), 'an issued asset cannot be issued again').toBe(409);
    } finally {
      await sa.assets.returnAsset(a._id);
    }
  });

  test('AST-05 | ESS | Acknowledge asset: My Assets lists only own assets; the acknowledgement is recorded once', async ({ as, essEmpId }) => {
    const ess = await as('ESS'); const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const a = await issued(admin, sa, essEmpId);
    try {
      const mine = (await body(await ess.assets.list())).assets as any[];
      expect(mine.length).toBeGreaterThan(0);
      for (const x of mine) expect(x.employeeId).toBe(essEmpId);
      expect(mine.find((x) => x._id === a._id).canAcknowledge).toBeTruthy();
      expect((await (await as('MANAGER')).assets.acknowledge(a._id)).status(), 'only the holder acknowledges').toBe(403);
      const ack = (await body(await ess.assets.acknowledge(a._id))).asset;
      expect(ack.ackStatus).toBe('ACCEPTED');
      expect(Date.now() - Date.parse(ack.acknowledgedAt)).toBeLessThan(5 * 60_000);
      expect(ack.history.at(-1)).toMatchObject({ action: 'ACKNOWLEDGED' });
      expect((await ess.assets.acknowledge(a._id, 'DISPUTED', 'x')).status()).toBe(409);
    } finally {
      await sa.assets.returnAsset(a._id);
    }
  });

  test('AST-06 | ESS | View others\' assets: another employee\'s assets and clearance are denied', async ({ as, managerEmpId, otherEmpId }) => {
    const ess = await as('ESS');
    for (const emp of [managerEmpId, otherEmpId]) {
      const res = await ess.assets.list({ employeeId: emp });
      expect(res.status()).toBe(403);
      expect(await err(res)).toBe('Access denied: you can only see your own assets.');
      expect((await ess.assets.clearance(emp)).status()).toBe(403);
    }
    expect((await ess.assets.register()).status()).toBe(403);
  });

  test('AST-07 | Admin | Return / transfer asset: return with condition and transfer keep the history and update the status', async ({ as, essEmpId, managerEmpId }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const a = await issued(admin, sa, essEmpId);
    const t = (await body(await sa.assets.transfer(a._id, managerEmpId))).asset;
    expect(t).toMatchObject({ status: 'ALLOCATED', employeeId: managerEmpId, ackStatus: 'PENDING' });
    expect(await notified(await as('MANAGER'), /Please acknowledge your asset/, a.assetTag)).toBeTruthy();
    expect(await err(await sa.assets.returnAsset(a._id, 'BROKEN'))).toBe('Condition must be GOOD, FAIR or DAMAGED.');
    const r = (await body(await sa.assets.returnAsset(a._id, 'FAIR', 'QA return'))).asset;
    expect(r).toMatchObject({ status: 'IN_STOCK', employeeId: null });
    expect(r.history.map((h: any) => h.action)).toEqual(['RECORDED', 'ISSUED', 'TRANSFERRED', 'RETURNED']);
    expect(r.history[2]).toMatchObject({ to: expect.stringContaining('Arjun') });
    expect(r.history[3]).toMatchObject({ condition: 'FAIR', notes: 'QA return' });
    expect((await sa.assets.returnAsset(a._id)).status(), 'returned once').toBe(409);
    expect((await sa.assets.transfer(a._id, essEmpId)).status(), 'only issued assets transfer').toBe(409);
    // Returned damaged → not back in stock
    const d = await issued(admin, sa, essEmpId);
    expect((await body(await sa.assets.returnAsset(d._id, 'DAMAGED'))).asset.status).toBe('DAMAGED');
  });

  test('AST-08 | ESS | Report damage / loss: Admin is notified and the recovery goes to payroll after Finance approval', async ({ as, essEmpId }) => {
    const ess = await as('ESS'); const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN'); const fin = await as('FINANCE');
    const a = await issued(admin, sa, essEmpId, { cost: 60000 });
    expect(await err(await ess.assets.report(a._id, 'LOSS', ''))).toBe('Say whether it is damage or loss and describe what happened.');
    const rep = (await body(await ess.assets.report(a._id, 'LOSS', `QA laptop lost in transit ${uid()}`))).asset;
    expect(rep).toMatchObject({ status: 'REPORTED_LOST', incident: { kind: 'LOSS' } });
    expect(await notified(admin, /Asset loss reported/, a.assetTag)).toBeTruthy();
    expect(await err(await admin.assets.proposeRecovery(a._id, 999999, 'QA'))).toBe("Recovery cannot exceed the asset's cost.");
    expect((await body(await admin.assets.proposeRecovery(a._id, 15000, 'QA lost laptop'))).asset.recovery).toMatchObject({ status: 'PENDING_FINANCE', amount: 15000 });
    expect(await notified(fin, /Asset recovery to approve/)).toBeTruthy();
    const inputsBefore = async (m: string) => ((await body(await fin.payroll.inputs(m))).inputs as any[]).filter((i) => i.sourceId === `asset:${a._id}`);
    const dec = (await body(await fin.assets.decideRecovery(a._id, 'APPROVED'))).asset.recovery;
    expect(dec).toMatchObject({ status: 'APPROVED', decidedBy: 'Priya Sharma' });
    const input = (await inputsBefore(dec.payrollMonth))[0];
    expect(input, 'recovery is a payroll deduction').toMatchObject({ kind: 'RECOVERY', amount: 15000, employeeId: essEmpId, source: 'ASSET' });
    expect(await notified(ess, /Asset recovery approved/, a.assetTag)).toBeTruthy();
    expect((await fin.assets.decideRecovery(a._id, 'APPROVED')).status(), 'approved once').toBe(409);
    await sa.assets.writeOff(a._id, 'QA lost, recovered from salary');
    await fin.assets.decideWriteOff(a._id, 'APPROVED');
    await fin.payroll.deleteInput(input._id).catch(() => undefined);
  });

  test('AST-09 | HR | Exit clearance: clearance and F&F are blocked while the employee holds an asset', async ({ as, createEmployee }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const e = (await createEmployee()).employee;
    const a = await issued(admin, sa, e._id);
    const sep = (await body(await hr.exits.initiate({ employeeId: e._id, separationType: 'RESIGNATION', resignationDate: isoDate(0), lastWorkingDay: isoDate(5), noticePeriodDays: 5, reason: 'QA asset clearance' }))).settlement;
    expect((await body(await hr.assets.clearance(e._id))).cleared).toBeFalsy();
    const it = await hr.exits.setClearance(sep._id, 'itAssets');
    expect(it.status()).toBe(400);
    expect(await err(it)).toBe(`Assets still with the employee: ${a.assetTag} (${a.name}). Return them or get a recovery approved by Finance first.`);
    for (const key of ['department', 'finance', 'admin']) await hr.exits.setClearance(sep._id, key);
    expect((await hr.exits.approve(sep._id)).status(), 'F&F cannot start').toBe(400);
    await sa.assets.returnAsset(a._id);
    expect((await body(await hr.assets.clearance(e._id))).cleared).toBeTruthy();
    expect((await hr.exits.setClearance(sep._id, 'itAssets')).ok()).toBeTruthy();
    expect((await hr.exits.approve(sep._id)).ok()).toBeTruthy();
  });

  test('AST-10 | Accounts | Depreciation: book value follows the method and rate (SLM and WDV)', async ({ as }) => {
    const admin = await as('ADMIN'); const acc = await as('ACCOUNTS');
    const slm = await recorded(admin, { cost: 100000, purchaseDate: '2025-12-30', usefulLifeYears: 4, depreciationMethod: 'SLM' });
    const wdv = await recorded(admin, { cost: 100000, purchaseDate: '2025-12-30', depreciationMethod: 'WDV', wdvRate: 40 });
    const asOf = '2026-12-30';
    const res = await acc.assets.depreciation(asOf);
    expect(res.status(), await res.text()).toBe(200);
    const rows = (await body(res)).rows as any[];
    const years = 365 / 365.25;
    const slmRow = rows.find((r) => r.assetTag === slm.assetTag); const wdvRow = rows.find((r) => r.assetTag === wdv.assetTag);
    expect(slmRow.bookValue).toBeCloseTo(100000 - 95000 * years / 4, 0);
    expect(wdvRow.bookValue).toBeCloseTo(100000 * 0.6 ** years, 0);
    expect(slmRow.accumulatedDepreciation).toBeCloseTo(100000 - slmRow.bookValue, 1);
    const reg = ((await body(await acc.assets.register())).rows as any[]).find((r) => r.assetTag === slm.assetTag);
    expect(reg.bookValue, 'book value updated in the register').toBe(slmRow.bookValue);
    expect((await admin.assets.depreciation(asOf)).status(), 'Admin cannot run depreciation').toBe(403);
  });

  test('AST-11 | Admin | Delete asset record: an issued asset cannot be deleted; write-off / disposal is the route', async ({ as, essEmpId }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const a = await issued(admin, sa, essEmpId);
    try {
      const del = await admin.assets.remove(a._id);
      expect(del.status()).toBe(403);
      expect(await err(del)).toBe('Asset records cannot be deleted. Use write-off / disposal, which needs Finance approval and keeps the history.');
      expect(((await body(await admin.assets.list())).assets as any[]).some((x) => x._id === a._id)).toBeTruthy();
    } finally {
      await sa.assets.returnAsset(a._id);
    }
  });

  test('AST-12 | Auditor | Asset verification report: the register is read-only and matches the asset master', async ({ as }) => {
    const aud = await as('AUDITOR'); const admin = await as('ADMIN');
    const reg = await body(await aud.assets.register());
    expect(reg.readOnly).toBe(true);
    const master = (await body(await admin.assets.list())).assets as any[];
    expect(reg.total).toBe(master.length);
    const byId = new Map(master.map((a) => [a._id, a]));
    for (const r of reg.rows as any[]) expect(r, r.assetTag).toMatchObject({ assetTag: byId.get(r._id).assetTag, serialNumber: byId.get(r._id).serialNumber, status: byId.get(r._id).status });
    for (const s of reg.summary as any[]) expect(s.count).toBe(master.filter((a) => a.status === s.status).length);
    expect((await aud.assets.create(assetData())).status()).toBe(403);
    expect((await aud.assets.depreciation()).status()).toBe(403);
  });

  test('AST-C01 | SoD (High) | Same person purchases, records AND issues assets: the recorder cannot issue it', async ({ as, essEmpId }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const a = await recorded(admin);
    expect(a.canIssue).toBeFalsy();
    const self = await admin.assets.issue(a._id, essEmpId);
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('Separation of duties: the person who recorded this asset cannot also issue it. Ask the IT head or another admin.');
    expect((await sa.assets.issue(a._id, essEmpId)).ok(), 'another admin issues').toBeTruthy();
    await sa.assets.returnAsset(a._id);
  });

  test('AST-C02 | SoD (High) | Admin writes off asset without Finance approval: the write-off waits for Finance', async ({ as }) => {
    const admin = await as('ADMIN'); const fin = await as('FINANCE');
    const a = await recorded(admin, { cost: 12000 });
    const req = (await body(await admin.assets.writeOff(a._id, 'QA obsolete'))).asset;
    expect(req.status).toBe('IN_STOCK');
    expect(req.writeOff).toMatchObject({ status: 'PENDING_FINANCE', kind: 'WRITE_OFF' });
    expect((await admin.assets.decideWriteOff(a._id, 'APPROVED')).status(), 'Admin cannot approve').toBe(403);
    expect((await admin.assets.writeOff(a._id, 'again')).status()).toBe(409);
    const ok = (await body(await fin.assets.decideWriteOff(a._id, 'APPROVED'))).asset;
    expect(ok).toMatchObject({ status: 'WRITTEN_OFF', writtenOffValue: 12000, bookValue: 0 });
    expect(await auditFor(await as('SUPER_ADMIN'), a._id, 'ASSET_WRITE_OFF_APPROVED')).not.toHaveLength(0);
  });

  test('AST-C03 | SoD (High) | Asset custodian approves own asset request: an admin cannot fulfil or issue to themself', async ({ as, sessionOf }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const r = (await body(await hr.assets.raiseRequest('PHONE', `QA HR phone ${uid()}`))).request;
    expect(r.status, 'HR\'s request goes to their manager').toBe('PENDING_MANAGER');
    const own = (await body(await admin.assets.raiseRequest('PHONE', `QA admin phone ${uid()}`))).request;
    const listed = ((await body(await admin.assets.requests())).requests as any[]).find((x) => x._id === own._id);
    expect(listed.canDecide).toBeFalsy(); expect(listed.canFulfil).toBeFalsy();
    expect((await admin.assets.decideRequest(own._id, 'APPROVED')).status()).toBe(403);
    const a = await recorded(sa);
    const self = await admin.assets.issue(a._id, (await sessionOf('ADMIN')).user.employee!._id);
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('You cannot issue an asset to yourself.');
    // The Admin has no reporting manager, so their request goes straight to the asset desk; another admin must fulfil it.
    if (own.status !== 'PENDING_MANAGER') {
      expect(own.status).toBe('PENDING_ISSUE');
      expect(((await body(await sa.assets.requests())).requests as any[]).find((x) => x._id === own._id).canFulfil, 'another admin fulfils it').toBeTruthy();
    }
  });

  test('AST-C04 | SoD (High) | Hard delete of asset records: neither Admin nor Super Admin can delete; the attempt is logged', async ({ as }) => {
    const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const a = await recorded(admin);
    for (const api of [admin, sa]) expect((await api.assets.remove(a._id)).status()).toBe(403);
    expect(await auditFor(sa, a._id, 'ASSET_DELETE_BLOCKED')).toHaveLength(2);
  });
});
