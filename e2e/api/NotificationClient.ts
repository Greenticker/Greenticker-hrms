import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

/** In-app notifications of the signed-in user. */
export class NotificationClient extends BaseClient {
  list(): Promise<APIResponse> { return this.get('notifications'); }
}
