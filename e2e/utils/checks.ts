import { Api, body } from '../api';

/** True when the signed-in user has an in-app notification whose title matches and whose message mentions `about`. */
export async function notified(api: Api, title: RegExp, about = ''): Promise<boolean> {
  const list = ((await body(await api.notifications.list())).notifications || []) as any[];
  return list.some((n) => title.test(n.title) && String(n.message || '').includes(about));
}

/** Audit entries for one record and action (read with a role that can see the audit log). */
export async function auditFor(api: Api, entityId: string, action: string): Promise<any[]> {
  return ((await body(await api.audit.logs({ entityId, action }))).logs || []) as any[];
}
