import React, { useEffect, useState } from 'react';
import { jobPortalsService, Portal, PortalEvent, PortalList, Webhook } from '../../services/jobPortalsService';
import { ApiError } from '../../services/api';
import { Badge, BAD, btn, card, errMsg, fmtDate, inputCls, Msg, MsgState, okMsg, PRIMARY, SECONDARY, Table } from '../common/ui';

const STATUS_TONE: Record<string, string> = { connected: 'green', unverified: 'amber', error: 'red' };

/** System Settings > Integrations: connect job portals (Super Admin / Admin), see what was sent and received. */
export const JobPortalsAdmin: React.FC = () => {
  const [data, setData] = useState<PortalList | null>(null);
  const [events, setEvents] = useState<PortalEvent[]>([]);
  const [msg, setMsg] = useState<MsgState>(null);
  const [denied, setDenied] = useState(false);
  const load = () => {
    jobPortalsService.list().then(setData).catch((e) => { if (e instanceof ApiError && e.status === 403) setDenied(true); else setMsg(errMsg(e)); });
    jobPortalsService.events().then((r) => setEvents(r.events)).catch(() => undefined);
  };
  useEffect(load, []);
  if (denied) return null;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-bold text-sm text-slate-900">Job portals</h3>
        <p className="text-xs text-slate-500">
          Connect a portal once, then publish jobs to it from Recruitment &gt; job requisitions &gt; Job portals.
          {data && <> This server posts to <b>{data.environment === 'production' ? 'live (production)' : 'test (staging)'}</b> portal sites.</>}
          {data && !data.canConnect && ' Only the Super Admin and the main Admin can change connections.'}
        </p>
      </div>
      <Msg msg={msg} />
      {!data ? <p className="text-xs text-slate-500">Loading…</p> : (
        <div className="grid md:grid-cols-2 gap-4">
          {data.portals.map((p) => <PortalCard key={p.portal} p={p} serverEnv={data.environment} canEdit={data.canConnect} setMsg={setMsg} reload={load} />)}
        </div>
      )}
      <div className={card}>
        <div className="flex justify-between items-center">
          <h3 className="font-bold text-sm">Recent portal activity</h3>
          <button className={btn(SECONDARY)} onClick={load}>Refresh</button>
        </div>
        <p className="text-xs text-slate-500">Calls sent to portals and messages received from them. Applicants' details are never shown here.</p>
        <Table rows={events.slice(0, 50)} rowKey={(e) => e._id} empty="Nothing sent or received yet." cols={[
          { key: 'at', label: 'When', render: (e) => fmtDate(e.at) },
          { key: 'portal', label: 'Portal' },
          { key: 'direction', label: 'Direction', render: (e) => (e.direction === 'in' ? 'Received' : 'Sent') },
          { key: 'httpStatus', label: 'Result', render: (e) => e.error ? <span className="text-rose-700">{e.error}</span> : e.httpStatus ? `HTTP ${e.httpStatus}` : e.state || '—' },
          { key: 'durationMs', label: 'Time', render: (e) => (e.durationMs != null ? `${e.durationMs} ms` : '—') },
        ]} />
      </div>
    </div>
  );
};

const PortalCard: React.FC<{ p: Portal; serverEnv: string; canEdit: boolean; setMsg: (m: MsgState) => void; reload: () => void }> = ({ p, serverEnv, canEdit, setMsg, reload }) => {
  const c = p.connection;
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [boards, setBoards] = useState<string[]>(c?.boards || p.boards.map((b) => b.key));
  const [env, setEnv] = useState<string>(c?.environment || 'staging');
  const [enabled, setEnabled] = useState<boolean>(c ? c.enabled : true);
  const [hookSecret, setHookSecret] = useState('');
  const [webhook, setWebhook] = useState<Webhook | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { setMsg(errMsg(e)); } finally { setBusy(false); } };
  const save = () => run(async () => {
    const r = await jobPortalsService.connect(p.portal, { credentials: creds, boards, environment: env, enabled, ...(hookSecret ? { webhookSecret: hookSecret } : {}) });
    setCreds({}); setHookSecret('');
    if (r.webhook) setWebhook(r.webhook);
    setMsg(okMsg(`${p.label} saved.${r.webhook ? ' Copy the webhook address and secret below: they are shown only once.' : ''}`));
    reload();
  });
  const test = () => run(async () => { const r = await jobPortalsService.test(p.portal); setMsg(r.ok ? okMsg(r.detail) : { ok: false, text: [r.detail] }); reload(); });
  const renew = () => run(async () => {
    if (!window.confirm(`Make a new webhook address for ${p.label}? The old one stops working, so the portal must be given the new one.`)) return;
    const r = await jobPortalsService.renewWebhook(p.portal); setWebhook(r.webhook); setMsg(okMsg('New webhook address made. Copy it below: it is shown only once.'));
  });
  const disconnect = () => run(async () => {
    if (!window.confirm(`Disconnect ${p.label}? Its saved credentials are deleted.`)) return;
    try {
      await jobPortalsService.disconnect(p.portal);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      if (!window.confirm(`${e.message}\n\nDisconnect anyway?`)) return;
      await jobPortalsService.disconnect(p.portal, true);
    }
    setWebhook(null); setMsg(okMsg(`${p.label} disconnected.`)); reload();
  });

  const edit = canEdit && p.available;
  return (
    <div className={card}>
      <div className="flex justify-between items-start gap-2">
        <div>
          <h3 className="font-bold text-sm">{p.label}</h3>
          <p className="text-xs text-slate-500">{p.boards.map((b) => b.label).join(', ')}</p>
        </div>
        {c ? <Badge s={c.status} tone={STATUS_TONE[c.status] || 'grey'} /> : <Badge s="not connected" tone="grey" />}
      </div>
      {!p.available && <p className="text-xs text-amber-700">Switched off on this server. The server administrator turns it on with JOB_BOARD_{p.portal.toUpperCase()}_ENABLED=true.</p>}
      {p.available && !p.apiReady && <p className="text-xs text-amber-700">Waiting for {p.label}'s official API details. Until then jobs sent to it end as failed and nothing reaches the portal.</p>}
      {c?.lastError && <p className="text-xs text-rose-700">Last error: {c.lastError}</p>}
      {c && <p className="text-xs text-slate-500">{c.environment === 'production' ? 'Live site' : 'Test site'}{c.lastVerifiedAt ? ` · credentials checked ${fmtDate(c.lastVerifiedAt)}` : ''} · saved by {c.updatedBy} {fmtDate(c.updatedAt)}</p>}

      {(edit || c) && (
        <fieldset disabled={!edit || busy} className="space-y-2">
          {p.credentialFields.map((f) => (
            <label key={f.key} className="text-xs block">{f.label}{f.required ? ' *' : ''}
              <input className={inputCls} type={f.secret ? 'password' : 'text'} autoComplete="off" value={creds[f.key] ?? ''}
                placeholder={c?.credentials?.[f.key] ? (f.secret ? `${c.credentials[f.key]} (saved; type to replace)` : c.credentials[f.key]) : ''}
                onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })} />
            </label>
          ))}
          <div className="text-xs">
            <span className="block mb-1">Post to</span>
            <div className="flex flex-wrap gap-3">
              {p.boards.map((b) => (
                <label key={b.key} className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={boards.includes(b.key)} onChange={(e) => setBoards(e.target.checked ? [...boards, b.key] : boards.filter((x) => x !== b.key))} />
                  {b.label}
                </label>
              ))}
            </div>
          </div>
          <label className="text-xs block">Portal site
            <select className={inputCls} value={env} onChange={(e) => setEnv(e.target.value)}>
              <option value="staging">Test (staging)</option>
              <option value="production" disabled={serverEnv !== 'production'}>Live (production){serverEnv !== 'production' ? ' — not allowed on this server' : ''}</option>
            </select>
          </label>
          <label className="text-xs inline-flex items-center gap-1.5"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Use this portal</label>
          <label className="text-xs block">Webhook secret from the portal (only if the portal issues it)
            <input className={inputCls} type="password" autoComplete="off" value={hookSecret} onChange={(e) => setHookSecret(e.target.value)} />
          </label>
        </fieldset>
      )}

      {webhook && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs space-y-1">
          <p className="font-semibold text-amber-900">Give these to {p.label}. They are shown only once.</p>
          <p>Address: <code className="break-all select-all">{webhook.url}</code></p>
          <p>Secret: <code className="break-all select-all">{webhook.secret}</code></p>
          <button className={btn(SECONDARY)} onClick={() => navigator.clipboard?.writeText(`${webhook.url}\n${webhook.secret}`)}>Copy both</button>
        </div>
      )}

      {edit && (
        <div className="flex flex-wrap gap-2">
          <button className={btn(PRIMARY)} disabled={busy || !boards.length} onClick={save}>{c ? 'Save changes' : 'Connect'}</button>
          {c && <button className={btn(SECONDARY)} disabled={busy} onClick={test}>Test credentials</button>}
          {c && <button className={btn(SECONDARY)} disabled={busy} onClick={renew}>New webhook address</button>}
          {c && <button className={btn(BAD)} disabled={busy} onClick={disconnect}>Disconnect</button>}
        </div>
      )}
    </div>
  );
};
