import * as XLSX from 'xlsx';

/** Monthly return files in the layouts the EPFO and ESIC portals use. Every cell is text, as both templates need. */

export interface PfRow {
  uan: string; employeeCode: string; name: string; gross: number; pfWage: number; epsWage: number; edliWage: number;
  employee: number; eps: number; employerEpf: number; ncpDays: number; refund: number;
}
export interface EsicRow { ipNumber: string; name: string; days: string; wages: string; reason: string; lastWorkingDay: string }
export interface StatutorySheet<T> { month: string; fy: string; rows: T[]; warnings: string[] }

const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function textSheet(rows: string[][], widths: number[]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  Object.keys(ws).forEach((ref) => {
    if (ref[0] !== '!') Object.assign(ws[ref], { t: 's', z: '@' });
  });
  ws['!cols'] = widths.map((wch) => ({ wch }));
  return ws;
}

/** EPFO ECR sheet with the grand total and the account-wise summary. */
export function downloadPfExcel({ month, fy, rows }: StatutorySheet<PfRow>) {
  const sum = (k: keyof PfRow) => rows.reduce((t, r) => t + Number(r[k]), 0);
  const edli = sum('edliWage');
  const ac1 = sum('employee') + sum('employerEpf');
  const ac10 = sum('eps');
  const half = edli * 0.005;
  const line = (label: string, value: string, left = '', leftValue = '') => [left, leftValue, '', '', label, '=', value];
  const monthLabel = new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1).toLocaleDateString('en-IN', { month: 'long' });

  const ws = textSheet([
    [''], [''],
    ['Month:', monthLabel],
    ['Financial Year:', fy.slice(0, 4)],
    [''],
    ['UAN(1)', 'Emp number(2)', 'Emp name(3)', 'Gross Wages(4)', 'PF Wages(5)', 'EPS Wages(6)', 'EDLI Wages(7)', 'EPF Contribution(8)', 'EPS Contribution(9)',
      'Employer EPF Contribution(10)', 'NCP Days(11)', 'Refund of advance(12)'],
    ...rows.map((r) => [r.uan, r.employeeCode, r.name, money(r.gross), money(r.pfWage), money(r.epsWage), money(r.edliWage), money(r.employee), money(r.eps),
      money(r.employerEpf), String(r.ncpDays), String(r.refund)]),
    ['Grand Total', '', '', ...(['gross', 'pfWage', 'epsWage', 'edliWage', 'employee', 'eps', 'employerEpf'] as const).map((k) => money(sum(k))), '', ''],
    [''],
    line('Account No:01 (Column Nos.8+10)', money(ac1)),
    line('Account No:02 (0.50000% of Column No. 7)', money(half)),
    line('Account No:10 (Column No.9)', money(ac10)),
    line('Account No:21 EDLI WAGES *0.50000%', money(half), 'EDLI Wages:', money(edli)),
    line('Account No:22 EDLI Wages *0.00000%', '0', 'Pension Wages:', money(sum('epsWage'))),
    line('Total', money(ac1 + half + ac10 + half)),
  ], [16, 16, 26, 15, 42, 14, 14, 19, 19, 28, 13, 21]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'pf-ecr');
  XLSX.writeFile(wb, `PF_ECR_${month}.xlsx`);
}

const ESIC_HEAD = [
  'IP Number \n(10 Digits)', 'IP Name\n( Only alphabets and space )', 'No of Days for which wages paid/payable during the month', 'Total Monthly Wages',
  ' Reason Code for Zero workings days(numeric only; provide 0 for all other reasons- Click on the link for reference)',
  ' Last Working Day\n( Format DD/MM/YYYY  or DD-MM-YYYY)',
];
const BLANK = 'Leave last working day as blank';
const GIVE = 'Please provide last working day (dd/mm/yyyy). IP will not appear from next wage period';
const ESIC_REASONS = [
  ['Without Reason', BLANK], ['On Leave', BLANK], ['Left Service', GIVE], ['Retired', GIVE],
  ['Out of Coverage', 'Please provide last working day (dd/mm/yyyy). IP will not appear from next contribution period. This option is valid only if Wage Period is April/October. In case any other month then IP will continue to appear in the list'],
  ['Expired', GIVE], ['Non Implemented area', 'Please provide last working day (dd/mm/yyyy).'], ['Compliance by Immediate Employer', BLANK], ['Suspension of work', BLANK],
  ['Strike/Lockout', BLANK], ['Retrenchment', GIVE], ['No Work', BLANK], ['Doesnt Belong To This Employer', BLANK], ['Duplicate IP', BLANK],
];

/** ESIC monthly contribution file. The portal only accepts the old .xls format. */
export function downloadEsicExcel({ month, rows }: StatutorySheet<EsicRow>) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    textSheet([ESIC_HEAD, ...rows.map((r) => [r.ipNumber, r.name, r.days, r.wages, r.reason, r.lastWorkingDay])], [18, 32, 28, 26, 31, 28]),
    'Sheet1'
  );
  XLSX.utils.book_append_sheet(
    wb,
    textSheet([[''], ['Reason', 'Code', 'Note'], ...ESIC_REASONS.map(([reason, note], code) => [reason, String(code), note])], [34, 8, 90]),
    'Instructions & Reason Codes'
  );
  XLSX.writeFile(wb, `ESIC_MC_${month}.xls`, { bookType: 'biff8' });
}
