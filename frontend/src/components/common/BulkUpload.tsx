import React, { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { api } from '../../services/api';
import { downloadFile } from '../../services/payrollService';
import { Btn, Dialog, Note, Tone } from '../payroll/ui';

/** Bulk upload from Excel: download the template, check the file, then save the valid rows.
 *  The server (routes/bulk_upload.py) applies the same checks as the single-record forms. */

interface BulkRow {
  row: number;
  label: string;
  status: 'VALID' | 'FAILED' | 'SAVED';
  errors: string[];
  values: Record<string, string>;
  result?: string;
}

interface BulkResponse {
  title: string;
  summary: { total: number; valid: number; failed: number; saved: number; dryRun: boolean };
  results: BulkRow[];
  columns: { key: string; header: string }[];
}

export interface BulkOption {
  key: string;
  label: string;
  initial: boolean;
}

interface Props {
  kind: string;
  /** What is uploaded, e.g. "Holidays". */
  title: string;
  /** One or two lines shown above the steps. */
  description?: React.ReactNode;
  options?: BulkOption[];
  onDone?: () => void;
  buttonLabel?: string;
  tone?: Tone;
  small?: boolean;
  className?: string;
}

/** For the button on the dark page headers. */
export const ON_DARK = 'bg-white/10! border-white/30! text-white! hover:bg-white/20! rounded-xl!';

export const BulkUploadButton: React.FC<Props> = ({ buttonLabel = 'Bulk upload', tone = 'secondary', small, className, ...props }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Btn tone={tone} small={small} icon={FileSpreadsheet} className={className} onClick={() => setOpen(true)}>{buttonLabel}</Btn>
      {open && <BulkUploadDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
};

export const BulkUploadDialog: React.FC<Props & { onClose: () => void }> = ({ kind, title, description, options = [], onDone, onClose }) => {
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<BulkResponse | null>(null);
  const [error, setError] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<'' | 'check' | 'save' | 'template'>('');
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [flags, setFlags] = useState<Record<string, boolean>>(Object.fromEntries(options.map((o) => [o.key, o.initial])));
  const input = useRef<HTMLInputElement>(null);

  const send = async (f: File, dryRun: boolean) => {
    setBusy(dryRun ? 'check' : 'save');
    setError(null);
    const form = new FormData();
    form.append('file', f);
    form.append('dryRun', String(dryRun));
    Object.entries(flags).forEach(([k, v]) => form.append(k, String(v)));
    try {
      const out = await api.upload<BulkResponse>(`/bulk/${kind}`, form);
      setRes(out);
      setOnlyErrors(out.summary.failed > 0 && out.summary.failed < out.summary.total && out.summary.total > 20);
      if (!dryRun && out.summary.saved > 0) onDone?.();
    } catch (err: any) {
      setRes(null);
      setError(err?.data?.errors?.length ? [err.message, ...err.data.errors] : [err?.message || 'Upload failed.']);
    } finally {
      setBusy('');
    }
  };

  const choose = (f?: File) => {
    if (!f) return;
    setFile(f);
    setRes(null);
    send(f, true);
  };

  const template = async () => {
    setBusy('template');
    try {
      await downloadFile(`/bulk/${kind}/template`, `${kind}_template.xlsx`);
    } catch (err: any) {
      setError([err?.message || 'Could not download the template.']);
    } finally {
      setBusy('');
    }
  };

  /** The failed rows in the template's layout plus an Errors column, ready to fix and upload again. */
  const downloadErrors = () => {
    if (!res) return;
    const bad = res.results.filter((r) => r.errors.length);
    const sheet = XLSX.utils.aoa_to_sheet([
      [...res.columns.map((c) => c.header), 'Errors'],
      ...bad.map((r) => [...res.columns.map((c) => r.values[c.key] ?? ''), r.errors.join(' ')]),
    ]);
    sheet['!cols'] = [...res.columns.map((c) => ({ wch: Math.max(14, c.header.length + 4) })), { wch: 80 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Data');
    XLSX.writeFile(wb, `${kind}_errors.xlsx`);
  };

  const done = res && !res.summary.dryRun;
  const rows = res ? res.results.filter((r) => !onlyErrors || r.errors.length) : [];
  const footer = done ? (
    <Btn tone="primary" onClick={onClose}>Close</Btn>
  ) : (
    <>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn tone="primary" icon={Upload} disabled={!file || !res || !res.summary.valid || !!busy}
        onClick={() => file && send(file, false)}>
        {busy === 'save' ? 'Saving…' : res && res.summary.valid ? `Save ${res.summary.valid} valid row${res.summary.valid === 1 ? '' : 's'}` : 'Save'}
      </Btn>
    </>
  );

  return (
    <Dialog title={`Bulk upload: ${title}`} subtitle="Excel template, checked row by row before anything is saved" onClose={onClose} wide footer={footer}>
      {description && <p className="text-slate-600">{description}</p>}
      {!done && (
        <ol className="space-y-3">
          <li className="flex flex-wrap items-center gap-3">
            <Step n={1} />
            <span className="flex-1 min-w-48">Download the template and fill the <strong>Data</strong> sheet. The <strong>Instructions</strong> sheet explains every column; columns marked * are required.</span>
            <Btn small icon={Download} disabled={busy === 'template'} onClick={template}>{busy === 'template' ? 'Preparing…' : 'Download template'}</Btn>
          </li>
          <li className="flex flex-wrap items-center gap-3">
            <Step n={2} />
            <span className="flex-1 min-w-48">Upload the filled file (.xlsx or .csv). It is checked straight away; nothing is saved yet.</span>
            <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-primary bg-primary text-white text-xs font-semibold cursor-pointer hover:bg-primary-hover focus-within:outline-2 focus-within:outline-primary">
              <Upload className="w-3.5 h-3.5" aria-hidden="true" /> {file ? 'Choose another file' : 'Choose file'}
              <input ref={input} type="file" accept=".xlsx,.csv" className="sr-only" aria-label={`${title} file`}
                onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </li>
          <li className="flex flex-wrap items-center gap-3">
            <Step n={3} />
            <span className="flex-1 min-w-48">Fix the rows with errors, or save the valid rows now and upload the corrected rows later.</span>
          </li>
        </ol>
      )}
      {!done && options.map((o) => (
        <label key={o.key} className="flex items-center gap-2">
          <input type="checkbox" checked={flags[o.key]} onChange={(e) => setFlags({ ...flags, [o.key]: e.target.checked })} />
          {o.label}
        </label>
      ))}

      {file && <p className="text-slate-500 flex items-center gap-1.5"><FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" /> {file.name}</p>}
      {busy === 'check' && <p className="text-slate-500" role="status">Checking the file…</p>}
      {error && (
        <Note tone="bad">
          <p className="font-semibold">{error[0]}</p>
          {error.length > 1 && <ul className="list-disc pl-4 mt-1">{error.slice(1).map((e) => <li key={e}>{e}</li>)}</ul>}
        </Note>
      )}

      {res && (
        <>
          <Note tone={res.summary.failed ? (done && res.summary.saved ? 'warn' : res.summary.valid ? 'warn' : 'bad') : 'good'}>
            {done
              ? `${res.summary.saved} of ${res.summary.total} rows saved.${res.summary.failed ? ` ${res.summary.failed === 1 ? '1 row was' : `${res.summary.failed} rows were`} not saved; fix and upload ${res.summary.failed === 1 ? 'it' : 'them'} again.` : ''}`
              : `${res.summary.valid} of ${res.summary.total} rows are valid${res.summary.failed ? `, ${res.summary.failed} ${res.summary.failed === 1 ? 'has' : 'have'} errors` : ''}. Nothing has been saved yet.`}
          </Note>
          <div className="flex flex-wrap items-center gap-3">
            {res.summary.failed > 0 && <Btn small icon={Download} onClick={downloadErrors}>Download rows with errors</Btn>}
            {res.summary.failed > 0 && res.summary.failed < res.summary.total && (
              <label className="flex items-center gap-2"><input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} /> Show only rows with errors</label>
            )}
          </div>
          <div className="border border-slate-200 rounded-lg overflow-auto max-h-[45vh]">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 sticky top-0">
                <tr className="text-[11px] font-semibold text-slate-500 uppercase">
                  <th scope="col" className="py-2 px-3 w-14">Row</th>
                  <th scope="col" className="py-2 px-3 w-64">Record</th>
                  <th scope="col" className="py-2 px-3">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.row} className={r.errors.length ? 'bg-rose-50/50 align-top' : 'align-top'}>
                    <td className="py-2 px-3 font-mono text-slate-500">{r.row}</td>
                    <td className="py-2 px-3 font-medium text-slate-900">{r.label || '–'}</td>
                    <td className="py-2 px-3">
                      {r.errors.length ? (
                        <ul className="list-disc pl-4 text-rose-700 space-y-0.5">{r.errors.map((e) => <li key={e}>{e}</li>)}</ul>
                      ) : (
                        <span className="text-emerald-700 font-semibold">{r.status === 'SAVED' ? r.result || 'Saved' : 'Valid'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Dialog>
  );
};

const Step: React.FC<{ n: number }> = ({ n }) => (
  <span className="w-6 h-6 shrink-0 rounded-full bg-primary-subtle text-primary text-[11px] font-bold flex items-center justify-center" aria-hidden="true">{n}</span>
);
