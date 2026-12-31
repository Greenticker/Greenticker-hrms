import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { isReadOnlyRole } from '../utils/access';
import {
  Badge, btn, card, downloadApiFile, errMsg, fmtDate, inputCls, Modal, Msg, MsgState, okMsg, PageHeader, PRIMARY, SECONDARY, Table,
} from '../components/common/ui';
import { TabBar } from '../components/payroll/ui';
import { CustomReports } from '../components/reports/CustomReports';
import { CustomReportList } from '../components/reports/reportParts';
import { exportPdf } from '../utils/reportFiles';
import { workflowService, WfType } from '../services/workflowService';

import { officeToday, officeMonth } from '../utils/officeDate';
import { useStickyState } from '../utils/useStickyState';
const FREQ_LABEL: Record<string, string> = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', YEARLY: 'Yearly' };
const FREQ_HINT: Record<string, string> = {
  DAILY: 'Sent every morning, covering the day before.',
  WEEKLY: 'Sent every Monday, covering the week before.',
  MONTHLY: 'Sent on the 1st of every month, covering the month before.',
  QUARTERLY: 'Sent on 1 January, April, July and October, covering the quarter just ended (April to June is Q1 of the financial year).',
  YEARLY: 'Sent once a year, covering the year just ended.',
};
const NEEDS_PERIOD = ['attrition', 'joiners-leavers', 'leave', 'leave-transaction', 'workflow-summary', 'workflow-register'];
const WORKFLOW_REPORTS = ['workflow-summary', 'workflow-register'];
const NEEDS_MONTH = ['attendance', 'payroll-register', 'payroll-cost', 'pf-monthly', 'professional-tax', 'income-tax-monthly'];

export const ReportsPage: React.FC = () => {
  const { user } = useAuth();
  const [catalog, setCatalog] = useState<any[]>([]);
  const [key, setKey] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({ month: officeMonth(), from: `${new Date().getFullYear()}-01-01`, to: officeToday() });
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState<MsgState>(null);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [sched, setSched] = useState<any>(null);
  const [tab, setTab] = useStickyState<'standard' | 'custom'>('reports.tab', 'standard');
  const [custom, setCustom] = useState<CustomReportList | null>(null);
  const [flows, setFlows] = useState<WfType[]>([]);
  useEffect(() => { if (WORKFLOW_REPORTS.includes(key) && !flows.length) workflowService.types().then((r) => setFlows(r.types)).catch(() => undefined); }, [key, flows.length]);

  useEffect(() => {
    api.get<any>('/reports').then((r) => { setCatalog(r.reports); if (r.reports[0]) setKey(r.reports[0].key); }).catch((e) => setMsg(errMsg(e)));
    loadSchedules();
    loadCustom().catch(() => undefined);
  }, []);
  const loadSchedules = () => api.get<any>('/reports-schedules').then((r) => setSchedules(r.schedules)).catch(() => undefined);

  const loadCustom = async () => setCustom(await api.get<CustomReportList>('/reports-custom'));

  const qs = () => {
    const p = new URLSearchParams();
    if (NEEDS_PERIOD.includes(key)) { p.set('from', filters.from); p.set('to', filters.to); }
    if (NEEDS_MONTH.includes(key)) p.set('month', filters.month);
    if (WORKFLOW_REPORTS.includes(key) && filters.workflow) p.set('workflow', filters.workflow);
    ['department', 'location', 'groupBy'].forEach((k) => filters[k] && p.set(k, filters[k]));
    return p.toString();
  };
  const run = () => !key ? Promise.resolve() : api.get<any>(`/reports/${key}?${qs()}`).then(setData).catch((e) => { setData(null); setMsg(errMsg(e)); });
  useEffect(() => { if (key) run(); }, [key]);

  const pdf = () => exportPdf(data, `${user?.firstName} ${user?.lastName}`, key, `/reports/${key}/export?${qs()}`).catch((e) => setMsg(errMsg(e)));
  const schedule = (reportKey: string) => setSched({ reportKey, frequency: 'MONTHLY', recipients: user?.email || '' });

  const createSchedule = async () => {
    try {
      await api.post('/reports-schedules', { reportKey: sched.reportKey, frequency: sched.frequency, yearBasis: sched.yearBasis || 'FY', recipients: sched.recipients.split(',').map((s: string) => s.trim()).filter(Boolean) });
      setSched(null);
      setMsg(okMsg('Report scheduled.'));
      loadSchedules();
    } catch (e) { setMsg(errMsg(e)); }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Reports" subtitle="Reports and exports follow your access: your team, your own data, or the whole organisation. Sensitive fields are masked for roles that may not see them; every export is logged." />
      {!!custom?.sources.length && (
        <TabBar tabs={[{ id: 'standard', label: 'Standard reports' }, { id: 'custom', label: 'Custom reports' }]} value={tab} onChange={(t) => { setMsg(null); setTab(t); }} />
      )}
      <Msg msg={msg} />
      {tab === 'custom' && custom && <CustomReports list={custom} reload={async () => { await loadCustom(); loadSchedules(); }} onSchedule={schedule} setMsg={setMsg} />}
      <div className={`${card} ${tab === 'standard' ? '' : 'hidden'}`}>
        <div className="flex flex-wrap gap-2 items-end text-xs">
          <label>Report<select className={inputCls + ' w-60'} value={key} onChange={(e) => setKey(e.target.value)}>{catalog.map((c) => <option key={c.key} value={c.key}>{c.title} ({c.scope.toLowerCase()})</option>)}</select></label>
          {NEEDS_PERIOD.includes(key) && <><label>From<input type="date" className={inputCls} value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></label>
            <label>To<input type="date" className={inputCls} value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></label></>}
          {NEEDS_MONTH.includes(key) && <label>Month<input type="month" className={inputCls} value={filters.month} onChange={(e) => setFilters({ ...filters, month: e.target.value })} /></label>}
          {WORKFLOW_REPORTS.includes(key) && <label>Workflow<select className={inputCls + ' w-56'} value={filters.workflow || ''} onChange={(e) => setFilters({ ...filters, workflow: e.target.value })}>
            <option value="">All workflows</option>{[...flows].sort((a, b) => a.label.localeCompare(b.label)).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select></label>}
          {key === 'headcount' && <label>Group by<select className={inputCls} value={filters.groupBy || 'department'} onChange={(e) => setFilters({ ...filters, groupBy: e.target.value })}><option value="department">Department</option><option value="location">Location</option><option value="designation">Designation</option></select></label>}
          {key !== 'my-statement' && <label>Department<input className={inputCls} placeholder="All" value={filters.department || ''} onChange={(e) => setFilters({ ...filters, department: e.target.value })} /></label>}
          <button className={btn(PRIMARY)} onClick={run} disabled={!key}>Run</button>
          {data && <button className={btn(SECONDARY)} onClick={() => downloadApiFile(`/reports/${key}/export?${qs()}`, `${key}.csv`).catch((e) => setMsg(errMsg(e)))}>Export CSV</button>}
          {data && <button className={btn(SECONDARY)} onClick={pdf}>Export PDF</button>}
          {!isReadOnlyRole(user?.role) && key !== 'my-statement' && <button className={btn(SECONDARY)} onClick={() => schedule(key)}>Schedule by email</button>}
        </div>
        {data && (
          <>
            <p className="text-xs text-slate-500">{data.rows.length} rows · scope {data.scope.toLowerCase()}{data.masked.length ? ` · masked for your role: ${data.masked.join(', ')}` : ''}</p>
            <Table rows={data.rows} rowKey={(_, i) => String(i)} cols={data.columns.map((c: string) => ({ key: c, label: c.replace(/([A-Z])/g, ' $1') }))} />
          </>
        )}
      </div>
      {schedules.length > 0 && (
        <div className={card}>
          <h3 className="font-bold text-sm">Scheduled reports</h3>
          <Table rows={schedules} cols={[
            { key: 'title', label: 'Report' },
            { key: 'frequency', label: 'Frequency', render: (s) => <>{FREQ_LABEL[s.frequency] || s.frequency}{s.frequency === 'YEARLY' && <span className="block text-[11px] text-slate-500">{s.yearBasis === 'CALENDAR' ? 'Calendar year' : 'Financial year'}</span>}</> },
            { key: 'recipients', label: 'Recipients', render: (s) => s.recipients.join(', ') },
            { key: 'nextRunOn', label: 'Next send', render: (s) => s.active && s.nextRunOn ? <>{fmtDate(s.nextRunOn).slice(0, 10)}{s.nextPeriod && <span className="block text-[11px] text-slate-500">covers {s.nextPeriod}</span>}</> : '—' },
            { key: 'lastRunAt', label: 'Last sent', render: (s) => fmtDate(s.lastRunAt) }, { key: 'active', label: 'Status', render: (s) => <Badge s={s.active ? 'ACTIVE' : 'STOPPED'} /> },
            { key: 'a', label: '', render: (s) => s.active && (
              <div className="flex gap-1">
                <button className={btn(SECONDARY)} onClick={() => api.post<any>(`/reports-schedules/${s._id}/run`).then((r) => setMsg(okMsg(`Sent to ${r.results.filter((x: any) => x.sent).length} recipient(s).`))).catch((e) => setMsg(errMsg(e)))}>Send now</button>
                <button className={btn(SECONDARY)} onClick={() => window.confirm(`Stop sending ${s.title}?`) && api.delete<any>(`/reports-schedules/${s._id}`).then(() => { setMsg(okMsg('Schedule stopped.')); loadSchedules(); }).catch((e) => setMsg(errMsg(e)))}>Stop</button>
              </div>
            ) },
          ]} />
        </div>
      )}
      {sched && (
        <Modal title="Schedule report by email" onClose={() => setSched(null)}>
          <div className="space-y-2 text-xs">
            <label className="block">Frequency
              <select className={inputCls} value={sched.frequency} onChange={(e) => setSched({ ...sched, frequency: e.target.value })}>
                {Object.entries(FREQ_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {sched.frequency === 'YEARLY' && (
              <label className="block">Year
                <select className={inputCls} value={sched.yearBasis || 'FY'} onChange={(e) => setSched({ ...sched, yearBasis: e.target.value })}>
                  <option value="FY">Financial year (April to March), sent on 1 April</option>
                  <option value="CALENDAR">Calendar year (January to December), sent on 1 January</option>
                </select>
              </label>
            )}
            <p className="text-slate-500">{FREQ_HINT[sched.frequency]}</p>
            <label className="block">Recipients (HRMS user emails, comma separated)<input className={inputCls} value={sched.recipients} onChange={(e) => setSched({ ...sched, recipients: e.target.value })} /></label>
            <p className="text-slate-500">Reports go only to HRMS users who are allowed to see this report; each gets their own scope and masking.</p>
          </div>
          <div className="flex justify-end"><button className={btn(PRIMARY)} onClick={createSchedule}>Schedule</button></div>
        </Modal>
      )}
    </div>
  );
};

export default ReportsPage;
