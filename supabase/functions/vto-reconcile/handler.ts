/**
 * `vto-reconcile`: one bounded pass over try-on attempts whose paid outcome is
 * still unknown (FIN-02). Server-to-server only (verify_jwt = false, like
 * reconcile-orphan-media). It reuses reconcileVtoAttempts and therefore the
 * existing claim, settle and record authorities plus the provider's poll-only
 * `recover`. It has no generation path, no release and no refund.
 *
 * Every control below must agree before any attempt is claimed or polled:
 *   1. a dedicated secret (VTO_RECONCILE_SECRET), compared in constant time;
 *   2. app_config.vto_reconciliation.enabled is exactly true (absent = OFF);
 *   3. the configured provider resolves AND can poll. Checked before the claim,
 *      because each claim spends one of an attempt's six lifetime claims;
 *   4. a poll budget per pass, clamped to 1..10 (default 5).
 * Responses and logs carry counts only: no identifiers, receipts or media.
 */

import { reconcileVtoAttempts, type VtoReconcilerDeps } from '../vto-generate/vtoReconciler.ts';

export const VTO_RECONCILE_MAX_POLLS_PER_PASS = 10;
export const VTO_RECONCILE_DEFAULT_POLLS_PER_PASS = 5;

export type ReconcileControl = { enabled: boolean; maxPollsPerPass: unknown };

export interface VtoReconcileEntrypointDeps {
  /** Returns the expected secret digest (hex SHA-256), or null when the control is not configured. */
  expectedSecretDigest(): Promise<string | null>;
  /** Reads app_config.vto_reconciliation. Any read failure must surface as null (fail closed). */
  readControl(): Promise<ReconcileControl | null>;
  /** null = no provider that can poll is available; nothing may be claimed. */
  reconcilerDeps(): Promise<VtoReconcilerDeps | null>;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function sha256Hex(value: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two equal-length hex digests. */
export function digestsMatch(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) return false;
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function clampPolls(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : VTO_RECONCILE_DEFAULT_POLLS_PER_PASS;
  return Math.max(1, Math.min(VTO_RECONCILE_MAX_POLLS_PER_PASS, n));
}

export async function handleVtoReconcile(req: Request, deps: VtoReconcileEntrypointDeps): Promise<Response> {
  // The governed deployer requires a 2xx here before it keeps a deployment. No CORS: nothing in a browser may call this.
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  const expected = await deps.expectedSecretDigest().catch(() => null);
  if (!expected) return json(503, { error: 'reconcile_control_not_configured' });
  const provided = req.headers.get('x-vto-reconcile-secret')?.trim() ?? '';
  if (!provided || !digestsMatch(await sha256Hex(provided), expected)) return json(401, { error: 'unauthorized' });

  const control = await deps.readControl().catch(() => null);
  if (!control) return json(503, { error: 'reconcile_control_unreadable', polled: 0 });
  if (control.enabled !== true) return json(200, { status: 'disabled', polled: 0 });

  const limit = clampPolls(control.maxPollsPerPass);
  const reconcilerDeps = await deps.reconcilerDeps().catch(() => null);
  if (!reconcilerDeps || typeof reconcilerDeps.provider.recover !== 'function') {
    return json(503, { error: 'reconcile_provider_unavailable', polled: 0 });
  }
  const result = await reconcileVtoAttempts(reconcilerDeps, { limit });
  // An unreachable claim authority is a failed pass, never a quiet success.
  return json(result.claimUnavailable ? 503 : 200, {
    status: result.claimUnavailable ? 'claim_unavailable' : 'completed', limit, ...result,
  });
}
