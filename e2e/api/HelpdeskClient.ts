import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';
import type { UploadFile } from './DocumentClient';

const id = (v: string) => encodeURIComponent(v);

/** /helpdesk/* (tickets, queues, internal notes, SLA escalation, reopen / close / rate). Endpoints only. */
export class HelpdeskClient extends BaseClient {
  settings(): Promise<APIResponse> { return this.get('helpdesk/settings'); }
  saveSettings(data: Record<string, unknown>): Promise<APIResponse> { return this.put('helpdesk/settings', data); }
  tickets(scope: 'auto' | 'mine' | 'queue' = 'auto', status?: string): Promise<APIResponse> { return this.get('helpdesk/tickets', { scope, status }); }
  ticket(ticketId: string): Promise<APIResponse> { return this.get(`helpdesk/tickets/${id(ticketId)}`); }
  raise(data: Record<string, string>, attachment?: UploadFile): Promise<APIResponse> {
    return attachment ? this.multipart('helpdesk/tickets', { ...data, attachment }) : this.post('helpdesk/tickets', data);
  }
  attachment(ticketId: string): Promise<APIResponse> { return this.get(`helpdesk/tickets/${id(ticketId)}/attachment`); }
  comment(ticketId: string, text: string, internal = false): Promise<APIResponse> { return this.post(`helpdesk/tickets/${id(ticketId)}/comments`, { text, internal }); }
  resolve(ticketId: string, resolution: string): Promise<APIResponse> { return this.post(`helpdesk/tickets/${id(ticketId)}/resolve`, { resolution }); }
  reopen(ticketId: string, reason: string): Promise<APIResponse> { return this.post(`helpdesk/tickets/${id(ticketId)}/reopen`, { reason }); }
  close(ticketId: string, rating: unknown, feedback?: string): Promise<APIResponse> { return this.post(`helpdesk/tickets/${id(ticketId)}/close`, { rating, feedback }); }
  runEscalations(): Promise<APIResponse> { return this.post('helpdesk/escalations/run'); }
  editTicket(ticketId: string): Promise<APIResponse> { return this.put(`helpdesk/tickets/${id(ticketId)}`, { subject: 'changed' }); }
  deleteTicket(ticketId: string): Promise<APIResponse> { return this.del(`helpdesk/tickets/${id(ticketId)}`); }
  editComment(ticketId: string, commentId: string): Promise<APIResponse> { return this.put(`helpdesk/tickets/${id(ticketId)}/comments/${id(commentId)}`, { text: 'changed' }); }
  deleteComment(ticketId: string, commentId: string): Promise<APIResponse> { return this.del(`helpdesk/tickets/${id(ticketId)}/comments/${id(commentId)}`); }
}
