import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';
import { UploadFile } from './DocumentClient';

const id = (v: string) => encodeURIComponent(v);

/** /recruitment/* and the public /careers feed. Endpoints only; assertions stay in the specs. */
export class RecruitmentClient extends BaseClient {
  // requisitions
  requisitions(): Promise<APIResponse> { return this.get('recruitment/requisitions'); }
  raiseRequisition(data: Record<string, unknown>): Promise<APIResponse> { return this.post('recruitment/requisitions', data); }
  reviewRequisition(reqId: string, decision: 'APPROVED' | 'REJECTED' | string, comment?: string): Promise<APIResponse> {
    return this.put(`recruitment/requisitions/${id(reqId)}/review`, { decision, comment });
  }
  publish(reqId: string, channels?: string[]): Promise<APIResponse> { return this.post(`recruitment/requisitions/${id(reqId)}/publish`, { channels }); }

  // jobs
  jobs(): Promise<APIResponse> { return this.get('recruitment/jobs'); }
  createJob(data: Record<string, unknown>): Promise<APIResponse> { return this.post('recruitment/jobs', data); }
  closeJob(jobId: string): Promise<APIResponse> { return this.post(`recruitment/jobs/${id(jobId)}/close`); }
  careersJobs(): Promise<APIResponse> { return this.get('careers/jobs'); }

  // candidates
  candidates(q?: Query): Promise<APIResponse> { return this.get('recruitment/candidates', q); }
  candidate(candId: string): Promise<APIResponse> { return this.get(`recruitment/candidates/${id(candId)}`); }
  addCandidate(data: Record<string, unknown>): Promise<APIResponse> { return this.post('recruitment/candidates', data); }
  addCandidateWithResume(fields: Record<string, string>, resume: UploadFile): Promise<APIResponse> {
    return this.multipart('recruitment/candidates', { ...fields, resume });
  }
  resume(candId: string): Promise<APIResponse> { return this.get(`recruitment/candidates/${id(candId)}/resume`); }
  shortlist(candId: string): Promise<APIResponse> { return this.post(`recruitment/candidates/${id(candId)}/shortlist`); }
  scheduleInterview(candId: string, data: Record<string, unknown>): Promise<APIResponse> {
    return this.post(`recruitment/candidates/${id(candId)}/schedule-interview`, data);
  }
  calendar(candId: string, round: number): Promise<APIResponse> { return this.get(`recruitment/candidates/${id(candId)}/rounds/${round}/calendar.ics`); }
  myInterviews(): Promise<APIResponse> { return this.get('recruitment/my-interviews'); }
  panelFeedback(candId: string, round: number, data: Record<string, unknown>): Promise<APIResponse> {
    return this.post(`recruitment/candidates/${id(candId)}/rounds/${round}/panel-feedback`, data);
  }
  roundDecision(candId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`recruitment/candidates/${id(candId)}/feedback`, data); }
  extendOffer(candId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`recruitment/candidates/${id(candId)}/extend-offer`, data); }
  approveOffer(candId: string, decision: 'APPROVED' | 'REJECTED', comment?: string): Promise<APIResponse> {
    return this.post(`recruitment/candidates/${id(candId)}/offer/approve`, { decision, comment });
  }
  respondOffer(candId: string, response: 'ACCEPTED' | 'DECLINED'): Promise<APIResponse> {
    return this.post(`recruitment/candidates/${id(candId)}/offer/respond`, { response });
  }
  convertToEmployee(candId: string, data: Record<string, unknown> = {}): Promise<APIResponse> {
    return this.post(`recruitment/candidates/${id(candId)}/convert-to-employee`, data);
  }
  reject(candId: string, reason: string, notifyCandidate = false): Promise<APIResponse> {
    return this.post(`recruitment/candidates/${id(candId)}/reject`, { reason, notifyCandidate });
  }

  // referrals
  referrals(): Promise<APIResponse> { return this.get('recruitment/referrals'); }
  refer(fields: Record<string, string>, resume?: UploadFile): Promise<APIResponse> {
    return this.multipart('recruitment/referrals', resume ? { ...fields, resume } : fields);
  }
  referralToPipeline(refId: string): Promise<APIResponse> { return this.post(`recruitment/referrals/${id(refId)}/convert`); }
}
