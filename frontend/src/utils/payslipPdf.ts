import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { PayLine, PayslipFull } from '../services/payrollService';

const fmt = (n: number | undefined) =>
  (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const earningsOf = (p: PayslipFull) =>
  p.earnings?.length
    ? p.earnings
    : [
        { code: 'BASIC', name: 'Basic', amount: p.basicSalary || 0 },
        { code: 'HRA', name: 'HRA', amount: p.hra || 0 },
        { code: 'SPECIAL', name: 'Special allowance', amount: p.specialAllowance || 0 },
        { code: 'CONVEYANCE', name: 'Conveyance', amount: p.conveyanceAllowance || 0 },
      ].filter((l) => l.amount);
export const deductionsOf = (p: PayslipFull) =>
  p.deductions?.length
    ? p.deductions
    : [
        { code: 'PF', name: 'Provident fund', amount: p.providentFund || 0 },
        { code: 'PT', name: 'Professional tax', amount: p.professionalTax || 0 },
        { code: 'TDS', name: 'Income tax (TDS)', amount: p.tds || 0 },
        { code: 'OTHER', name: 'Other deductions', amount: p.otherDeductions || 0 },
      ].filter((l) => l.amount);

/** Rupees in words, Indian numbering: 61885 -> "Rupees Sixty One Thousand Eight Hundred Eighty Five Only". */
function amountInWords(num: number): string {
  const n = Math.round(Math.abs(num));
  if (n === 0) return 'Rupees Zero Only';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
    'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number): string => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? ' ' + ones[x % 10] : ''}`);
  const three = (x: number): string => (x >= 100 ? `${ones[Math.floor(x / 100)]} Hundred${x % 100 ? ' ' + two(x % 100) : ''}` : two(x));
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${three(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (rest) parts.push(three(rest));
  return `Rupees ${parts.join(' ').trim()} Only`;
}

/** CLASSIC payslip layout (Master + Actual columns) — "Payslip sample - 1". */
function payslipPdfClassic(doc: jsPDF, p: PayslipFull) {
  doc.setFontSize(13);
  doc.text(`Payslip for the month of ${p.monthName}`, 105, 16, { align: 'center' });
  autoTable(doc, {
    startY: 22,
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 1.5 },
    body: [
      [`Name: ${p.employeeName}`, `Employee No: ${p.employeeCode}`],
      [`Joining Date: ${p.joiningDate || ''}`, `Bank Name: ${p.bankName || ''}`],
      [`Designation: ${p.designation || ''}`, `Bank Account No: ${p.bankAccountNumber || ''}`],
      [`Department: ${p.department || ''}`, `PAN Number: ${p.panNumber || ''}`],
      [`Location: ${p.location || ''}`, `PF No: ${p.pfAccountNumber || ''}`],
      [`Effective Work Days: ${p.workedDays}`, `PF UAN: ${p.pfUan || ''}`],
      [`LOP: ${p.lopDays}`, ''],
    ],
  });
  const e = earningsOf(p);
  const d = deductionsOf(p);
  const masterTotal = e.reduce((s, l) => s + ((l as PayLine).full ?? l.amount), 0);
  const rows = Array.from({ length: Math.max(e.length, d.length) }, (_, i) => [
    e[i]?.name || '', e[i] ? fmt((e[i] as PayLine).full ?? e[i].amount) : '', e[i] ? fmt(e[i].amount) : '',
    d[i]?.name || '', d[i] ? fmt(d[i].amount) : '',
  ]);
  autoTable(doc, {
    startY: (doc as any).lastAutoTable.finalY + 2,
    head: [['Earnings', 'Master', 'Actual', 'Deductions', 'Actual']],
    body: [...rows, ['Total Earnings: INR', fmt(masterTotal), fmt(p.grossSalary), 'Total Deductions: INR', fmt(p.totalDeductions)]],
    styles: { fontSize: 8, cellPadding: 1.5 },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 4: { halign: 'right' } },
    headStyles: { fillColor: [241, 245, 249], textColor: 20, halign: 'center' },
  });
  const y = (doc as any).lastAutoTable.finalY + 8;
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text(`Net Pay for the month (Total Earnings - Total Deductions): ${fmt(p.netSalary)}`, 14, y);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(9);
  doc.text(`(${amountInWords(p.netSalary)})`, 14, y + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('This is a system generated payslip and does not require signature.', 105, y + 16, { align: 'center' });
}

/** DETAILED payslip layout (Salary Rate / Arrears / Amount) — "Payslip sample - 3". */
function payslipPdfDetailed(doc: jsPDF, p: PayslipFull) {
  const mmYY = (() => {
    const [y, m] = p.month.split('-');
    const mon = new Date(Number(y), Number(m) - 1, 1).toLocaleString('en-US', { month: 'short' });
    return `${mon}-${y.slice(2)}`;
  })();
  doc.setFontSize(12);
  doc.text(`Salary Slip For The Month Of ${mmYY} (From ${p.periodFrom || ''} To ${p.periodTo || ''})`, 105, 15, { align: 'center' });
  autoTable(doc, {
    startY: 20,
    theme: 'grid',
    styles: { fontSize: 7.5, cellPadding: 1.2 },
    body: [
      [`Employee Name : ${p.employeeName}`, `Code : ${p.employeeCode}`],
      ["Father's Name :", `DOJ : ${p.joiningDate || ''}`],
      [`DOB : ${p.dob || ''}`, 'DOC :'],
      [`PAN : ${p.panNumber || ''}`, `PF A/c No : ${p.pfAccountNumber || ''}`],
      [`Gender : ${p.gender || ''}`, `UAN : ${p.pfUan || ''}`],
      [`Dept : ${p.department || ''}`, `ESI IP No. : ${p.esicNumber || ''}`],
      [`DESG : ${p.designation || ''}`, `Bank Name : ${p.bankName || ''}`],
      ['', `Bank A/C No. : ${p.bankAccountNumber || ''}`],
    ],
  });
  autoTable(doc, {
    startY: (doc as any).lastAutoTable.finalY + 1,
    theme: 'grid',
    styles: { fontSize: 7.5, cellPadding: 1.2 },
    body: [[`Month Days : ${p.daysInMonth ?? ''}`, `Pay Days : ${p.workedDays}`, `LOP Days : ${p.lopDays}`, 'Overtime Hours : 0.00']],
  });
  const e = earningsOf(p);
  const d = deductionsOf(p);
  const rows = Array.from({ length: Math.max(e.length, d.length) }, (_, i) => {
    const el = e[i] as PayLine | undefined;
    const isArr = el?.code === 'ARREARS';
    return [
      el?.name || '', el ? fmt(el.full ?? el.amount) : '', isArr ? fmt(el!.amount) : '', el ? fmt(el.amount) : '',
      d[i]?.name || '', d[i] ? fmt(d[i].amount) : '',
    ];
  });
  autoTable(doc, {
    startY: (doc as any).lastAutoTable.finalY + 1,
    head: [['Earnings', 'Salary Rate', 'Arrears', 'Amount', 'Deductions', 'Amount']],
    body: [...rows, ['Total Earnings', '', '', fmt(p.grossSalary), 'Total Deductions', fmt(p.totalDeductions)]],
    styles: { fontSize: 7.5, cellPadding: 1.2 },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 5: { halign: 'right' } },
    headStyles: { fillColor: [241, 245, 249], textColor: 20, halign: 'center' },
  });
  const y = (doc as any).lastAutoTable.finalY + 7;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`Net Pay : ${fmt(p.netSalary)}`, 14, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`In words : ${amountInWords(p.netSalary)}`, 14, y + 6);
  doc.text('*This is a system generated payslip and does not require signature', 14, y + 13);
}

/** Builds the payslip PDF in the org's chosen template. With a password, the file opens only with it. */
export function payslipPdf(p: PayslipFull, password?: string, template: 'CLASSIC' | 'DETAILED' = 'CLASSIC') {
  const doc = password
    ? new jsPDF({ encryption: { userPassword: password, ownerPassword: `${password}#owner`, userPermissions: ['print'] } })
    : new jsPDF();
  if (template === 'DETAILED') payslipPdfDetailed(doc, p);
  else payslipPdfClassic(doc, p);
  doc.save(`payslip_${p.employeeCode}_${p.month}.pdf`);
}

/** Financial-year period of a payroll month: FY "2026-27" and quarter 1-4 (April-June is Q1). */
export const fyPeriodOf = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return { fy: `${start}-${String(start + 1).slice(-2)}`, quarter: Math.floor(((m + 8) % 12) / 3) + 1 };
};

/**
 * Quarterly or yearly salary slip: a statement page for the period (month by month, totals and
 * component totals), followed by every month's payslip. One file, protected like a single payslip.
 */
export function periodPayslipPdf(slips: PayslipFull[], label: string, fileTag: string, password?: string, template: 'CLASSIC' | 'DETAILED' = 'CLASSIC') {
  const list = [...slips].sort((a, b) => a.month.localeCompare(b.month));
  if (!list.length) return;
  const first = list[list.length - 1];
  const doc = password
    ? new jsPDF({ encryption: { userPassword: password, ownerPassword: `${password}#owner`, userPermissions: ['print'] } })
    : new jsPDF();
  const sum = (f: (p: PayslipFull) => number) => list.reduce((t, p) => t + (Number(f(p)) || 0), 0);
  const byName = (lines: (p: PayslipFull) => { name: string; amount: number }[]) => {
    const out = new Map<string, number>();
    list.forEach((p) => lines(p).forEach((l) => out.set(l.name, (out.get(l.name) || 0) + (Number(l.amount) || 0))));
    return [...out.entries()].filter(([, v]) => v);
  };

  doc.setFontSize(13);
  doc.text(`Salary statement: ${label}`, 105, 16, { align: 'center' });
  autoTable(doc, {
    startY: 22, theme: 'grid', styles: { fontSize: 8, cellPadding: 1.5 },
    body: [
      [`Name: ${first.employeeName}`, `Employee No: ${first.employeeCode}`],
      [`Designation: ${first.designation || ''}`, `Department: ${first.department || ''}`],
      [`PAN Number: ${first.panNumber || ''}`, `Months in this statement: ${list.length}`],
    ],
  });
  let y = (doc as any).lastAutoTable.finalY + 6;
  autoTable(doc, {
    startY: y, theme: 'grid', styles: { fontSize: 8, cellPadding: 1.5 }, headStyles: { fillColor: [30, 58, 138] },
    head: [['Month', 'Paid days', 'Gross pay', 'Deductions', 'Net pay']],
    body: list.map((p) => [p.monthName, `${p.workedDays ?? ''}${p.daysInMonth ? ` / ${p.daysInMonth}` : ''}`, fmt(p.grossSalary), fmt(p.totalDeductions), fmt(p.netSalary)]),
    foot: [['Total', '', fmt(sum((p) => p.grossSalary)), fmt(sum((p) => p.totalDeductions)), fmt(sum((p) => p.netSalary))]],
    footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
  });
  y = (doc as any).lastAutoTable.finalY + 6;
  const earn = byName(earningsOf);
  const ded = byName(deductionsOf);
  const rows = Array.from({ length: Math.max(earn.length, ded.length) }, (_, i) => [
    earn[i]?.[0] || '', earn[i] ? fmt(earn[i][1]) : '', ded[i]?.[0] || '', ded[i] ? fmt(ded[i][1]) : '',
  ]);
  autoTable(doc, {
    startY: y, theme: 'grid', styles: { fontSize: 8, cellPadding: 1.5 }, headStyles: { fillColor: [30, 58, 138] },
    head: [['Earnings (period total)', 'Amount', 'Deductions (period total)', 'Amount']],
    body: rows,
    columnStyles: { 1: { halign: 'right' }, 3: { halign: 'right' } },
  });
  y = (doc as any).lastAutoTable.finalY + 8;
  const employer = byName((p) => p.employerContributions || []);
  doc.setFontSize(8.5);
  if (employer.length) {
    doc.text(`Paid by the employer on top: ${employer.map(([n, v]) => `${n} ${fmt(v)}`).join(', ')}`, 14, y, { maxWidth: 182 });
    y += 8;
  }
  doc.text(`Net pay for the period in words: ${amountInWords(sum((p) => p.netSalary))}`, 14, y, { maxWidth: 182 });
  doc.text('The monthly payslips follow on the next pages. *System generated; no signature required.', 14, y + 7);

  list.forEach((p) => {
    doc.addPage();
    if (template === 'DETAILED') payslipPdfDetailed(doc, p);
    else payslipPdfClassic(doc, p);
  });
  doc.save(`payslips_${first.employeeCode}_${fileTag}.pdf`);
}
