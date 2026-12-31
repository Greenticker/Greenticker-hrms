import { randomUUID } from 'crypto';

/** Unique, valid test data. Every call returns new values so tests never collide. */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const pick = (s: string) => s[Math.floor(Math.random() * s.length)];
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');

export const uid = (): string => `${Date.now().toString(36)}${randomUUID().slice(0, 6)}`.toUpperCase();

/** PAN: 5 letters, 4 digits, 1 letter (4th letter P = individual). */
export const pan = (): string => `${pick(LETTERS)}${pick(LETTERS)}${pick(LETTERS)}P${pick(LETTERS)}${digits(4)}${pick(LETTERS)}`;
/** Aadhaar: 12 digits, first digit 2-9. */
export const aadhaar = (): string => `${2 + Math.floor(Math.random() * 8)}${digits(11)}`;
/** Indian mobile: 10 digits starting 6-9. */
export const mobile = (): string => `${6 + Math.floor(Math.random() * 4)}${digits(9)}`;
export const accountNumber = (): string => `${1 + Math.floor(Math.random() * 9)}${digits(11)}`;
export const isoDate = (offsetDays = 0): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

export function employeeData(department: string, overrides: Record<string, unknown> = {}) {
  const tag = uid();
  return {
    firstName: 'Qa',
    lastName: `Auto${tag}`,
    phone: mobile(),
    personalEmail: `qa.${tag.toLowerCase()}@example.test`,
    workEmail: `qa.${tag.toLowerCase()}@vetan-qa.test`,
    department,
    designation: 'QA Test Engineer',
    joiningDate: isoDate(-400),
    gender: 'Other',
    dob: '1995-01-15',
    status: 'PERMANENT',
    annualSalary: 600000,
    panNumber: pan(),
    aadhaarNumber: aadhaar(),
    ...overrides,
  };
}

export function bankChangeData(holder: string) {
  const acc = accountNumber();
  return { bankName: 'QA Test Bank', accountHolder: holder, accountNumber: acc, confirmAccountNumber: acc, ifsc: 'HDFC0001234', reason: 'QA automation' };
}

// ---------------------------------------------------------------- recruitment

/** A requisition body that passes every validation rule (JD >= 20 chars, 1-100 positions, min <= max budget). */
export function requisitionData(overrides: Record<string, unknown> = {}) {
  const tag = uid();
  return {
    title: `QA Requisition ${tag}`,
    positions: 2,
    budgetMin: 800000,
    budgetMax: 1200000,
    employmentType: 'FULL_TIME',
    priority: 'HIGH',
    experienceRequired: '3-5 years',
    location: 'Head Office',
    skillsRequired: 'TypeScript, Playwright',
    description: `Own automated testing for the HRMS platform (QA automation ${tag}).`,
    justification: 'Backfill for the QA automation team.',
    ...overrides,
  };
}

/** A candidate body with a unique e-mail and mobile, so duplicate checks never trip by accident. */
export function candidateData(jobId: string, overrides: Record<string, unknown> = {}) {
  const tag = uid();
  return {
    jobId,
    fullName: `Qa Candidate ${tag}`,
    email: `qa.cand.${tag.toLowerCase()}@example.test`,
    phone: mobile(),
    experienceYears: 4,
    currentCompany: 'QA Test Co',
    notes: 'Added by QA automation',
    ...overrides,
  };
}

/** A referral form (multipart fields are strings). */
export function referralData(overrides: Record<string, string> = {}) {
  const tag = uid();
  return {
    fullName: `Qa Referral ${tag}`,
    email: `qa.ref.${tag.toLowerCase()}@example.test`,
    phone: mobile(),
    city: 'Pune',
    experienceYears: '5',
    relationship: 'Ex-colleague',
    notes: 'Referred by QA automation',
    ...overrides,
  };
}

/** An interview slot a few days ahead (India time), with a video link. */
export function interviewData(panel: string[], overrides: Record<string, unknown> = {}) {
  return { date: isoDate(3), time: '11:00', durationMinutes: 45, mode: 'VIDEO', locationOrLink: 'https://meet.example.test/qa-interview', roundName: 'Round 1: Technical Interview', panel, ...overrides };
}

/** An offer that is valid until a week from now and joins in a month. */
export function offerData(annualCtc: number, overrides: Record<string, unknown> = {}) {
  return { annualCtc, joiningDate: isoDate(30), validTill: isoDate(7), location: 'Head Office', notes: 'QA automation offer', ...overrides };
}
