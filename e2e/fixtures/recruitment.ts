import { test as base, expect } from './test';
import { Api, body } from '../api';
import { RoleKey } from '../utils/env';
import { candidateData, interviewData, offerData, requisitionData } from './data';

export interface Job { _id: string; title: string; department: string; hiringManagerId?: string; salaryBandMin?: number; salaryBandMax?: number; [k: string]: any }
export interface Candidate { _id: string; fullName: string; email: string; phone: string; jobId: string; stage: string; [k: string]: any }
export interface Requisition { _id: string; title: string; status: string; [k: string]: any }

/** Salary band every QA job gets unless a test says otherwise. */
export const BAND = { min: 800000, max: 1200000 } as const;

type Hiring = {
  /** Employee id of the seeded Manager account (the default hiring manager and interview panel member). */
  managerEmpId: string;
  /** Employee id of the seeded ESS account. */
  essEmpId: string;
  /** An active employee who is neither the test Manager nor the ESS user: the "other manager". */
  otherEmpId: string;
  /** HR opens a job with a salary band for a hiring manager (default: the test Manager). Closed after the test. */
  job: (opts?: { hiringManagerId?: string | null; bandMin?: number; bandMax?: number; title?: string }) => Promise<Job>;
  /** HR adds a candidate to a job. Rejected (archived) after the test unless it was hired or rejected already. */
  candidate: (jobId: string, overrides?: Record<string, unknown>) => Promise<Candidate>;
  /** A candidate that HR has shortlisted. */
  shortlisted: (jobId: string, overrides?: Record<string, unknown>) => Promise<Candidate>;
  /** A shortlisted candidate with round 1 scheduled; the panel defaults to the test Manager. */
  interviewed: (jobId: string, panel?: string[]) => Promise<Candidate>;
  /** An interviewed candidate with an offer sent within the band. */
  offered: (jobId: string, annualCtc?: number) => Promise<Candidate>;
  /** A requisition raised by `role` (default Manager), waiting for Finance. */
  pendingRequisition: (role?: RoleKey, overrides?: Record<string, unknown>) => Promise<Requisition>;
  /** A requisition Finance has approved (ready to publish). */
  approvedRequisition: (overrides?: Record<string, unknown>) => Promise<Requisition>;
};

async function created<T>(res: Awaited<ReturnType<Api['recruitment']['createJob']>>, what: string, key: string): Promise<T> {
  const b = await body(res);
  if (![200, 201].includes(res.status())) throw new Error(`Test setup: ${what} returned ${res.status()}: ${JSON.stringify(b).slice(0, 400)}`);
  return b[key] as T;
}

export const test = base.extend<Hiring>({
  managerEmpId: async ({ sessionOf }, use) => {
    const id = (await sessionOf('MANAGER')).user.employee?._id;
    if (!id) throw new Error('The Manager account has no employee record.');
    await use(id);
  },
  essEmpId: async ({ sessionOf }, use) => {
    const id = (await sessionOf('ESS')).user.employee?._id;
    if (!id) throw new Error('The ESS account has no employee record.');
    await use(id);
  },
  otherEmpId: async ({ as, managerEmpId, essEmpId }, use) => {
    const list = ((await body(await (await as('HR')).employees.list())).employees || []) as any[];
    const other = list.find((e) => ![managerEmpId, essEmpId].includes(e._id) && e.userId && e.isActive !== false && !/INACTIVE|EXITED|TERMINATED/.test(e.status || ''));
    if (!other) throw new Error('No other active employee to use as a second hiring manager.');
    await use(other._id);
  },

  job: async ({ as, managerEmpId }, use) => {
    const hr = await as('HR');
    const opened: string[] = [];
    await use(async (opts = {}) => {
      const title = opts.title || `QA Job ${Date.now().toString(36).toUpperCase()}`;
      const hiringManagerId = opts.hiringManagerId === null ? undefined : opts.hiringManagerId || managerEmpId;
      const job = await created<Job>(await hr.recruitment.createJob({
        title, department: 'Engineering & Technology', location: 'Head Office', openingsCount: 1, hiringManagerId,
        salaryBandMin: opts.bandMin ?? BAND.min, salaryBandMax: opts.bandMax ?? BAND.max,
        description: 'QA automation job opening', channels: ['INTERNAL'],
      }), 'POST /recruitment/jobs', 'job');
      opened.push(job._id);
      return job;
    });
    for (const id of opened) await hr.recruitment.closeJob(id).catch(() => undefined);
  },

  candidate: async ({ as }, use) => {
    const hr = await as('HR');
    const ids: string[] = [];
    await use(async (jobId, overrides = {}) => {
      const cand = await created<Candidate>(await hr.recruitment.addCandidate(candidateData(jobId, overrides)), 'POST /recruitment/candidates', 'candidate');
      ids.push(cand._id);
      return cand;
    });
    for (const id of ids) {
      const c = (await body(await hr.recruitment.candidate(id))).candidate;
      if (c && !['HIRED', 'REJECTED'].includes(c.stage)) await hr.recruitment.reject(id, 'QA automation cleanup', false).catch(() => undefined);
    }
  },

  shortlisted: async ({ as, candidate }, use) => {
    const hr = await as('HR');
    await use(async (jobId, overrides) => {
      const c = await candidate(jobId, overrides);
      return created<Candidate>(await hr.recruitment.shortlist(c._id), 'shortlist', 'candidate');
    });
  },

  interviewed: async ({ as, shortlisted, managerEmpId }, use) => {
    const hr = await as('HR');
    await use(async (jobId, panel) => {
      const c = await shortlisted(jobId);
      return created<Candidate>(await hr.recruitment.scheduleInterview(c._id, interviewData(panel || [managerEmpId])), 'schedule-interview', 'candidate');
    });
  },

  offered: async ({ as, interviewed }, use) => {
    const hr = await as('HR');
    await use(async (jobId, annualCtc = BAND.min + 100000) => {
      const c = await interviewed(jobId);
      return created<Candidate>(await hr.recruitment.extendOffer(c._id, offerData(annualCtc)), 'extend-offer', 'candidate');
    });
  },

  pendingRequisition: async ({ as }, use) => {
    await use(async (role = 'MANAGER', overrides = {}) =>
      created<Requisition>(await (await as(role)).recruitment.raiseRequisition(requisitionData(overrides)), `POST /recruitment/requisitions as ${role}`, 'requisition'));
  },

  approvedRequisition: async ({ as, pendingRequisition }, use) => {
    await use(async (overrides) => {
      const r = await pendingRequisition('MANAGER', overrides);
      return created<Requisition>(await (await as('FINANCE')).recruitment.reviewRequisition(r._id, 'APPROVED', 'Budget approved by QA automation'), 'requisition review', 'requisition');
    });
  },
});

export { expect };
