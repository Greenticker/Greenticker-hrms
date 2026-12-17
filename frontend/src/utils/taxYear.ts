/** Financial-year helpers. A financial year is written like the backend does: '2026-27'. */

const fyFrom = (start: number) => `${start}-${String(start + 1).slice(-2)}`;

export const currentFy = (d = new Date()) => fyFrom(d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1);

/** The Income-tax Act, 2025 applies from 1 April 2026. It has a "tax year" in place of the assessment year. */
export const isNewAct = (fy: string) => Number(fy.slice(0, 4)) >= 2026;
export const yearLabel = (fy: string) => (isNewAct(fy) ? `tax year ${fy}` : `assessment year ${fyFrom(Number(fy.slice(0, 4)) + 1)}`);

/** The quarter due for filing: the last one that has ended. */
export function lastFinishedQuarter(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() - 3, 1);
  return { fy: currentFy(d), quarter: `Q${((Math.floor(d.getMonth() / 3) + 3) % 4) + 1}` };
}

/** '2026-12-31' as 31/12/2026. */
export const formatDate = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
