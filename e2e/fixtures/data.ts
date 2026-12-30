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
