/**
 * Recruitment — end-to-end journeys in the browser, each role in its own signed-in browser context.
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Recruitment".
 */
import { Browser, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/recruitment';
import { body } from '../../api';
import { candidateData, isoDate, referralData, requisitionData, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { RecruitmentPage } from '../../pages/RecruitmentPage';
import { RoleKey } from '../../utils/env';
import { Session } from '../../utils/auth';

const DEPT = 'Engineering & Technology';

test.describe('Recruitment · E2E', () => {
  /** A browser context signed in as `role`, opened on the Hiring page. Closed by `close()`. */
  async function signedIn(browser: Browser, session: Session, signInUi: (p: Page, t: string) => Promise<void>) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await signInUi(page, session.token);
    return { page, rec: new RecruitmentPage(page), close: () => ctx.close() };
  }

  test('REC-01 | Manager | Raise job requisition → REC-09 hire: requisition, Finance approval, publish, candidate, interview, feedback, offer and conversion to an employee in the browser',
    async ({ browser, as, sessionOf, signInUi }) => {
      test.setTimeout(240_000);
      const sessions = Object.fromEntries(await Promise.all((['MANAGER', 'FINANCE', 'HR'] as RoleKey[]).map(async (r) => [r, await sessionOf(r)]))) as Record<string, Session>;
      const hrApi = await as('HR');
      // The position is a designation from the master (what "+ New" in the requisition form creates), so it carries into Core HR.
      const title = `QA Automation Engineer ${uid()}`;
      expect((await hrApi.org.createDesignation({ title, level: 'L3 - Senior', department: DEPT })).status(), 'designation for the requisition').toBe(201);
      const req = requisitionData({ title, positions: 1, budgetMin: 900000, budgetMax: 1400000 });
      const cand = candidateData('');
      const ctc = 1300000;
      let employeeId: string | undefined;

      try {
        await test.step('REC-01 Manager raises the requisition', async () => {
          const m = await signedIn(browser, sessions.MANAGER, signInUi);
          await m.rec.open('requisitions');
          const d = await m.rec.fillRequisition({ ...req, department: DEPT });
          await m.rec.button(d, 'Submit for approval').click();
          await expect(m.rec.card(title)).toContainText('Awaiting finance approval');
          await m.close();
        });

        await test.step('REC-02 Finance approves the budget', async () => {
          const f = await signedIn(browser, sessions.FINANCE, signInUi);
          await f.rec.open('requisitions');
          await f.rec.button(f.rec.card(title), 'Approve').click();
          const d = f.rec.dialog('Approve requisition');
          await f.rec.field(d, 'Comment').fill('Approved for Q1');
          await f.rec.button(d, 'Approve budget').click();
          await expect(f.rec.card(title)).toContainText('Approved · ready to publish');
          await f.close();
        });

        await test.step('REC-03 HR publishes the job and it is on the careers page', async () => {
          const h = await signedIn(browser, sessions.HR, signInUi);
          await h.rec.open('requisitions');
          await h.rec.button(h.rec.card(title), 'Publish job').click();
          const d = h.rec.dialog('Publish job');
          await h.rec.button(d, 'Publish').click();
          await expect(h.rec.card(title)).toContainText('Published');
          await h.close();
          const careers = (await body(await hrApi.recruitment.careersJobs())).jobs as any[];
          expect(careers.some((j) => j.title === title), 'public careers feed').toBe(true);
        });

        await test.step('REC-04/05 HR adds the candidate, shortlists and schedules the interview with the manager on the panel', async () => {
          const h = await signedIn(browser, sessions.HR, signInUi);
          await h.rec.open('candidates');
          const d = await h.rec.addCandidateForm({ jobLabel: `${title} — ${DEPT}`, fullName: cand.fullName, email: cand.email, phone: cand.phone, experienceYears: 5 }, files.pdf('cv.pdf'));
          await h.rec.button(d, 'Add candidate').click();
          const card = h.rec.card(cand.fullName);
          await expect(card).toContainText('Applied');
          await h.rec.button(card, 'Shortlist').click();
          await expect(card).toContainText('Shortlisted');
          await h.rec.button(card, 'Schedule interview').click();
          const s = h.rec.dialog('Schedule interview');
          await expect(s).toContainText(`${sessions.MANAGER.user.firstName} ${sessions.MANAGER.user.lastName}`);
          await h.rec.field(s, 'Meeting link *').fill('https://meet.example.test/e2e');
          await h.rec.button(s, 'Send invites').click();
          await expect(card).toContainText('Interviewing');
          await h.close();
        });

        await test.step('REC-06 The manager gives locked feedback from My Interviews', async () => {
          const m = await signedIn(browser, sessions.MANAGER, signInUi);
          await m.rec.open('interviews');
          const row = m.rec.interviewCard(cand.fullName);
          await m.rec.button(row, 'Give feedback').click();
          const d = m.rec.dialog('Interview feedback');
          await d.getByRole('radio', { name: '4' }).click();
          await m.rec.field(d, 'Comments *').fill('Good depth in API and UI automation.');
          await m.rec.button(d, 'Submit & lock').click();
          await expect(row).toContainText('Feedback submitted');
          await m.close();
        });

        await test.step('REC-08 HR generates an offer within the band and records the acceptance', async () => {
          const h = await signedIn(browser, sessions.HR, signInUi);
          await h.rec.open('candidates');
          const card = h.rec.card(cand.fullName);
          await h.rec.button(card, 'Generate offer').click();
          const d = h.rec.dialog('Generate offer letter');
          await h.rec.field(d, 'Annual CTC (₹) *').fill(String(ctc));
          await h.rec.field(d, 'Date of joining *').fill(isoDate(30));
          await h.rec.field(d, 'Offer valid till *').fill(isoDate(7));
          await h.rec.button(d, 'Generate & e-mail offer').click();
          await expect(card).toContainText('Offered');
          h.page.once('dialog', (confirm) => {
            expect(confirm.message()).toBe(`Record that ${cand.fullName} has accepted the offer?`);
            void confirm.accept();
          });
          await h.rec.button(card, 'Offer accepted').click();
          await expect(h.rec.notice.filter({ hasText: 'Offer marked as accepted.' })).toBeVisible();
          await h.close();
        });

        await test.step('REC-09 HR converts the candidate to an employee without re-entering data', async () => {
          const h = await signedIn(browser, sessions.HR, signInUi);
          await h.rec.open('candidates');
          await h.rec.button(h.rec.card(cand.fullName), 'Convert to employee').click();
          const d = h.rec.dialog('Convert to employee');
          await expect(h.rec.field(d, 'Designation *')).toHaveValue(title);
          // The form checks the suggested employee code on the server; Submit is refused until that finishes.
          await expect(d.getByText(/is available/)).toBeVisible();
          await d.getByRole('button', { name: 'Submit', exact: true }).click();
          const done = h.page.getByRole('dialog', { name: 'Employee created' });
          await expect(done).toContainText(/was added with login ID/);
          await h.close();
        });

        await test.step('The new employee is in Core HR with the candidate and offer data', async () => {
          const hired = ((await body(await hrApi.recruitment.candidates({ includeArchived: '1' }))).candidates as any[]).find((c) => c.email === cand.email);
          expect(hired).toMatchObject({ stage: 'HIRED' });
          employeeId = hired.employeeId;
          const emp = (await body(await hrApi.employees.getById(hired.employeeId))).employee;
          expect(emp).toMatchObject({ personalEmail: cand.email, phone: cand.phone, department: DEPT, designation: title, annualSalary: ctc, joiningDate: isoDate(30) });
          expect(emp.reportingManagerId, 'reports to the hiring manager').toBe(sessions.MANAGER.user.employee!._id);
        });
      } finally {
        if (employeeId) await (await as('ADMIN')).employees.setStatus(employeeId, 'INACTIVE', false).catch(() => undefined);
      }
    });

  test('REC-10 | ESS | Submit referral → REC-C04: the employee refers, HR moves it into the pipeline and interviews, the referrer sees only the status',
    async ({ browser, as, sessionOf, signInUi, managerEmpId }) => {
      const data = referralData();
      const ess = await sessionOf('ESS');
      const hrApi = await as('HR');

      await test.step('ESS submits the referral', async () => {
        const e = await signedIn(browser, ess, signInUi);
        await e.rec.open('referrals');
        await e.rec.referCandidate.click();
        const d = e.rec.dialog('Refer a candidate');
        await e.rec.field(d, 'Candidate name *').fill(data.fullName);
        await e.rec.field(d, 'City *').fill(data.city);
        await e.rec.field(d, 'E-mail *').fill(data.email);
        await e.rec.field(d, 'Years of experience *').fill(data.experienceYears);
        await d.getByLabel('Resume').setInputFiles(files.pdf('referral.pdf'));
        await e.rec.button(d, 'Submit referral').click();
        await expect(e.rec.card(data.fullName)).toContainText('Submitted');
        await e.close();
      });

      await test.step('HR moves it into the pipeline from the Referrals list', async () => {
        const h = await signedIn(browser, await sessionOf('HR'), signInUi);
        await h.rec.open('referrals');
        const card = h.rec.card(data.fullName);
        await expect(card).toContainText(`Referred by ${ess.user.firstName} ${ess.user.lastName}`);
        await h.rec.button(card, 'Move to pipeline').click();
        await expect(h.rec.notice.filter({ hasText: `${data.fullName} moved into the candidate pipeline.` })).toBeVisible();
        await h.close();
      });

      await test.step('The candidate is interviewed and gets feedback (API)', async () => {
        const cand = ((await body(await hrApi.recruitment.candidates())).candidates as any[]).find((c) => c.email === data.email);
        expect(cand, 'candidate created from the referral').toMatchObject({ source: 'REFERRAL' });
        await hrApi.recruitment.shortlist(cand._id).catch(() => undefined);
        expect((await hrApi.recruitment.scheduleInterview(cand._id, { date: isoDate(3), time: '15:00', mode: 'VIDEO', locationOrLink: 'https://meet.example.test/ref', panel: [managerEmpId] })).status()).toBe(200);
        expect((await (await as('MANAGER')).recruitment.panelFeedback(cand._id, 1, { rating: 3, comments: 'Private evaluation for HR only.', recommendation: 'HIRE' })).status()).toBe(200);
      });

      await test.step('The referrer sees the new status and nothing from the evaluation', async () => {
        const e = await signedIn(browser, ess, signInUi);
        await e.rec.open('referrals');
        const card = e.rec.card(data.fullName);
        await expect(card).toContainText('Shortlisted');
        await expect(e.page.getByText('Private evaluation for HR only.')).toHaveCount(0);
        await expect(card).not.toContainText('Round 1');
        await e.close();
      });

      // cleanup: archive the candidate this journey created
      const cand = ((await body(await hrApi.recruitment.candidates())).candidates as any[]).find((c) => c.email === data.email);
      if (cand) await hrApi.recruitment.reject(cand._id, 'QA automation cleanup');
    });
});
