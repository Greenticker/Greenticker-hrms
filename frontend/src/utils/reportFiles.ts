import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { api } from '../services/api';
import { fmtDate, fmtMoney } from '../components/common/ui';

export type FieldKind = 'choice' | 'text' | 'number' | 'money' | 'date' | 'month';
export interface ReportData {
  key: string; title: string; scope: 'ALL' | 'TEAM' | 'SELF'; columns: string[]; rows: Record<string, any>[]; masked: string[]; generatedAt: string;
  filters: { from?: string; to?: string };
  /** Custom reports only. */
  labels?: Record<string, string>; kinds?: Record<string, FieldKind>; total?: number;
}

const heading = (d: ReportData, c: string) => d.labels?.[c] || c;

export const showDate = (v: string) => {
  const t = new Date(`${v.length === 7 ? `${v}-01` : v}T00:00:00`);
  if (Number.isNaN(t.getTime())) return v;
  return t.toLocaleDateString('en-IN', v.length === 7 ? { month: 'short', year: 'numeric' } : { day: '2-digit', month: 'short', year: 'numeric' });
};
export const showValue = (v: any, kind?: FieldKind): string => {
  if (v === null || v === undefined || v === '') return '';
  if (kind === 'money' && typeof v === 'number') return fmtMoney(v);
  if (kind === 'date' || kind === 'month') return showDate(String(v));
  return String(v);
};

/** PDF and Excel are made in the browser from rows already checked by the server; this call records the export in the audit log. */
const logExport = (path: string) => api.get(path);

export async function exportPdf(d: ReportData, by: string, fileName: string, exportPath: string) {
  await logExport(exportPath);
  const doc = new jsPDF({ orientation: d.columns.length > 6 ? 'landscape' : 'portrait' });
  doc.setFontSize(12);
  doc.text(`${d.title} (${d.scope.toLowerCase()} scope)`, 14, 14);
  doc.setFontSize(8);
  doc.text(`Generated ${fmtDate(d.generatedAt)} by ${by}${d.masked.length ? ` · masked: ${d.masked.join(', ')}` : ''}`, 14, 20);
  const numeric = (i: number) => ['money', 'number'].includes(d.kinds?.[d.columns[i]] || '');
  autoTable(doc, {
    startY: 24,
    head: [d.columns.map((c) => heading(d, c))],
    body: d.rows.map((r) => d.columns.map((c) => showValue(r[c], d.kinds?.[c]))),
    styles: { fontSize: 7 },
    didParseCell: ({ cell, column }) => { if (numeric(column.index)) cell.styles.halign = 'right'; },
  });
  doc.save(`${fileName}.pdf`);
}

export async function exportExcel(d: ReportData, fileName: string, exportPath: string) {
  await logExport(exportPath);
  const ws = XLSX.utils.aoa_to_sheet([d.columns.map((c) => heading(d, c)), ...d.rows.map((r) => d.columns.map((c) => r[c] ?? ''))]);
  ws['!cols'] = d.columns.map((c) => ({ wch: Math.min(40, Math.max(heading(d, c).length, ...d.rows.slice(0, 200).map((r) => String(r[c] ?? '').length)) + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  XLSX.writeFile(wb, `${fileName}.xlsx`);
}
