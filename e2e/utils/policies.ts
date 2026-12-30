import { Api, body } from '../api';

/**
 * Acknowledges every published mandatory policy still pending for this user.
 * Precondition only: the EMPLOYEE role is held at the policy screen until this is done (new-hire gate).
 */
export async function acknowledgePendingPolicies(api: Api): Promise<number> {
  const pol = await body(await api.policies.list());
  const acked = new Set((pol.acknowledgements || []).map((a: any) => a.policyId));
  let n = 0;
  for (const p of pol.policies || []) {
    if (p.mandatory !== false && !acked.has(p._id) && (p.status === 'PUBLISHED' || !p.status)) {
      if ((await api.policies.acknowledge(p._id)).ok()) n++;
    }
  }
  return n;
}
