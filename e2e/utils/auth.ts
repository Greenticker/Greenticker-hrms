import { APIRequestContext, request } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { env, RoleKey, Credentials } from './env';

/** Token cache folder; QA_AUTH_DIR lets a second backend run without overwriting it. */
export const AUTH_DIR = process.env.QA_AUTH_DIR || path.resolve(__dirname, '..', '.auth');
const TOKENS_FILE = path.join(AUTH_DIR, 'tokens.json');
export const TOKEN_STORAGE_KEY = 'zenith_auth_token';

export interface Session { token: string; user: { id: string; email: string; role: string; employee?: { _id: string } | null; [k: string]: unknown } }

/** POST /auth/login, completing the e-mail OTP step with devOtp when MFA is on (non-production only). */
export async function loginByApi(ctx: APIRequestContext, creds: Credentials): Promise<Session> {
  const res = await ctx.post('auth/login', { data: { email: creds.email, password: creds.password } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok()) throw new Error(`Login failed for ${creds.email}: ${res.status()} ${body.error || body.message || ''}`);
  if (body.mfaRequired) {
    if (!body.devOtp) throw new Error(`MFA is on for ${creds.email} and no devOtp was returned (e-mail configured?).`);
    const v = await ctx.post('auth/verify-otp', { data: { challengeId: body.challengeId, code: body.devOtp } });
    const vb = await v.json();
    if (!v.ok()) throw new Error(`OTP verification failed for ${creds.email}: ${v.status()} ${vb.error || ''}`);
    return { token: vb.accessToken, user: vb.user };
  }
  return { token: body.accessToken, user: body.user };
}

export async function newApiContext(token?: string): Promise<APIRequestContext> {
  return request.newContext({
    baseURL: env.apiBaseUrl + '/',
    extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

/** Tokens per role, created once in global setup and re-used by every worker. */
export function readCachedSessions(): Partial<Record<RoleKey, Session>> {
  if (!fs.existsSync(TOKENS_FILE)) return {};
  return JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf-8'));
}

export function writeCachedSessions(sessions: Partial<Record<RoleKey, Session>>): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(sessions, null, 2));
}

/** Seconds until the token expires (JWT `exp`); 0 if it cannot be read. */
function secondsLeft(token: string): number {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf-8')).exp as number;
    return exp - Date.now() / 1000;
  } catch { return 0; }
}

export async function sessionFor(role: RoleKey): Promise<Session> {
  const cached = readCachedSessions()[role];
  // Tokens expire after the app's idle timeout (30 min by default); a long run signs in again in time.
  if (cached && secondsLeft(cached.token) > 5 * 60) return cached;
  const ctx = await newApiContext();
  try {
    const s = await loginByApi(ctx, env.credentials(role));
    writeCachedSessions({ ...readCachedSessions(), [role]: s });
    return s;
  } finally {
    await ctx.dispose();
  }
}
