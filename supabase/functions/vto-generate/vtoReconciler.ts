/**
 * B42-REM-01A FIN-02 -- bounded, evidence-based reconciliation of unresolved
 * paid VTO attempts.
 *
 * WHAT IT IS. One pass: claim a bounded batch of due in-flight attempts
 * (claim_vto_reconciliation_v2: FOR UPDATE SKIP LOCKED, <= 50, six claims,
 * exponential backoff), learn what the provider can PROVE about each recorded
 * task with a read-only poll (VtoProvider.recover -- a GET of an accepted
 * task; it can never submit new paid work), and act only on that evidence:
 *
 *   provider returned the finished result   -> settle 'succeeded'
 *   provider definitively rejected the task -> settle 'failed'
 *   still processing / provider unreachable -> leave in flight, back off
 *   no recorded receipt / anomalous receipt -> escalate to an operator
 *   claim limit reached                     -> escalate to an operator
 *
 * WHAT IT NEVER DOES. It never releases an attempt or restores quota (a task
 * the provider accepted is a provider liability whatever its outcome, and a
 * missing receipt is missing evidence, not evidence of non-billing); never
 * calls provider.generate or resubmits images; never keeps or logs result
 * media, user ids or task ids; never settles without the attempt-scoped
 * compare-and-set (settle_vto_generation_v2), so it and a customer's own
 * duplicate recovery can never both settle one attempt.
 *
 * Four outcomes stay separate (see FIN-02-RECONCILIATION.md):
 *   internal quota consumption -- `attempts` on the row; only the request
 *     path's provably pre-dispatch release may restore it, never this pass;
 *   provider financial liability -- a recorded receipt/acceptance; settling
 *     'succeeded' or 'failed' records the outcome, it does not change liability;
 *   customer-facing allowance -- the daily cap derived from `attempts`;
 *   customer monetary charge -- none: VTO is a K+ entitlement feature and no
 *     per-generation customer charge exists anywhere in this path.
 *
 * Invoked only by the secret-gated `vto-reconcile` entrypoint, which stays OFF
 * until app_config.vto_reconciliation.enabled is true. Nothing schedules it.
 */

import { rest, rpc } from '../_shared/deletion/common.ts';
import type { VtoProvider, VtoProviderOutcome } from './vtoContract.ts';
import { completeVtoGeneration } from './vtoReservation.ts';

export const VTO_RECONCILIATION_BATCH_MAX = 50;
export const VTO_RECONCILIATION_DEFAULT_BATCH = 10;
export const VTO_RECONCILIATION_RECOVER_TIMEOUT_MS = 12_000;

export type VtoReconciliationOutcome =
  | 'still_processing' | 'provider_unavailable' | 'no_receipt' | 'anomalous_receipt'
  | 'settled_succeeded' | 'settled_failed';

export interface ClaimedVtoAttempt {
  userId: string;
  idempotencyKey: string;
  attemptId: string;
  providerTaskId: string | null;
  uncertaintyReason: string | null;
  reconciliationAttempts: number;
}

export type VtoRecordResult = 'pending' | 'escalated' | 'recorded' | 'not_found' | 'invalid' | null;

export interface VtoReconcilerDeps {
  /** null = the claim could not be made; nothing else is attempted. */
  claim(limit: number): Promise<ClaimedVtoAttempt[] | null>;
  /** Poll-only provider surface. `generate` is deliberately not part of it. */
  provider: Pick<VtoProvider, 'id' | 'recover'>;
  settle(userId: string, idempotencyKey: string, attemptId: string,
    action: 'succeeded' | 'failed', providerId: string): Promise<boolean>;
  record(userId: string, idempotencyKey: string, attemptId: string,
    outcome: VtoReconciliationOutcome): Promise<VtoRecordResult>;
  /** Status of this exact attempt; undefined = unreadable, null = absent. */
  readStatus(userId: string, idempotencyKey: string, attemptId: string): Promise<string | null | undefined>;
  recoverTimeoutMs?: number;
  log?(event: string, fields: Record<string, unknown>): void;
}

export type VtoReconcileDecision =
  | { kind: 'settle'; action: 'succeeded' | 'failed'; outcome: 'settled_succeeded' | 'settled_failed' }
  | { kind: 'pending'; outcome: 'still_processing' | 'provider_unavailable' }
  | { kind: 'escalate'; outcome: 'anomalous_receipt' };

export interface VtoReconciliationSummary {
  claimUnavailable: boolean;
  claimed: number;
  settledSucceeded: number;
  settledFailed: number;
  alreadySettled: number;
  pending: number;
  escalated: number;
  errors: number;
}

/**
 * Maps what a recorded-task poll returned to the only actions that evidence
 * supports. Anything not positively recognized stays pending, so an unknown
 * answer can never settle, and a pending attempt escalates at the claim limit.
 */
export function classifyVtoRecovery(outcome: VtoProviderOutcome | null): VtoReconcileDecision {
  if (!outcome) return { kind: 'pending', outcome: 'provider_unavailable' };
  if (outcome.ok) return { kind: 'settle', action: 'succeeded', outcome: 'settled_succeeded' };
  switch (outcome.failure) {
    case 'provider_busy':
      return { kind: 'pending', outcome: 'still_processing' };
    case 'provider_rejected_input':
    case 'provider_moderation':
      // The vendor processed the accepted task and refused it: definitive and billable.
      return { kind: 'settle', action: 'failed', outcome: 'settled_failed' };
    case 'invalid_output':
      // A finished task with no result URL is an anomaly an operator must see;
      // a result URL that could not be fetched right now is retried.
      return outcome.detail === 'receipt_missing_image_url'
        ? { kind: 'escalate', outcome: 'anomalous_receipt' }
        : { kind: 'pending', outcome: 'provider_unavailable' };
    case 'generation_failed':
      return outcome.detail === 'invalid_task_receipt'
        ? { kind: 'escalate', outcome: 'anomalous_receipt' }
        : { kind: 'pending', outcome: 'provider_unavailable' };
    default:
      return { kind: 'pending', outcome: 'provider_unavailable' };
  }
}

function clampBatch(limit: number | undefined): number {
  const n = Number.isFinite(limit) ? Math.trunc(limit as number) : VTO_RECONCILIATION_DEFAULT_BATCH;
  return Math.max(1, Math.min(VTO_RECONCILIATION_BATCH_MAX, n));
}

async function pollRecordedTask(deps: VtoReconcilerDeps, taskId: string): Promise<VtoProviderOutcome | null> {
  if (typeof deps.provider.recover !== 'function') return null;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The bound does not rely on the adapter honouring the signal: an answer
  // that has not arrived by the deadline is "unavailable", never a verdict.
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(null); },
      deps.recoverTimeoutMs ?? VTO_RECONCILIATION_RECOVER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      deps.provider.recover(taskId, { signal: controller.signal }).catch(() => null),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** One bounded reconciliation pass. Safe to run concurrently and repeatedly. */
export async function reconcileVtoAttempts(
  deps: VtoReconcilerDeps, options: { limit?: number } = {},
): Promise<VtoReconciliationSummary> {
  const summary: VtoReconciliationSummary = {
    claimUnavailable: false, claimed: 0, settledSucceeded: 0, settledFailed: 0,
    alreadySettled: 0, pending: 0, escalated: 0, errors: 0,
  };
  let claimed: ClaimedVtoAttempt[] | null;
  try {
    claimed = await deps.claim(clampBatch(options.limit));
  } catch {
    claimed = null;
  }
  if (!claimed) {
    summary.claimUnavailable = true;
    deps.log?.('vto_reconcile_summary', { ...summary });
    return summary;
  }
  summary.claimed = claimed.length;

  for (const a of claimed) {
    try {
      if (!a.providerTaskId) {
        // No receipt: nothing can be asked of the provider, and absence of
        // evidence never authorizes a release. Park it for an operator.
        const r = await deps.record(a.userId, a.idempotencyKey, a.attemptId, 'no_receipt');
        if (r === 'escalated') summary.escalated++; else summary.errors++;
        continue;
      }
      const decision = classifyVtoRecovery(await pollRecordedTask(deps, a.providerTaskId));
      if (decision.kind === 'settle') {
        if (await deps.settle(a.userId, a.idempotencyKey, a.attemptId, decision.action, deps.provider.id)) {
          if (decision.action === 'succeeded') summary.settledSucceeded++; else summary.settledFailed++;
          // Audit only; the settlement above is already authoritative.
          await deps.record(a.userId, a.idempotencyKey, a.attemptId, decision.outcome).catch(() => null);
          continue;
        }
        // The compare-and-set lost: only a terminal record (e.g. the customer's
        // own duplicate recovery settled first) counts as resolved.
        const status = await deps.readStatus(a.userId, a.idempotencyKey, a.attemptId);
        if (status === 'succeeded' || status === 'failed') summary.alreadySettled++;
        else summary.errors++;
        continue;
      }
      const r = await deps.record(a.userId, a.idempotencyKey, a.attemptId, decision.outcome);
      if (r === 'escalated') summary.escalated++;
      else if (r === 'pending') summary.pending++;
      else if (r === 'not_found') {
        // Settled concurrently between the claim and this record.
        const status = await deps.readStatus(a.userId, a.idempotencyKey, a.attemptId);
        if (status === 'succeeded' || status === 'failed') summary.alreadySettled++; else summary.errors++;
      } else summary.errors++;
    } catch {
      // Leave the attempt in flight; the claim's backoff brings it back.
      summary.errors++;
    }
  }
  // Counts only: no user ids, keys, task ids or media.
  deps.log?.('vto_reconcile_summary', { ...summary });
  return summary;
}

type RestFn = typeof rest;
type RpcFn = typeof rpc;

/** Service-role bindings to the existing database authorities. */
export function createVtoReconcilerDeps(
  provider: Pick<VtoProvider, 'id' | 'recover'>,
  io: { rpc?: RpcFn; rest?: RestFn; log?: VtoReconcilerDeps['log'] } = {},
): VtoReconcilerDeps {
  const call = io.rpc ?? rpc;
  const get = io.rest ?? rest;
  return {
    provider,
    log: io.log,
    async claim(limit) {
      try {
        const response = await call('claim_vto_reconciliation_v2', { p_limit: limit });
        if (!response.ok) return null;
        const rows = await response.json();
        if (!Array.isArray(rows)) return null;
        return rows.filter((r) => typeof r?.user_id === 'string' && typeof r?.idempotency_key === 'string' &&
          typeof r?.attempt_id === 'string').map((r) => ({
          userId: r.user_id, idempotencyKey: r.idempotency_key, attemptId: r.attempt_id,
          providerTaskId: typeof r.provider_task_id === 'string' && r.provider_task_id ? r.provider_task_id : null,
          uncertaintyReason: typeof r.uncertainty_reason === 'string' ? r.uncertainty_reason : null,
          reconciliationAttempts: Number(r.reconciliation_attempts) || 0,
        }));
      } catch { return null; }
    },
    settle(userId, key, attemptId, action, providerId) {
      return completeVtoGeneration(userId, key, action, providerId, attemptId, { rpc: call });
    },
    async record(userId, key, attemptId, outcome) {
      try {
        const response = await call('record_vto_reconciliation_v2', {
          p_user_id: userId, p_idempotency_key: key, p_attempt_id: attemptId, p_outcome: outcome,
        });
        if (!response.ok) return null;
        const value = await response.json();
        return ['pending', 'escalated', 'recorded', 'not_found', 'invalid'].includes(value) ? value : null;
      } catch { return null; }
    },
    async readStatus(userId, key, attemptId) {
      try {
        const response = await get('vto_generation_requests?select=status'
          + `&user_id=eq.${encodeURIComponent(userId)}`
          + `&idempotency_key=eq.${encodeURIComponent(key)}`
          + `&attempt_id=eq.${encodeURIComponent(attemptId)}&limit=2`, { method: 'GET' });
        if (!response.ok) return undefined;
        const rows = await response.json();
        if (!Array.isArray(rows) || rows.length > 1) return undefined;
        return rows.length === 0 ? null : (typeof rows[0]?.status === 'string' ? rows[0].status : undefined);
      } catch { return undefined; }
    },
  };
}
