import { test as base, expect } from './recruitment';
import { body } from '../api';

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utcToday = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; };

type LeaveFixtures = {
  /** Dates (YYYY-MM-DD) for a future week, as offsets from its Monday (0 = Mon … 4 = Fri, 7 = next Mon).
   *  None is a holiday anywhere and none overlaps open leave of `employeeId`. Weeks are picked at random 2-4 years out. */
  futureDates: (offsets: number[], employeeId: string) => Promise<string[]>;
  /** A weekday between `minAgo` and `maxAgo` days in the past that is free for `employeeId`. */
  pastWeekday: (minAgo: number, maxAgo: number, employeeId: string) => Promise<string>;
  /** Remember a leave request; HR cancels it after the test if it is still pending or approved. */
  trackLeave: (leaveId: string) => void;
};

export const test = base.extend<LeaveFixtures & { _blocked: (employeeId: string) => Promise<(d: string) => boolean> }>({
  _blocked: async ({ as }, use) => {
    const hr = await as('HR');
    const hol = new Set((((await body(await hr.leave.holidays({ all: true }))).holidays || []) as any[]).map((h) => h.date));
    await use(async (employeeId) => {
      const reqs = (((await body(await hr.leave.requests({ scope: 'all', employeeId }))).requests || []) as any[])
        .filter((r) => ['PENDING', 'APPROVED'].includes(r.status));
      return (d: string) => hol.has(d) || reqs.some((r) => r.startDate <= d && d <= r.endDate);
    });
  },

  futureDates: async ({ _blocked }, use) => {
    await use(async (offsets, employeeId) => {
      const blocked = await _blocked(employeeId);
      const today = utcToday();
      const monday0 = new Date(today.getTime() + ((8 - today.getUTCDay()) % 7 || 7) * DAY);
      for (let attempt = 0; attempt < 200; attempt++) {
        const week = 100 + Math.floor(Math.random() * 100);
        const monday = new Date(monday0.getTime() + week * 7 * DAY);
        const dates = offsets.map((o) => iso(new Date(monday.getTime() + o * DAY)));
        const span = Array.from({ length: Math.max(...offsets) - Math.min(...offsets) + 1 }, (_, i) => iso(new Date(monday.getTime() + (Math.min(...offsets) + i) * DAY)));
        if (!span.some((d) => blocked(d) && new Date(d + 'T00:00:00Z').getUTCDay() % 6 !== 0)) return dates;
      }
      throw new Error('No free week found for the test leave.');
    });
  },

  pastWeekday: async ({ _blocked }, use) => {
    await use(async (minAgo, maxAgo, employeeId) => {
      const blocked = await _blocked(employeeId);
      for (let ago = minAgo; ago <= maxAgo; ago++) {
        const d = new Date(utcToday().getTime() - ago * DAY);
        if (d.getUTCDay() % 6 !== 0 && !blocked(iso(d))) return iso(d);
      }
      throw new Error(`No free weekday ${minAgo}-${maxAgo} days ago.`);
    });
  },

  trackLeave: async ({ as }, use) => {
    const ids: string[] = [];
    await use((leaveId) => { ids.push(leaveId); });
    const hr = await as('HR');
    for (const leaveId of ids) {
      const r = (await body(await hr.leave.request(leaveId))).request;
      if (r && ['PENDING', 'APPROVED'].includes(r.status)) await hr.leave.decide(leaveId, 'CANCELLED', 'QA automation cleanup').catch(() => undefined);
    }
  },
});

export { expect };
