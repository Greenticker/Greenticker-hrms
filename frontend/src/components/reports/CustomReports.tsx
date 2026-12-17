import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { isReadOnlyRole } from '../../utils/access';
import { downloadApiFile, errMsg, MsgState, okMsg } from '../common/ui';
import { exportExcel, exportPdf, ReportData, showDate, showValue } from '../../utils/reportFiles';
import { Btn, DataTable, Empty, Panel, Pill, useAsk } from '../payroll/ui';
import { coverage, CustomReport, CustomReportList, Draft, isNumber, opLabel, Period, PeriodFields, ReportTable, Source, startFrom } from './reportParts';
import { ReportBuilder } from './ReportBuilder';

type SetMsg = (m: MsgState) => void;

/** One saved report, worked out on opening. The period can be changed for this viewing without changing the report. */
const Viewer: React.FC<{
  report: CustomReport; source: Source; canChange: boolean; onBack: () => void; onEdit: () => void; onCopy: () => void; onSchedule: () => void; setMsg: SetMsg;
}> = ({ report, source, canChange, onBack, onEdit, onCopy, onSchedule, setMsg }) => {
  const { user } = useAuth();
  const { definition: d } = report;
  const [period, setPeriod] = useState<Period | null>(d.period);
  const [data, setData] = useState<ReportData | null>(null);
  const [busy, setBusy] = useState(false);
  const incomplete = period?.preset === 'CUSTOM' && !(period.from && period.to);
  const query = period && !incomplete ? `?${new URLSearchParams({ ...period })}` : '';

  useEffect(() => {
    if (incomplete) return undefined;
    let current = true;
    setBusy(true);
    api.get<ReportData>(`/reports/${report._id}${query}`)
      .then((r) => { if (current) setData(r); })
      .catch((e) => { if (current) { setData(null); setMsg(errMsg(e)); } })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [report._id, query, incomplete]);

  const exportPath = `/reports/${report._id}/export${query}`;
  const fileName = `${report.name.replace(/[^A-Za-z0-9]+/g, '_')}_${data?.generatedAt.slice(0, 10)}`;
  const save = (work: () => Promise<void>) => work().catch((e) => setMsg(errMsg(e)));
  const where = d.filters.map((f) => {
    const x = source.fields.find((s) => s.key === f.field)!;
    return `${x.label} ${opLabel(f.op, x.kind)}${f.value ? ` ${showValue(f.value, x.kind)}` : ''}`;
  });
  const unready = !data || busy || incomplete;

  return (
    <Panel
      flush
      title={(
        <span className="inline-flex items-center gap-2">
          <button type="button" onClick={onBack} aria-label="Back to custom reports" className="p-1 -ml-1 text-slate-500 hover:text-primary cursor-pointer"><ArrowLeft className="w-4 h-4" /></button>
          {report.name}
        </span>
      )}
      subtitle={<>{report.sourceLabel}{data ? ` · ${coverage(data)}` : ''}{where.length > 0 && <span className="block mt-0.5">Conditions: {where.join('; ')}</span>}</>}
      action={(
        <>
          <Btn small disabled={unready} onClick={() => save(() => exportExcel(data!, fileName, exportPath))}>Excel</Btn>
          <Btn small disabled={unready} onClick={() => save(() => downloadApiFile(exportPath, `${fileName}.csv`))}>CSV</Btn>
          <Btn small disabled={unready} onClick={() => save(() => exportPdf(data!, `${user?.firstName} ${user?.lastName}`, fileName, exportPath))}>PDF</Btn>
          {canChange && <Btn small onClick={onSchedule}>Email report</Btn>}
          {canChange && (report.mine ? <Btn small onClick={onEdit}>Edit</Btn> : <Btn small onClick={onCopy}>Make a copy</Btn>)}
        </>
      )}
    >
      {period && (
        <div className="grid gap-4 sm:grid-cols-3 px-5 py-4 border-b border-slate-100">
          <PeriodFields label={source.period!} value={period} onChange={(p) => { setMsg(null); setPeriod(p); }} />
        </div>
      )}
      {data ? <ReportTable data={data} maxHeight="max-h-[65vh]" /> : <Empty title={busy ? 'Loading the report…' : 'Nothing to show'} />}
    </Panel>
  );
};

export const CustomReports: React.FC<{
  list: CustomReportList; reload: () => Promise<void>; onSchedule: (reportKey: string) => void; setMsg: SetMsg;
}> = ({ list, reload, onSchedule, setMsg }) => {
  const { user } = useAuth();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openId, setOpenId] = useState('');
  const [ask, askNode] = useAsk();
  const canChange = !isReadOnlyRole(user?.role);
  const opened = useMemo(() => list.reports.find((r) => r._id === openId), [list, openId]);

  const go = (next: { draft?: Draft; id?: string }) => { setMsg(null); setDraft(next.draft || null); setOpenId(next.id || ''); };
  const edit = (r: CustomReport) => go({ draft: { id: r._id, name: r.name, shared: r.shared, d: r.definition } });
  const copy = (r: CustomReport) => go({ draft: { name: `${r.name.slice(0, 73)} (copy)`, shared: false, d: r.definition } });
  const remove = async (r: CustomReport) => {
    const yes = await ask({
      title: `Delete “${r.name}”?`,
      body: `The report${r.shared ? ' is removed for everyone it is shared with, along with' : ' is removed, along with'} any email schedule for it. Employee and payroll records are not affected.`,
      confirm: 'Delete report', tone: 'dangerSolid',
    });
    if (yes === null) return;
    try { await api.delete(`/reports-custom/${r._id}`); await reload(); setMsg(okMsg('Report deleted.')); } catch (e) { setMsg(errMsg(e)); }
  };

  if (draft) {
    return (
      <ReportBuilder
        sources={list.sources}
        start={draft}
        setMsg={setMsg}
        onCancel={() => go({ id: draft.id })}
        onSaved={async (r) => { await reload(); go({ id: r._id }); setMsg(okMsg(`“${r.name}” saved.`)); }}
      />
    );
  }
  if (opened) {
    return (
      <Viewer
        key={opened._id}
        report={opened}
        source={list.sources.find((s) => s.key === opened.definition.source)!}
        canChange={canChange}
        onBack={() => go({})}
        onEdit={() => edit(opened)}
        onCopy={() => copy(opened)}
        onSchedule={() => onSchedule(opened._id)}
        setMsg={setMsg}
      />
    );
  }
  return (
    <Panel
      flush
      title="Custom reports"
      subtitle="Reports you made, and those shared with you. Each one shows current data when you open it."
      action={canChange && <Btn tone="primary" icon={Plus} onClick={() => go({ draft: { name: '', shared: false, d: startFrom(list.sources[0]) } })}>New custom report</Btn>}
    >
      {askNode}
      <DataTable
        rows={list.reports}
        empty={<Empty title="No custom reports yet">{canChange ? 'Choose “New custom report” to pick your own columns, conditions and grouping.' : 'Reports that others share with you appear here.'}</Empty>}
        onRow={(r) => go({ id: r._id })}
        cols={[
          { key: 'name', label: 'Report', render: (r) => <span className="font-medium text-slate-900">{r.name}</span> },
          { key: 'sourceLabel', label: 'About' },
          { key: 'owner', label: 'Made by', render: (r) => (r.mine ? 'You' : r.owner) },
          { key: 'shared', label: 'Access', render: (r) => (r.shared ? <Pill label="Shared" tone="blue" /> : <Pill label="Only you" tone="grey" />) },
          { key: 'updatedAt', label: 'Last changed', render: (r) => showDate(r.updatedAt.slice(0, 10)) },
          {
            key: 'actions', label: <span className="sr-only">Actions</span>, num: true, render: (r) => (
              <span className="inline-flex gap-2" onClick={(e) => e.stopPropagation()}>
                <Btn small onClick={() => go({ id: r._id })}>Open</Btn>
                {canChange && r.mine && <Btn small onClick={() => edit(r)}>Edit</Btn>}
                {canChange && <Btn small onClick={() => copy(r)}>Copy</Btn>}
                {canChange && r.mine && <Btn small tone="danger" onClick={() => remove(r)}>Delete</Btn>}
              </span>
            ),
          },
        ]}
      />
    </Panel>
  );
};
