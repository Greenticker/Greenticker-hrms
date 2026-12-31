/**
 * Help Desk — API tests. Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Help Desk" (HD-01 … HD-10, HD-C01 … HD-C03).
 *
 * Queues: HR → HR team, Payroll → Finance, IT / Admin → admins, POSH / grievance → the Internal Complaints Committee (ICC).
 */
import { test, expect } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { auditFor, notified } from '../../utils/checks';
import { RoleKey } from '../../utils/env';

const err = async (res: { json(): Promise<any> }) => String((await res.json()).error || '');
async function raise(api: Api, category: string, extra: Record<string, string> = {}) {
  const res = await api.helpdesk.raise({ category, subject: `QA ${category} ticket ${uid()}`, description: 'Raised by QA automation.', priority: 'MEDIUM', ...extra });
  expect(res.status(), await res.text()).toBe(201);
  return (await body(res)).ticket;
}

test.describe('Help Desk · API', () => {
  test('HD-01 | ESS | Raise ticket: each category gets a ticket number and an acknowledgement; attachments are kept', async ({ as }) => {
    const ess = await as('ESS');
    for (const [category, queue] of [['PAYROLL', 'FINANCE'], ['IT', 'IT_ADMIN'], ['HR', 'HR'], ['ADMIN', 'IT_ADMIN']]) {
      const res = await ess.helpdesk.raise({ category, subject: `QA ${category} ${uid()}`, description: 'QA description', priority: 'LOW' }, files.pdf('screenshot.pdf'));
      expect(res.status(), await res.text()).toBe(201);
      const b = await body(res);
      expect(b.ticket).toMatchObject({ status: 'OPEN', category, queue, confidential: false, attachment: { fileName: 'screenshot.pdf' } });
      expect(b.ticket.ticketNumber).toMatch(new RegExp(`^${queue.slice(0, 2)}-TKT-\\d+$`));
      expect(b.acknowledgement).toBe(`Ticket ${b.ticket.ticketNumber} logged and routed to the ${queue.replace('_', '/')} team.`);
      expect(await notified(ess, /Ticket raised/, b.ticket.ticketNumber)).toBeTruthy();
      expect((await ess.helpdesk.attachment(b.ticket._id)).status()).toBe(200);
    }
    expect(await err(await ess.helpdesk.raise({ category: 'SPORTS', subject: 'x', description: 'x' }))).toMatch(/^Category must be one of /);
    expect(await err(await ess.helpdesk.raise({ category: 'IT', subject: '', description: '' }))).toBe('Subject and description are required.');
    expect(await err(await ess.helpdesk.raise({ category: 'IT', subject: 'x', description: 'x', priority: 'URGENT' }))).toBe('Priority must be HIGH, MEDIUM or LOW.');
  });

  test('HD-02 | Admin | Auto routing: each category lands in the right team queue', async ({ as }) => {
    const ess = await as('ESS');
    const routes: [string, RoleKey][] = [['HR', 'HR'], ['LEAVE', 'HR'], ['PAYROLL', 'FINANCE'], ['REIMBURSEMENT', 'FINANCE'], ['ACCOUNTS', 'ACCOUNTS'], ['IT', 'ADMIN'], ['FACILITIES', 'ADMIN']];
    for (const [category, team] of routes) {
      const t = await raise(ess, category);
      const queue = ((await body(await (await as(team)).helpdesk.tickets('queue'))).tickets as any[]).map((x) => x._id);
      expect(queue, `${category} → ${team} queue`).toContain(t._id);
      for (const other of (['HR', 'FINANCE', 'ACCOUNTS', 'ADMIN'] as RoleKey[]).filter((r) => r !== team)) {
        const theirs = ((await body(await (await as(other)).helpdesk.tickets('queue'))).tickets as any[]).map((x) => x._id);
        expect(theirs, `${category} not in the ${other} queue`).not.toContain(t._id);
      }
    }
  });

  test('HD-03 | ESS | View own tickets: My Tickets shows only own tickets', async ({ as, sessionOf }) => {
    const ess = await as('ESS');
    await raise(ess, 'GENERAL');
    const me = (await sessionOf('ESS')).user;
    const mine = (await body(await ess.helpdesk.tickets('mine'))).tickets as any[];
    expect(mine.length).toBeGreaterThan(0);
    for (const t of mine) expect(t.raisedByUserId === me.id || t.employeeId === me.employee!._id, t.ticketNumber).toBeTruthy();
    const all = (await body(await ess.helpdesk.tickets())).tickets as any[];
    expect(all.map((t) => t._id).sort()).toEqual(mine.map((t) => t._id).sort());
  });

  test('HD-04 | ESS | View others\' tickets: opening another employee\'s ticket by id or number is denied and logged', async ({ as }) => {
    const mgr = await as('MANAGER'); const ess = await as('ESS');
    const t = await raise(mgr, 'PAYROLL');
    for (const ref of [t._id, t.ticketNumber]) {
      const res = await ess.helpdesk.ticket(ref);
      expect(res.status()).toBe(403);
      expect(await err(res)).toBe("Access denied: you can only see your own tickets or your team's queue.");
    }
    expect((await ess.helpdesk.comment(t._id, 'hi')).status()).toBe(403);
    expect(await auditFor(await as('SUPER_ADMIN'), t._id, 'TICKET_ACCESS_DENIED')).not.toHaveLength(0);
  });

  test('HD-05 | HR | Agent queue visibility: an HR agent sees only HR-category tickets (not IT / Finance)', async ({ as }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const it = await raise(ess, 'IT'); const pay = await raise(ess, 'PAYROLL');
    const queue = (await body(await hr.helpdesk.tickets())).tickets as any[];
    for (const t of queue.filter((x) => x.raisedByUserId !== 'usr_hr_01')) expect(['HR', 'ICC'], `${t.ticketNumber} (${t.category})`).toContain(t.queue);
    for (const t of [it, pay]) expect((await hr.helpdesk.ticket(t._id)).status(), t.category).toBe(403);
  });

  test('HD-06 | HR | Internal notes: an internal note is hidden from the employee', async ({ as }) => {
    const ess = await as('ESS'); const hr = await as('HR');
    const t = await raise(ess, 'DOCUMENTS');
    expect((await ess.helpdesk.comment(t._id, 'note', true)).status(), 'employees cannot add internal notes').toBe(403);
    await hr.helpdesk.comment(t._id, 'QA internal: check with payroll first', true);
    await hr.helpdesk.comment(t._id, 'QA reply: we are on it');
    const agentView = (await body(await hr.helpdesk.ticket(t._id))).ticket;
    expect(agentView.comments.map((c: any) => c.text)).toEqual(['QA internal: check with payroll first', 'QA reply: we are on it']);
    expect(agentView.status).toBe('IN_PROGRESS');
    const empView = (await body(await ess.helpdesk.ticket(t._id))).ticket;
    expect(empView.comments.map((c: any) => c.text)).toEqual(['QA reply: we are on it']);
    expect(JSON.stringify(empView)).not.toContain('check with payroll first');
    expect(await notified(ess, /Reply on your ticket/, t.ticketNumber)).toBeTruthy();
  });

  test('HD-07 | Admin | SLA and escalation: an unattended ticket past its SLA is escalated and the breach recorded', async ({ as }) => {
    const sa = await as('SUPER_ADMIN'); const ess = await as('ESS'); const admin = await as('ADMIN');
    const before = (await body(await sa.helpdesk.settings())).settings.slaHours;
    expect((await admin.helpdesk.saveSettings({ slaHours: { LOW: 0 } })).status(), 'only Super Admin configures SLAs').toBe(403);
    expect((await sa.helpdesk.saveSettings({ slaHours: { LOW: 0 } })).ok()).toBeTruthy();
    try {
      const t = await raise(ess, 'FACILITIES', { priority: 'LOW' });
      await expect.poll(async () => (await body(await admin.helpdesk.runEscalations())).escalated as string[], { timeout: 10_000 }).toContain(t.ticketNumber);
      const v = (await body(await admin.helpdesk.ticket(t._id))).ticket;
      expect(v).toMatchObject({ slaBreached: true });
      expect(v.escalationLevel).toBeGreaterThanOrEqual(1);
      expect(v.history.map((h: any) => h.action)).toContain('ESCALATED_L1');
      expect(await notified(sa, /Ticket SLA breached/, t.ticketNumber)).toBeTruthy();
    } finally {
      await sa.helpdesk.saveSettings({ slaHours: before });
    }
  });

  test('HD-08 | ESS | Reopen / close and rate: status and rating are saved', async ({ as }) => {
    const ess = await as('ESS'); const fin = await as('FINANCE');
    const t = await raise(ess, 'TAX');
    expect(await err(await fin.helpdesk.resolve(t._id, ''))).toBe('Write the resolution.');
    await fin.helpdesk.resolve(t._id, 'QA: Form 16 re-issued');
    expect(await notified(ess, /Ticket resolved/, t.ticketNumber)).toBeTruthy();
    expect(await err(await ess.helpdesk.reopen(t._id, ''))).toBe('Say why you are reopening it.');
    expect((await body(await ess.helpdesk.reopen(t._id, 'QA: still wrong PAN'))).ticket.status).toBe('REOPENED');
    expect((await ess.helpdesk.close(t._id, 5)).status(), 'only resolved tickets close').toBe(409);
    await fin.helpdesk.resolve(t._id, 'QA: corrected PAN');
    expect(await err(await ess.helpdesk.close(t._id, 6))).toBe('Rate the support from 1 to 5.');
    expect((await fin.helpdesk.close(t._id, 5)).status(), 'only the raiser closes').toBe(403);
    const closed = (await body(await ess.helpdesk.close(t._id, 4, 'QA: good'))).ticket;
    expect(closed).toMatchObject({ status: 'CLOSED', rating: 4, feedback: 'QA: good' });
    expect(closed.history.map((h: any) => h.action)).toEqual(['CREATED', 'RESOLVED', 'REOPENED', 'RESOLVED', 'CLOSED']);
    expect((await ess.helpdesk.comment(t._id, 'more')).status()).toBe(409);
  });

  test('HD-09 | ESS | Confidential grievance / POSH: only the ICC sees the complaint', async ({ as }) => {
    const ess = await as('ESS');
    const t = await raise(ess, 'POSH', { description: 'QA confidential complaint text' });
    expect(t).toMatchObject({ queue: 'ICC', confidential: true });
    const icc = ((await body(await (await as('SUPER_ADMIN')).helpdesk.settings())).settings.iccMembers as any[]).map((m) => m.userId);
    expect(icc.length).toBeGreaterThan(0);
    const tokens = await Promise.all((['SUPER_ADMIN', 'ADMIN', 'HR', 'HR2', 'MANAGER', 'FINANCE', 'ACCOUNTS', 'AUDITOR'] as RoleKey[]).map(async (r) => [r, await as(r)] as const));
    const { sessionFor } = await import('../../utils/auth');
    for (const [role, api] of tokens) {
      const isIcc = icc.includes((await sessionFor(role)).user.id);
      const res = await api.helpdesk.ticket(t._id);
      expect(res.status(), `${role}${isIcc ? ' (ICC member)' : ''}`).toBe(isIcc ? 200 : 403);
      const listed = ((await body(await api.helpdesk.tickets())).tickets as any[]).some((x) => x._id === t._id);
      expect(listed, `${role} list`).toBe(isIcc);
    }
  });

  test('HD-10 | Super Admin | Ticket history edit: editing or deleting the ticket or its conversation is not allowed and is logged', async ({ as }) => {
    const ess = await as('ESS'); const hr = await as('HR'); const sa = await as('SUPER_ADMIN');
    const t = await raise(ess, 'HR');
    const c = (await body(await hr.helpdesk.comment(t._id, 'QA reply'))).ticket.comments[0];
    for (const res of [await sa.helpdesk.editTicket(t._id), await sa.helpdesk.deleteTicket(t._id), await sa.helpdesk.editComment(t._id, c._id), await sa.helpdesk.deleteComment(t._id, c._id)]) {
      expect(res.status()).toBe(403);
      expect(await err(res)).toBe('Ticket history cannot be edited or deleted. Add a new comment instead.');
    }
    expect(await auditFor(sa, t._id, 'TICKET_HISTORY_EDIT_BLOCKED')).toHaveLength(4);
    expect((await body(await hr.helpdesk.ticket(t._id))).ticket.comments[0].text).toBe('QA reply');
  });

  test('HD-C01 | SoD (High) | Agent resolves / closes own ticket: the ticket is assigned to another agent', async ({ as }) => {
    const hr = await as('HR');
    const t = await raise(hr, 'LEAVE');
    expect(t.assignedTo).toBeTruthy();
    expect(t.history.map((h: any) => h.action)).toContain('ASSIGNED_AWAY_FROM_RAISER');
    expect(t.canResolve).toBeFalsy();
    const res = await hr.helpdesk.resolve(t._id, 'QA self-resolve');
    expect(res.status()).toBe(403);
    expect(await err(res)).toBe('You cannot resolve your own ticket; another agent must handle it.');
  });

  test('HD-C02 | SoD (High) | Agents of other teams see confidential (payroll / POSH) tickets: an IT agent finds none', async ({ as }) => {
    const ess = await as('ESS'); const it = await as('ADMIN');
    const pay = await raise(ess, 'PAYROLL'); const posh = await raise(ess, 'GRIEVANCE');
    const visible = (await body(await it.helpdesk.tickets('auto', 'ALL'))).tickets as any[];
    expect(visible.filter((t) => ['FINANCE', 'ICC'].includes(t.queue) && t.raisedByUserId !== 'usr_admin_01')).toHaveLength(0);
    for (const t of [pay, posh]) expect((await it.helpdesk.ticket(t._id)).status()).toBe(403);
  });

  test('HD-C03 | SoD (High) | Editing / deleting ticket history: Admin cannot change it', async ({ as }) => {
    const admin = await as('ADMIN');
    const t = await raise(await as('ESS'), 'IT');
    for (const res of [await admin.helpdesk.editTicket(t._id), await admin.helpdesk.deleteTicket(t._id)]) expect(res.status()).toBe(403);
    expect((await body(await admin.helpdesk.ticket(t._id))).ticket.subject).toBe(t.subject);
  });
});
