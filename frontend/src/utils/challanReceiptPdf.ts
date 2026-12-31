import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { ChallanDetail } from '../services/payrollService';
import { amountInWords } from './fnfReportPdf';

/**
 * TDS challan summary (ITNS 281) for one challan, in the field order of the bank's challan receipt:
 * header details, section-wise payment, and the tax break-up. It is prepared from the details recorded
 * in the HRMS and says so; the bank's own receipt can be attached to the challan separately.
 */

const L = 14;
const R = 196;
const LINE: [number, number, number] = [200, 200, 200];
const HEAD: [number, number, number] = [241, 245, 249];

const rs = (n: number) => `Rs ${(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso?: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-').replace('Sept', 'Sep') : '-';
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }).replace('Sept', 'Sep');

/** The section / payment code recorded on the challan (392 / 1002 from FY 2026-27, 192 / 92B before it). */
const salarySection = (c: ChallanDetail['challan']) => ({
  description: (c.sectionLabel || '').replace(/ \([0-9A-Z]+\)$/, '') || (c.section === '392' ? 'Payment of Employees other than Government Employees - 392' : 'Salary - 192'),
  section: c.section || (Number(c.fy.slice(0, 4)) >= 2026 ? '392' : '192'),
  code: c.sectionCode || (Number(c.fy.slice(0, 4)) >= 2026 ? '1002' : '92B'),
});

export function challanReceiptPdf(d: ChallanDetail): jsPDF {
  const c = d.challan;
  const org = d.deductor || { name: '', address: '', pan: '', tan: '', logoUrl: '' };
  const doc = new jsPDF();
  const sec = salarySection(c);
  const tax = c.tds;
  const total = c.totalAmount;

  // Title
  doc.setFont('helvetica', 'bold').setFontSize(15).text('TDS Challan Summary', L, 18);
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(90).text('ITNS No. : 281  ·  Tax deducted at source on salaries', L, 24);
  doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(0).text(org.name || '', R, 18, { align: 'right' });
  if (org.address) doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(90).text(doc.splitTextToSize(org.address, 80), R, 23, { align: 'right' });
  doc.setTextColor(0);

  const words = amountInWords(total).replace(/ Rupees only$| Rupee only$/, '');
  autoTable(doc, {
    startY: 32,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2, lineColor: LINE, lineWidth: 0.2, textColor: 20 },
    columnStyles: { 0: { cellWidth: 58, fontStyle: 'bold', fillColor: HEAD }, 1: { cellWidth: 6, halign: 'center' } },
    body: [
      ['TAN', ':', org.tan || '-'],
      ['Name', ':', (org.name || '-').toUpperCase()],
      ['Tax Year', ':', c.fy],
      ['Major Head', ':', c.majorHeadLabel || 'Income Tax (Other than Companies) (0021)'],
      ['Minor Head', ':', c.minorHeadLabel || c.minorHead],
      ['Amount (in Rs.)', ':', rs(total)],
      ['Amount (in words)', ':', `Rupees ${words} Only`],
      ['CIN', ':', c.cin || '-'],
      ['Mode of Payment', ':', c.paymentMode || '-'],
      ['Bank Name', ':', c.bankName],
      ['Bank Reference Number', ':', c.bankReference || '-'],
      ['Date of Deposit', ':', day(c.paymentDate)],
      ['BSR code', ':', c.bsrCode],
      ['Challan No', ':', c.challanSerialNo],
      ['Tender Date', ':', day(c.tenderDate || c.voucherDate)],
      ['Voucher Date', ':', day(c.voucherDate)],
      ['Payroll Month', ':', monthLabel(c.month)],
      ['Date of Deduction', ':', day(c.deductionDate)],
      ['Cheque / DD No', ':', c.chequeDdNumber || '-'],
      ['Acknowledgement No', ':', c.ackNumber || '-'],
    ],
  });

  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  doc.setFont('helvetica', 'bold').setFontSize(10.5).text('TDS Section-Wise Payment Details', L, y);
  autoTable(doc, {
    startY: y + 2,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2, lineColor: LINE, lineWidth: 0.2, textColor: 20 },
    headStyles: { fillColor: HEAD, textColor: 20, fontStyle: 'bold' },
    head: [['S. No', 'Description', 'Section', 'Code', 'Tax (a)', 'Surcharge (b)', 'Edu. Cess (c)', 'Total (a+b+c)']],
    body: [['1', sec.description, sec.section, sec.code, rs(tax), rs(c.surcharge), rs(c.educationCess), rs(tax + c.surcharge + c.educationCess)]],
    foot: [['', 'Total', '', '', rs(tax), rs(c.surcharge), rs(c.educationCess), rs(tax + c.surcharge + c.educationCess)]],
    footStyles: { fillColor: [255, 255, 255], textColor: 20, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 11 }, 1: { cellWidth: 52 }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  doc.setFont('helvetica', 'bold').setFontSize(10.5).text('Tax Breakup Details (Amount in Rs)', L, y);
  autoTable(doc, {
    startY: y + 2,
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2, lineColor: LINE, lineWidth: 0.2, textColor: 20 },
    columnStyles: { 0: { cellWidth: 11, fontStyle: 'bold' }, 2: { halign: 'right', cellWidth: 45 } },
    body: [
      ['A', 'Tax', rs(tax)],
      ['B', 'Surcharge', rs(c.surcharge)],
      ['C', 'Cess', rs(c.educationCess)],
      ['D', 'Interest', rs(c.interest)],
      ['E', 'Penalty', rs(c.penalty || 0)],
      ['F', 'Fee under section 234E (late filing fee)', rs(c.lateFee)],
      ['G', 'Others', rs(c.others)],
      [{ content: 'Total (A+B+C+D+E+F+G)', colSpan: 2, styles: { fontStyle: 'bold' } }, { content: rs(total), styles: { fontStyle: 'bold' } }],
    ],
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  const late = c.lateByDays > 0 ? ` Deposited ${c.lateByDays} day(s) after the due date of ${day(c.dueDate)}.` : ` Due date ${day(c.dueDate)}.`;
  doc.setFont('helvetica', 'normal').setFontSize(8.5).text(
    doc.splitTextToSize(`Employees covered: ${c.allocatedCount}, with tax of ${rs(c.allocatedTax)} allocated to this challan.${late}`, R - L), L, y);
  doc.setFontSize(7.5).setTextColor(110).text(doc.splitTextToSize(
    'Prepared from the challan details recorded in the HRMS. This is not the receipt issued by the bank or the Income Tax Department; '
    + 'keep the bank\'s challan receipt (attach it to this challan in the HRMS) for your records and for verification on the TIN / OLTAS portal.', R - L), L, y + 8);
  doc.setTextColor(0);
  return doc;
}
