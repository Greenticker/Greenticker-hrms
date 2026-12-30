import { APIResponse } from '@playwright/test';
import { BaseClient } from './BaseClient';

export class AuthClient extends BaseClient {
  login(email: string, password: string): Promise<APIResponse> { return this.post('auth/login', { email, password }); }
  verifyOtp(challengeId: string, code: string): Promise<APIResponse> { return this.post('auth/verify-otp', { challengeId, code }); }
  me(): Promise<APIResponse> { return this.get('auth/me'); }
  setupPassword(token: string, password: string): Promise<APIResponse> {
    return this.post('auth/setup-password', { token, password, confirmPassword: password });
  }
}
