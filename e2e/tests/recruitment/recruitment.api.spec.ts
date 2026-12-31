/**
 * Recruitment — API tests. Every rule in the Expected Result column is checked against the backend directly.
 * Source: HRMS_Testing_Checklist_Results_23rd Dec.xlsx, sheet "Recruitment" (REC-01 … REC-12, REC-C01 … REC-C04).
 */
import { test, expect, BAND } from '../../fixtures/recruitment';
import { Api, body } from '../../api';
import { newApiContext } from '../../utils/auth';
import { candidateData, interviewData, isoDate, offerData, referralData, requisitionData } from '../../fixtures/data';
import { files } from '../../fixtures/files';
import { RoleKey } from '../../utils/env';

/** Notifications of `api`'s user whose title matches and whose message mentions `about`. */
async function notificationsAbout(api: Api, title: RegExp, about: string): Promise<any[]> {
  const list = ((await body(await api.notifications.list())).notifications || []) as any[];
  return list.filter((n) => title.test(n.title) && String(n.message).includes(about));
}

async function auditFor(api: Api, entityId: string, action: string): Promise<any[]> {
  const res = await api.audit.logs({ entityId, action });
  expect(res.status(), 'GET /audit-logs').toBe(200);
  return ((await body(res)).logs || []) as any[];
}

test.describe('Recruitment · API', () => {
  // ---------------------------------------------------------------- REC-01
  test('REC-01 | Manager | Raise job requisition: position, count, budget and JD are saved and the requisition waits for Finance approval', async ({ as, managerEmpId }) => {
    const data = requisitionData();
    const res = await (await as('MANAGER')).recruitment.raiseRequisition(data);
    expect(res.status()).toBe(201);
    const b = await body(res);
    const r = b.requisition;
    expect(r.status).toBe('PENDING_APPROVAL');
    expect(r).toMatchObject({ title: data.title, positions: data.positions, budgetMin: data.budgetMin, budgetMax: data.budgetMax, description: data.description });
    expect(r.requestedById, 'raised by the manager').toBe(managerEmpId);
    expect(r.hiringManagerId, 'a manager raises for their own team').toBe(managerEmpId);
    expect(r.history.map((h: any) => h.action)).toEqual(['SUBMITTED']);
    expect(b.message).toMatch(/sent to Finance for budget approval/);
  });

  test('REC-01 | Manager | Raise job requisition: the Finance approver is notified and sees it in the pending queue', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const finance = await as('FINANCE');
    expect(await notificationsAbout(finance, /awaiting budget approval/, r.title), 'Finance notification').toHaveLength(1);
    const listed = ((await body(await finance.recruitment.requisitions())).requisitions as any[]).find((x) => x._id === r._id);
    expect(listed?.status).toBe('PENDING_APPROVAL');
  });

  test('REC-01 | Manager | Raise job requisition: the submission is written to the audit trail', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const logs = await auditFor(await as('SUPER_ADMIN'), r._id, 'REQUISITION_SUBMITTED');
    expect(logs).toHaveLength(1);
    expect(logs[0].details).toMatchObject({ title: r.title, positions: r.positions });
  });

  const invalid: [string, Record<string, unknown>, RegExp][] = [
    ['without a job description', { description: 'too short' }, /Job description is required/],
    ['with zero positions', { positions: 0 }, /whole number between 1 and 100/],
    ['with 101 positions', { positions: 101 }, /whole number between 1 and 100/],
    ['without a budget', { budgetMin: 0, budgetMax: 0 }, /Budget .* is required/],
    ['with a maximum budget below the minimum', { budgetMin: 1500000, budgetMax: 900000 }, /Maximum budget cannot be lower than the minimum/],
    ['without a position title', { title: '' }, /Position \/ job title is required/],
  ];
  for (const [name, change, message] of invalid) {
    test(`REC-01 | Manager | Raise job requisition: a requisition ${name} is refused (400)`, async ({ as }) => {
      const res = await (await as('MANAGER')).recruitment.raiseRequisition(requisitionData(change));
      expect(res.status()).toBe(400);
      expect(JSON.stringify(await body(res))).toMatch(message);
    });
  }

  test('REC-01 | Manager | Raise job requisition: an employee (ESS) cannot raise one (403)', async ({ as }) => {
    expect((await (await as('ESS')).recruitment.raiseRequisition(requisitionData())).status()).toBe(403);
  });

  // ---------------------------------------------------------------- REC-02
  test('REC-02 | Finance | Approve requisition budget: approving with a comment updates the status and notifies the requester and HR', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const res = await (await as('FINANCE')).recruitment.reviewRequisition(r._id, 'APPROVED', 'Budget fits the plan');
    expect(res.status()).toBe(200);
    const after = (await body(res)).requisition;
    expect(after).toMatchObject({ status: 'APPROVED', reviewNote: 'Budget fits the plan' });
    expect(after.reviewedBy).toBeTruthy();
    expect(after.history.map((h: any) => h.action)).toEqual(['SUBMITTED', 'APPROVED']);
    expect(await notificationsAbout(await as('MANAGER'), /Requisition approved/, r.title), 'requester notified').toHaveLength(1);
    expect(await notificationsAbout(await as('HR'), /ready to publish/, r.title), 'HR told it can be published').toHaveLength(1);
    expect(await auditFor(await as('SUPER_ADMIN'), r._id, 'REQUISITION_APPROVED')).toHaveLength(1);
  });

  test('REC-02 | Finance | Approve requisition budget: rejecting with a comment updates the status and the requester sees the comment', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const res = await (await as('FINANCE')).recruitment.reviewRequisition(r._id, 'REJECTED', 'No budget this quarter');
    expect(res.status()).toBe(200);
    expect((await body(res)).requisition).toMatchObject({ status: 'REJECTED', reviewNote: 'No budget this quarter' });
    const sent = await notificationsAbout(await as('MANAGER'), /Requisition rejected/, r.title);
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toContain('No budget this quarter');
  });

  test('REC-02 | Finance | Approve requisition budget: a rejection without a comment is refused (400)', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const res = await (await as('FINANCE')).recruitment.reviewRequisition(r._id, 'REJECTED');
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/comment/i);
  });

  test('REC-02 | Finance | Approve requisition budget: a requisition that is already decided cannot be reviewed again (400)', async ({ as, approvedRequisition }) => {
    const r = await approvedRequisition();
    const res = await (await as('FINANCE')).recruitment.reviewRequisition(r._id, 'REJECTED', 'Changed my mind');
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/already approved/);
  });

  for (const role of ['HR', 'MANAGER', 'ESS'] as RoleKey[]) {
    test(`REC-02 | Finance | Approve requisition budget: ${role} is not a budget approver (403)`, async ({ as, pendingRequisition }) => {
      const r = await pendingRequisition('MANAGER');
      expect((await (await as(role)).recruitment.reviewRequisition(r._id, 'APPROVED', 'x')).status()).toBe(403);
    });
  }

  // ---------------------------------------------------------------- REC-03
  test('REC-03 | HR | Publish job: an approved requisition is published to the chosen channels and becomes an open job', async ({ as, approvedRequisition }) => {
    const r = await approvedRequisition();
    const res = await (await as('HR')).recruitment.publish(r._id, ['CAREERS_PAGE', 'INTERNAL']);
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.job).toMatchObject({ requisitionId: r._id, title: r.title, status: 'OPEN', published: true, publishedChannels: ['CAREERS_PAGE', 'INTERNAL'] });
    expect(b.job).toMatchObject({ salaryBandMin: r.budgetMin, salaryBandMax: r.budgetMax });
    expect(b.requisition).toMatchObject({ status: 'PUBLISHED', jobId: b.job._id });
  });

  test('REC-03 | HR | Publish job: the published job is visible on the public careers feed without budget or manager details', async ({ as, approvedRequisition }) => {
    const r = await approvedRequisition();
    const job = (await body(await (await as('HR')).recruitment.publish(r._id, ['CAREERS_PAGE']))).job;
    const anon = await newApiContext();
    try {
      const res = await new Api(anon).recruitment.careersJobs();
      expect(res.status(), 'no sign-in needed').toBe(200);
      const pub = ((await body(res)).jobs as any[]).find((j) => j._id === job._id);
      expect(pub, 'job on the careers page').toBeTruthy();
      expect(pub.title).toBe(r.title);
      for (const k of ['salaryBandMin', 'salaryBandMax', 'hiringManagerId', 'hiringManagerName', 'requisitionId']) expect(pub, `public job hides ${k}`).not.toHaveProperty(k);
    } finally { await anon.dispose(); }
  });

  test('REC-03 | HR | Publish job: a requisition still waiting for approval cannot be published (400) and is not on the careers page', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    const res = await (await as('HR')).recruitment.publish(r._id, ['CAREERS_PAGE']);
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Only budget-approved requisitions can be published/);
    const jobs = (await body(await (await as('HR')).recruitment.careersJobs())).jobs as any[];
    expect(jobs.some((j) => j.title === r.title)).toBe(false);
  });

  test('REC-03 | HR | Publish job: a rejected requisition cannot be published (400)', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    await (await as('FINANCE')).recruitment.reviewRequisition(r._id, 'REJECTED', 'Not this year');
    const res = await (await as('HR')).recruitment.publish(r._id);
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/cannot be published \(status: rejected\)/);
  });

  for (const role of ['MANAGER', 'FINANCE'] as RoleKey[]) {
    test(`REC-03 | HR | Publish job: ${role} cannot publish jobs (403)`, async ({ as, approvedRequisition }) => {
      const r = await approvedRequisition();
      expect((await (await as(role)).recruitment.publish(r._id)).status()).toBe(403);
    });
  }

  test('REC-03 | HR | Publish job: a closed job is removed from the careers page', async ({ as, job }) => {
    const j = await job();
    const hr = await as('HR');
    expect(((await body(await hr.recruitment.careersJobs())).jobs as any[]).some((x) => x._id === j._id)).toBe(true);
    expect((await hr.recruitment.closeJob(j._id)).status()).toBe(200);
    expect(((await body(await hr.recruitment.careersJobs())).jobs as any[]).some((x) => x._id === j._id)).toBe(false);
  });

  // ---------------------------------------------------------------- REC-04
  test('REC-04 | HR | Add / parse candidate: a candidate added manually is created at stage Applied', async ({ as, job }) => {
    const j = await job();
    const data = candidateData(j._id);
    const res = await (await as('HR')).recruitment.addCandidate(data);
    expect(res.status()).toBe(201);
    const c = (await body(res)).candidate;
    expect(c).toMatchObject({ jobId: j._id, jobTitle: j.title, fullName: data.fullName, email: data.email, phone: data.phone, experienceYears: 4, source: 'MANUAL', stage: 'APPLIED', hasResume: false });
    await (await as('HR')).recruitment.reject(c._id, 'QA automation cleanup');
  });

  test('REC-04 | HR | Add / parse candidate: a candidate added with a resume upload keeps the resume, which can be downloaded', async ({ as, job }) => {
    const j = await job();
    const hr = await as('HR');
    const data = candidateData(j._id);
    const res = await hr.recruitment.addCandidateWithResume({ jobId: j._id, fullName: data.fullName, email: data.email, phone: data.phone, experienceYears: '3' }, files.pdf('qa-resume.pdf'));
    expect(res.status()).toBe(201);
    const c = (await body(res)).candidate;
    expect(c).toMatchObject({ source: 'RESUME_UPLOAD', hasResume: true, resumeFileName: 'qa-resume.pdf' });
    expect(c, 'stored file name is internal').not.toHaveProperty('resumeStoredFileName');
    const dl = await hr.recruitment.resume(c._id);
    expect(dl.status()).toBe(200);
    expect((await dl.body()).subarray(0, 5).toString()).toBe('%PDF-');
    await hr.recruitment.reject(c._id, 'QA automation cleanup');
  });

  test('REC-04 | HR | Add / parse candidate: adding the same candidate again (same e-mail) is flagged as a duplicate (409)', async ({ as, job, candidate }) => {
    const j = await job();
    const first = await candidate(j._id);
    const hr = await as('HR');
    const res = await hr.recruitment.addCandidate(candidateData(j._id, { email: first.email.toUpperCase() }));
    expect(res.status()).toBe(409);
    const b = await body(res);
    expect(b.error).toMatch(/Duplicate candidate/);
    expect(b.duplicate).toMatchObject({ _id: first._id, matchedOn: ['email'] });
    const all = ((await body(await hr.recruitment.candidates({ jobId: j._id }))).candidates as any[]);
    expect(all.filter((c) => c.email === first.email), 'no second record').toHaveLength(1);
  });

  test('REC-04 | HR | Add / parse candidate: the same mobile written differently (+91, spaces) is flagged as a duplicate (409)', async ({ as, job, candidate }) => {
    const j = await job();
    const first = await candidate(j._id);
    const reformatted = `+91 ${first.phone.slice(0, 5)} ${first.phone.slice(5)}`;
    const res = await (await as('HR')).recruitment.addCandidate(candidateData(j._id, { phone: reformatted }));
    expect(res.status()).toBe(409);
    expect((await body(res)).duplicate).toMatchObject({ _id: first._id, matchedOn: ['mobile'] });
  });

  test('REC-04 | HR | Add / parse candidate: a resume that is not PDF/DOC/DOCX is refused (400)', async ({ as, job }) => {
    const j = await job();
    const d = candidateData(j._id);
    const res = await (await as('HR')).recruitment.addCandidateWithResume({ jobId: j._id, fullName: d.fullName, email: d.email, phone: d.phone }, files.exe('resume.exe'));
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/PDF, DOC or DOCX/);
  });

  test('REC-04 | HR | Add / parse candidate: a resume over 4 MB is refused (400)', async ({ as, job }) => {
    const j = await job();
    const d = candidateData(j._id);
    const res = await (await as('HR')).recruitment.addCandidateWithResume({ jobId: j._id, fullName: d.fullName, email: d.email, phone: d.phone }, files.oversizedPdf());
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/4 MB/);
  });

  const badCandidates: [string, Record<string, unknown>, RegExp][] = [
    ['an invalid e-mail', { email: 'not-an-email' }, /valid e-mail/],
    ['a mobile with fewer than 10 digits', { phone: '98765' }, /10-digit mobile/],
    ['experience over 60 years', { experienceYears: 61 }, /between 0 and 60/],
    ['no name', { fullName: '' }, /name is required/],
  ];
  for (const [name, change, message] of badCandidates) {
    test(`REC-04 | HR | Add / parse candidate: a candidate with ${name} is refused (400)`, async ({ as, job }) => {
      const j = await job();
      const res = await (await as('HR')).recruitment.addCandidate(candidateData(j._id, change));
      expect(res.status()).toBe(400);
      expect(JSON.stringify(await body(res))).toMatch(message);
    });
  }

  test('REC-04 | HR | Add / parse candidate: Manager and ESS cannot add candidates (403)', async ({ as, job }) => {
    const j = await job();
    for (const role of ['MANAGER', 'ESS'] as RoleKey[]) {
      expect((await (await as(role)).recruitment.addCandidate(candidateData(j._id))).status(), role).toBe(403);
    }
  });

  // ---------------------------------------------------------------- REC-05
  test('REC-05 | HR | Shortlist and schedule interview: shortlisting moves the candidate to Shortlisted and is audited', async ({ as, job, candidate }) => {
    const j = await job();
    const c = await candidate(j._id);
    const hr = await as('HR');
    const res = await hr.recruitment.shortlist(c._id);
    expect(res.status()).toBe(200);
    const after = (await body(res)).candidate;
    expect(after.stage).toBe('SHORTLISTED');
    expect(after.shortlistedBy).toBeTruthy();
    expect(await auditFor(await as('SUPER_ADMIN'), c._id, 'CANDIDATE_SHORTLISTED')).toHaveLength(1);
  });

  test('REC-05 | HR | Shortlist and schedule interview: scheduling sends the invite to the candidate and every panel member', async ({ as, job, shortlisted, managerEmpId }) => {
    const j = await job();
    const c = await shortlisted(j._id);
    const res = await (await as('HR')).recruitment.scheduleInterview(c._id, interviewData([managerEmpId]));
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.email.delivered || b.email.simulated, 'candidate invite sent (simulated without a mail provider)').toBe(true);
    expect(b.panelEmails).toHaveLength(1);
    expect(b.panelEmails[0].status).toMatch(/SENT|SIMULATED/);
    expect(b.message).toContain(c.email);
    const rnd = b.candidate.interviewRounds[0];
    expect(rnd).toMatchObject({ roundNumber: 1, status: 'SCHEDULED', mode: 'VIDEO', time: '11:00' });
    expect(rnd.panel.map((p: any) => p.employeeId)).toEqual([managerEmpId]);
    expect(b.candidate.stage).toBe('TECHNICAL_INTERVIEW');
    expect(await notificationsAbout(await as('MANAGER'), /Interview panel assignment/, c.fullName), 'panel member notified in the app').toHaveLength(1);
  });

  test('REC-05 | HR | Shortlist and schedule interview: a calendar entry (.ics) is created in UTC with the candidate and panel as attendees', async ({ as, job, interviewed, sessionOf }) => {
    const j = await job();
    const c = await interviewed(j._id);
    const res = await (await as('HR')).recruitment.calendar(c._id, 1);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/calendar');
    const ics = await res.text();
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('METHOD:REQUEST');
    // 11:00 IST is 05:30 UTC on the same day
    expect(ics).toContain(`DTSTART:${isoDate(3).replace(/-/g, '')}T053000Z`);
    expect(ics).toContain(`DTEND:${isoDate(3).replace(/-/g, '')}T061500Z`);
    expect(ics).toMatch(new RegExp(`ATTENDEE;CN=${c.fullName};.*:mailto:${c.email.replace(/[.+]/g, '\\$&')}`));
    expect(ics).toContain(`mailto:${(await sessionOf('MANAGER')).user.email}`);
  });

  test('REC-05 | HR | Shortlist and schedule interview: an interview cannot be scheduled before the candidate is shortlisted (400)', async ({ as, job, candidate, managerEmpId }) => {
    const j = await job();
    const c = await candidate(j._id);
    const res = await (await as('HR')).recruitment.scheduleInterview(c._id, interviewData([managerEmpId]));
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Shortlist the candidate before scheduling/);
  });

  const badSlots: [string, (mgr: string) => Record<string, unknown>, RegExp][] = [
    ['in the past', (m) => interviewData([m], { date: isoDate(-1) }), /must be in the future/],
    ['without a panel', () => interviewData([]), /at least one interview panel member/],
    ['without a meeting link', (m) => interviewData([m], { locationOrLink: '' }), /Meeting link is required/],
    ['without a time', (m) => interviewData([m], { time: '' }), /time is required/],
  ];
  for (const [name, make, message] of badSlots) {
    test(`REC-05 | HR | Shortlist and schedule interview: an interview ${name} is refused (400)`, async ({ as, job, shortlisted, managerEmpId }) => {
      const j = await job();
      const c = await shortlisted(j._id);
      const res = await (await as('HR')).recruitment.scheduleInterview(c._id, make(managerEmpId));
      expect(res.status()).toBe(400);
      expect((await body(res)).error).toMatch(message);
    });
  }

  // ---------------------------------------------------------------- REC-07
  test("REC-07 | Manager | View other requisitions' candidates: a candidate of another manager's job is denied and not listed", async ({ as, job, candidate, otherEmpId }) => {
    const mgr = await as('MANAGER');
    const theirs = await job({ hiringManagerId: otherEmpId });
    const c = await candidate(theirs._id);
    const res = await mgr.recruitment.candidate(c._id);
    expect(res.status()).toBe(403);
    expect((await body(res)).error).toBe("Access denied: this candidate belongs to another manager's requisition.");
    expect((await mgr.recruitment.resume(c._id)).status(), 'resume').toBe(403);
    const listed = ((await body(await mgr.recruitment.candidates())).candidates as any[]).map((x) => x._id);
    expect(listed).not.toContain(c._id);
    const mine = await candidate((await job())._id);
    expect((await mgr.recruitment.candidate(mine._id)).status(), 'own requisition candidate is visible').toBe(200);
  });

  // ---------------------------------------------------------------- REC-06
  test('REC-06 | Manager | Give interview feedback: the assigned interview appears in My Interviews, open for feedback', async ({ as, job, interviewed }) => {
    const j = await job();
    const c = await interviewed(j._id);
    const mine = ((await body(await (await as('MANAGER')).recruitment.myInterviews())).interviews as any[]).find((i) => i.candidateId === c._id);
    expect(mine).toMatchObject({ roundNumber: 1, candidateName: c.fullName, feedbackLocked: false, myFeedback: null });
  });

  test('REC-06 | Manager | Give interview feedback: rating and comments are saved and locked after submission', async ({ as, job, interviewed }) => {
    const j = await job();
    const c = await interviewed(j._id);
    const mgr = await as('MANAGER');
    const res = await mgr.recruitment.panelFeedback(c._id, 1, { rating: 4, comments: 'Strong testing fundamentals.', recommendation: 'HIRE' });
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.feedback).toMatchObject({ rating: 4, comments: 'Strong testing fundamentals.', recommendation: 'HIRE', locked: true });
    expect(b.roundStatus, 'the only panel member has given feedback').toBe('COMPLETED');
    const mine = ((await body(await mgr.recruitment.myInterviews())).interviews as any[]).find((i) => i.candidateId === c._id);
    expect(mine.feedbackLocked).toBe(true);
    expect(mine.myFeedback).toMatchObject({ rating: 4, recommendation: 'HIRE' });
    expect(await auditFor(await as('SUPER_ADMIN'), c._id, 'INTERVIEW_FEEDBACK_SUBMITTED')).toHaveLength(1);
  });

  test('REC-06 | Manager | Give interview feedback: submitted feedback cannot be changed (409) and keeps its first values', async ({ as, job, interviewed }) => {
    const j = await job();
    const c = await interviewed(j._id);
    const mgr = await as('MANAGER');
    await mgr.recruitment.panelFeedback(c._id, 1, { rating: 2, comments: 'Weak on fundamentals.', recommendation: 'NO_HIRE' });
    const again = await mgr.recruitment.panelFeedback(c._id, 1, { rating: 5, comments: 'Actually brilliant!!', recommendation: 'STRONG_HIRE' });
    expect(again.status()).toBe(409);
    expect((await body(again)).error).toMatch(/locked/);
    const mine = ((await body(await mgr.recruitment.myInterviews())).interviews as any[]).find((i) => i.candidateId === c._id);
    expect(mine.myFeedback).toMatchObject({ rating: 2, recommendation: 'NO_HIRE' });
  });

  test('REC-06 | Manager | Give interview feedback: someone who is not on the panel cannot give feedback (403)', async ({ as, job, interviewed, otherEmpId }) => {
    const j = await job();
    const c = await interviewed(j._id, [otherEmpId]);
    const res = await (await as('MANAGER')).recruitment.panelFeedback(c._id, 1, { rating: 4, comments: 'Not my interview at all.', recommendation: 'HIRE' });
    expect(res.status()).toBe(403);
  });

  const badFeedback: [string, Record<string, unknown>, RegExp][] = [
    ['a rating of 6', { rating: 6, comments: 'Long enough comment.', recommendation: 'HIRE' }, /between 1 and 5/],
    ['a rating of 0', { rating: 0, comments: 'Long enough comment.', recommendation: 'HIRE' }, /between 1 and 5/],
    ['comments under 10 characters', { rating: 3, comments: 'ok', recommendation: 'HIRE' }, /at least 10 characters/],
    ['no recommendation', { rating: 3, comments: 'Long enough comment.' }, /choose a recommendation/],
  ];
  for (const [name, fb, message] of badFeedback) {
    test(`REC-06 | Manager | Give interview feedback: feedback with ${name} is refused (400) and stays open`, async ({ as, job, interviewed }) => {
      const j = await job();
      const c = await interviewed(j._id);
      const mgr = await as('MANAGER');
      const res = await mgr.recruitment.panelFeedback(c._id, 1, fb);
      expect(res.status()).toBe(400);
      expect((await body(res)).error).toMatch(message);
      const mine = ((await body(await mgr.recruitment.myInterviews())).interviews as any[]).find((i) => i.candidateId === c._id);
      expect(mine.feedbackLocked).toBe(false);
    });
  }

  // ---------------------------------------------------------------- REC-07
  test("REC-07 | Manager | View other requisitions' candidates: opening a candidate of another manager's job is denied (403)", async ({ as, job, candidate, otherEmpId }) => {
    const j = await job({ hiringManagerId: otherEmpId });
    const c = await candidate(j._id);
    const res = await (await as('MANAGER')).recruitment.candidate(c._id);
    expect(res.status()).toBe(403);
    expect(JSON.stringify(await body(res))).not.toContain(c.email);
  });

  test("REC-07 | Manager | View other requisitions' candidates: the candidate list leaves out other managers' candidates but shows own", async ({ as, job, candidate, otherEmpId }) => {
    const theirs = await candidate((await job({ hiringManagerId: otherEmpId }))._id);
    const mine = await candidate((await job())._id);
    const ids = ((await body(await (await as('MANAGER')).recruitment.candidates())).candidates as any[]).map((c) => c._id);
    expect(ids).toContain(mine._id);
    expect(ids).not.toContain(theirs._id);
  });

  test("REC-07 | Manager | View other requisitions' candidates: the resume and interview calendar of another manager's candidate are denied (403)", async ({ as, job, interviewed, otherEmpId }) => {
    const c = await interviewed((await job({ hiringManagerId: otherEmpId }))._id, [otherEmpId]);
    const mgr = await as('MANAGER');
    expect((await mgr.recruitment.resume(c._id)).status()).toBe(403);
    expect((await mgr.recruitment.calendar(c._id, 1)).status()).toBe(403);
  });

  test("REC-07 | Manager | View other requisitions' candidates: another manager's requisition is not in the manager's list", async ({ as, otherEmpId, managerEmpId }) => {
    const theirs = (await body(await (await as('HR')).recruitment.raiseRequisition(requisitionData({ hiringManagerId: otherEmpId })))).requisition;
    const own = (await body(await (await as('MANAGER')).recruitment.raiseRequisition(requisitionData()))).requisition;
    const listed = ((await body(await (await as('MANAGER')).recruitment.requisitions())).requisitions as any[]);
    expect(listed.map((r) => r._id)).toContain(own._id);
    expect(listed.map((r) => r._id)).not.toContain(theirs._id);
    for (const r of listed) expect([r.requestedById, r.hiringManagerId], `requisition ${r._id}`).toContain(managerEmpId);
  });

  // ---------------------------------------------------------------- REC-08
  test('REC-08 | HR | Generate offer letter: a CTC within the salary band generates and sends the offer straight away', async ({ as, job, interviewed }) => {
    const j = await job();
    const c = await interviewed(j._id);
    const res = await (await as('HR')).recruitment.extendOffer(c._id, offerData(BAND.max));
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.requiresApproval).toBe(false);
    expect(b.offer).toMatchObject({ version: 1, annualCtc: BAND.max, status: 'SENT', aboveBand: false, salaryBandMin: BAND.min, salaryBandMax: BAND.max, sentTo: c.email });
    expect(b.email.delivered || b.email.simulated).toBe(true);
    expect(b.candidate.stage).toBe('OFFERED');
    expect(await auditFor(await as('SUPER_ADMIN'), c._id, 'OFFER_GENERATED')).toHaveLength(1);
  });

  test('REC-08 | HR | Generate offer letter: a CTC above the band needs extra approval and is not sent yet', async ({ as, job, interviewed }) => {
    const j = await job();
    const c = await interviewed(j._id);
    const res = await (await as('HR')).recruitment.extendOffer(c._id, offerData(BAND.max + 1));
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.requiresApproval).toBe(true);
    expect(b.offer).toMatchObject({ status: 'PENDING_APPROVAL', aboveBand: true });
    expect(b.offer).not.toHaveProperty('sentAt');
    expect(b.email, 'no e-mail before approval').toBeNull();
    expect(b.candidate.stage, 'not offered yet').toBe('TECHNICAL_INTERVIEW');
    expect(b.message).toMatch(/above the salary band/);
    expect(await notificationsAbout(await as('FINANCE'), /above salary band needs approval/, c.fullName), 'Finance asked to approve').toHaveLength(1);
  });

  test('REC-08 | HR | Generate offer letter: an offer cannot be generated before the candidate reaches the interview stage (400)', async ({ as, job, candidate }) => {
    const c = await candidate((await job())._id);
    const res = await (await as('HR')).recruitment.extendOffer(c._id, offerData(BAND.min));
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/interview stage/);
  });

  const badOffers: [string, Record<string, unknown>, RegExp][] = [
    ['a validity date after the joining date', offerData(BAND.min, { validTill: isoDate(40) }), /expire before the date of joining/],
    ['a CTC below 1,00,000', offerData(99999), /annual CTC in rupees/],
    ['no joining date', offerData(BAND.min, { joiningDate: '' }), /Date of joining is required/],
  ];
  for (const [name, data, message] of badOffers) {
    test(`REC-08 | HR | Generate offer letter: an offer with ${name} is refused (400)`, async ({ as, job, interviewed }) => {
      const c = await interviewed((await job())._id);
      const res = await (await as('HR')).recruitment.extendOffer(c._id, data);
      expect(res.status()).toBe(400);
      expect((await body(res)).error).toMatch(message);
    });
  }

  test('REC-08 | HR | Generate offer letter: a second offer needs a revision reason and supersedes the first', async ({ as, job, offered }) => {
    const c = await offered((await job())._id);
    const hr = await as('HR');
    const noReason = await hr.recruitment.extendOffer(c._id, offerData(BAND.max));
    expect(noReason.status()).toBe(400);
    expect((await body(noReason)).error).toMatch(/reason for the revision/);
    const b = await body(await hr.recruitment.extendOffer(c._id, offerData(BAND.max, { revisionReason: 'Matched a competing offer' })));
    expect(b.offer).toMatchObject({ version: 2, status: 'SENT', revisionReason: 'Matched a competing offer' });
    expect(b.candidate.offers.map((o: any) => o.status)).toEqual(['SUPERSEDED', 'SENT']);
  });

  // ---------------------------------------------------------------- REC-09
  test('REC-09 | HR | Convert candidate to employee: an accepted offer creates the Core HR employee with the candidate data carried over', async ({ as, job, offered, managerEmpId }) => {
    const j = await job();
    const c = await offered(j._id, BAND.min + 50000);
    const hr = await as('HR');
    expect((await hr.recruitment.respondOffer(c._id, 'ACCEPTED')).status()).toBe(200);
    const res = await hr.recruitment.convertToEmployee(c._id);
    expect(res.status()).toBe(200);
    const b = await body(res);
    try {
      const [first, ...rest] = c.fullName.split(' ');
      expect(b.employee).toMatchObject({
        firstName: first, lastName: rest[rest.length - 1], personalEmail: c.email, phone: c.phone, department: j.department,
        designation: j.title, joiningDate: c.offer.joiningDate, annualSalary: BAND.min + 50000, reportingManagerId: managerEmpId,
      });
      expect(b.employee.employeeCode).toBeTruthy();
      expect(b.candidate).toMatchObject({ stage: 'HIRED', employeeId: b.employee._id, employeeCode: b.employee.employeeCode });
      expect(b.candidate.offer.status).toBe('JOINED');
      const emp = await hr.employees.getById(b.employee._id);
      expect(emp.status(), 'the employee exists in Core HR').toBe(200);
      expect((await body(emp)).employee).toMatchObject({ personalEmail: c.email, designation: j.title });
      expect(await auditFor(await as('SUPER_ADMIN'), c._id, 'CANDIDATE_HIRED')).toHaveLength(1);
    } finally {
      await (await as('ADMIN')).employees.setStatus(b.employee._id, 'INACTIVE', false).catch(() => undefined);
    }
  });

  test('REC-09 | HR | Convert candidate to employee: a candidate whose offer is not accepted cannot be converted (400)', async ({ as, job, offered }) => {
    const c = await offered((await job())._id);
    const res = await (await as('HR')).recruitment.convertToEmployee(c._id);
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/Mark the offer as accepted/);
  });

  test('REC-09 | HR | Convert candidate to employee: a candidate cannot be converted twice and a hired candidate cannot be rejected', async ({ as, job, offered }) => {
    const c = await offered((await job())._id);
    const hr = await as('HR');
    await hr.recruitment.respondOffer(c._id, 'ACCEPTED');
    const emp = (await body(await hr.recruitment.convertToEmployee(c._id))).employee;
    try {
      const again = await hr.recruitment.convertToEmployee(c._id);
      expect(again.status()).toBe(400);
      expect((await body(again)).error).toMatch(/already been converted/);
      const reject = await hr.recruitment.reject(c._id, 'Trying to reject a hire');
      expect(reject.status()).toBe(400);
      expect((await body(reject)).error).toMatch(/already been hired/);
    } finally {
      await (await as('ADMIN')).employees.setStatus(emp._id, 'INACTIVE', false).catch(() => undefined);
    }
  });

  // ---------------------------------------------------------------- REC-10
  test('REC-10 | ESS | Submit referral: a referral for an open job is saved and shows as Submitted to the referrer', async ({ as, job, essEmpId }) => {
    const j = await job();
    const ess = await as('ESS');
    const data = referralData({ jobId: j._id });
    const res = await ess.recruitment.refer(data, files.pdf('referral.pdf'));
    expect(res.status()).toBe(201);
    const id = (await body(res)).referral._id;
    const mine = ((await body(await ess.recruitment.referrals())).referrals as any[]).find((r) => r._id === id);
    expect(mine).toMatchObject({ fullName: data.fullName, status: 'SUBMITTED', jobTitle: j.title, referredById: essEmpId, hasResume: true });
    expect(await auditFor(await as('SUPER_ADMIN'), id, 'REFERRAL_SUBMITTED')).toHaveLength(1);
  });

  test("REC-10 | ESS | Submit referral: the employee sees only their own referrals, not other people's", async ({ as, essEmpId }) => {
    const other = (await body(await (await as('MANAGER')).recruitment.refer(referralData(), files.pdf()))).referral._id;
    const list = (await body(await (await as('ESS')).recruitment.referrals())).referrals as any[];
    expect(list.map((r) => r._id)).not.toContain(other);
    for (const r of list) expect(r.referredById).toBe(essEmpId);
  });

  test('REC-10 | ESS | Submit referral: the referrer sees status changes but no interview feedback', async ({ as, job, managerEmpId }) => {
    const j = await job();
    const ess = await as('ESS');
    const hr = await as('HR');
    const ref = (await body(await ess.recruitment.refer(referralData({ jobId: j._id }), files.pdf()))).referral._id;
    const cand = (await body(await hr.recruitment.referralToPipeline(ref))).candidate;
    await hr.recruitment.shortlist(cand._id);
    await hr.recruitment.scheduleInterview(cand._id, interviewData([managerEmpId]));
    await (await as('MANAGER')).recruitment.panelFeedback(cand._id, 1, { rating: 2, comments: 'Confidential panel comment.', recommendation: 'NO_HIRE' });
    await hr.recruitment.roundDecision(cand._id, { justification: 'Confidential HR justification', comments: 'Confidential HR comment', recommendation: 'NEXT_ROUND' });
    const mine = ((await body(await ess.recruitment.referrals())).referrals as any[]).find((r) => r._id === ref);
    expect(mine.status).toBe('SHORTLISTED');
    const text = JSON.stringify(mine);
    for (const secret of ['Confidential', 'interviewRounds', 'panelFeedback', 'candidateId', 'NO_HIRE']) expect(text, `referral view hides "${secret}"`).not.toContain(secret);
    await hr.recruitment.reject(cand._id, 'QA automation cleanup');
  });

  test('REC-10 | ESS | Submit referral: a referral without a resume is refused (400)', async ({ as }) => {
    const res = await (await as('ESS')).recruitment.refer(referralData());
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/attach the candidate's resume/);
  });

  test('REC-10 | ESS | Submit referral: referring someone already referred or in the pipeline is refused (409)', async ({ as, job, candidate }) => {
    const ess = await as('ESS');
    const first = referralData();
    await ess.recruitment.refer(first, files.pdf());
    expect((await ess.recruitment.refer(referralData({ email: first.email }), files.pdf())).status(), 'already referred').toBe(409);
    const c = await candidate((await job())._id);
    expect((await ess.recruitment.refer(referralData({ email: c.email }), files.pdf())).status(), 'already a candidate').toBe(409);
  });

  // ---------------------------------------------------------------- REC-11
  test('REC-11 | ESS | Access recruitment pipeline: the candidate and requisition lists are denied (403)', async ({ as }) => {
    const ess = await as('ESS');
    expect((await ess.recruitment.candidates()).status()).toBe(403);
    expect((await ess.recruitment.requisitions()).status()).toBe(403);
  });

  test('REC-11 | ESS | Access recruitment pipeline: opening a candidate, resume or calendar by id is denied (403)', async ({ as, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    const ess = await as('ESS');
    expect((await ess.recruitment.candidate(c._id)).status()).toBe(403);
    expect((await ess.recruitment.resume(c._id)).status()).toBe(403);
    expect((await ess.recruitment.calendar(c._id, 1)).status()).toBe(403);
  });

  test('REC-11 | ESS | Access recruitment pipeline: pipeline actions are denied (403)', async ({ as, job, candidate }) => {
    const j = await job();
    const c = await candidate(j._id);
    const ess = await as('ESS');
    expect((await ess.recruitment.shortlist(c._id)).status(), 'shortlist').toBe(403);
    expect((await ess.recruitment.reject(c._id, 'not allowed')).status(), 'reject').toBe(403);
    expect((await ess.recruitment.extendOffer(c._id, offerData(BAND.min))).status(), 'offer').toBe(403);
    expect((await ess.recruitment.createJob({ title: 'x', department: 'y' })).status(), 'create job').toBe(403);
  });

  test('REC-11 | ESS | Access recruitment pipeline: the job list shows only public details (no band, manager or requisition)', async ({ as, job }) => {
    const j = await job();
    const seen = ((await body(await (await as('ESS')).recruitment.jobs())).jobs as any[]).find((x) => x._id === j._id);
    expect(seen, 'open jobs are listed so employees can refer').toBeTruthy();
    for (const k of ['salaryBandMin', 'salaryBandMax', 'hiringManagerId', 'hiringManagerName', 'publishedChannels']) expect(seen).not.toHaveProperty(k);
  });

  // ---------------------------------------------------------------- REC-12
  test('REC-12 | HR | Reject / archive candidate: rejecting with a reason archives the record for 180 days and keeps the reason', async ({ as, job, candidate }) => {
    const c = await candidate((await job())._id);
    const hr = await as('HR');
    const res = await hr.recruitment.reject(c._id, 'Skills do not match the role', false);
    expect(res.status()).toBe(200);
    const b = await body(res);
    const until = isoDate(180);
    expect(b.candidate).toMatchObject({ stage: 'REJECTED', archived: true, rejectionReason: 'Skills do not match the role', retainUntil: until, candidateNotified: false });
    expect(b.message).toContain(`kept until ${until}`);
    expect(b.message).toContain('Candidate was not e-mailed');
    const logs = await auditFor(await as('SUPER_ADMIN'), c._id, 'CANDIDATE_REJECTED');
    expect(logs).toHaveLength(1);
    expect(logs[0].details).toMatchObject({ reason: 'Skills do not match the role', archivedUntil: until });
  });

  test('REC-12 | HR | Reject / archive candidate: the archived candidate leaves the active pipeline but is kept on record', async ({ as, job, candidate }) => {
    const j = await job();
    const c = await candidate(j._id);
    const hr = await as('HR');
    await hr.recruitment.reject(c._id, 'Position filled internally');
    const active = ((await body(await hr.recruitment.candidates({ jobId: j._id }))).candidates as any[]).map((x) => x._id);
    expect(active).not.toContain(c._id);
    const all = ((await body(await hr.recruitment.candidates({ jobId: j._id, includeArchived: '1' }))).candidates as any[]).find((x) => x._id === c._id);
    expect(all).toMatchObject({ stage: 'REJECTED', archived: true });
  });

  test('REC-12 | HR | Reject / archive candidate: the candidate is e-mailed when HR chooses to notify them', async ({ as, job, candidate }) => {
    const c = await candidate((await job())._id);
    const b = await body(await (await as('HR')).recruitment.reject(c._id, 'Not shortlisted this time', true));
    expect(b.email.delivered || b.email.simulated).toBe(true);
    expect(b.candidate.candidateNotified).toBe(true);
    expect(b.message).toContain('Rejection e-mail sent');
  });

  test('REC-12 | HR | Reject / archive candidate: a rejection without a reason is refused (400)', async ({ as, job, candidate }) => {
    const c = await candidate((await job())._id);
    const res = await (await as('HR')).recruitment.reject(c._id, 'no');
    expect(res.status()).toBe(400);
    expect((await body(res)).error).toMatch(/reason for rejection/);
  });

  test("REC-12 | HR | Reject / archive candidate: rejecting a candidate withdraws their open offer and updates the referrer's status", async ({ as, job }) => {
    const j = await job();
    const hr = await as('HR');
    const ess = await as('ESS');
    const ref = (await body(await ess.recruitment.refer(referralData({ jobId: j._id }), files.pdf()))).referral._id;
    const cand = (await body(await hr.recruitment.referralToPipeline(ref))).candidate;
    await hr.recruitment.shortlist(cand._id);
    await hr.recruitment.extendOffer(cand._id, offerData(BAND.min));
    const b = await body(await hr.recruitment.reject(cand._id, 'Failed background verification'));
    expect(b.candidate.offer.status).toBe('WITHDRAWN');
    const mine = ((await body(await ess.recruitment.referrals())).referrals as any[]).find((r) => r._id === ref);
    expect(mine.status).toBe('NOT_SELECTED');
  });

  // ---------------------------------------------------------------- REC-C01
  test('REC-C01 | SoD (High) | Same person raises AND approves the requisition: an approver (Super Admin) cannot approve their own requisition', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('SUPER_ADMIN');
    const sa = await as('SUPER_ADMIN');
    const res = await sa.recruitment.reviewRequisition(r._id, 'APPROVED', 'Approving my own');
    expect(res.status()).toBe(403);
    expect((await body(res)).error).toMatch(/someone else must approve it/);
    const still = ((await body(await sa.recruitment.requisitions())).requisitions as any[]).find((x) => x._id === r._id);
    expect(still.status).toBe('PENDING_APPROVAL');
  });

  test('REC-C01 | SoD (High) | Same person raises AND approves the requisition: the Manager who raised it cannot approve it', async ({ as, pendingRequisition }) => {
    const r = await pendingRequisition('MANAGER');
    expect((await (await as('MANAGER')).recruitment.reviewRequisition(r._id, 'APPROVED')).status()).toBe(403);
  });

  test('REC-C01 | SoD (High) | Same person raises AND approves the requisition: the hiring manager it was raised for cannot approve it', async ({ as, sessionOf }) => {
    // HR raises on behalf of the Super Admin's own employee record, which makes the Super Admin the hiring manager
    const saEmp = (await sessionOf('SUPER_ADMIN')).user.employee?._id;
    test.skip(!saEmp, 'Super Admin has no employee record');
    const r = (await body(await (await as('HR')).recruitment.raiseRequisition(requisitionData({ hiringManagerId: saEmp })))).requisition;
    expect((await (await as('SUPER_ADMIN')).recruitment.reviewRequisition(r._id, 'APPROVED')).status()).toBe(403);
  });

  // ---------------------------------------------------------------- REC-C02
  test('REC-C02 | SoD (High) | HR approves offer above salary band without Finance: HR cannot approve or release the above-band offer', async ({ as, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    const hr = await as('HR');
    await hr.recruitment.extendOffer(c._id, offerData(BAND.max * 2));
    expect((await hr.recruitment.approveOffer(c._id, 'APPROVED')).status(), 'HR approves').toBe(403);
    const accept = await hr.recruitment.respondOffer(c._id, 'ACCEPTED');
    expect(accept.status(), 'HR records acceptance of an unsent offer').toBe(400);
    expect((await hr.recruitment.convertToEmployee(c._id)).status(), 'HR hires on it').toBe(400);
    const now = (await body(await hr.recruitment.candidate(c._id))).candidate;
    expect(now.offer).toMatchObject({ status: 'PENDING_APPROVAL' });
    expect(now.offer).not.toHaveProperty('sentAt');
  });

  test('REC-C02 | SoD (High) | HR approves offer above salary band without Finance: an approver who generated the offer cannot approve it', async ({ as, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    const sa = await as('SUPER_ADMIN');
    expect((await body(await sa.recruitment.extendOffer(c._id, offerData(BAND.max + 100000)))).requiresApproval).toBe(true);
    const res = await sa.recruitment.approveOffer(c._id, 'APPROVED');
    expect(res.status()).toBe(403);
    expect((await body(res)).error).toMatch(/different Finance \/ management approver/);
  });

  test('REC-C02 | SoD (High) | HR approves offer above salary band without Finance: Finance approval releases the offer', async ({ as, job, interviewed }) => {
    const c = await interviewed((await job())._id);
    await (await as('HR')).recruitment.extendOffer(c._id, offerData(BAND.max + 100000));
    const res = await (await as('FINANCE')).recruitment.approveOffer(c._id, 'APPROVED', 'Exceptional candidate');
    expect(res.status()).toBe(200);
    const b = await body(res);
    expect(b.offer).toMatchObject({ status: 'SENT', approval: { decision: 'APPROVED', role: 'FINANCE', comment: 'Exceptional candidate' } });
    expect(b.offer.sentAt).toBeTruthy();
    expect(b.candidate.stage).toBe('OFFERED');
    expect(await notificationsAbout(await as('HR'), /Above-band offer approved/, c.fullName)).toHaveLength(1);
  });

  // ---------------------------------------------------------------- REC-C03
  test('REC-C03 | SoD (High) | Recruiter creates employee AND sets / approves salary in payroll: the recruiting role has no payroll access', async ({ as }) => {
    // HR is the role that recruits (there is no separate recruiter role), so HR stands in for the recruiter here.
    const res = await (await as('HR')).payroll.runs();
    expect(res.status(), 'recruiter reading payroll runs').toBe(403);
  });

  // ---------------------------------------------------------------- REC-C04
  test('REC-C04 | SoD (High) | Referrer (employee) can see evaluation of referred candidate: the referrer sees only the status', async ({ as, job, managerEmpId }) => {
    const j = await job();
    const ess = await as('ESS');
    const hr = await as('HR');
    const ref = (await body(await ess.recruitment.refer(referralData({ jobId: j._id }), files.pdf()))).referral._id;
    const cand = (await body(await hr.recruitment.referralToPipeline(ref))).candidate;
    await hr.recruitment.shortlist(cand._id);
    await hr.recruitment.scheduleInterview(cand._id, interviewData([managerEmpId]));
    await (await as('MANAGER')).recruitment.panelFeedback(cand._id, 1, { rating: 5, comments: 'Evaluation the referrer must not see.', recommendation: 'STRONG_HIRE' });
    await hr.recruitment.extendOffer(cand._id, offerData(BAND.min));
    const mine = ((await body(await ess.recruitment.referrals())).referrals as any[]).find((r) => r._id === ref);
    expect(mine.status).toBeTruthy();
    for (const k of ['candidateId', 'interviewRounds', 'interviewFeedbacks', 'offer', 'offers', 'rating', 'stage']) expect(mine, `referral view has no ${k}`).not.toHaveProperty(k);
    expect(JSON.stringify(mine)).not.toContain('Evaluation the referrer must not see');
    expect((await ess.recruitment.candidate(cand._id)).status(), 'the candidate record itself').toBe(403);
    await hr.recruitment.reject(cand._id, 'QA automation cleanup');
  });
});
