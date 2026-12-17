import React, { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Upload, XCircle } from 'lucide-react';
import { attendanceService } from '../../services/attendanceService';
import { Shift, ShiftUploadResult, ShiftUploadRow } from '../../types/attendance';
import { Employee } from '../../types/employee';
import { exportToExcel } from '../../utils/exportUtils';

const UPLOAD_SHEET = 'Shift Upload';
const COLUMNS = [
  { key: 'employeeCode', header: 'Employee Code', required: true },
  { key: 'employeeName', header: 'Employee Name', required: false },
  { key: 'shift', header: 'Shift Name', required: true },
] as const;

const norm = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const downloadTemplate = (shifts: Shift[], employees: Employee[]) => {
  const wb = XLSX.utils.book_new();
  const add = (name: string, rows: string[][], widths: number[]) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add(UPLOAD_SHEET, [COLUMNS.map((c) => c.header)], [18, 28, 36]);
  add('Available Shifts', [['Shift Name', 'Code', 'Start', 'End'], ...shifts.map((s) => [s.name, s.code, s.startTime, s.endTime])], [36, 12, 10, 10]);
  add(
    'Employee List',
    [['Employee Code', 'Employee Name', 'Current Shift'], ...employees.map((e) => [e.employeeCode, `${e.firstName} ${e.lastName}`, e.shift || ''])],
    [18, 28, 44]
  );
  XLSX.writeFile(wb, 'shift_upload_template.xlsx');
};

/** Reads the upload sheet as text, keeping the Excel row numbers so errors point at the right row. */
const parseFile = async (file: File): Promise<ShiftUploadRow[]> => {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true });
  } catch {
    throw new Error('Could not read that file. Upload the .xlsx template or a .csv file.');
  }
  const sheet = wb.Sheets[wb.SheetNames.includes(UPLOAD_SHEET) ? UPLOAD_SHEET : wb.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false, blankrows: true });
  const firstRow = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).s.r + 1 : 1;
  const headers = (grid[0] || []).map(norm);
  const index = COLUMNS.map((c) => headers.indexOf(norm(c.header)));
  const missing = COLUMNS.filter((c, i) => c.required && index[i] < 0).map((c) => c.header);
  if (missing.length) throw new Error(`Missing column(s): ${missing.join(', ')}. Please use the downloaded template.`);
  const cell = (row: unknown[], i: number) => (index[i] < 0 ? '' : String(row[index[i]] ?? '').trim());
  const rows = grid
    .slice(1)
    .map((r, i) => ({ row: firstRow + i + 1, employeeCode: cell(r, 0), employeeName: cell(r, 1), shift: cell(r, 2) }))
    .filter((r) => r.employeeCode || r.employeeName || r.shift);
  if (!rows.length) throw new Error('The file has no rows. Add at least one employee and shift, then upload it again.');
  return rows;
};

export const ShiftTemplateTab: React.FC<{ shifts: Shift[]; employees: Employee[]; onNext: () => void }> = ({ shifts, employees, onNext }) => (
  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
    <div>
      <h3 className="text-sm font-bold text-slate-900">Download the shift template</h3>
      <p className="text-xs text-slate-500 mt-0.5">Fill in one row per employee, save the file, then upload it in the Upload Shifts tab.</p>
    </div>
    <ul className="text-xs text-slate-600 list-disc pl-5 space-y-1">
      <li><strong>Employee Code</strong> and <strong>Shift Name</strong> are required. Employee Name is optional, but must match the code if you fill it in.</li>
      <li>Copy codes and shift names from the Employee List and Available Shifts sheets in the same file.</li>
      <li>List each employee only once. Paused shifts cannot be assigned.</li>
    </ul>
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        onClick={() => downloadTemplate(shifts, employees)}
        className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-primary text-white hover:bg-primary-hover cursor-pointer"
      >
        <Download className="w-3.5 h-3.5" /> Download template
      </button>
      <button type="button" onClick={onNext} className="px-4 py-2 text-xs font-semibold rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer">
        Go to Upload Shifts
      </button>
    </div>
  </div>
);

export const ShiftUploadTab: React.FC<{ onSaved: () => void }> = ({ onSaved }) => {
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<ShiftUploadRow[]>([]);
  const [result, setResult] = useState<ShiftUploadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const onFile = async (file: File | undefined) => {
    if (input.current) input.current.value = ''; // so the corrected file can be picked again
    if (!file) return;
    setFileName(file.name);
    setRows([]);
    setResult(null);
    setError(null);
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setError('Only .xlsx, .xls and .csv files are supported.');
      return;
    }
    setBusy('check');
    try {
      const parsed = await parseFile(file);
      setResult(await attendanceService.bulkAssignShifts(parsed, true));
      setRows(parsed);
    } catch (err: any) {
      setError(err?.message || 'Could not check the file.');
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      setResult(await attendanceService.bulkAssignShifts(rows, false));
      onSaved();
    } catch (err: any) {
      setError(err?.message || 'Upload failed.');
    } finally {
      setBusy(null);
    }
  };

  const summary = result?.summary;
  const failed = result?.results.filter((r) => r.errors.length) ?? [];

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Upload employee shifts</h3>
          <p className="text-xs text-slate-500 mt-0.5">The file is checked first and nothing is saved until you confirm. Employees are e-mailed when their shift changes.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => input.current?.click()}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-primary text-white hover:bg-primary-hover cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" /> {fileName ? 'Choose another file' : 'Upload file'}
          </button>
          <input ref={input} type="file" accept=".xlsx,.xls,.csv" aria-label="Shift file to upload" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
          {fileName && <span className="text-xs text-slate-500 flex items-center gap-1"><FileSpreadsheet className="w-3.5 h-3.5" /> {fileName}</span>}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" /> <span>{error}</span>
        </div>
      )}
      {busy && <div className="py-4 text-center text-xs text-slate-400">{busy === 'check' ? 'Checking file...' : 'Saving shifts...'}</div>}

      {result && summary && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <p className="text-xs text-slate-700">
              {summary.dryRun ? (
                <><strong className="text-emerald-700">{summary.valid} valid</strong> · <strong className={summary.failed ? 'text-rose-700' : 'text-slate-500'}>{summary.failed} with errors</strong>. Nothing has been saved yet.</>
              ) : (
                <><strong className="text-emerald-700">{summary.updated} employee shift(s) updated</strong>. {summary.unchanged} already on that shift, {summary.failed} skipped because of errors.</>
              )}
            </p>
            <div className="flex gap-2">
              {failed.length > 0 && (
                <button
                  type="button"
                  onClick={() => exportToExcel(failed, 'shift_upload_errors', 'Errors', [
                    { header: 'Row', key: 'row' },
                    { header: 'Employee Code', key: 'employeeCode' },
                    { header: 'Employee Name', key: 'employeeName' },
                    { header: 'Shift Name', key: 'shift' },
                    { header: 'Error', key: (r) => r.errors.join(' ') },
                  ])}
                  className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-300 hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Error report
                </button>
              )}
              {summary.dryRun && (
                <button
                  type="button"
                  disabled={busy !== null || summary.valid === 0}
                  onClick={save}
                  className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-primary text-white hover:bg-primary-hover cursor-pointer disabled:opacity-40"
                >
                  {summary.failed && summary.valid ? `Save ${summary.valid} valid row(s), skip ${summary.failed}` : `Save ${summary.valid} row(s)`}
                </button>
              )}
            </div>
          </div>
          <div className="overflow-auto max-h-[28rem]">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-200 sticky top-0">
                <tr><th className="py-2 px-4 w-14">Row</th><th className="py-2 px-3">Employee</th><th className="py-2 px-3">Shift</th><th className="py-2 px-3">Result</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {result.results.map((r) => (
                  <tr key={r.row} className={r.errors.length ? 'bg-rose-50/40' : ''}>
                    <td className="py-2 px-4 font-mono text-slate-500">{r.row}</td>
                    <td className="py-2 px-3"><span className="font-semibold text-slate-900">{r.employeeName || '-'}</span> <span className="font-mono text-slate-400">{r.employeeCode}</span></td>
                    <td className="py-2 px-3">{r.shift || '-'}</td>
                    <td className="py-2 px-3">
                      {r.errors.length ? (
                        <ul className="text-rose-700 space-y-0.5">
                          {r.errors.map((m) => <li key={m} className="flex items-start gap-1"><XCircle className="w-3.5 h-3.5 shrink-0" /> {m}</li>)}
                        </ul>
                      ) : (
                        <span className="text-emerald-700 flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> {{ VALID: 'Ready to save', UPDATED: 'Updated', UNCHANGED: 'Already on this shift', FAILED: '' }[r.status]}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
