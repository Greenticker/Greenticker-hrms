import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

export class BulkClient extends BaseClient {
  upload(kind: string, file: { name: string; mimeType: string; buffer: Buffer }, dryRun: boolean): Promise<APIResponse> {
    return this.multipart(`bulk/${kind}`, { file, dryRun: String(dryRun) });
  }
}
