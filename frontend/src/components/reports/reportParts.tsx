import React from 'react';
import { FieldKind, ReportData, showDate, showValue } from '../../utils/reportFiles';
import { DataTable, Empty, Field, field } from '../payroll/ui';

/** Types and small pieces shared by the custom report builder and viewer. Mirrors backend/app/utils/custom_reports.py. */

export type Op = 'is' | 'not' | 'contains' | 'gte' | 'lte' | 'empty' | 'filled';
export interface SourceField { key: string; label: string; kind: FieldKind; ops: Op[]; employee: boolean; choices?: string[] }
export interface Source { key: string; label: string; rows: string; period: string | null; start: string[]; fields: SourceField[] }
export interface Period { preset: string; from?: string; to?: string }
export interface Condition { field: string; op: Op; value: string }
export interface Definition {
  source: string; columns: string[]; filters: Condition[]; groupBy: string; measure: 'sum' | 'avg'; sortBy: string; sortDir: 'asc' | 'desc'; period: Period | null;
}
export interface CustomReport { _id: string; name: string; definition: Definition; shared: boolean; owner: string; mine: boolean; sourceLabel: string; updatedAt: string }
export interface CustomReportList { sources: Source[]; reports: CustomReport[] }
export interface Draft { id?: string; name: string; shared: boolean; d: Definition }

const PERIODS = [
  ['THIS_MONTH', 'This month'], ['LAST_MONTH', 'Last month'], ['LAST_3_MONTHS', 'Last 3 full months'],
  ['THIS_FY', 'This financial year'], ['LAST_FY', 'Last financial year'], ['CUSTOM', 'Choose dates'],
];

export const isNumber = (k?: FieldKind) => k === 'number' || k === 'money';
export const noValue = (op: Op) => op === 'empty' || op === 'filled';
export const opLabel = (op: Op, kind: FieldKind) => {
  const dated = kind === 'date' || kind === 'month';
  return {
    is: 'is', not: 'is not', contains: 'contains', gte: dated ? 'on or after' : 'at least', lte: dated ? 'on or before' : 'at most', empty: 'is blank', filled: 'is filled in',
  }[op];
};

export const startFrom = (s: Source): Definition => ({
  source: s.key, columns: s.start, groupBy: '', measure: 'sum', sortBy: '', sortDir: 'asc', period: s.period ? { preset: 'THIS_MONTH' } : null,
  filters: s.key === 'employees' ? [{ field: 'employed', op: 'is', value: 'Yes' }] : [],
});

export const PeriodFields: React.FC<{ label: string; value: Period; onChange: (p: Period) => void }> = ({ label, value, onChange }) => (
  <>
    <Field label={label}>
      <select className={field} value={value.preset} onChange={(e) => onChange({ preset: e.target.value })}>
        {PERIODS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </Field>
    {value.preset === 'CUSTOM' && (
      <>
        <Field label="From"><input type="date" className={field} value={value.from || ''} onChange={(e) => onChange({ ...value, from: e.target.value })} /></Field>
        <Field label="To"><input type="date" className={field} value={value.to || ''} onChange={(e) => onChange({ ...value, to: e.target.value })} /></Field>
      </>
    )}
  </>
);

export const ReportTable: React.FC<{ data: ReportData; maxHeight?: string }> = ({ data, maxHeight }) => (
  <DataTable
    rows={data.rows}
    rowKey={(_, i) => String(i)}
    maxHeight={maxHeight}
    empty={<Empty title="No records match">Change the conditions or the period and try again.</Empty>}
    cols={data.columns.map((c) => ({
      key: c, label: data.labels?.[c] || c, num: isNumber(data.kinds?.[c]), className: 'whitespace-nowrap', render: (r) => showValue(r[c], data.kinds?.[c]) || '–',
    }))}
  />
);

export const coverage = (d: ReportData) => {
  const n = d.total ?? d.rows.length;
  return [
    `${n} ${n === 1 ? 'row' : 'rows'}`,
    d.scope === 'TEAM' ? 'your team only' : 'whole organisation',
    d.filters.from && d.filters.to ? `${showDate(d.filters.from)} to ${showDate(d.filters.to)}` : '',
  ].filter(Boolean).join(' · ');
};
