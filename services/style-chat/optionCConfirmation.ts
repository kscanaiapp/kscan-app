// Option C (Build 42) — mobile side of the Watchlist-save confirmation.
//
// Elise may only PROPOSE one Watchlist save. The server sends
// `optionCProposal` (`oc02-proposal-delivery-v1`) only to a client that
// advertises `oc02-confirmation-v1`, which this build does only while
// OPTION_C_CONFIRMATION_CLIENT_V1 is on (default OFF). Nothing is saved until
// the customer approves on the confirmation card, and the app says "saved"
// ONLY when the server returns OC-03 evidence (`execution.canClaimCompletion`).
//
// This module is the single validation point for both wire shapes. Every
// unknown version or malformed payload yields `null`. The card renders ONLY
// what `present` returned (the exact bound Watchlist write); nothing is
// re-derived from the chat cards. No purchase, checkout or price alert exists
// on this path.

export const OPTION_C_CLIENT_CAPABILITY = 'oc02-confirmation-v1' as const;
export const OPTION_C_DELIVERY_VERSION = 'oc02-proposal-delivery-v1' as const;
export const OPTION_C_CONFIRMATION_VERSION = 'oc02-confirmation-v1' as const;
export const OPTION_C_FUNCTION = 'option-c-confirmation' as const;
export const OPTION_C_BLOCK_TYPE = 'elise_option_c_proposal' as const;
export const OPTION_C_CAPABILITIES_HEADER = 'X-KScan-Client-Capabilities' as const;

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX64 = /^[a-f0-9]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}
const isInt = (v: unknown, min = 0) => typeof v === 'number' && Number.isInteger(v) && v >= min;
const shortText = (v: unknown, max = 300) => typeof v === 'string' && v.length > 0 && v.length <= max;

// ── Delivery (stylechat-generate → chat block) ──────────────────────────────

export type OptionCDelivery =
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'awaiting_confirmation';
    conversationId: string;
    proposalId: string;
    revision: number;
    expiresAt: number;
    resultNumber: number;
    executed: false;
  }
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'not_watchable';
    fallback: 'use_existing_save_control';
    resultNumber: number;
    executed: false;
  }
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'denied';
    reason: 'consent_or_entitlement_required' | 'account_unavailable';
    executed: false;
  }
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'needs_selection' | 'unavailable';
    executed: false;
  };

export function parseOptionCDelivery(raw: unknown): OptionCDelivery | null {
  if (!isRecord(raw) || raw.version !== OPTION_C_DELIVERY_VERSION || raw.executed !== false) return null;
  const v = OPTION_C_DELIVERY_VERSION;
  switch (raw.status) {
    case 'awaiting_confirmation':
      if (
        typeof raw.conversationId !== 'string' || !UUID4.test(raw.conversationId) ||
        typeof raw.proposalId !== 'string' || !UUID4.test(raw.proposalId) ||
        !isInt(raw.revision) || !isInt(raw.expiresAt, 1) || !isInt(raw.resultNumber, 1)
      ) return null;
      return {
        version: v, status: 'awaiting_confirmation', conversationId: raw.conversationId,
        proposalId: raw.proposalId, revision: raw.revision as number, expiresAt: raw.expiresAt as number,
        resultNumber: raw.resultNumber as number, executed: false,
      };
    case 'not_watchable':
      if (raw.fallback !== 'use_existing_save_control' || !isInt(raw.resultNumber, 1)) return null;
      return { version: v, status: 'not_watchable', fallback: 'use_existing_save_control', resultNumber: raw.resultNumber as number, executed: false };
    case 'denied':
      if (raw.reason !== 'consent_or_entitlement_required' && raw.reason !== 'account_unavailable') return null;
      return { version: v, status: 'denied', reason: raw.reason, executed: false };
    case 'needs_selection':
    case 'unavailable':
      return { version: v, status: raw.status, executed: false };
    default:
      return null;
  }
}

export type OptionCBlock = OptionCDelivery & { type: typeof OPTION_C_BLOCK_TYPE };
export const toOptionCBlock = (d: OptionCDelivery): OptionCBlock => ({ ...d, type: OPTION_C_BLOCK_TYPE });
/** Stored blocks are display data: re-validated on render. */
export function parseOptionCBlock(block: unknown): OptionCDelivery | null {
  if (!isRecord(block) || block.type !== OPTION_C_BLOCK_TYPE) return null;
  const { type: _type, ...rest } = block;
  return parseOptionCDelivery(rest);
}

/** Copy for every non-actionable delivery; never claims anything was saved. */
export const OPTION_C_NOTICE: Record<Exclude<OptionCDelivery['status'], 'awaiting_confirmation'>, string> = {
  not_watchable: "This item can't be saved from chat. Use the save button on its product card.",
  denied: 'Saving from chat needs K+ and AI processing consent. You can still use the save button on a product card.',
  needs_selection: 'Tell Elise the number of the result you want to save.',
  unavailable: "Saving from chat isn't available right now. You can use the save button on a product card.",
};

// ── Confirmation API (option-c-confirmation) ─────────────────────────────────

export interface OptionCDisplay {
  title: string;
  merchant: string;
  price: string | null;
  currency: string | null;
  host: string | null;
  imageUrl: string | null;
  effect: string;
}

export interface OptionCPresented {
  proposalId: string;
  revision: number;
  snapshotHash: string;
  confirmationToken: string;
  executionHash: string;
  expiresAt: number;
  display: OptionCDisplay;
}

export interface OptionCExecution {
  state: string;
  effect: 'none' | 'created' | 'already_watched' | string;
  reason: string | null;
  canClaimCompletion: boolean;
}

export function parsePresented(raw: unknown): OptionCPresented | null {
  if (!isRecord(raw) || raw.version !== OPTION_C_CONFIRMATION_VERSION || raw.executed !== false) return null;
  if (raw.state !== 'awaiting_approval') return null;
  const d = raw.display;
  if (
    typeof raw.proposalId !== 'string' || !UUID4.test(raw.proposalId) || !isInt(raw.revision) ||
    typeof raw.snapshotHash !== 'string' || !HEX64.test(raw.snapshotHash) ||
    typeof raw.executionHash !== 'string' || !HEX64.test(raw.executionHash) ||
    !shortText(raw.confirmationToken, 512) || !isInt(raw.expiresAt, 1) || !isRecord(d) ||
    !shortText(d.title) || !shortText(d.merchant, 80) || !shortText(d.effect) ||
    d.changesCustomerData !== true
  ) return null;
  const opt = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
  const imageUrl = opt(d.imageUrl, 2048);
  return {
    proposalId: raw.proposalId,
    revision: raw.revision as number,
    snapshotHash: raw.snapshotHash,
    confirmationToken: raw.confirmationToken as string,
    executionHash: raw.executionHash,
    expiresAt: raw.expiresAt as number,
    display: {
      title: d.title as string,
      merchant: d.merchant as string,
      price: typeof d.price === 'string' && /^\d+(?:\.\d{2})$/.test(d.price) ? d.price : null,
      currency: typeof d.currency === 'string' && /^[A-Z]{3}$/.test(d.currency) ? d.currency : null,
      host: opt(d.host, 253),
      imageUrl: imageUrl && imageUrl.startsWith('https://') ? imageUrl : null,
      effect: d.effect as string,
    },
  };
}

export function parseExecution(raw: unknown): OptionCExecution | null {
  if (!isRecord(raw) || typeof raw.state !== 'string' || typeof raw.effect !== 'string') return null;
  return {
    state: raw.state,
    effect: raw.effect,
    reason: typeof raw.reason === 'string' ? raw.reason : null,
    canClaimCompletion: raw.canClaimCompletion === true,
  };
}

/** The ONLY place the app may conclude the item is on the Watchlist. */
export function isCompleted(execution: OptionCExecution | null): boolean {
  return Boolean(
    execution && execution.canClaimCompletion &&
      (execution.state === 'completed' || execution.state === 'reconciled') &&
      (execution.effect === 'created' || execution.effect === 'already_watched'),
  );
}

export type OptionCOutcome =
  | { kind: 'saved'; alreadyWatched: boolean }
  | { kind: 'declined' }
  | { kind: 'pending' } // approved; execution not (yet) evidenced
  | { kind: 'failed'; code: string };

type Invoke = (
  name: string,
  options: { headers: Record<string, string>; body: Record<string, unknown> },
) => Promise<{ data: unknown; error: unknown }>;

async function errorCode(error: unknown): Promise<string> {
  const context = isRecord(error) ? (error as { context?: unknown }).context : undefined;
  try {
    if (context && typeof (context as Response).json === 'function') {
      const body = await (context as Response).clone().json();
      if (isRecord(body) && typeof body.error === 'string' && body.error.length <= 64) return body.error;
    }
  } catch { /* fall through */ }
  return 'network';
}

export function createOptionCClient(invoke: Invoke, newOperationId: () => string) {
  const call = async (body: Record<string, unknown>) => {
    const { data, error } = await invoke(OPTION_C_FUNCTION, {
      headers: { [OPTION_C_CAPABILITIES_HEADER]: OPTION_C_CLIENT_CAPABILITY },
      body,
    });
    if (error) return { ok: false as const, code: await errorCode(error) };
    if (!isRecord(data) || data.version !== OPTION_C_CONFIRMATION_VERSION || data.executed !== false) {
      return { ok: false as const, code: 'invalid_response' };
    }
    return { ok: true as const, data };
  };

  const outcomeOf = (execution: OptionCExecution | null): OptionCOutcome => {
    if (isCompleted(execution)) return { kind: 'saved', alreadyWatched: execution!.effect === 'already_watched' };
    if (execution && execution.state === 'failed_no_effect') return { kind: 'failed', code: execution.reason ?? 'failed' };
    return { kind: 'pending' };
  };

  return {
    async present(d: Extract<OptionCDelivery, { status: 'awaiting_confirmation' }>) {
      const r = await call({
        action: 'present',
        conversationId: d.conversationId,
        proposalId: d.proposalId,
        expectedRevision: d.revision,
        operationId: newOperationId(),
      });
      if (!r.ok) return { ok: false as const, code: r.code };
      const view = parsePresented(r.data);
      return view ? { ok: true as const, view } : { ok: false as const, code: 'invalid_response' };
    },

    /** Approve exactly what was presented; resumes once through `execute` if the response is lost. */
    async approve(conversationId: string, view: OptionCPresented): Promise<OptionCOutcome> {
      const operationId = newOperationId();
      const r = await call({
        action: 'decide',
        conversationId,
        proposalId: view.proposalId,
        expectedRevision: view.revision,
        snapshotHash: view.snapshotHash,
        operationId,
        decision: 'approve',
        confirmationToken: view.confirmationToken,
        executionHash: view.executionHash,
      });
      if (r.ok) return outcomeOf(parseExecution(r.data.execution));
      if (r.code !== 'network') return { kind: 'failed', code: r.code };
      // Lost response: the server derives handoff/request ids from this approval,
      // so resuming with the same operation id can never save twice.
      const resumed = await call({
        action: 'execute',
        conversationId,
        proposalId: view.proposalId,
        approvalOperationId: operationId,
        approvedRevision: view.revision + 1,
        snapshotHash: view.snapshotHash,
        executionHash: view.executionHash,
      });
      return resumed.ok ? outcomeOf(parseExecution(resumed.data.execution)) : { kind: 'pending' };
    },

    async reject(conversationId: string, view: OptionCPresented): Promise<OptionCOutcome> {
      const r = await call({
        action: 'decide',
        conversationId,
        proposalId: view.proposalId,
        expectedRevision: view.revision,
        snapshotHash: view.snapshotHash,
        operationId: newOperationId(),
        decision: 'reject',
        confirmationToken: view.confirmationToken,
        executionHash: view.executionHash,
      });
      return r.ok ? { kind: 'declined' } : { kind: 'failed', code: r.code };
    },
  };
}

/** Customer copy for confirmation-API failure codes (never implies a save). */
export function failureCopy(code: string): string {
  switch (code) {
    case 'expired':
    case 'conflict':
    case 'illegal_transition':
    case 'authorization_invalid':
    case 'confirmation_required':
      return 'This request has expired or was already handled. Ask Elise again if you still want to save it.';
    case 'target_changed':
    case 'stale_target':
    case 'policy_changed':
      return 'The listing changed since Elise found it, so nothing was saved. Ask Elise again to review the latest details.';
    case 'watch_limit':
      return 'Your Watchlist is full. Remove an item, then try again.';
    case 'disabled':
    case 'unauthorized':
      return "Saving from chat isn't available right now. Nothing was saved.";
    case 'rate_limited':
      return 'Too many requests. Wait a moment and try again.';
    default:
      return "We couldn't confirm this right now. Nothing was saved.";
  }
}
