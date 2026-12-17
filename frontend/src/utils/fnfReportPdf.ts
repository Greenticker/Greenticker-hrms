import jsPDF from 'jspdf';
import autoTable, { RowInput } from 'jspdf-autotable';
import { FnfReport } from '../types/modules';

/**
 * The "Provisional Full & Final Settlement" statement, laid out like the company's template:
 * page 1 settlement details, page 2 month-wise salary, page 3 income tax computation, then the notes.
 */

const LEFT = 14;
const GREY: [number, number, number] = [120, 120, 120];
const LINE: [number, number, number] = [190, 190, 190];
const BOX: [number, number, number] = [242, 242, 242];

const money = (n?: number) => (n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso?: string) =>
  iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace('Sept', 'Sep') : '-';

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
  'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

/** 123621 -> "One Lakh Twenty Three Thousand Six Hundred and Twenty One Rupees only" */
export function amountInWords(amount: number): string {
  const n = Math.round(Math.abs(amount));
  const two = (x: number) => (x < 20 ? ONES[x] : `${TENS[Math.floor(x / 10)]} ${ONES[x % 10]}`.trim());
  const words = (x: number): string[] => {
    const out: string[] = [];
    for (const [size, name] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']] as const) {
      const count = Math.floor(x / size);
      if (count) out.push(...(count > 99 ? words(count) : [two(count)]), name);
      x %= size;
      if (size === 100 && count && x) out.push('and');
    }
    if (x) out.push(two(x));
    return out;
  };
  return n === 0 ? 'Zero Rupees only' : `${words(n).join(' ')} ${n === 1 ? 'Rupee' : 'Rupees'} only`;
}

/** The company logo as a data URL, or null when none is uploaded or it can't be read. */
async function loadLogo(url: string): Promise<{ data: string; ratio: number } | null> {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bitmap = await createImageBitmap(await res.blob());
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 500 / Math.max(bitmap.width, bitmap.height)); // printed small, so keep the file small
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL('image/png'), ratio: bitmap.width / bitmap.height };
  } catch {
    return null;
  }
}

export async function fnfReportPdf(r: FnfReport): Promise<jsPDF> {
  const doc = new jsPDF();
  const RIGHT = doc.internal.pageSize.getWidth() - LEFT;
  const PAGE_H = doc.internal.pageSize.getHeight();
  const WIDTH = RIGHT - LEFT;
  const logo = await loadLogo(r.company.logoUrl);

  const write = (text: string, x: number, y: number, size = 8, bold = false, align: 'left' | 'right' | 'center' = 'left') => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    doc.text(text, x, y, { align });
  };
  const grey = (text: string, x: number, y: number, size = 7) => {
    doc.setTextColor(...GREY);
    write(text, x, y, size);
    doc.setTextColor(0);
  };
  const rule = (y: number, from = LEFT, to = RIGHT) => {
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(from, y, to, y);
  };
  /** Label above value, four to a row. Returns the y below the grid. */
  const grid = (cells: [string, string][], y: number, perRow = 4): number => {
    const w = WIDTH / perRow;
    for (let i = 0; i < cells.length; i += perRow) {
      const values = cells.slice(i, i + perRow).map(([, v]) => {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        return doc.splitTextToSize(v || '-', w - 3) as string[];
      });
      cells.slice(i, i + perRow).forEach(([label], c) => {
        grey(label, LEFT + c * w, y);
        write(values[c].join('\n'), LEFT + c * w, y + 4);
      });
      y += 7 + 3.6 * Math.max(...values.map((v) => v.length));
    }
    return y;
  };

  const header = (): number => {
    write('PROVISIONAL FULL & FINAL SETTLEMENT', LEFT, 16, 13, true);
    write(r.company.name || '-', LEFT, 22, 9);
    let y = 26;
    if (r.company.address) {
      doc.setFontSize(7.5);
      const lines = doc.splitTextToSize(r.company.address, WIDTH - 55) as string[];
      grey(lines.join('\n'), LEFT, y, 7.5);
      y += 3.4 * lines.length;
    }
    if (logo) {
      const h = Math.min(16, 45 / logo.ratio);
      doc.addImage(logo.data, 'PNG', RIGHT - h * logo.ratio, 10, h * logo.ratio, h, undefined, 'FAST');
    }
    y += 6;
    write((r.employee.name || '').toUpperCase(), LEFT, y, 11, true);
    rule(y + 3);
    const e = r.employee;
    y = grid([
      ['Employee Number', e.employeeNumber], ['Date Joined', day(e.dateJoined)], ['Department', e.department], ['Designation', e.designation],
      ['Payment Mode', e.paymentMode], ['UAN', e.uan], ['PF Number', e.pfNumber], ['PAN Number', e.pan],
      ['Date Of Leaving', day(e.dateOfLeaving)], ['Settlement Date', day(e.settlementDate)],
    ], y + 9);
    rule(y - 2);
    return y + 4;
  };

  // ---------------------------------------------------------------- page 1
  let y = header();
  write('PROVISIONAL FULL & FINAL SETTLEMENT DETAILS', LEFT, y, 9.5, true);
  const d = r.details;
  y = grid([
    ['Working Days', d.workingDays.toFixed(1)], ['Loss of Pay Days', d.lossOfPayDays.toFixed(2)],
    ['Leave Encashment Days', d.leaveEncashmentDays.toFixed(2)], ['Last Salary Processed', d.lastSalaryProcessed], ['F & F Processed', d.fnfProcessed],
  ], y + 7, 5);
  rule(y - 2);
  y += 4;

  const mid = LEFT + WIDTH / 2;
  const top = y;
  const column = (title: string, rows: { label: string; amount: number }[], totalLabel: string, total: number, from: number, to: number, start: number) => {
    let cy = start;
    write(title, from, cy, 8.5, true);
    cy += 6;
    rows.forEach((row) => {
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      const lines = doc.splitTextToSize(row.label, to - from - 26) as string[];
      write(lines.join('\n'), from, cy);
      write(money(row.amount), to, cy, 8, false, 'right');
      cy += 1.9 + 3.6 * lines.length;
    });
    write(totalLabel, from, cy + 1, 8, true);
    write(money(total), to, cy + 1, 8, true, 'right');
    return cy + 9;
  };
  const leftEnd = column('EARNINGS', r.earnings, 'Total Earnings (A)', r.totals.earnings, LEFT, mid - 4, top);
  let rightEnd = column('CONTRIBUTIONS', r.contributions, 'Total Contributions (B)', r.totals.contributions, mid + 4, RIGHT, top);
  rightEnd = column('TAXES & DEDUCTIONS', r.deductions, 'Total Taxes & Deductions (C)', r.totals.deductions, mid + 4, RIGHT, rightEnd);
  y = Math.max(leftEnd, rightEnd);
  doc.setDrawColor(...LINE);
  doc.line(mid, top - 3, mid, y - 4);

  const net = r.totals.netPayable;
  doc.setFillColor(...BOX);
  doc.rect(LEFT, y, WIDTH, 18, 'F');
  write(net < 0 ? 'Net Recoverable from Employee ( B + C - A )' : 'Net Salary Payable ( A - B - C )', LEFT + 3, y + 7, 8.5, true);
  write(money(Math.abs(net)), RIGHT - 3, y + 7, 9, true, 'right');
  write('Net Salary in words', LEFT + 3, y + 13.5);
  write(amountInWords(net), RIGHT - 3, y + 13.5, 8, false, 'right');
  grey('**Note : All amounts displayed in this payslip are in INR', LEFT, y + 24);

  // ---------------------------------------------------------------- page 2
  const cum = r.cumulative;
  const months = cum.months;
  doc.addPage();
  y = header();
  write(`CUMULATIVE MONTHLY SALARY(FY: ${cum.fy})`, LEFT, y, 9.5, true);
  const small = months.length > 8 ? 5.3 : 6.4;
  const table = {
    theme: 'plain' as const,
    margin: { left: LEFT, right: LEFT },
    styles: { fontSize: small, cellPadding: { top: 1.3, bottom: 1.3, left: 0.6, right: 0.6 }, textColor: 0, lineColor: LINE, lineWidth: { bottom: 0.1 } },
    headStyles: { fillColor: BOX, fontStyle: 'bold' as const },
    didParseCell: (cell: any) => {
      if (cell.column.index > 0) cell.cell.styles.halign = 'right';
    },
  };
  autoTable(doc, {
    ...table,
    startY: y + 3,
    head: [['Particulars', 'Total', ...months.map((m) => m.label)]],
    body: [
      ...cum.components.map((c) => [c.name, money(c.total), ...months.map((m) => money(c.values[m.month]))]),
      ['Total Earnings (including PF-Employer)', money(cum.totals.total), ...months.map((m) => money(cum.totals.values[m.month]))]
        .map((content) => ({ content, styles: { fontStyle: 'bold' as const } })),
    ],
    columnStyles: { 0: { cellWidth: 32 } },
  });
  y = (doc as any).lastAutoTable.finalY + 5;
  if (cum.missingMonths.length) {
    doc.setFontSize(7);
    const lines = doc.splitTextToSize(
      `No approved payslip on record for ${cum.missingMonths.join(', ')}. These months are shown as 0.00 and are not part of the totals or the tax computation.`, WIDTH) as string[];
    grey(lines.join('\n'), LEFT, y);
    y += 3.4 * lines.length + 1;
  }
  y += 5;
  write(`GROSS EARNING OUTSIDE SALARY (FY: ${cum.fy})`, LEFT, y, 9.5, true);
  autoTable(doc, {
    ...table,
    startY: y + 3,
    styles: { ...table.styles, fontSize: 6.4 },
    head: [['Particulars', 'Total']],
    body: [['Total Earnings', money(0)]],
    tableWidth: 80,
  });
  grey('**Note : All amounts displayed in this statement are in INR', LEFT, (doc as any).lastAutoTable.finalY + 6);

  // ---------------------------------------------------------------- page 3
  const t = r.tax;
  const via = t.chapterVIA;
  doc.addPage();
  write('Provisional Income Tax Computation', LEFT + WIDTH / 2, 13, 11, true, 'center');

  const whole = (n: number) => money(n);
  const line = (label: string, amount?: number, bold = false): RowInput => [
    { content: label, colSpan: 3, styles: { fontStyle: bold ? 'bold' : 'normal' } },
    { content: amount === undefined ? '' : whole(amount), styles: { fontStyle: bold ? 'bold' : 'normal' } },
  ];
  const head = (a: string, b: string, c: string): RowInput => ['', a, b, c].map((content) => ({ content, styles: { fontStyle: 'bold' as const } }));
  const gd = (label: string, [gross, deductible]: number[]): RowInput => [label, '', whole(gross), whole(deductible)];
  const gqd = (label: string, [gross, deductible]: number[]): RowInput => [label, whole(gross), whole(deductible), whole(deductible)];
  const formStyle = {
    theme: 'grid' as const,
    margin: { left: LEFT, right: LEFT, top: 12, bottom: 10 },
    styles: { fontSize: 6.3, cellPadding: { top: 0.5, bottom: 0.5, left: 1.2, right: 1.2 }, textColor: 0, lineColor: [150, 150, 150] as [number, number, number], lineWidth: 0.1 },
  };
  autoTable(doc, {
    ...formStyle,
    startY: 16,
    body: [
      ['Employee Name', r.employee.name || '-', 'PAN No. of Employee', r.employee.pan || '-'],
      ['PAN No. of Employer', r.company.pan || '-', 'TAN No. of Employer', r.company.tan || '-'],
    ],
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 34 }, 2: { fontStyle: 'bold', cellWidth: 34 } },
  });
  autoTable(doc, {
    ...formStyle,
    startY: (doc as any).lastAutoTable.finalY,
    columnStyles: { 0: { cellWidth: WIDTH - 75 }, 1: { cellWidth: 25, halign: 'right' }, 2: { cellWidth: 25, halign: 'right' }, 3: { cellWidth: 25, halign: 'right' } },
    didParseCell: (cell) => {
      if (cell.column.index === 0) cell.cell.styles.halign = 'left';
    },
    body: [
      line(`Details of salary and tax deduction (FY: ${cum.fy})`, undefined, true),
      line('1. Gross Salary', undefined, true),
      line('   (a) Salary as per provisions contained in section 17(1)', t.grossSalary),
      line('   (b) Value of perquisites under section 17(2) (as per Form No.123, wherever applicable)', 0),
      line('   (c) Profits in lieu of salary under section 17(3) (as per Form No.123, wherever applicable)', 0),
      line('   (d) Total', t.grossSalary, true),
      line('   (e) Reported total amount of salary received from other employer(s)', t.previousEmployerSalary),
      line('2. Less: Allowances to the extent exempt under section 10', undefined, true),
      line('   (a) Travel concession or assistance under section 10(5)', t.exemptTravel),
      line('   (b) Death-cum-retirement gratuity under section 10(10)', t.exemptGratuity),
      line('   (c) Commuted value of pension under section 10(10A)', 0),
      line('   (d) Cash equivalent of leave salary encashment under section 10(10AA)', t.exemptLeaveEncashment),
      line('   (e) House rent allowance under section 10(13A)', t.exemptHra),
      line('   (f) Amount of any other exemption under section 10', 0),
      line('   (g) Total amount of any other exemption under section 10', 0),
      line('   (h) Total amount of exemption claimed under section 10 [2(a)+2(b)+2(c)+2(d)+2(e)+2(g)]', t.exemptTotal, true),
      line('3. Total amount of salary received from current employer [1(d)-2(h)]', t.currentEmployerSalary, true),
      line('4. Less: Deductions under section 16', undefined, true),
      line('   (a) Standard deduction under section 16(ia)', t.standardDeduction),
      line('   (b) Entertainment allowance under section 16(ii)', 0),
      line('   (c) Tax on employment under section 16(iii)', t.professionalTax),
      line('5. Total amount of deductions under section 16 [4(a)+4(b)+4(c)]', t.section16Total, true),
      line('6. Income chargeable under the head "Salaries" [(3+1(e)-5]', t.salaryIncome, true),
      line('7. Add: Any other income reported by the employee under section 392 (2B)', undefined, true),
      line('   (a) Income (or admissible loss) from house property reported by employee', t.houseProperty),
      line('   (b) Income under the head Other Sources', 0),
      line('8. Total amount of other income reported by the employee [7(a)+7(b)]', t.houseProperty, true),
      line('9. Gross total income (6+8)', t.grossTotalIncome, true),
      line('10. Deductions under Chapter VI-A', undefined, true),
      head('', 'Gross Amount', 'Deductible Amount'),
      gd('   (a) Life insurance premia, contributions to provident fund etc. under section 123', via.lic),
      gd('   (b) Contribution to certain pension funds under section 123', [0, 0]),
      gd('   (c) Contribution by taxpayer to pension scheme under section 124', [0, 0]),
      gd('   (d) Total deduction under section 123 and 124', via.lic),
      gd('   (e) Amount paid / deposited to notified pension scheme under section 124', via.nps),
      gd('   (f) Contribution by employer to pension scheme under section 124', via.employerNps),
      gd('   (g) Health insurance premia under section 126', via.health),
      gd('   (h) Interest on loan taken for higher education under section 129', via.educationLoan),
      head('Gross Amount', 'Qualifying Amount', 'Deductible Amount'),
      gqd('   (i) Donations to certain funds, charitable institutions, etc. under section 133', via.donations),
      gqd('   (j) Interest on deposits in savings account under section 153', via.savings),
      gqd('   (k) Amount deductible under any other provision(s) of Chapter VI-A', via.other),
      line('   (l) Total of amount deductible under any other provision(s) of Chapter VI-A', via.otherTotal),
      line('11. Aggregate of deductible amount under Chapter VI-A [10(a)+10(b)+10(c)+10(e)+10(f)+10(g)+10(h)+10(l)]', t.aggregateDeductions, true),
      line('12. Total taxable income (9-11)', t.taxableIncome, true),
      line('13. Tax on total income', t.tax),
      line('14. Rebate under section 87A, if applicable', t.rebate),
      line('15. Surcharge, wherever applicable', t.surcharge),
      line('16. Health and education cess', t.cess),
      line('17. Tax payable (13+15+16-14)', t.taxPayable, true),
      line('18. Less: Relief under section 89', 0),
      line('19. Net tax payable (17-18)', t.netTaxPayable, true),
      line('20. Tax Paid Till Now', t.taxPaid),
      line('21. Remaining Tax To Be Paid', t.remainingTax, true),
    ],
  });
  autoTable(doc, {
    ...formStyle,
    startY: (doc as any).lastAutoTable.finalY + 3,
    styles: { ...formStyle.styles, fontSize: months.length > 8 ? 5.3 : 6.3, halign: 'right' },
    headStyles: { fillColor: BOX, textColor: 0, fontStyle: 'bold' },
    head: [
      [{ content: 'Tax Deductions Details', colSpan: months.length + 2, styles: { halign: 'left' } }],
      ['Month', ...months.map((m) => m.label.replace(' *', '')), 'Total Tax'],
    ],
    body: [['Tax', ...months.map((m) => money(cum.tds.values[m.month])), money(cum.tds.total)]],
    columnStyles: { 0: { halign: 'left' } },
  });

  // ---------------------------------------------------------------- notes
  y = (doc as any).lastAutoTable.finalY + 8;
  if (y > PAGE_H - 22) {
    doc.addPage();
    y = 18;
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  const note = doc.splitTextToSize(
    'Important : This is a provisional settlement statement and the values can change, if the employer issuing this statement make amendments, before issuing final F&F statement to the employee.', WIDTH) as string[];
  write(note.join('\n'), LEFT, y, 7.5);
  write('* This is computer generated statement, does not require signature.', LEFT, y + 3.6 * note.length + 2, 7.5);
  return doc;
}
