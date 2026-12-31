/**
 * Policies — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Policies" (POL-01 … POL-08, POL-C01 … POL-C03).
 *
 * HR drafts and submits; a second author (Admin) approves and publishes. Policies published here are non-mandatory,
 * so they never block other tests' logins behind the "acknowledge your policies" gate.
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { isoDate, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { auditFor, notified } from '../../utils/checks';
import { RoleKey } from '../../utils/env';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
const PUNE = 'Pune Innovation Hub (Hinjawadi)';

function policyData(overrides: Record<string, unknown> = {}) {
  return { title: `QA Remote Work Policy ${uid()}`, category: 'HR', content: 'Employees may work remotely two days a week. (QA automation)',
    effectiveDate: isoDate(1), mandatory: false, ...overrides };
}
async function published(hr: Api, admin: Api, overrides: Record<string, unknown> = {}, file?: ReturnType<typeof files.pdf>) {
  const res = await hr.policies.create(policyData(overrides), file);
  expect(res.status(), await res.text()).toBe(201);
  const p = (await body(res)).policy;
  expect((await hr.policies.submit(p._id)).ok()).toBeTruthy();
  const ok = await admin.policies.approve(p._id);
  expect(ok.status(), await ok.text()).toBe(200);
  return (await body(ok)).policy;
}

test.describe('Policies · API', () => {
  test('POL-01 | HR | Upload policy (draft): saved as Draft with version, effective date and applicability; not visible to employees', async ({ as }) => {
    const hr = await as('HR'); const ess = await as('ESS');
    const data = policyData({ applicableLocations: [PUNE], applicableGrades: ['l3', 'L4'], effectiveDate: isoDate(10) });
    const res = await hr.policies.create(data, files.pdf('remote-work.pdf'));
    expect(res.status(), await res.text()).toBe(201);
    const p = (await body(res)).policy;
    expect(p).toMatchObject({ status: 'DRAFT', version: 'v1', versionNo: 1, title: data.title, category: 'HR', effectiveDate: isoDate(10),
      applicableLocations: [PUNE], applicableGrades: ['L3', 'L4'], fileName: 'remote-work.pdf', createdBy: 'Aditya Kapoor' });
    expect(((await body(await ess.policies.list())).policies as any[]).some((x) => x._id === p._id), 'drafts are hidden from employees').toBeFalsy();
    expect(await auditFor(await as('SUPER_ADMIN'), p._id, 'POLICY_DRAFTED')).not.toHaveLength(0);
    const bad = await hr.policies.create({ title: '', category: '', content: '', effectiveDate: '30-12-2026', applicableLocations: ['Atlantis'] });
    expect(bad.status()).toBe(400);
    expect((await body(bad)).errors).toEqual(['Title is required.', 'Category is required.', 'Policy text or a PDF is required.',
      'Effective date must be YYYY-MM-DD.', 'Unknown location(s): Atlantis.']);
    expect((await ess.policies.create(policyData())).status(), 'employees cannot author policies').toBe(403);
  });

  test('POL-02 | HR | Approve and publish policy: after the second person publishes it is visible to applicable employees only', async ({ as, createEmployee }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const ess = await as('ESS');
    const p = (await body(await hr.policies.create(policyData({ applicableLocations: [PUNE] })))).policy;
    const sub = await hr.policies.submit(p._id);
    expect((await body(sub)).policy.status).toBe('PENDING_APPROVAL');
    expect(await notified(admin, /Policy to approve/, p.title)).toBeTruthy();
    expect(await err(await admin.policies.approve(p._id, 'REJECTED'))).toBe('Give a reason for rejecting.');
    const pub = await body(await admin.policies.approve(p._id));
    expect(pub.policy).toMatchObject({ status: 'PUBLISHED', approvedBy: 'Omkar Despande' });
    const pune = await createEmployee({ location: PUNE });
    const seen = ((await body(await hr.policies.acknowledgements(p._id))).pending as any[]).map((r) => r.employeeId);
    expect(seen, 'an employee at the policy location is in scope').toContain(pune.employee._id);
    expect(((await body(await ess.policies.list())).policies as any[]).some((x) => x._id === p._id), 'ESS (another location) does not see it').toBeFalsy();
    expect((await ess.policies.one(p._id)).status()).toBe(403);
  });

  test('POL-03 | ESS | View applicable policies: only policies for own location / grade are listed', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const ess = await as('ESS');
    const all = await published(hr, admin);
    const otherGrade = await published(hr, admin, { applicableGrades: ['QZZ'] });
    const otherLoc = await published(hr, admin, { applicableLocations: [PUNE] });
    const list = (await body(await ess.policies.list())).policies as any[];
    const ids = list.map((x) => x._id);
    expect(ids).toContain(all._id);
    expect(ids).not.toContain(otherGrade._id);
    expect(ids).not.toContain(otherLoc._id);
    for (const p of list) expect(p.status, p.title).toBe('PUBLISHED');
  });

  test('POL-04 | ESS | Acknowledge policy: the acknowledgement is saved with date-time and cannot be undone', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const ess = await as('ESS');
    const p = await published(hr, admin);
    const res = await ess.policies.acknowledge(p._id, 'Rohan Verma');
    expect(res.status()).toBe(200);
    const ack = (await body(res)).acknowledgement;
    expect(ack).toMatchObject({ policyId: p._id, version: 'v1', employeeCode: 'RHA-042', digitalSignature: 'Rohan Verma' });
    expect(Date.now() - Date.parse(ack.acknowledgedAt)).toBeLessThan(5 * 60_000);
    expect(ack.ipAddress).toBeTruthy();
    const again = await ess.policies.acknowledge(p._id);
    expect(again.status()).toBe(409);
    expect(await err(again)).toBe('You have already acknowledged this version. Acknowledgements cannot be changed or withdrawn.');
    expect((await ess.policies.deleteAck(p._id, ack._id)).status(), 'the employee cannot withdraw it').toBe(403);
    expect(((await body(await ess.policies.list())).policies as any[]).find((x) => x._id === p._id)).toMatchObject({ acknowledged: true, acknowledgedAt: ack.acknowledgedAt });
  });

  test('POL-05 | HR | Acknowledgement report: shows who has and has not acknowledged', async ({ as, essEmpId, managerEmpId }) => {
    const hr = await as('HR'); const admin = await as('ADMIN');
    const p = await published(hr, admin);
    await (await as('ESS')).policies.acknowledge(p._id);
    const r = await body(await hr.policies.acknowledgements(p._id));
    expect(r.acknowledged.map((x: any) => x.employeeId)).toEqual([essEmpId]);
    expect(r.pending.map((x: any) => x.employeeId)).toContain(managerEmpId);
    expect(r.summary).toEqual({ applicable: r.acknowledged.length + r.pending.length, acknowledged: 1, pending: r.pending.length });
    expect(r.acknowledged[0]).toMatchObject({ employeeCode: 'RHA-042', acknowledgedAt: expect.any(String) });
    for (const role of ['ESS', 'MANAGER', 'FINANCE'] as RoleKey[]) expect((await (await as(role)).policies.acknowledgements(p._id)).status(), role).toBe(403);
    expect((await (await as('AUDITOR')).policies.acknowledgements(p._id)).status(), 'auditors can read it').toBe(200);
  });

  test('POL-06 | HR | Revise policy: the new version archives the old one and employees are asked to re-acknowledge', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const ess = await as('ESS');
    const v1 = await published(hr, admin);
    await ess.policies.acknowledge(v1._id);
    const draft = await hr.policies.newVersion(v1._id, { content: 'Three remote days a week. (QA v2)', changeNote: 'QA: more remote days' });
    expect(draft.status(), await draft.text()).toBe(201);
    const v2 = (await body(draft)).policy;
    expect(v2).toMatchObject({ version: 'v2', versionNo: 2, status: 'DRAFT', previousVersionId: v1._id, policyGroupId: v1.policyGroupId });
    expect((await hr.policies.newVersion(v1._id, { content: 'x' })).status(), 'one draft version at a time').toBe(409);
    await hr.policies.submit(v2._id);
    const pub = await body(await admin.policies.approve(v2._id));
    expect(pub.archived).toEqual([v1._id]);
    expect((await body(await hr.policies.one(v1._id))).policy).toMatchObject({ status: 'ARCHIVED', supersededBy: v2._id });
    const mine = ((await body(await ess.policies.list())).policies as any[]);
    expect(mine.find((x) => x._id === v2._id)).toMatchObject({ acknowledged: false });
    expect(mine.some((x) => x._id === v1._id), 'archived version hidden from employees').toBeFalsy();
    expect(await notified(ess, /Updated policy: please acknowledge again/, `${v2.title} (v2)`)).toBeTruthy();
  });

  test('POL-07 | ESS | View draft / archived policy via URL: access is denied and logged', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const ess = await as('ESS');
    const draft = (await body(await hr.policies.create(policyData(), files.pdf()))).policy;
    const v1 = await published(hr, admin);
    const v2 = (await body(await hr.policies.newVersion(v1._id, { content: 'QA v2' }))).policy;
    await hr.policies.submit(v2._id); await admin.policies.approve(v2._id);
    for (const id of [draft._id, v1._id]) {
      const res = await ess.policies.one(id);
      expect(res.status()).toBe(403);
      expect(await err(res)).toBe('Access denied: this policy is not published for you.');
    }
    expect((await ess.policies.file(draft._id)).status(), 'the draft file cannot be opened').toBe(403);
    expect(await auditFor(await as('SUPER_ADMIN'), draft._id, 'POLICY_ACCESS_DENIED')).not.toHaveLength(0);
  });

  test('POL-08 | HR | Download / print restriction: a view-only policy can be viewed but not downloaded by employees', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const ess = await as('ESS');
    const p = await published(hr, admin, { viewOnly: true }, files.pdf('view-only.pdf'));
    expect(p.viewOnly).toBe(true);
    const mine = ((await body(await ess.policies.list())).policies as any[]).find((x) => x._id === p._id);
    expect(mine.fileUrl, 'no direct file link for employees').toBeUndefined();
    const view = await ess.policies.file(p._id, false);
    expect(view.status()).toBe(200);
    expect(view.headers()['content-disposition'] || 'inline').toMatch(/^inline/);
    const dl = await ess.policies.file(p._id, true);
    expect(dl.status()).toBe(403);
    expect(await err(dl)).toBe('This policy is view-only; downloading is not allowed.');
    expect(await auditFor(await as('SUPER_ADMIN'), p._id, 'POLICY_DOWNLOAD_BLOCKED')).not.toHaveLength(0);
  });

  test('POL-C01 | SoD (High) | Same person drafts AND approves / publishes policy: a second approval is required', async ({ as }) => {
    const hr = await as('HR'); const hr2 = await as('HR2');
    const p = (await body(await hr.policies.create(policyData()))).policy;
    expect((await hr.policies.approve(p._id)).status(), 'cannot approve an unsubmitted draft').toBe(400);
    await hr.policies.submit(p._id);
    const self = await hr.policies.approve(p._id);
    expect(self.status()).toBe(403);
    expect(await err(self)).toBe('A second person must approve: you drafted this policy.');
    expect((await body(await hr.policies.one(p._id))).policy.canApprove).toBeFalsy();
    expect((await body(await hr2.policies.approve(p._id))).policy.status).toBe('PUBLISHED');
  });

  test('POL-C02 | SoD (High) | Editing a published policy without new version: a new version is required; published policies are not deleted', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN');
    const p = await published(hr, admin);
    const edit = await hr.policies.edit(p._id, { content: 'Silently changed' });
    expect(edit.status()).toBe(409);
    expect(await err(edit)).toBe('A published (or submitted) policy cannot be edited. Create a new version instead.');
    const del = await admin.policies.remove(p._id);
    expect(del.status()).toBe(409);
    expect(await err(del)).toBe('Published and archived policies are kept for compliance; only drafts can be deleted.');
    expect((await body(await hr.policies.one(p._id))).policy.content).toBe(p.content);
  });

  test('POL-C03 | SoD (High) | Deleting / editing acknowledgement records: HR and Admin cannot change them', async ({ as }) => {
    const hr = await as('HR'); const admin = await as('ADMIN'); const sa = await as('SUPER_ADMIN');
    const p = await published(hr, admin);
    const ack = (await body(await (await as('ESS')).policies.acknowledge(p._id))).acknowledgement;
    for (const api of [hr, admin, sa]) {
      for (const res of [await api.policies.editAck(p._id, ack._id), await api.policies.deleteAck(p._id, ack._id)]) {
        expect(res.status()).toBe(403);
        expect(await err(res)).toBe('Acknowledgement records are permanent compliance evidence and cannot be edited or deleted.');
      }
    }
    expect((await body(await hr.policies.acknowledgements(p._id))).acknowledged[0].acknowledgedAt).toBe(ack.acknowledgedAt);
    expect(await auditFor(sa, p._id, 'POLICY_ACK_CHANGE_BLOCKED')).toHaveLength(6);
  });
});
