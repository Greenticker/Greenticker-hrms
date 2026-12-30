import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

export interface UploadFile { name: string; mimeType: string; buffer: Buffer }

export class DocumentClient extends BaseClient {
  list(q?: Query): Promise<APIResponse> { return this.get('documents', q); }
  upload(employeeId: string, file: UploadFile, title: string, category = 'EMPLOYMENT'): Promise<APIResponse> {
    return this.multipart('documents', { file, category, title, employeeId });
  }
  download(id: string): Promise<APIResponse> { return this.get(`documents/${encodeURIComponent(id)}/download`); }
  remove(id: string): Promise<APIResponse> { return this.del(`documents/${encodeURIComponent(id)}`); }
}
