import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { employeeService } from '../../services/employeeService';
import { Employee } from '../../types/employee';
import { JobPortalsAdmin } from '../recruitment/JobPortalsAdmin';
import {
  Badge, BAD, btn, card, downloadApiFile, errMsg, fmtDate, GOOD, inputCls, Modal, Msg, MsgState, okMsg, PRIMARY, SECONDARY, Table, Tabs,
} from '../common/ui';

export type AdminTab = 'users' | 'roles' | 'security' | 'company' | 'workflows' | 'integrations' | 'conflicts' | 'backup';
const USER_ADMINS = ['ADMIN', 'ADMIN_1', 'ADMIN_2', 'SUPER_ADMIN'];

export const AdminConsole: React.FC<{ initial?: AdminTab; companySetup?: React.ReactNode }> = ({ initial = 'users', companySetup }) => {
  const { user } = useAuth();
  const role = user?.role || '';
  const isSA = role === 'SUPER_ADMIN';
  // The company owners (Super Admin, main Admin login) change system settings
  const isOwner = isSA || role === 'ADMIN';
  const tabs = useMemo(() => {
    const t: { id: AdminTab; label: string }[] = [];
    if (USER_ADMINS.includes(role) || role === 'AUDITORS') t.push({ id: 'users', label: 'Users' });
    t.push({ id: 'roles', label: 'Roles & permissions' });
    if (USER_ADMINS.includes(role) || role === 'AUDITORS') {
      t.push({ id: 'security', label: 'Security' }, { id: 'company', label: 'Company' }, { id: 'workflows', label: 'Workflows' },
        { id: 'integrations', label: 'Integrations' }, { id: 'conflicts', label: 'Role conflicts' });
    }
    if (isSA) t.push({ id: 'backup', label: 'Backup & restore' });
    return t;
  }, [role, isSA]);
  const [tab, setTab] = useState<AdminTab>(tabs.some((t) => t.id === initial) ? initial : tabs[0].id);
  const [msg, setMsg] = useState<MsgState>(null);
  const [settings, setSettings] = useState<any>(null);
  const loadSettings = () => api.get<any>('/admin/settings').then((r) => setSettings(r.settings)).catch(() => undefined);
  useEffect(() => { if (tabs.some((t) => ['security', 'company', 'workflows', 'integrations'].includes(t.id))) loadSettings(); }, [tabs]);
  const saveSection = async (section: string, body: any) => {
    try { const r = await api.put<any>(`/admin/settings/${section}`, body); setSettings(r.settings); setMsg(okMsg('Saved and logged in the audit trail.')); } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <div className="space-y-4">
      <Tabs tabs={tabs} value={tab} onChange={(t) => { setTab(t); setMsg(null); }} />
      {!isOwner && tab !== 'users' && tab !== 'roles' && <p className="text-xs text-slate-500">Only the Super Admin and the main Admin can change system settings; you have a read-only view.</p>}
      <Msg msg={msg} />
      {tab === 'users' && <Users setMsg={setMsg} canEdit={USER_ADMINS.includes(role)} isSA={isSA} />}
      {tab === 'roles' && <Roles setMsg={setMsg} isOwner={isOwner} />}
      {tab === 'security' && settings && <Security s={settings} canEdit={isOwner} save={saveSection} />}
      {tab === 'company' && settings && (
        <div className="space-y-4">
          <Company s={settings.company} canEdit={isOwner} save={(b) => saveSection('company', b)} />
          {companySetup}
        </div>
      )}
      {tab === 'workflows' && settings && <Workflows s={settings.workflows} canEdit={isOwner} save={(b) => saveSection('workflows', b)} />}
      {tab === 'integrations' && settings && <Integrations s={settings.integrations} canEdit={isOwner} save={(b) => saveSection('integrations', b)} setMsg={setMsg} />}
      {tab === 'integrations' && <JobPortalsAdmin />}
      {tab === 'conflicts' && <Conflicts setMsg={setMsg} />}
      {tab === 'backup' && <Backup setMsg={setMsg} />}
    </div>
  );
};

type SetMsg = { setMsg: (m: MsgState) => void };

const Users: React.FC<SetMsg & { canEdit: boolean; isSA: boolean }> = ({ setMsg, canEdit, isSA }) => {
  const { user } = useAuth();
  const [data, setData] = useState<{ users: any[]; roles: string[] }>({ users: [], roles: [] });
  const [emps, setEmps] = useState<Employee[]>([]);
  const [f, setF] = useState<any>(null);
  const [q, setQ] = useState('');
  const load = () => api.get<any>('/admin/users').then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); if (canEdit) employeeService.getEmployees().then((r) => setEmps(r.employees || [])).catch(() => undefined); }, [canEdit]);
  const linked = new Set(data.users.map((u) => u.employeeId));
  const act = async (fn: () => Promise<any>, ok: string) => { try { const r = await fn(); setMsg(okMsg(r?.pendingApproval ? 'Role change sent to the Super Admin for approval.' : r?.message || ok)); load(); } catch (e) { setMsg(errMsg(e)); } };
  const rows = data.users.filter((u) => !q || `${u.email} ${u.name} ${u.role}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className={card}>
      <div className="flex flex-wrap gap-2 justify-between">
        <input className={inputCls + ' w-64'} placeholder="Search users" value={q} onChange={(e) => setQ(e.target.value)} />
        {canEdit && <button className={btn(PRIMARY)} onClick={() => setF({ employeeId: '', email: '', role: 'EMPLOYEE' })}>Create login</button>}
      </div>
      <Table rows={rows} cols={[
        { key: 'email', label: 'Login', render: (u) => <>{u.email}<div className="text-slate-400">{u.name} · {u.employeeCode || 'no employee link'}</div></> },
        { key: 'role', label: 'Role', render: (u) => <>{u.role}{u.pendingRole && <div className="text-amber-700">→ {u.pendingRole.role} (pending)</div>}</> },
        { key: 'isActive', label: 'Status', render: (u) => <><Badge s={u.isActive ? 'ACTIVE' : 'CANCELLED'} />{u.lockedUntil && <Badge s="LOCKED" tone="red" />}{u.mfaEnabled && <Badge s="MFA" tone="blue" />}</> },
        { key: 'lastLoginAt', label: 'Last login', render: (u) => fmtDate(u.lastLoginAt) },
        { key: 'a', label: '', render: (u) => canEdit && u._id !== user?.id && (
          <div className="flex flex-wrap gap-1 justify-end">
            <select className={inputCls + ' w-32'} value="" aria-label={`Change role of ${u.email}`} onChange={(e) => e.target.value && act(() => api.put(`/admin/users/${u._id}/role`, { role: e.target.value }), 'Role changed.')}>
              <option value="">Role…</option>{data.roles.filter((r) => r !== u.role).map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            {isSA && u.pendingRole && <button className={btn(GOOD)} onClick={() => act(() => api.post(`/admin/users/${u._id}/role/approve`, { decision: 'APPROVED' }), 'Role change approved.')}>Approve role</button>}
            {u.lockedUntil && <button className={btn(SECONDARY)} onClick={() => act(() => api.post(`/admin/users/${u._id}/unlock`), 'Unlocked.')}>Unlock</button>}
            <button className={btn(SECONDARY)} onClick={() => act(() => api.put(`/admin/users/${u._id}/mfa`, { enabled: !u.mfaEnabled }), `MFA ${u.mfaEnabled ? 'disabled' : 'enabled'}.`)}>{u.mfaEnabled ? 'MFA off' : 'MFA on'}</button>
            <button className={btn(u.isActive ? BAD : GOOD)} onClick={() => act(() => api.put(`/admin/users/${u._id}/status`, { isActive: !u.isActive }), u.isActive ? 'Deactivated.' : 'Activated.')}>{u.isActive ? 'Deactivate' : 'Activate'}</button>
          </div>
        ) },
      ]} />
      {f && (
        <Modal title="Create a login" onClose={() => setF(null)}>
          <p className="text-xs text-slate-500">Every login belongs to one employee and uses their own work email; generic logins (admin@, hr1@) are not allowed.</p>
          <label className="text-xs block">Employee<select className={inputCls} value={f.employeeId} onChange={(e) => { const emp = emps.find((x) => x._id === e.target.value); setF({ ...f, employeeId: e.target.value, email: emp?.workEmail || '' }); }}>
            <option value="">Choose…</option>{emps.filter((e) => !linked.has(e._id)).map((e) => <option key={e._id} value={e._id}>{e.firstName} {e.lastName} ({e.employeeCode})</option>)}
          </select></label>
          <label className="text-xs block">Work email<input className={inputCls} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label className="text-xs block">Role<select className={inputCls} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{data.roles.map((r) => <option key={r}>{r}</option>)}</select></label>
          <div className="flex justify-end"><button className={btn(PRIMARY)} onClick={() => act(async () => { await api.post('/admin/users', f); setF(null); }, 'Login created; a set-password invite was sent.')}>Create</button></div>
        </Modal>
      )}
    </div>
  );
};

type Access = 'READ_WRITE' | 'READ_ONLY' | 'NO_ACCESS';
const ACCESS_LABEL: Record<Access, string> = { READ_WRITE: 'Read & write', READ_ONLY: 'Read only', NO_ACCESS: 'No access' };
const ACCESS_SHORT: Record<Access, string> = { READ_WRITE: 'RW', READ_ONLY: 'R', NO_ACCESS: '—' };
const ACCESS_TONE: Record<Access, string> = {
  READ_WRITE: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  READ_ONLY: 'bg-sky-50 text-sky-800 border-sky-200',
  NO_ACCESS: 'bg-slate-50 text-slate-500 border-slate-200',
};

/** Role permissions per module (Admin > Roles). The Super Admin and the admins change them; others see them.
 *  Changes are kept as a draft until Save; Cancel throws them away. The header row and module column stay in view. */
const Roles: React.FC<SetMsg & { isOwner: boolean }> = ({ setMsg, isOwner }) => {
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [draft, setDraft] = useState<Record<string, string>>({}); // "role|module" -> READ_WRITE | READ_ONLY | NO_ACCESS | DEFAULT
  const load = () => api.get<any>('/admin/roles').then(setData).catch((e) => setMsg(errMsg(e)));
  useEffect(() => { load(); }, []);
  const pending = Object.keys(draft).length;
  // Leaving the page with unsaved changes asks first
  useEffect(() => {
    if (!pending) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);
  if (!data) return <p className="text-xs text-slate-500">Role permissions are managed by the administrators.</p>;
  const roles: { role: string; label: string }[] = data.roles || Object.keys(data.matrix[0]?.access || {}).map((r) => ({ role: r, label: r }));
  const labelOf = (r: string) => roles.find((x) => x.role === r)?.label || r;
  const overridden = (module: string, role: string): Access | undefined => data.overrides?.[module]?.[role];
  const changedCount = (role: string) => data.matrix.filter((m: any) => overridden(m.module, role)).length;
  const canReset = (role: string) => data.canEdit && changedCount(role) > 0 && data.matrix.some((m: any) => overridden(m.module, role) && m.editable?.[role]);
  const pendingFor = (role: string) => Object.keys(draft).filter((k) => k.startsWith(`${role}|`)).length;

  const choose = (role: string, m: any, value: string) => {
    const key = `${role}|${m.module}`;
    const saved = overridden(m.module, role) || 'DEFAULT';
    setDraft((d) => {
      const n = { ...d };
      if (value === saved) delete n[key]; else n[key] = value; // picking the saved value again is no change
      return n;
    });
  };
  const cancel = () => { setDraft({}); setMsg(null); };
  const save = async () => {
    const byRole: Record<string, Record<string, string>> = {};
    Object.entries(draft).forEach(([key, value]) => {
      const [role, module] = key.split('|');
      (byRole[role] ||= {})[module] = value;
    });
    setBusy('save');
    const done: string[] = [];
    try {
      for (const [role, changes] of Object.entries(byRole)) {
        await api.put(`/admin/roles/${role}/permissions`, changes);
        done.push(role);
      }
      setDraft({});
      setMsg(okMsg(`Saved ${pending} change${pending === 1 ? '' : 's'} (${done.map(labelOf).join(', ')}). Logged in the audit trail; it applies at once.`));
    } catch (e) {
      // Roles saved before the error stay saved; keep the rest as a draft to fix and save again
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !done.includes(k.split('|')[0]))));
      const err = errMsg(e);
      setMsg(done.length ? { ok: false, text: [`Saved ${done.map(labelOf).join(', ')}. Not saved:`, ...(err?.text || [])] } : err);
    } finally {
      setBusy('');
      await load();
    }
  };
  const reset = async (role: string) => {
    if (!window.confirm(`Put every module you can change for ${labelOf(role)} back to its default? This is saved straight away.`)) return;
    setBusy(role);
    try {
      const r = await api.post<any>(`/admin/roles/${role}/reset`, {});
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith(`${role}|`))));
      setMsg(okMsg(`${labelOf(role)}: ${r.reset} module${r.reset === 1 ? '' : 's'} back to default (logged).`));
      await load();
    } catch (e) { setMsg(errMsg(e)); } finally { setBusy(''); }
  };

  return (
    <div className={`${card} space-y-3`}>
      <div className="text-xs text-slate-600 space-y-1">
        {data.canEdit ? (
          <>
            <p>Choose what each role can do in each module, then press <b>Save changes</b>. Saved changes apply straight away across the app and are written to the audit log; <b>Cancel</b> discards what you have not saved. <b>Default</b> is what the role gets out of the box.</p>
            {isOwner
              ? <p className="text-slate-500">You can change every cell. Approval steps (payroll, F&amp;F, claims, journals) can be taken away from a role but are never handed out by a setting, and everyone keeps access to their own records.</p>
              : <p className="text-slate-500">Fixed rules: Auditors stay read-only; admins never get payroll; approval steps (payroll, F&amp;F, claims, journals) are never handed out by a setting; everyone keeps access to their own records. Only the Super Admin and the main Admin can change admin roles, the Super Admin, payroll, the audit log and system configuration.</p>}
          </>
        ) : <p>What each role can do in each module. Only the Super Admin and the admins can change it.</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          {(Object.keys(ACCESS_LABEL) as Access[]).map((a) => <span key={a} className={`border rounded px-1.5 py-0.5 ${ACCESS_TONE[a]}`}>{ACCESS_SHORT[a]} = {ACCESS_LABEL[a]}</span>)}
          <span className="border rounded px-1.5 py-0.5 border-indigo-500 text-indigo-700">changed from default</span>
          {data.canEdit && <span className="border rounded px-1.5 py-0.5 border-amber-500 bg-amber-50 text-amber-800">not saved yet</span>}
        </div>
      </div>

      {data.canEdit && (
        <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
          <span className={pending ? 'text-amber-700 font-semibold' : 'text-slate-400'}>
            {pending ? `${pending} unsaved change${pending === 1 ? '' : 's'}` : 'No unsaved changes'}
          </span>
          <button className={btn(SECONDARY)} disabled={!pending || !!busy} onClick={cancel}>Cancel</button>
          <button className={btn(PRIMARY)} disabled={!pending || !!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
        </div>
      )}

      {/* Scrolls inside its own box so the header row and the module column stay frozen */}
      <div className="overflow-auto max-h-[70vh] border border-slate-200 rounded-lg">
        <table className="text-[11px] w-full border-separate border-spacing-0">
          <thead>
            <tr className="text-left text-slate-500 align-bottom">
              <th className="py-2 px-2 sticky top-0 left-0 z-[3] bg-slate-50 border-b border-slate-200 min-w-[11rem]">Module</th>
              {roles.map(({ role, label }) => (
                <th key={role} className="px-1 py-2 font-semibold min-w-[6.5rem] sticky top-0 z-[2] bg-slate-50 border-b border-slate-200">
                  <div className="text-slate-700">{label}</div>
                  {changedCount(role) > 0 && <div className="font-normal text-indigo-700">{changedCount(role)} changed</div>}
                  {pendingFor(role) > 0 && <div className="font-normal text-amber-700">{pendingFor(role)} unsaved</div>}
                  {canReset(role) && (
                    <button className="font-normal text-[10px] underline text-slate-600 hover:text-slate-900 disabled:opacity-50" disabled={!!busy} onClick={() => reset(role)}>Reset</button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.matrix.map((m: any) => (
              <tr key={m.module}>
                <td className="py-1.5 px-2 font-semibold text-slate-800 sticky left-0 z-[1] bg-white border-t border-slate-100">{m.label || m.module.replace(/_/g, ' ')}</td>
                {roles.map(({ role, label }) => {
                  const value: Access = m.access[role];
                  const own = overridden(m.module, role);
                  const draftValue = draft[`${role}|${m.module}`];
                  const shown = (draftValue && draftValue !== 'DEFAULT' ? draftValue : draftValue === 'DEFAULT' ? m.defaults[role] : value) as Access;
                  const tone = draftValue
                    ? `${ACCESS_TONE[shown]} border-amber-500! ring-2 ring-amber-200 bg-amber-50!`
                    : `${ACCESS_TONE[value]} ${own ? 'border-indigo-500! ring-1 ring-indigo-200' : ''}`;
                  return (
                    <td key={role} className="px-1 py-1 border-t border-slate-100">
                      {m.editable?.[role] ? (
                        <select
                          aria-label={`${label}: ${m.label}`}
                          title={draftValue ? 'Not saved yet' : own ? `Changed from default (${ACCESS_LABEL[m.defaults[role] as Access]})` : 'Default'}
                          disabled={!!busy}
                          className={`w-full border rounded px-1 py-0.5 ${tone}`}
                          value={draftValue || own || 'DEFAULT'}
                          onChange={(e) => choose(role, m, e.target.value)}
                        >
                          <option value="DEFAULT">Default · {ACCESS_SHORT[m.defaults[role] as Access]}</option>
                          {(Object.keys(ACCESS_LABEL) as Access[])
                            .filter((a) => isOwner || !(role === 'AUDITORS' && a === 'READ_WRITE'))
                            .filter((a) => isOwner || !(['ADMIN', 'ADMIN_1', 'ADMIN_2'].includes(role) && m.module === 'payroll' && a !== 'NO_ACCESS'))
                            .map((a) => <option key={a} value={a}>{ACCESS_LABEL[a]}</option>)}
                        </select>
                      ) : (
                        <span className={`inline-block w-full text-center border rounded px-1 py-0.5 ${tone}`} title={own ? `Changed from default (${ACCESS_LABEL[m.defaults[role] as Access]})` : undefined}>
                          {ACCESS_SHORT[value]}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const NumField: React.FC<{ label: string; value: any; onChange: (v: number) => void; disabled: boolean }> = ({ label, value, onChange, disabled }) => (
  <label className="text-xs">{label}<input type="number" className={inputCls} disabled={disabled} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))} /></label>
);
const Check: React.FC<{ label: string; value: boolean; onChange: (v: boolean) => void; disabled: boolean }> = ({ label, value, onChange, disabled }) => (
  <label className="text-xs flex gap-1 items-center"><input type="checkbox" disabled={disabled} checked={!!value} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);

const Security: React.FC<{ s: any; canEdit: boolean; save: (section: string, body: any) => void }> = ({ s, canEdit, save }) => {
  const [pp, setPp] = useState(s.passwordPolicy);
  const [lo, setLo] = useState(s.lockout);
  const [mfa, setMfa] = useState(s.mfa);
  const [se, setSe] = useState(s.session);
  const d = !canEdit;
  return (
    <div className="grid md:grid-cols-2 gap-4">
      <div className={card}>
        <h3 className="font-bold text-sm">Password policy</h3>
        <div className="grid grid-cols-3 gap-2">
          <NumField label="Min length" value={pp.minLength} disabled={d} onChange={(v) => setPp({ ...pp, minLength: v })} />
          <NumField label="Expiry (days)" value={pp.expiryDays} disabled={d} onChange={(v) => setPp({ ...pp, expiryDays: v })} />
          <NumField label="History (no reuse)" value={pp.historyCount} disabled={d} onChange={(v) => setPp({ ...pp, historyCount: v })} />
        </div>
        <div className="flex flex-wrap gap-3">
          {(['requireUpper', 'requireLower', 'requireDigit', 'requireSpecial'] as const).map((k) => <Check key={k} label={k.replace('require', '')} value={pp[k]} disabled={d} onChange={(v) => setPp({ ...pp, [k]: v })} />)}
        </div>
        {canEdit && <button className={btn(PRIMARY)} onClick={() => save('passwordPolicy', pp)}>Save</button>}
      </div>
      <div className={card}>
        <h3 className="font-bold text-sm">Account lockout</h3>
        <div className="grid grid-cols-2 gap-2">
          <NumField label="Lock after failed attempts" value={lo.maxAttempts} disabled={d} onChange={(v) => setLo({ ...lo, maxAttempts: v })} />
          <NumField label="Lock for (minutes)" value={lo.lockMinutes} disabled={d} onChange={(v) => setLo({ ...lo, lockMinutes: v })} />
        </div>
        {canEdit && <button className={btn(PRIMARY)} onClick={() => save('lockout', lo)}>Save</button>}
      </div>
      <div className={card}>
        <h3 className="font-bold text-sm">Multi-factor sign-in (email OTP)</h3>
        <Check label="Require an OTP for these roles" value={mfa.enabled} disabled={d} onChange={(v) => setMfa({ ...mfa, enabled: v })} />
        <div className="flex flex-wrap gap-2">{['SUPER_ADMIN', 'ADMIN', 'ADMIN_1', 'ADMIN_2', 'HR', 'FINANCE', 'ACCOUNTS', 'AUDITORS', 'MANAGER', 'EMPLOYEE'].map((r) => (
          <Check key={r} label={r} value={mfa.roles.includes(r)} disabled={d} onChange={(v) => setMfa({ ...mfa, roles: v ? [...mfa.roles, r] : mfa.roles.filter((x: string) => x !== r) })} />
        ))}</div>
        <NumField label="Code valid (minutes)" value={mfa.otpMinutes} disabled={d} onChange={(v) => setMfa({ ...mfa, otpMinutes: v })} />
        <p className="text-xs text-slate-500">MFA can also be switched on for individual users in Users.</p>
        {canEdit && <button className={btn(PRIMARY)} onClick={() => save('mfa', mfa)}>Save</button>}
      </div>
      <div className={card}>
        <h3 className="font-bold text-sm">Session</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <NumField label="Log out after idle (minutes)" value={se.idleTimeoutMinutes} disabled={d} onChange={(v) => setSe({ ...se, idleTimeoutMinutes: v })} />
          <NumField label="Maximum session (hours)" value={se.maxSessionHours} disabled={d} onChange={(v) => setSe({ ...se, maxSessionHours: v })} />
        </div>
        {canEdit && <button className={btn(PRIMARY)} onClick={() => save('session', se)}>Save</button>}
      </div>
    </div>
  );
};

const Company: React.FC<{ s: any; canEdit: boolean; save: (b: any) => void }> = ({ s, canEdit, save }) => {
  const [c, setC] = useState(s);
  const d = !canEdit;
  return (
    <div className={card}>
      <h3 className="font-bold text-sm">Company settings</h3>
      <div className="grid md:grid-cols-3 gap-2 text-xs">
        {[['name', 'Company name'], ['currency', 'Currency'], ['currencySymbol', 'Currency symbol'], ['timezone', 'Time zone'], ['dateFormat', 'Date format']].map(([k, l]) => (
          <label key={k}>{l}<input className={inputCls} disabled={d} value={c[k] || ''} onChange={(e) => setC({ ...c, [k]: e.target.value })} /></label>
        ))}
        <label>Financial year starts (month)<input type="number" min={1} max={12} className={inputCls} disabled={d} value={c.financialYearStartMonth} onChange={(e) => setC({ ...c, financialYearStartMonth: Number(e.target.value) })} /></label>
      </div>
      <h4 className="font-semibold text-xs">Email templates</h4>
      {Object.entries(c.emailTemplates || {}).map(([k, t]: [string, any]) => (
        <div key={k} className="grid md:grid-cols-3 gap-2 text-xs">
          <span className="font-semibold">{k}</span>
          <input className={inputCls} disabled={d} value={t.subject} onChange={(e) => setC({ ...c, emailTemplates: { ...c.emailTemplates, [k]: { ...t, subject: e.target.value } } })} />
          <input className={inputCls} disabled={d} value={t.body} onChange={(e) => setC({ ...c, emailTemplates: { ...c.emailTemplates, [k]: { ...t, body: e.target.value } } })} />
        </div>
      ))}
      {canEdit && <button className={btn(PRIMARY)} onClick={() => save(c)}>Save</button>}
    </div>
  );
};

const Workflows: React.FC<{ s: any; canEdit: boolean; save: (b: any) => void }> = ({ s, canEdit, save }) => {
  const [w, setW] = useState(s);
  return (
    <div className={card}>
      <p className="text-xs text-slate-500">Only the Super Admin and the main Admin can change approval workflows, so no approver can change the rules for their own approvals. Changes are logged.</p>
      <label className="text-xs block w-72">Leave approval levels
        <select className={inputCls} disabled={!canEdit} value={w.leave.levels} onChange={(e) => setW({ ...w, leave: { ...w.leave, levels: Number(e.target.value) } })}>
          <option value={1}>1 — reporting manager</option><option value={2}>2 — manager, then manager's manager</option>
        </select>
      </label>
      <p className="text-xs">Expense claims: {w.expense.description} · Asset requests: {w.asset.description}</p>
      {canEdit && <button className={btn(PRIMARY)} onClick={() => save({ leave: { levels: w.leave.levels } })}>Save</button>}
    </div>
  );
};

const SECRET = ['apiKey', 'password', 'authToken'];
const Integrations: React.FC<{ s: any; canEdit: boolean; save: (b: any) => void } & SetMsg> = ({ s, canEdit, save, setMsg }) => {
  const [i, setI] = useState(s);
  return (
    <div className="grid md:grid-cols-2 gap-4">
      {Object.entries(i).map(([name, conf]: [string, any]) => (
        <div key={name} className={card}>
          <div className="flex justify-between items-center">
            <h3 className="font-bold text-sm capitalize">{name}</h3>
            {canEdit && <button className={btn(SECONDARY)} onClick={() => api.post<any>(`/admin/integrations/${name}/test`).then((r) => setMsg(r.ok ? okMsg(r.detail) : { ok: false, text: [r.detail] })).catch((e) => setMsg(errMsg(e)))}>Test</button>}
          </div>
          {Object.entries(conf).filter(([k]) => !k.endsWith('Set')).map(([k, v]) => (
            <label key={k} className="text-xs block">{k}{SECRET.includes(k) && conf[`${k}Set`] ? ' (stored — enter a new value to replace)' : ''}
              {typeof v === 'boolean'
                ? <input type="checkbox" className="ml-2" disabled={!canEdit} checked={v} onChange={(e) => setI({ ...i, [name]: { ...conf, [k]: e.target.checked } })} />
                : <input className={inputCls} type={SECRET.includes(k) ? 'password' : 'text'} disabled={!canEdit} value={String(v ?? '')} autoComplete="off"
                    onChange={(e) => setI({ ...i, [name]: { ...conf, [k]: e.target.value } })} />}
            </label>
          ))}
          {canEdit && <button className={btn(PRIMARY)} onClick={() => save({ [name]: i[name] })}>Save</button>}
        </div>
      ))}
    </div>
  );
};

const Conflicts: React.FC<SetMsg> = ({ setMsg }) => {
  const [data, setData] = useState<any>(null);
  useEffect(() => { api.get<any>('/admin/role-conflicts').then(setData).catch((e) => setMsg(errMsg(e))); }, []);
  if (!data) return null;
  return (
    <div className={card}>
      <p className="text-xs text-slate-500">Forbidden combinations for one person: {data.rules.join(' · ')}. Every login must be named and linked to an employee.</p>
      <Table rows={data.findings} rowKey={(_, i) => String(i)} empty="No conflicts found." cols={[
        { key: 'severity', label: 'Severity', render: (f) => <Badge s={f.severity} tone={f.severity === 'HIGH' ? 'red' : 'amber'} /> },
        { key: 'type', label: 'Finding', render: (f) => f.type.replace(/_/g, ' ').toLowerCase() }, { key: 'email', label: 'Login(s)' }, { key: 'role', label: 'Role(s)' }, { key: 'detail', label: 'Detail' },
      ]} />
    </div>
  );
};

const Backup: React.FC<SetMsg> = ({ setMsg }) => {
  const [file, setFile] = useState<File | null>(null);
  const [confirm, setConfirm] = useState('');
  const restore = async () => {
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      const r = await api.post<any>('/admin/restore', { confirm, backup });
      setMsg(okMsg(`Restored ${Object.values(r.restored).reduce((a: number, b: any) => a + Number(b), 0)} records. The audit trail is never overwritten.`));
    } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <div className="grid md:grid-cols-2 gap-4">
      <div className={card}>
        <h3 className="font-bold text-sm">Take a backup</h3>
        <p className="text-xs text-slate-500">Downloads every collection as one JSON file. The download is logged.</p>
        <button className={btn(PRIMARY)} onClick={() => downloadApiFile('/admin/backup', 'hrms_backup.json').catch((e) => setMsg(errMsg(e)))}>Download backup</button>
      </div>
      <div className={card}>
        <h3 className="font-bold text-sm">Restore</h3>
        <p className="text-xs text-rose-700">Replaces all current data with the backup (audit logs are kept). Use on a test server first.</p>
        <input type="file" accept=".json" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <label className="text-xs block">Type RESTORE to confirm<input className={inputCls} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
        <button className={btn(BAD)} disabled={!file || confirm !== 'RESTORE'} onClick={restore}>Restore</button>
      </div>
    </div>
  );
};
