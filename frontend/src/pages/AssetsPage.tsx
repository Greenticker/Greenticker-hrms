import { usePageTabs } from '../context/PageTabsContext';
import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { employeeService } from '../services/employeeService';
import { Employee } from '../types/employee';
import { isReadOnlyRole, moduleRoles } from '../utils/access';
import { BulkUploadButton } from '../components/common/BulkUpload';
import {
  Badge, BAD, btn, card, errMsg, fmtDate, fmtMoney, GOOD, inputCls, Modal, Msg, MsgState, okMsg, PageHeader, PRIMARY, saveCsv, SECONDARY, Table, Tabs,
} from '../components/common/ui';

import { officeToday } from '../utils/officeDate';
type Tab = 'mine' | 'requests' | 'all' | 'register';
// Asset admins (mirrors ASSET_ADMIN in the API): the IT head and the admins record, allocate, transfer and take back assets.
const ADMINS = moduleRoles('asset', ['ADMIN', 'ADMIN_1', 'ADMIN_2', 'SUPER_ADMIN', 'IT'], 'write');
// May issue an asset they recorded themselves (mirrors SELF_ISSUE_ROLES); the employee's acknowledgement is the check.
const SELF_ISSUE = ['IT'];
const CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'DAMAGED'];
const READ_ALL = moduleRoles('asset', [...ADMINS, 'HR', 'FINANCE', 'ACCOUNTS', 'AUDITORS']);
// May record new assets (mirrors ASSET_CREATORS in the API). Issuing etc. stays admin-only.
const CREATORS = moduleRoles('asset', [...ADMINS, 'HR'], 'write');

/** The Assets sub-pages a role sees (also used by the sidebar before the page is opened). */
export const assetTabs = (role: string, hasEmployee: boolean) => {
  const t: { id: Tab; label: string }[] = [];
  if (hasEmployee) t.push({ id: 'mine', label: 'My assets' });
  t.push({ id: 'requests', label: 'Requests' });
  if (READ_ALL.includes(role)) t.push({ id: 'all', label: 'Asset master' }, { id: 'register', label: 'Register & depreciation' });
  return t;
};

export const AssetsPage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role || '';
  const hasEmployee = !!(user?.employee || user?.employeeId);
  const isAdmin = ADMINS.includes(role);
  const canCreate = CREATORS.includes(role);
  const tabs = useMemo(() => assetTabs(role, hasEmployee), [hasEmployee, role]);
  // Asset admins (e.g. the IT head) land on the asset master, everyone else on their own assets
  // Shown as sub-items of Assets in the sidebar
  const [tab, setTab] = usePageTabs<Tab>('assets', tabs, isAdmin && tabs.some((t) => t.id === 'all') ? 'all' : undefined);
  const [msg, setMsg] = useState<MsgState>(null);
  useEffect(() => setMsg(null), [tab]);
  const [assets, setAssets] = useState<any[]>([]);
  const [emps, setEmps] = useState<Employee[]>([]);
  const [open, setOpen] = useState<any>(null);
  const [create, setCreate] = useState<any>(null);
  const [allocate, setAllocate] = useState<{ asset?: any; request?: any } | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const me = user?.employee?._id || user?.employeeId;
  const activeEmps = useMemo(() => emps.filter((e) => e._id !== me && !['EXITED', 'TERMINATED', 'INACTIVE', 'RESIGNED'].includes(String((e as any).status || 'ACTIVE').toUpperCase())), [emps, me]);
  const shown = statusFilter ? assets.filter((a) => a.status === statusFilter) : assets;
  const inStock = assets.filter((a) => a.status === 'IN_STOCK').length;

  const load = () => {
    if (tab === 'mine' || tab === 'all') {
      api.get<any>(tab === 'mine' ? `/assets?employeeId=${me}` : '/assets').then((r) => setAssets(r.assets)).catch((e) => setMsg(errMsg(e)));
    }
  };
  useEffect(load, [tab]);
  useEffect(() => { if (isAdmin) employeeService.getEmployees().then((r) => setEmps(r.employees || [])).catch(() => undefined); }, [isAdmin]);

  const act = async (fn: () => Promise<any>, ok: string) => {
    try { const r = await fn(); setMsg(okMsg(ok)); if (r?.asset) setOpen(r.asset); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  const ask = (q: string) => window.prompt(q) || '';

  return (
    <div className="space-y-5">
      <PageHeader title="Assets" subtitle="Request, issue, acknowledge, return and track company assets. Records are never deleted; write-offs need Finance approval.">
        {tab === 'all' && canCreate && <div className="flex flex-wrap items-center gap-2">{isAdmin && <BulkUploadButton kind="asset-allocations" title="Asset allocation" buttonLabel="Allocate from Excel" description="Allocate assets in stock to employees: one row per asset with the asset tag and the employee code. The template lists the assets in stock and the approved requests." onDone={load} />}<BulkUploadButton kind="assets" title="Assets" description="Record purchased assets in stock. Asset tags and serial numbers must be unique." onDone={load} /><button className={btn(PRIMARY)} onClick={() => setCreate({ type: 'LAPTOP', name: '', assetTag: '', serialNumber: '', vendor: '', cost: '', purchaseDate: '', invoiceNumber: '', depreciationMethod: 'SLM' })}>Record asset</button></div>}
      </PageHeader>
      <Msg msg={msg} />
      {(tab === 'mine' || tab === 'all') && (
        <div className={card}>
          {tab === 'all' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-2">Status
                <select className={inputCls + ' w-44'} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
                  <option value="">All ({assets.length})</option>
                  {[...new Set(assets.map((a) => a.status))].sort().map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ').toLowerCase()} ({assets.filter((a) => a.status === s).length})</option>)}
                </select>
              </label>
              {isAdmin && <span className="text-slate-500">{inStock} in stock, ready to allocate.</span>}
            </div>
          )}
          <Table rows={tab === 'all' ? shown : assets} empty="No assets." cols={[
            { key: 'assetTag', label: 'Tag', render: (a) => <button className="underline decoration-dotted" onClick={() => setOpen(a)}>{a.assetTag}</button> },
            { key: 'name', label: 'Asset' }, { key: 'type', label: 'Type' }, { key: 'serialNumber', label: 'Serial' },
            { key: 'employeeName', label: 'With', render: (a) => a.employeeName || '—' },
            { key: 'status', label: 'Status', render: (a) => <><Badge s={a.status} /> {a.ackStatus === 'PENDING' && <Badge s="ACK PENDING" tone="amber" />}</> },
            { key: 'a', label: '', render: (a) => a.canAcknowledge ? <button className={btn(GOOD)} onClick={() => act(() => api.post(`/assets/${a._id}/acknowledge`, {}), 'Receipt acknowledged.')}>Acknowledge</button>
              : isAdmin && a.canIssue && tab === 'all' ? <button className={btn(PRIMARY)} onClick={() => setAllocate({ asset: a })}>Allocate</button> : null },
          ]} />
        </div>
      )}
      {tab === 'requests' && <Requests setMsg={setMsg} readOnly={isReadOnlyRole(role)} onAllocate={(request) => setAllocate({ request })} reloadKey={msg} />}
      {tab === 'register' && <Register setMsg={setMsg} isAccounts={role === 'ACCOUNTS'} />}
      {open && (
        <Modal title={`${open.assetTag} — ${open.name}`} onClose={() => setOpen(null)} wide>
          <div className="grid md:grid-cols-3 gap-2 text-xs">
            {[['Type', open.type], ['Serial', open.serialNumber], ['Vendor', open.vendor], ['Cost', open.cost != null ? `₹${fmtMoney(open.cost)}` : '—'],
              ['Purchased', open.purchaseDate], ['Book value', open.bookValue != null ? `₹${fmtMoney(open.bookValue)}` : '—'], ['Status', open.status],
              ['With', open.employeeName || '—'], ['Acknowledged', open.acknowledgedAt ? fmtDate(open.acknowledgedAt) : open.ackStatus || '—'], ['Recorded by', open.recordedBy]].map(([k, v]) => (
              <div key={k}><span className="text-slate-500 block">{k}</span><b>{v || '—'}</b></div>
            ))}
          </div>
          {open.recovery && <p className="text-xs">Recovery: ₹{fmtMoney(open.recovery.amount)} — {open.recovery.reason} <Badge s={open.recovery.status} /></p>}
          {open.writeOff && <p className="text-xs">Write-off: {open.writeOff.reason} <Badge s={open.writeOff.status} /></p>}
          <div className="flex flex-wrap gap-2">
            {open.canAcknowledge && <button className={btn(GOOD)} onClick={() => act(() => api.post(`/assets/${open._id}/acknowledge`, {}), 'Acknowledged.')}>Acknowledge receipt</button>}
            {open.employeeId === me && ['ALLOCATED'].includes(open.status) && (
              <button className={btn(BAD)} onClick={() => { const kind = window.confirm('Is the asset LOST? (OK = lost, Cancel = damaged)') ? 'LOSS' : 'DAMAGE'; const d = ask('What happened?'); if (d) act(() => api.post(`/assets/${open._id}/report`, { kind, description: d }), 'Reported to admin.'); }}>Report loss / damage</button>
            )}
            {isAdmin && open.canIssue && <button className={btn(PRIMARY)} onClick={() => setAllocate({ asset: open })}>Allocate to employee</button>}
            {isAdmin && open.status === 'ALLOCATED' && (
              <>
                <select className={inputCls + ' w-56'} value="" aria-label="Transfer to" onChange={(e) => e.target.value && act(() => api.post(`/assets/${open._id}/transfer`, { toEmployeeId: e.target.value }), 'Transferred.')}>
                  <option value="">Transfer to…</option>{emps.map((e) => <option key={e._id} value={e._id}>{e.firstName} {e.lastName}</option>)}
                </select>
                <button className={btn(SECONDARY)} onClick={() => { const c = (ask('Condition on return: GOOD, FAIR or DAMAGED') || 'GOOD').toUpperCase(); act(() => api.post(`/assets/${open._id}/return`, { condition: c }), 'Returned to stock.'); }}>Mark returned</button>
              </>
            )}
            {isAdmin && open.employeeId && open.recovery?.status !== 'PENDING_FINANCE' && ['ALLOCATED', 'REPORTED_LOST', 'REPORTED_DAMAGED'].includes(open.status) && (
              <button className={btn(SECONDARY)} onClick={() => { const amount = Number(ask('Recovery amount (0 to waive)')); const reason = ask('Reason'); if (reason) act(() => api.post(`/assets/${open._id}/recovery`, { amount, reason }), 'Recovery sent to Finance for approval.'); }}>Propose recovery</button>
            )}
            {open.canApproveRecovery && <><button className={btn(GOOD)} onClick={() => act(() => api.post(`/assets/${open._id}/recovery/decide`, { decision: 'APPROVED' }), 'Recovery approved; it is deducted in payroll.')}>Approve recovery</button><button className={btn(BAD)} onClick={() => act(() => api.post(`/assets/${open._id}/recovery/decide`, { decision: 'REJECTED' }), 'Recovery rejected.')}>Reject</button></>}
            {isAdmin && !['WRITTEN_OFF', 'DISPOSED'].includes(open.status) && open.writeOff?.status !== 'PENDING_FINANCE' && (
              <button className={btn(SECONDARY)} onClick={() => { const r = ask('Reason for write-off / disposal'); if (r) act(() => api.post(`/assets/${open._id}/write-off`, { reason: r }), 'Write-off sent to Finance.'); }}>Request write-off</button>
            )}
            {open.canApproveWriteOff && <><button className={btn(GOOD)} onClick={() => act(() => api.post(`/assets/${open._id}/write-off/decide`, { decision: 'APPROVED' }), 'Written off.')}>Approve write-off</button><button className={btn(BAD)} onClick={() => act(() => api.post(`/assets/${open._id}/write-off/decide`, { decision: 'REJECTED' }), 'Write-off rejected.')}>Reject</button></>}
          </div>
          <h4 className="font-semibold text-xs">History</h4>
          <ul className="text-xs space-y-0.5">
            {(open.history || []).map((h: any, i: number) => (
              <li key={i}>{fmtDate(h.at)} — {h.action.replace(/_/g, ' ').toLowerCase()} by {h.by}{h.to ? ` → ${h.to}` : ''}{h.condition ? ` (${h.condition})` : ''}{h.reason ? `: ${h.reason}` : ''}</li>
            ))}
          </ul>
        </Modal>
      )}
      {allocate && (
        <AllocateModal asset={allocate.asset} request={allocate.request} employees={activeEmps} onClose={() => setAllocate(null)}
          onDone={(a) => { setAllocate(null); setOpen(null); setMsg(okMsg(`${a.assetTag} allocated to ${a.employeeName}; they have been asked to acknowledge receipt.`)); load(); }} />
      )}
      {create && (
        <Modal title="Record a new asset" onClose={() => setCreate(null)}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label>Type<select className={inputCls} value={create.type} onChange={(e) => setCreate({ ...create, type: e.target.value })}>{['LAPTOP', 'DESKTOP', 'MONITOR', 'PHONE', 'SIM', 'TABLET', 'HEADSET', 'CHAIR', 'SOFTWARE_LICENSE', 'CAR', 'OTHER'].map((t) => <option key={t}>{t}</option>)}</select></label>
            {[['name', 'Make / model'], ['assetTag', 'Asset tag'], ['serialNumber', 'Serial number'], ['vendor', 'Vendor'], ['invoiceNumber', 'Invoice no.'], ['cost', 'Cost'], ['purchaseDate', 'Purchase date']].map(([k, l]) => (
              <label key={k}>{l}<input className={inputCls} type={k === 'cost' ? 'number' : k === 'purchaseDate' ? 'date' : 'text'} value={create[k]} onChange={(e) => setCreate({ ...create, [k]: e.target.value })} /></label>
            ))}
            <label>Depreciation<select className={inputCls} value={create.depreciationMethod} onChange={(e) => setCreate({ ...create, depreciationMethod: e.target.value })}><option value="SLM">Straight line</option><option value="WDV">Written-down value</option></select></label>
          </div>
          <p className="text-xs text-slate-500">{SELF_ISSUE.includes(role) ? 'The asset goes into stock; you can then allocate it to an employee.' : 'Another admin or the IT head issues the asset; you cannot issue an asset you recorded.'}</p>
          <div className="flex justify-end"><button className={btn(PRIMARY)} onClick={() => act(async () => { await api.post('/assets', { ...create, cost: Number(create.cost) }); setCreate(null); }, 'Asset recorded in stock.')}>Save</button></div>
        </Modal>
      )}
    </div>
  );
};

type SetMsg = { setMsg: (m: MsgState) => void };

/** Allocate one asset in stock to an employee: from an asset (pick the employee) or from an approved request (pick the asset). */
const AllocateModal: React.FC<{ asset?: any; request?: any; employees: Employee[]; onClose: () => void; onDone: (a: any) => void }> = ({ asset, request, employees, onClose, onDone }) => {
  const [stock, setStock] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [f, setF] = useState({ assetId: asset?._id || '', employeeId: request?.employeeId || '', requestId: request?._id || '', condition: 'GOOD', note: '' });
  const [error, setError] = useState<MsgState>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!asset) api.get<any>('/assets?status=IN_STOCK').then((r) => setStock(r.assets.filter((a: any) => a.canIssue))).catch((e) => setError(errMsg(e)));
    api.get<any>('/assets/requests').then((r) => setRequests(r.requests.filter((x: any) => x.canFulfil))).catch(() => undefined);
  }, []);
  const chosen = asset || stock.find((a) => a._id === f.assetId);
  // Approved requests of this employee for this kind of asset; the oldest is picked for you
  const open = requests.filter((r) => r.employeeId === f.employeeId && (!chosen || r.type === chosen.type));
  useEffect(() => {
    if (!request) setF((x) => ({ ...x, requestId: open.some((r) => r._id === x.requestId) ? x.requestId : open[open.length - 1]?._id || '' }));
  }, [f.employeeId, chosen?._id, requests.length]);
  const sortedStock = request ? [...stock].sort((a, b) => Number(b.type === request.type) - Number(a.type === request.type)) : stock;
  const save = async () => {
    if (!f.assetId || !f.employeeId) { setError({ ok: false, text: ['Choose the asset and the employee.'] }); return; }
    setBusy(true);
    try {
      const r = await api.post<any>(`/assets/${f.assetId}/issue`, { employeeId: f.employeeId, requestId: f.requestId || undefined, condition: f.condition, note: f.note });
      onDone(r.asset);
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={asset ? `Allocate ${asset.assetTag}: ${asset.name}` : `Allocate an asset to ${request?.employeeName}`} onClose={onClose}>
      <Msg msg={error} />
      {request && <p className="text-xs text-slate-600">Approved request: <b>{request.type.toLowerCase()}</b>. {request.reason}</p>}
      <div className="grid gap-3 text-xs">
        {!asset && (
          <label>Asset in stock
            <select className={inputCls} value={f.assetId} onChange={(e) => setF({ ...f, assetId: e.target.value })}>
              <option value="">{stock.length ? 'Choose an asset…' : 'No assets in stock you can allocate'}</option>
              {sortedStock.map((a) => <option key={a._id} value={a._id}>{a.assetTag}: {a.name} ({a.type.toLowerCase()}){request && a.type !== request.type ? ', different type' : ''}</option>)}
            </select>
          </label>
        )}
        {!request && (
          <label>Employee
            <select className={inputCls} value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}>
              <option value="">Choose an employee…</option>
              {employees.map((e) => <option key={e._id} value={e._id}>{e.firstName} {e.lastName} ({e.employeeCode})</option>)}
            </select>
          </label>
        )}
        {!request && open.length > 0 && (
          <label>Against approved request
            <select className={inputCls} value={f.requestId} onChange={(e) => setF({ ...f, requestId: e.target.value })}>
              <option value="">Not against a request</option>
              {open.map((r) => <option key={r._id} value={r._id}>{r.type.toLowerCase()}: {r.reason} ({fmtDate(r.raisedAt).slice(0, 10)})</option>)}
            </select>
          </label>
        )}
        <label>Condition at hand-over
          <select className={inputCls} value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>{CONDITIONS.map((c) => <option key={c} value={c}>{c.charAt(0) + c.slice(1).toLowerCase()}</option>)}</select>
        </label>
        <label>Note (optional)<input className={inputCls} value={f.note} placeholder="e.g. with charger and bag" onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      </div>
      <p className="text-xs text-slate-500">The employee is notified and asked to acknowledge receipt.</p>
      <div className="flex justify-end gap-2"><button className={btn(SECONDARY)} onClick={onClose}>Cancel</button><button className={btn(PRIMARY)} disabled={busy} onClick={save}>Allocate</button></div>
    </Modal>
  );
};

const Requests: React.FC<SetMsg & { readOnly: boolean; onAllocate: (r: any) => void; reloadKey?: unknown }> = ({ setMsg, readOnly, onAllocate, reloadKey }) => {
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState<any>(null);
  const load = () => api.get<any>('/assets/requests').then((r) => setRows(r.requests)).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, [reloadKey]);
  const decide = async (r: any, decision: string) => {
    const comment = decision === 'REJECTED' ? window.prompt('Reason?') || '' : '';
    if (decision === 'REJECTED' && !comment) return;
    try { await api.post(`/assets/requests/${r._id}/decide`, { decision, comment }); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <div className={card}>
      {!readOnly && <div className="flex justify-end"><button className={btn(PRIMARY)} onClick={() => setF({ type: 'LAPTOP', reason: '' })}>Request an asset</button></div>}
      <Table rows={rows} cols={[
        { key: 'employeeName', label: 'Employee' }, { key: 'type', label: 'Asset' }, { key: 'reason', label: 'Reason' },
        { key: 'approverName', label: 'Approver', render: (r) => r.approverName || 'Admin' }, { key: 'raisedAt', label: 'Raised', render: (r) => fmtDate(r.raisedAt) },
        { key: 'status', label: 'Status', render: (r) => <Badge s={r.status} /> },
        { key: 'a', label: '', render: (r) => r.canFulfil ? <button className={btn(PRIMARY)} onClick={() => onAllocate(r)}>Allocate</button> : r.canDecide && <div className="flex gap-1"><button className={btn(GOOD)} onClick={() => decide(r, 'APPROVED')}>Approve</button><button className={btn(BAD)} onClick={() => decide(r, 'REJECTED')}>Reject</button></div> },
      ]} />
      {f && (
        <Modal title="Request an asset" onClose={() => setF(null)}>
          <label className="text-xs block">Type<select className={inputCls} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['LAPTOP', 'MONITOR', 'PHONE', 'SIM', 'HEADSET', 'CHAIR', 'SOFTWARE_LICENSE', 'OTHER'].map((t) => <option key={t}>{t}</option>)}</select></label>
          <label className="text-xs block">Reason<textarea className={inputCls} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
          <div className="flex justify-end"><button className={btn(PRIMARY)} onClick={() => api.post('/assets/requests', f).then(() => { setF(null); setMsg(okMsg('Request sent to your manager.')); load(); }).catch((e) => setMsg(errMsg(e)))}>Submit</button></div>
        </Modal>
      )}
    </div>
  );
};

const Register: React.FC<SetMsg & { isAccounts: boolean }> = ({ setMsg, isAccounts }) => {
  const [data, setData] = useState<any>(null);
  const [asOf, setAsOf] = useState(officeToday());
  const load = () => api.get<any>('/assets/register').then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const run = async () => {
    try { const r = await api.post<any>('/assets/depreciation', { asOf }); setMsg(okMsg(`Depreciation run for ${r.rows.length} assets as of ${r.asOf}.`)); load(); } catch (e) { setMsg(errMsg(e)); }
  };
  if (!data) return null;
  const cols = ['assetTag', 'serialNumber', 'type', 'name', 'vendor', 'cost', 'purchaseDate', 'status', 'employeeName', 'bookValue', 'accumulatedDepreciation'];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {data.summary.map((s: any) => (
          <div key={s.status} className="bg-white border border-slate-200 rounded-xl p-3 text-xs"><Badge s={s.status} /><p className="text-lg font-bold mt-1">{s.count}</p><p className="text-slate-500">Book value ₹{fmtMoney(s.bookValue)}</p></div>
        ))}
      </div>
      <div className={card}>
        <div className="flex flex-wrap gap-2 items-end text-xs">
          {isAccounts && <><label>As of<input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label><button className={btn(PRIMARY)} onClick={run}>Run depreciation</button></>}
          <button className={btn(SECONDARY)} onClick={() => saveCsv(`asset_register_${asOf}.csv`, cols, data.rows)}>Export register</button>
          {data.readOnly && <span className="text-slate-500">Read-only view for verification.</span>}
        </div>
        <Table rows={data.rows} cols={[
          { key: 'assetTag', label: 'Tag' }, { key: 'name', label: 'Asset' }, { key: 'serialNumber', label: 'Serial' }, { key: 'status', label: 'Status', render: (a) => <Badge s={a.status} /> },
          { key: 'employeeName', label: 'With', render: (a) => a.employeeName || '—' }, { key: 'cost', label: 'Cost', right: true, render: (a) => (a.cost != null ? fmtMoney(a.cost) : '—') },
          { key: 'bookValue', label: 'Book value', right: true, render: (a) => (a.bookValue != null ? fmtMoney(a.bookValue) : '—') },
        ]} />
      </div>
    </div>
  );
};

export default AssetsPage;
