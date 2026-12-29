import { api, request } from './api';

export type AiSource = 'AI' | 'RULES';
export interface AiPoints { points: string[]; source: AiSource }
export interface PayslipExplanation extends AiPoints {
  changes: { kind: string; name: string; before: number; now: number; change: number }[];
  previousMonth: string | null;
}
export interface ReceiptReading {
  fields: Partial<{ amount: number; expenseDate: string; category: string; billNumber: string; merchant: string; title: string }>;
  warnings: string[];
  source: AiSource;
}
export interface LetterDraft { title: string; html: string; unknownFields: string[]; source: AiSource }
export interface TicketTriage { category: string; priority: 'HIGH' | 'MEDIUM' | 'LOW'; reason: string; confidential: boolean; source: AiSource }
export interface TicketAssist { summary: string; suggestedReply: string; policiesUsed: string[]; nextStep: string; source: AiSource }

export interface PayrollAnomaly { employeeId: string; employeeName: string; employeeCode: string; severity: 'HIGH' | 'MEDIUM'; check: string; detail: string }
export interface PeopleSignal { employeeId: string; employeeName: string; employeeCode: string; department: string; reasons: string[] }
export interface WritingReview { flags: { phrase: string; why: string }[]; improved: string | null; source: AiSource }
export interface ReportAnswer {
  key: string; title: string; explanation: string; filters: Record<string, string>; source: AiSource;
  columns: { key: string; label: string }[]; rows: Record<string, unknown>[]; totalRows: number;
}
export interface DocumentCheck { documentType: string; checks: { label: string; status: 'MATCH' | 'MISMATCH' | 'UNREADABLE'; detail: string }[]; note: string }
export interface CandidateRank { candidateId: string; name: string; stage: string; score: number; matched: string[]; missing: string[]; experienceYears?: number }
export interface PolicyReview { summary: string; conflicts: { policy: string; issue: string }[]; gaps: string[]; unclear: string[] }

const post = <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

let status: Promise<boolean> | null = null;

/** AI features call these; every one is checked on the server against the module's own access rules. */
export const aiService = {
  /** Is AI set up on the server (cached for the session). */
  available: () => (status ||= request<{ available: boolean }>('/ai/status').then((r) => r.available).catch(() => false)),
  explainPayslip: (slipId: string) => post<PayslipExplanation>(`/ai/payslips/${slipId}/explain`),
  explainTax: () => post<AiPoints>('/ai/tax/explain'),
  readReceipt: (file: File) => {
    const fd = new FormData();
    fd.append('receipt', file);
    return api.upload<ReceiptReading>('/ai/expenses/read-receipt', fd);
  },
  draftLetter: (instructions: string, tone: string) => post<LetterDraft>('/ai/letters/draft', { instructions, tone }),
  triageTicket: (subject: string, description: string) => post<TicketTriage>('/ai/helpdesk/triage', { subject, description }),
  assistTicket: (ticketId: string) => post<TicketAssist>(`/ai/helpdesk/tickets/${ticketId}/assist`),
  approvalInsight: (type: string, id: string) => post<AiPoints>(`/ai/workflow/${type}/${encodeURIComponent(id)}/insight`),
  payrollAnomalies: (month: string) => request<{ anomalies: PayrollAnomaly[]; overview: string; source: AiSource }>(`/ai/payroll/${month}/anomalies`),
  peopleSignals: () => request<{ people: PeopleSignal[]; note: string }>('/ai/people/signals'),
  reviewWriting: (text: string, kind: 'self' | 'manager' | 'feedback') => post<WritingReview>('/ai/writing/review', { text, kind }),
  askReports: (question: string) => post<ReportAnswer>('/ai/reports/ask', { question }),
  checkDocument: (docId: string) => post<DocumentCheck>(`/ai/documents/${docId}/check`),
  checkTaxProof: (empId: string, proofId: string) => post<DocumentCheck>(`/ai/tax-proofs/${encodeURIComponent(empId)}/${encodeURIComponent(proofId)}/check`),
  rankCandidates: (jobId: string) => request<{ title: string; skills: string[]; candidates: CandidateRank[]; note: string }>(`/ai/recruitment/jobs/${jobId}/ranking`),
  feedbackSummary: (candidateId: string) => post<AiPoints>(`/ai/recruitment/candidates/${candidateId}/feedback-summary`),
  draftPolicy: (title: string, notes: string) => post<{ content: string; summary: string }>('/ai/policies/draft', { title, notes }),
  reviewPolicy: (b: { policyId?: string; policyGroupId?: string; title: string; content: string }) => post<PolicyReview>('/ai/policies/review', b),
};
