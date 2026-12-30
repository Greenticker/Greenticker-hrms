import { FullConfig } from '@playwright/test';
import { assertSafeTarget, env, ROLE_KEYS, RoleKey } from './utils/env';
import { loginByApi, newApiContext, Session, writeCachedSessions } from './utils/auth';
import { Api } from './api';
import { acknowledgePendingPolicies } from './utils/policies';

/** Checks the target is safe and alive, then signs every role in once and caches the tokens. */
export default async function globalSetup(_: FullConfig): Promise<void> {
  assertSafeTarget();
  const ctx = await newApiContext();
  try {
    const health = await ctx.get('health');
    if (!health.ok()) throw new Error(`Backend not healthy at ${env.apiBaseUrl}/health: ${health.status()}`);
    const sessions: Partial<Record<RoleKey, Session>> = {};
    for (const role of ROLE_KEYS) sessions[role] = await loginByApi(ctx, env.credentials(role));
    writeCachedSessions(sessions);
    // Precondition: the ESS account must be past the new-hire policy gate for UI tests to reach the portal
    const essCtx = await newApiContext(sessions.ESS!.token);
    try { await acknowledgePendingPolicies(new Api(essCtx)); } finally { await essCtx.dispose(); }
  } finally {
    await ctx.dispose();
  }
}
