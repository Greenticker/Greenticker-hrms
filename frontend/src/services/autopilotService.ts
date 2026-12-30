import { api } from './api';

export interface JobField { key: string; label: string; type: 'number' | 'bool' | 'select'; min?: number; max?: number; options?: [string, string][] }
export interface Job { key: string; group: string; label: string; description: string; fields: JobField[] }
export type JobSetting = { enabled: boolean } & Record<string, unknown>;
export interface RunEntry { at: string; only: string | null; counts: Record<string, number>; emails: number; delivered: number; errors: Record<string, string> }
export interface Overview {
  jobs: Job[]; settings: Record<string, JobSetting>; runs: RunEntry[]; canEdit: boolean; pmsNudges: boolean;
  emailLinksReady: boolean; appUrlKnown: boolean; openTasks: number; draftLetters: number;
}
export interface ComplianceItem {
  key: string; kind: string; title: string; period: string; dueDate: string; status: 'OVERDUE' | 'DUE' | 'UPCOMING' | 'DONE';
  amount: number | null; detail: string; link: string; download: string | null; done: { by: string; at: string; reference: string } | null;
  daysLeft: number; canMark: boolean;
}
export interface Task {
  _id: string; kind: 'JOINER' | 'LEAVER'; employeeId: string; employeeName: string; employeeCode?: string; title: string; ownerRole: string;
  dueDate: string | null; status: 'OPEN' | 'DONE'; link?: string; doneBy?: string; doneAt?: string; mine: boolean;
}
export interface Letter {
  _id: string; employeeId: string; employeeName: string; employeeCode?: string; kind: string; kindLabel: string; subject: string; content: string;
  status: 'DRAFT' | 'ISSUED' | 'DISCARDED'; reason: string; createdAt: string; issuedAt?: string; sentTo?: string | null; emailStatus?: string;
}
export interface DataQuality {
  checkedAt: string; employees: number;
  missing: { employeeId: string; employeeName: string; employeeCode?: string; department?: string; missing: string[] }[];
  duplicates: { field: string; value: string; employees: { employeeId: string; employeeName: string; employeeCode?: string }[] }[];
}
export interface MissedPunch { date: string; kind: 'MISSED_CHECK_OUT' | 'NO_ATTENDANCE'; checkInTime?: string; message: string }
export interface TeamOverlap { teamSize: number; people: { employeeId: string; employeeName: string; isManager: boolean; leaves: { from: string; to: string; status: string }[] }[] }

const enc = encodeURIComponent;
export const autopilotService = {
  overview: () => api.get<Overview>('/automation'),
  save: (key: string, body: Record<string, unknown>) => api.put<{ setting: JobSetting }>(`/automation/settings/${key}`, body),
  run: (only?: string) => api.post<RunEntry>('/automation/run', only ? { only } : {}),
  compliance: () => api.get<{ items: ComplianceItem[]; canMark: boolean; remindersOn: boolean }>('/automation/compliance'),
  markDone: (key: string, reference: string) => api.post<{ items: ComplianceItem[] }>(`/automation/compliance/${enc(key)}/done`, { reference }),
  unmark: (key: string) => api.delete<{ items: ComplianceItem[] }>(`/automation/compliance/${enc(key)}/done`),
  tasks: (scope: 'mine' | 'all', status: 'OPEN' | 'DONE' | 'ALL') => api.get<{ tasks: Task[]; canSeeAll: boolean }>(`/automation/tasks?scope=${scope}&status=${status}`),
  task: (id: string, action: 'done' | 'reopen') => api.post<{ task: Task }>(`/automation/tasks/${id}/${action}`, {}),
  letters: (status: string) => api.get<{ letters: Letter[] }>(`/automation/letters?status=${status}`),
  saveLetter: (id: string, body: { subject?: string; content?: string }) => api.put<{ letter: Letter }>(`/automation/letters/${id}`, body),
  letterAction: (id: string, action: 'issue' | 'discard') => api.post<{ letter: Letter }>(`/automation/letters/${id}/${action}`, {}),
  myLetters: () => api.get<{ letters: Letter[] }>('/letters/mine'),
  dataQuality: () => api.get<DataQuality>('/automation/data-quality'),
  missedPunches: () => api.get<{ days: MissedPunch[] }>('/attendance/missed-punches'),
  teamOverlap: (start: string, end: string) => api.get<TeamOverlap>(`/leave/team-overlap?start=${start}&end=${end}`),
};
