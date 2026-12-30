import { api } from './api';

/** Job portals (Zwayam for Naukri / iimjobs / hirist, foundit, Internshala): see docs/integrations/README.md. */

export interface PortalConnection {
  portal: string; environment: 'staging' | 'production'; enabled: boolean; boards: string[];
  status: 'unverified' | 'connected' | 'error'; lastVerifiedAt: string | null; lastError: string | null;
  updatedAt: string; updatedBy: string; credentials: Record<string, string>;
}
export interface Portal {
  portal: string; label: string; available: boolean; apiReady: boolean;
  boards: { key: string; label: string }[];
  credentialFields: { key: string; label: string; secret: boolean; required: boolean }[];
  jobFields: { key: string; label: string }[];
  connection: PortalConnection | null;
}
export interface PortalList { portals: Portal[]; environment: string; canConnect: boolean; canPublish: boolean }
export interface Webhook { url: string; secret: string }

export interface Posting {
  _id: string; jobId: string; portal: string; board: string; boardLabel: string; externalId?: string | null; externalUrl?: string | null;
  status: 'draft' | 'queued' | 'publishing' | 'live' | 'failed' | 'closed'; lastError?: string | null; needsCheck?: boolean; attempts?: number;
  createdAt?: string; updatedAt?: string; publishedAt?: string | null; closedAt?: string | null; lastSyncedAt?: string | null;
  pending?: string | null; nextAttemptAt?: string | null;
}
export interface PortalDetails {
  minExperience?: number | null; maxExperience?: number | null; minSalary?: number | null; maxSalary?: number | null;
  currency?: 'INR' | 'USD'; showSalary?: boolean; industry?: string; functionalArea?: string; role?: string; locations?: string[];
  workFromHome?: boolean; opportunityType?: 'JOB' | 'INTERNSHIP'; stipendMin?: number | null; stipendMax?: number | null;
  durationMonths?: number | null; startDate?: string | null;
}
export interface JobPortals { details: PortalDetails; postings: Posting[] }
export interface PortalEvent {
  _id: string; at: string; direction: 'in' | 'out'; state?: string; portal: string; postingId?: string; method?: string; url?: string;
  httpStatus?: number; durationMs?: number; error?: string; attempts?: number;
}

export const jobPortalsService = {
  list: () => api.get<PortalList>('/job-portals'),
  connect: (portal: string, body: { credentials?: Record<string, string>; boards?: string[]; environment?: string; enabled?: boolean; webhookSecret?: string }) =>
    api.put<{ connection: PortalConnection; webhook: Webhook | null }>(`/job-portals/${portal}/connection`, body),
  test: (portal: string) => api.post<{ ok: boolean; detail: string }>(`/job-portals/${portal}/test`, {}),
  renewWebhook: (portal: string) => api.post<{ webhook: Webhook }>(`/job-portals/${portal}/webhook`, {}),
  disconnect: (portal: string, force = false) => api.delete<{ success: boolean }>(`/job-portals/${portal}/connection${force ? '?force=true' : ''}`),
  events: (postingId = '') => api.get<{ events: PortalEvent[] }>(`/job-portals/events${postingId ? `?postingId=${encodeURIComponent(postingId)}` : ''}`),

  ofJob: (jobId: string) => api.get<JobPortals>(`/recruitment/jobs/${jobId}/portals`),
  saveDetails: (jobId: string, details: PortalDetails) => api.put<JobPortals>(`/recruitment/jobs/${jobId}/portal-details`, details),
  publish: (jobId: string, targets: { portal: string; boards?: string[] }[]) => api.post<JobPortals>(`/recruitment/jobs/${jobId}/portals/publish`, { targets }),
  update: (jobId: string) => api.post<JobPortals>(`/recruitment/jobs/${jobId}/portals/update`, {}),
  close: (jobId: string, portals?: string[]) => api.post<JobPortals>(`/recruitment/jobs/${jobId}/portals/close`, portals ? { portals } : {}),
  retry: (postingId: string, body: { notLive?: boolean; externalId?: string } = {}) => api.post<{ posting: Posting }>(`/recruitment/postings/${postingId}/retry`, body),
};
