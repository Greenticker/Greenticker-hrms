import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`Missing ${name} in e2e/.env (see .env.example).`);
  return v.trim();
}

/** Sheet roles mapped to the app's roles. */
export type RoleKey = 'SUPER_ADMIN' | 'ADMIN' | 'HR' | 'HR2' | 'MANAGER' | 'ESS' | 'FINANCE' | 'ACCOUNTS' | 'AUDITOR';
export const ROLE_KEYS: RoleKey[] = ['SUPER_ADMIN', 'ADMIN', 'HR', 'HR2', 'MANAGER', 'ESS', 'FINANCE', 'ACCOUNTS', 'AUDITOR'];

export interface Credentials { email: string; password: string }

export const env = {
  get baseUrl(): string { return required('BASE_URL').replace(/\/$/, ''); },
  get apiBaseUrl(): string { return required('API_BASE_URL').replace(/\/$/, ''); },
  get browserChannel(): string | undefined { return process.env.BROWSER_CHANNEL?.trim() || undefined; },
  get newEmployeePassword(): string { return required('NEW_EMPLOYEE_PASSWORD'); },
  credentials(role: RoleKey): Credentials {
    return { email: required(`${role}_EMAIL`), password: required(`${role}_PASSWORD`) };
  },
};

/** Refuse to run against anything that is not obviously local, unless explicitly allowed. */
export function assertSafeTarget(): void {
  const url = env.apiBaseUrl;
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(url + '/');
  if (!local && (process.env.ALLOW_NON_LOCAL || '').toLowerCase() !== 'yes') {
    throw new Error(`Refusing to run: API_BASE_URL (${url}) is not local. These tests create and change data. ` +
      'Point the suite at a local/staging copy, or set ALLOW_NON_LOCAL=yes if this target is disposable.');
  }
}
