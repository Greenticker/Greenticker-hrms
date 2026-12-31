/**
 * Recruitment — UI tests (browser). Data is prepared through the API; the browser checks what each role can see and do.
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Recruitment".
 */
import { test, expect, BAND } from '../../fixtures/recruitment';
import { body } from '../../api';
import { candidateData, isoDate, offerData, referralData, requisitionData, uid } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { RecruitmentPage } from '../../pages/RecruitmentPage';
import { Session } from '../../utils/auth';

const fullName = (s: Session) => `${s.user.firstName} ${s.user.lastName}`;
const DEPT = 'Engineering & Technology';

test.describe('Recruitment · UI', () => {
  // ---------------------------------------------------------------- REC-01
  test('REC-01 | Manager | Raise job requisition: the manager submits position, count, budget and JD and it waits for Finance approval', async ({ page, sessionOf, signInUi }) => {
    const mgr = await sessionOf('MANAGER');
    await signInUi(page, mgr.token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    const data = requisitionData();
    const d = await rec.fillRequisition({ ...data, department: DEPT });
    await rec.button(d, 'Submit for approval').click();
    await expect(d).toBeHidden();
    await expect(rec.notice.filter({ hasText: 'sent to Finance for budget approval' })).toBeVisible();
    const card = rec.card(data.title);
    await expect(card).toContainText('Awaiting finance approval');
    await expect(card).toContainText(`${DEPT} · 2 positions`);
    await expect(card).toContainText(/8,00,000.*12,00,000/);
    await expect(card).toContainText(`Raised by ${fullName(mgr)}`);
  });

  test('REC-01 | Manager | Raise job requisition: a JD shorter than 20 characters is refused with a message and the form stays open', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('MANAGER')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    const data = requisitionData({ description: 'Too short' });
    const d = await rec.fillRequisition({ ...data, department: DEPT });
    await rec.button(d, 'Submit for approval').click();
    await expect(rec.errors(d)).toContainText('Job description is required (at least 20 characters).');
    await expect(d).toBeVisible();
    await expect(rec.card(data.title)).toHaveCount(0);
  });

  // ---------------------------------------------------------------- REC-02
  test('REC-02 | Finance | Approve requisition budget: Finance approves with a comment and the card shows the decision', async ({ page, sessionOf, signInUi, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const fin = await sessionOf('FINANCE');
    await signInUi(page, fin.token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    await rec.button(rec.card(r.title), 'Approve').click();
    const d = rec.dialog('Approve requisition');
    await expect(d).toContainText('The requester is notified of your decision and comment.');
    await rec.field(d, 'Comment').fill('Fits the hiring plan');
    await rec.button(d, 'Approve budget').click();
    await expect(rec.notice.filter({ hasText: `Requisition approved. ${r.requestedByName} has been notified.` })).toBeVisible();
    const card = rec.card(r.title);
    await expect(card).toContainText('Approved · ready to publish');
    await expect(card).toContainText(`Approved by ${fullName(fin)}: "Fits the hiring plan"`);
    await expect(rec.button(card, 'Approve')).toHaveCount(0);
  });

  test('REC-02 | Finance | Approve requisition budget: rejecting needs a comment; with one the card shows Rejected', async ({ page, sessionOf, signInUi, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    await signInUi(page, (await sessionOf('FINANCE')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    await rec.button(rec.card(r.title), 'Reject').click();
    const d = rec.dialog('Reject requisition');
    const comment = rec.field(d, 'Comment (required) *');
    await expect(comment).toHaveAttribute('required', '');
    await rec.button(d, 'Reject').click();
    await expect(d, 'empty comment blocks the submit').toBeVisible();
    await comment.fill('No budget this quarter');
    await rec.button(d, 'Reject').click();
    await expect(d).toBeHidden();
    await expect(rec.card(r.title)).toContainText('Rejected by');
    await expect(rec.card(r.title)).toContainText('"No budget this quarter"');
  });

  // ---------------------------------------------------------------- REC-03
  test('REC-03 | HR | Publish job: HR publishes an approved requisition to chosen channels and it shows as Published', async ({ page, sessionOf, signInUi, approvedRequisition }) => {
    const r = await approvedRequisition();
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    await rec.button(rec.card(r.title), 'Publish job').click();
    const d = rec.dialog('Publish job');
    for (const ch of ['Company careers page', 'LinkedIn', 'Naukri', 'Indeed', 'Internal job board']) await expect(d.getByLabel(ch)).toBeVisible();
    await expect(d.getByLabel('Company careers page')).toBeChecked();
    await d.getByLabel('Internal job board').check();
    await rec.button(d, 'Publish').click();
    await expect(rec.notice.filter({ hasText: `"${r.title}" published to 2 channel(s). It is now open for candidates.` })).toBeVisible();
    const card = rec.card(r.title);
    await expect(card).toContainText('Published');
    await expect(rec.button(card, 'Close job')).toBeVisible();
    await expect(rec.button(card, 'Publish job')).toHaveCount(0);
  });

  test('REC-03 | HR | Publish job: a requisition still waiting for approval has no Publish button', async ({ page, sessionOf, signInUi, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    const card = rec.card(r.title);
    await expect(card).toContainText('Awaiting finance approval');
    await expect(rec.button(card, 'Publish job')).toHaveCount(0);
    await expect(rec.button(card, 'Approve'), 'HR is not an approver').toHaveCount(0);
  });

  // ---------------------------------------------------------------- REC-04
  test('REC-04 | HR | Add / parse candidate: HR adds a candidate with a resume through the form', async ({ page, sessionOf, signInUi, as, job }) => {
    const j = await job();
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    const data = candidateData(j._id);
    const d = await rec.addCandidateForm({ jobLabel: `${j.title} — ${j.department}`, fullName: data.fullName, email: data.email, phone: data.phone, experienceYears: 4 }, files.pdf('cv.pdf'));
    await rec.button(d, 'Add candidate').click();
    await expect(d).toBeHidden();
    await expect(rec.notice.filter({ hasText: `${data.fullName} added to ${j.title}.` })).toBeVisible();
    const card = rec.card(data.fullName);
    await expect(card).toContainText('Applied');
    await expect(card).toContainText('via resume upload');
    await expect(card).toContainText(data.email);
    await expect(rec.button(card, 'Resume')).toBeVisible();
    // cleanup: the candidate was created by the browser, so the fixture does not know it
    const hr = await as('HR');
    const id = ((await body(await hr.recruitment.candidates({ jobId: j._id }))).candidates as any[]).find((c) => c.email === data.email)?._id;
    if (id) await hr.recruitment.reject(id, 'QA automation cleanup');
  });

  test('REC-04 | HR | Add / parse candidate: adding the same e-mail again shows the duplicate warning and creates nothing', async ({ page, sessionOf, signInUi, job, candidate }) => {
    const j = await job();
    const first = await candidate(j._id);
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    const d = await rec.addCandidateForm({ jobLabel: `${j.title} — ${j.department}`, fullName: `Someone Else ${uid()}`, email: first.email, phone: candidateData(j._id).phone });
    await rec.button(d, 'Add candidate').click();
    const dup = rec.dialog('Duplicate candidate');
    await expect(dup).toContainText('A candidate with the same email already exists. The new record was not created.');
    await expect(dup).toContainText(first.fullName);
    await rec.button(dup, 'OK').click();
    await expect(rec.card(first.fullName)).toHaveCount(1);
  });

  // ---------------------------------------------------------------- REC-05
  test('REC-05 | HR | Shortlist and schedule interview: HR shortlists, then sends invites to the candidate and the panel', async ({ page, sessionOf, signInUi, job, candidate }) => {
    const j = await job();
    const c = await candidate(j._id);
    const mgr = await sessionOf('MANAGER');
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    const card = rec.card(c.fullName);
    await rec.button(card, 'Shortlist').click();
    await expect(rec.notice.filter({ hasText: `${c.fullName} shortlisted. Schedule the interview next.` })).toBeVisible();
    await expect(card).toContainText('Shortlisted');
    await rec.button(card, 'Schedule interview').click();
    const d = rec.dialog('Schedule interview');
    await expect(d.getByText('Interview panel * (1 selected)'), 'hiring manager is on the panel by default').toBeVisible();
    await expect(d).toContainText(fullName(mgr));
    await rec.field(d, 'Date *').fill(isoDate(4));
    await rec.field(d, 'Meeting link *').fill('https://meet.example.test/qa-ui');
    await rec.button(d, 'Send invites').click();
    await expect(d).toBeHidden();
    await expect(rec.notice.filter({ hasText: `Invite with calendar entry sent to ${c.email} and 1 panel member(s)` })).toBeVisible();
    await expect(card).toContainText('Interviewing');
  });

  test('REC-05 | HR | Shortlist and schedule interview: a candidate who is not shortlisted has no Schedule button', async ({ page, sessionOf, signInUi, job, candidate }) => {
    const c = await candidate((await job())._id);
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    await expect(rec.button(rec.card(c.fullName), 'Schedule interview')).toHaveCount(0);
  });

  // ---------------------------------------------------------------- REC-06
  test('REC-06 | Manager | Give interview feedback: the manager submits rating and comments from My Interviews and it locks', async ({ page, sessionOf, signInUi, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    await signInUi(page, (await sessionOf('MANAGER')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('interviews');
    const row = rec.interviewCard(c.fullName);
    await expect(row).toContainText('Round 1: Technical Interview');
    await rec.button(row, 'Give feedback').click();
    const d = rec.dialog('Interview feedback');
    await expect(d).toContainText('Feedback is locked once submitted and cannot be edited.');
    await d.getByRole('radio', { name: '5' }).click();
    await rec.field(d, 'Recommendation *').selectOption('STRONG_HIRE');
    await rec.field(d, 'Comments *').fill('Excellent automation design skills.');
    await rec.button(d, 'Submit & lock').click();
    await expect(rec.notice.filter({ hasText: 'Feedback submitted. It is now locked and shared with HR.' })).toBeVisible();
    await expect(row).toContainText('Feedback submitted');
    await expect(row).toContainText('Your feedback (5/5, strong hire): Excellent automation design skills.');
    await expect(rec.button(row, 'Give feedback')).toHaveCount(0);
  });

  test('REC-06 | Manager | Give interview feedback: comments under 10 characters are not accepted', async ({ page, sessionOf, signInUi, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    await signInUi(page, (await sessionOf('MANAGER')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('interviews');
    await rec.button(rec.interviewCard(c.fullName), 'Give feedback').click();
    const d = rec.dialog('Interview feedback');
    await expect(rec.field(d, 'Comments *')).toHaveAttribute('minlength', '10');
    await rec.field(d, 'Comments *').fill('ok');
    await rec.button(d, 'Submit & lock').click();
    await expect(d).toBeVisible();
    expect(await rec.field(d, 'Comments *').evaluate((el: HTMLTextAreaElement) => el.validity.valid)).toBe(false);
  });

  // ---------------------------------------------------------------- REC-07
  test("REC-07 | Manager | View other requisitions' candidates: the manager's candidate list shows own candidates only", async ({ page, sessionOf, signInUi, job, candidate, otherEmpId }) => {
    const mine = await candidate((await job())._id);
    const theirs = await candidate((await job({ hiringManagerId: otherEmpId }))._id);
    await signInUi(page, (await sessionOf('MANAGER')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    await expect(rec.card(mine.fullName)).toBeVisible();
    await expect(rec.card(theirs.fullName)).toHaveCount(0);
    await rec.candidateSearch.fill(theirs.email);
    await expect(rec.card(theirs.fullName)).toHaveCount(0);
    await expect(page.getByText(theirs.email)).toHaveCount(0);
  });

  // ---------------------------------------------------------------- REC-08
  test('REC-08 | HR | Generate offer letter: a CTC within the band is generated and e-mailed', async ({ page, sessionOf, signInUi, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    const card = rec.card(c.fullName);
    await rec.button(card, 'Generate offer').click();
    const d = rec.dialog('Generate offer letter');
    await expect(d).toContainText(/Approved salary band:\s*₹?8,00,000\s*–\s*₹?12,00,000/);
    await rec.field(d, 'Annual CTC (₹) *').fill(String(BAND.max));
    await rec.field(d, 'Date of joining *').fill(isoDate(30));
    await rec.field(d, 'Offer valid till *').fill(isoDate(7));
    await expect(d.getByText('Above the band maximum.')).toHaveCount(0);
    await rec.button(d, 'Generate & e-mail offer').click();
    await expect(rec.notice.filter({ hasText: `Offer v1 e-mailed` })).toBeVisible();
    await expect(card).toContainText('Offered');
    await expect(card).toContainText('Sent');
    await expect(rec.button(card, 'Offer accepted')).toBeVisible();
  });

  test('REC-08 | HR | Generate offer letter: a CTC above the band is sent for approval instead of being e-mailed', async ({ page, sessionOf, signInUi, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    const card = rec.card(c.fullName);
    await rec.button(card, 'Generate offer').click();
    const d = rec.dialog('Generate offer letter');
    await rec.field(d, 'Annual CTC (₹) *').fill(String(BAND.max + 1));
    await rec.field(d, 'Date of joining *').fill(isoDate(30));
    await rec.field(d, 'Offer valid till *').fill(isoDate(7));
    await expect(d).toContainText('Above the band maximum. The offer will go to Finance / Super Admin for approval and is e-mailed only after approval.');
    await rec.button(d, 'Send for approval').click();
    await expect(rec.notice.filter({ hasText: 'is above the salary band' })).toBeVisible();
    await expect(card).toContainText('Awaiting approval (above band)');
    await expect(rec.button(card, 'Offer accepted')).toHaveCount(0);
    await expect(rec.button(card, 'Approve offer'), 'HR cannot approve').toHaveCount(0);
  });

  // ---------------------------------------------------------------- REC-09
  test('REC-09 | HR | Convert candidate to employee: Convert to employee is offered only once the offer is accepted', async ({ page, sessionOf, signInUi, as, job, offered }) => {
    const j = await job();
    const sent = await offered(j._id);
    const accepted = await offered(j._id);
    await (await as('HR')).recruitment.respondOffer(accepted._id, 'ACCEPTED');
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    await expect(rec.button(rec.card(sent.fullName), 'Convert to employee')).toHaveCount(0);
    await rec.button(rec.card(accepted.fullName), 'Convert to employee').click();
    const d = rec.dialog('Convert to employee');
    await expect(d).toContainText(`${accepted.fullName} · offer v1 accepted`);
    // candidate data is carried over, not re-entered
    await expect(rec.field(d, 'First Name *')).toHaveValue(accepted.fullName.split(' ')[0]);
    await expect(rec.field(d, 'Personal Email Address *')).toHaveValue(accepted.email);
    await expect(rec.field(d, 'Mobile Number *')).toHaveValue(accepted.phone);
  });

  // ---------------------------------------------------------------- REC-10
  test('REC-10 | ESS | Submit referral: the employee refers a candidate and follows only its status', async ({ page, sessionOf, signInUi, job }) => {
    const j = await job();
    await signInUi(page, (await sessionOf('ESS')).token);
    const rec = new RecruitmentPage(page);
    await rec.open();
    const data = referralData();
    await rec.referCandidate.click();
    const d = rec.dialog('Refer a candidate');
    await rec.field(d, 'Candidate name *').fill(data.fullName);
    await rec.field(d, 'City *').fill(data.city);
    await rec.field(d, 'E-mail *').fill(data.email);
    await rec.field(d, 'Years of experience *').fill(data.experienceYears);
    const jobSelect = rec.field(d, 'Referring for');
    await expect(jobSelect.locator('option', { hasText: j.title }), `open job "${j.title}" is offered in "Referring for"`).toHaveCount(1);
    await jobSelect.selectOption({ label: `${j.title} — ${j.department}` });
    await d.getByLabel('Resume').setInputFiles(files.pdf('referral.pdf'));
    await rec.button(d, 'Submit referral').click();
    await expect(rec.notice.filter({ hasText: `Thanks! ${data.fullName} has been referred.` })).toBeVisible();
    await expect(rec.referrerPrivacyNote).toBeVisible();
    const card = rec.card(data.fullName);
    await expect(card).toContainText('Submitted');
    await expect(card).toContainText(`For: ${j.title}`);
    await expect(card, 'contact details stay with HR').not.toContainText(data.email);
    await expect(card.getByRole('combobox', { name: 'Referral status' })).toHaveCount(0);
  });

  test('REC-10 | ESS | Submit referral: the resume is mandatory', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('ESS')).token);
    const rec = new RecruitmentPage(page);
    await rec.open();
    const data = referralData();
    await rec.referCandidate.click();
    const d = rec.dialog('Refer a candidate');
    await rec.field(d, 'Candidate name *').fill(data.fullName);
    await rec.field(d, 'City *').fill(data.city);
    await rec.field(d, 'E-mail *').fill(data.email);
    await rec.field(d, 'Years of experience *').fill(data.experienceYears);
    await rec.button(d, 'Submit referral').click();
    await expect(d).toBeVisible();
    await expect(rec.errors(d)).toContainText(/resume/i);
  });

  // ---------------------------------------------------------------- REC-11
  test('REC-11 | ESS | Access recruitment pipeline: the Hiring menu offers only Refer', async ({ page, sessionOf, signInUi }) => {
    await signInUi(page, (await sessionOf('ESS')).token);
    const rec = new RecruitmentPage(page);
    await rec.open();
    await expect(await rec.hiringMenu()).toHaveText(['Refer']);
  });

  for (const tab of ['candidates', 'requisitions', 'approvals', 'interviews'] as const) {
    test(`REC-11 | ESS | Access recruitment pipeline: opening #/recruitment/${tab} by URL shows only the employee's referrals`, async ({ page, sessionOf, signInUi }) => {
      await signInUi(page, (await sessionOf('ESS')).token);
      const rec = new RecruitmentPage(page);
      await rec.open(tab);
      await expect(rec.referrerPrivacyNote).toBeVisible();
      await expect(rec.candidateSearch).toHaveCount(0);
      await expect(rec.raiseRequisition).toHaveCount(0);
      await expect(rec.addCandidate).toHaveCount(0);
      await expect(page.getByText('No requisitions yet.')).toHaveCount(0);
      await expect(page.getByText('You are not on any interview panel yet.')).toHaveCount(0);
    });
  }

  // ---------------------------------------------------------------- REC-12
  test('REC-12 | HR | Reject / archive candidate: HR rejects with a reason, without e-mail, and the candidate is archived', async ({ page, sessionOf, signInUi, job, candidate }) => {
    const c = await candidate((await job())._id);
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    await rec.button(rec.card(c.fullName), 'Reject').click();
    const d = rec.dialog('Reject candidate');
    await expect(d).toContainText('kept for 180 days under the data-retention policy');
    await rec.field(d, 'Reason for rejection *').fill('Skills do not match the role');
    await d.getByLabel('E-mail the candidate a polite rejection').uncheck();
    await rec.button(d, 'Reject & archive').click();
    await expect(rec.notice.filter({ hasText: `${c.fullName} rejected and archived (kept until ${isoDate(180)}). Candidate was not e-mailed.` })).toBeVisible();
    await expect(rec.card(c.fullName), 'gone from the active pipeline').toHaveCount(0);
    await page.getByLabel('Show archived').check();
    const card = rec.card(c.fullName);
    await expect(card).toContainText(`Archived until ${isoDate(180)}`);
    await expect(card).toContainText('Rejected: Skills do not match the role');
  });

  test('REC-12 | HR | Reject / archive candidate: the reason is mandatory', async ({ page, sessionOf, signInUi, job, candidate }) => {
    const c = await candidate((await job())._id);
    await signInUi(page, (await sessionOf('HR')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('candidates');
    await rec.button(rec.card(c.fullName), 'Reject').click();
    const d = rec.dialog('Reject candidate');
    await rec.button(d, 'Reject & archive').click();
    await expect(d).toBeVisible();
    await expect(rec.card(c.fullName)).toContainText('Applied');
  });

  // ---------------------------------------------------------------- REC-C01
  test('REC-C01 | SoD (High) | Same person raises AND approves the requisition: the raiser sees no Approve button on their own requisition', async ({ page, sessionOf, signInUi, pendingRequisition }) => {
    const r = await pendingRequisition('SUPER_ADMIN');
    await signInUi(page, (await sessionOf('SUPER_ADMIN')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('requisitions');
    const card = rec.card(r.title);
    await expect(card).toContainText('Raised by you: another approver must review it');
    await expect(rec.button(card, 'Approve')).toHaveCount(0);
    await expect(rec.button(card, 'Reject')).toHaveCount(0);
  });

  // ---------------------------------------------------------------- REC-C02
  test('REC-C02 | SoD (High) | HR approves offer above salary band without Finance: only a different approver gets Approve offer', async ({ browser, sessionOf, signInUi, as, job, interviewed }) => {
    const byHr = await interviewed((await job())._id);
    await (await as('HR')).recruitment.extendOffer(byHr._id, offerData(BAND.max + 50000));
    const bySa = await interviewed((await job())._id);
    await (await as('SUPER_ADMIN')).recruitment.extendOffer(bySa._id, offerData(BAND.max + 50000));

    const look = async (role: 'HR' | 'FINANCE' | 'SUPER_ADMIN', tab: 'candidates' | 'approvals') => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await signInUi(page, (await sessionOf(role)).token);
      const rec = new RecruitmentPage(page);
      await rec.open(tab);
      return { ctx, rec };
    };
    const hr = await look('HR', 'candidates');
    await expect(hr.rec.card(byHr.fullName)).toContainText('Awaiting approval (above band)');
    await expect(hr.rec.button(hr.rec.card(byHr.fullName), 'Approve offer')).toHaveCount(0);
    await hr.ctx.close();

    const fin = await look('FINANCE', 'approvals');
    await expect(fin.rec.button(fin.rec.card(byHr.fullName), 'Approve offer')).toBeVisible();
    await expect(fin.rec.button(fin.rec.card(bySa.fullName), 'Approve offer')).toBeVisible();
    await fin.ctx.close();

    const sa = await look('SUPER_ADMIN', 'approvals');
    await expect(sa.rec.card(bySa.fullName)).toContainText('You generated this offer: another approver must approve it');
    await expect(sa.rec.button(sa.rec.card(bySa.fullName), 'Approve offer')).toHaveCount(0);
    await sa.ctx.close();
  });

  // ---------------------------------------------------------------- REC-C04
  test('REC-C04 | SoD (High) | Referrer (employee) can see evaluation of referred candidate: the referral card shows only the status', async ({ page, sessionOf, signInUi, as, job, managerEmpId }) => {
    const j = await job();
    const ess = await as('ESS');
    const hr = await as('HR');
    const data = referralData({ jobId: j._id });
    const ref = (await body(await ess.recruitment.refer(data, files.pdf()))).referral._id;
    const cand = (await body(await hr.recruitment.referralToPipeline(ref))).candidate;
    await hr.recruitment.shortlist(cand._id);
    await hr.recruitment.scheduleInterview(cand._id, { date: isoDate(3), time: '10:00', mode: 'VIDEO', locationOrLink: 'https://meet.example.test/c04', panel: [managerEmpId] });
    await (await as('MANAGER')).recruitment.panelFeedback(cand._id, 1, { rating: 1, comments: 'Secret panel evaluation text.', recommendation: 'STRONG_NO_HIRE' });

    await signInUi(page, (await sessionOf('ESS')).token);
    const rec = new RecruitmentPage(page);
    await rec.open('referrals');
    const card = rec.card(data.fullName);
    await expect(card).toContainText('Shortlisted');
    for (const hidden of ['Secret panel evaluation text.', 'Round 1', 'strong no hire', '1/5', 'meet.example.test']) await expect(card).not.toContainText(hidden);
    await expect(page.getByText('Secret panel evaluation text.')).toHaveCount(0);
    await hr.recruitment.reject(cand._id, 'QA automation cleanup');
  });
});
