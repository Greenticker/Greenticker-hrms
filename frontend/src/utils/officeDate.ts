/**
 * Attendance is filed by the office's calendar day (India, IST), the same day the server uses.
 * `new Date().toISOString()` gives the UTC day instead, which is still "yesterday" before 5:30 AM IST.
 */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export const officeToday = (): string => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
export const officeMonth = (): string => officeToday().slice(0, 7);
