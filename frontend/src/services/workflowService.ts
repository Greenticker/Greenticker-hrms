import { api } from './api';

export interface WfAction { id: 'APPROVE' | 'REJECT'; label: string; tone: 'primary' | 'danger'; comment: 'required' | 'optional' }
export interface WfStep { by: string; action: string; at: string; comment: string | null }
export interface WfItem {
  type: string; typeLabel: string; group: string; id: string; link: string | null;
  employeeId: string | null; employeeName: string; employeeCode: string; department: string;
  title: string; summary: string; details: { label: string; value: string }[]; amount: number | null;
  status: string; statusLabel: string; state: 'PENDING' | 'COMPLETED'; currentlyWith: string | null;
  submittedAt: string | null; completedAt: string | null; timeline: WfStep[];
  canAct: boolean; capacity: string | null; actions: WfAction[]; mine: boolean;
}
export interface WfType { id: string; label: string; group: string; review: number; pending: number; total: number }

export const workflowService = {
  types: () => api.get<{ types: WfType[]; review: number }>('/workflow/types'),
  items: (p: { view: 'review' | 'monitor'; type: string; state?: string; month?: string; q?: string }) => {
    const qs = new URLSearchParams({ view: p.view, type: p.type, state: p.state || 'PENDING', month: p.month || 'ALL', q: p.q || '' });
    return api.get<{ items: WfItem[] }>(`/workflow/items?${qs}`);
  },
  item: (type: string, id: string) => api.get<{ item: WfItem }>(`/workflow/items/${type}/${encodeURIComponent(id)}`),
  act: (type: string, id: string, action: string, comment: string, extra?: Record<string, unknown>) =>
    api.post<{ item: WfItem }>(`/workflow/items/${type}/${encodeURIComponent(id)}/act`, { action, comment, extra }),
  bulk: (items: { type: string; id: string }[], action: string, comment: string) =>
    api.post<{ done: number; failed: number; results: { type: string; id: string; ok: boolean; error?: string }[] }>('/workflow/act', { items, action, comment }),
};
