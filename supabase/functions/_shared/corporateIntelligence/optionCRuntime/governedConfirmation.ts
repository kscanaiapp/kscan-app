/**
 * Governed Option C customer confirmation API (final integration, items 1, 6, 8, 9).
 *
 * Replaces the OC-02-only composition for the deployed entrypoint. The OC-02-only
 * `confirmationHandler` approves a proposal WITHOUT creating the OC-03 execution
 * binding, so OC-03 `authorizationProof` would refuse every such approval with
 * `confirmation_required` (B42-OC-INT-03). Here `present` and `decide` go through
 * the OC-03 executor, which binds the exact Watchlist write (`WatchSpec`) to the
 * OC-02 snapshot inside the same transaction.
 *
 *   GET  ?proposalId=&conversationId=                           inspect (lost-response recovery)
 *   POST { action:"present", conversationId, proposalId, expectedRevision, operationId }
 *   POST { action:"decide",  conversationId, proposalId, expectedRevision, snapshotHash,
 *          operationId, decision, confirmationToken, executionHash }
 *   POST { action:"revoke",  conversationId, proposalId, expectedRevision, operationId }
 *   POST { action:"execute" | "status", conversationId, proposalId, approvalOperationId,
 *          approvedRevision, snapshotHash, executionHash }
 *
 * Display integrity: the screen renders ONLY the bound `WatchSpec` (the exact row
 * OC-03 will write), and approval must echo its `executionHash`; any change to
 * the listing between presentation and approval or execution is refused.
 *
 * Execution: after an approval, and only while the execution stage is ON, the
 * server hands off and executes through the separate execution principal. The
 * customer never supplies a handoff or request id; both are derived from the
 * proposal and the approval operation, so every retry is idempotent.
 * `execute` resumes an approved authorization after a lost response; `status`
 * stays available with the execution kill switch OFF and never writes.
 *
 * Every response is a closed projection: `executed` is always false; completion
 * is claimable only from `execution.canClaimCompletion` (OC-03 evidence).
 */
import { AuthorizationError } from "../customerAuthorization/contracts.ts";
import type { createAuthorizationService } from "../customerAuthorization/service.ts";
import { ExecutionError } from "../governedExecution/contracts.ts";
import type { createGovernedWatchExecutor } from "../governedExecution/coordinator.ts";
import type { ExecutionPrincipal } from "./executionPrincipal.ts";
import type { OptionCControls } from "./featureControls.ts";

export const CONFIRMATION_API_VERSION = "oc02-confirmation-v1" as const;
type Service = ReturnType<typeof createAuthorizationService>;
type Executor = ReturnType<typeof createGovernedWatchExecutor>;

export type GovernedConfirmationDeps = {
  controls: () => Promise<OptionCControls>;
  /** OC-02 service bound to the verified conversation (inspect, revoke, handoff). */
  serviceFor: (conversationId: string) => Service;
  /** OC-03 executor; reads the stage controls per call. */
  executor: () => Promise<Executor>;
  principal: ExecutionPrincipal;
  emit?: (event: { version: "oc-confirmation-v1"; action: string; outcome: string }) => void;
};

const UUID4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX64 = /^[a-f0-9]{64}$/;
const STATUS: Record<string, number> = {
  disabled: 404,
  invalid_request: 400,
  unknown_capability: 400,
  unauthorized: 403,
  not_found: 404,
  stale_target: 409,
  target_changed: 409,
  policy_changed: 409,
  expired: 409,
  conflict: 409,
  illegal_transition: 409,
  idempotency_conflict: 409,
  rate_limited: 429,
  invalid_confirmation: 400,
  confirmation_required: 409,
  authorization_invalid: 409,
  unsupported_listing: 409,
  existing_watch_change_requires_approval: 409,
  watch_limit: 409,
  storage_failure: 503,
  storage_unavailable: 503,
};
const PUBLIC_STATE: Record<string, string> = {
  proposed: "proposed",
  awaiting_customer_approval: "awaiting_approval",
  approved: "approved",
  rejected: "rejected",
  expired: "expired",
  revoked: "revoked",
  consumed: "handed_off",
};
const MERCHANT: Record<string, string> = {
  farfetch: "Farfetch",
  kickscrew: "KicksCrew",
};

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(
    JSON.stringify({ version: CONFIRMATION_API_VERSION, ...body, executed: false }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    },
  );
const failure = (code: string) => reply(STATUS[code] ?? 503, { error: code });
const codeOf = (e: unknown) =>
  e instanceof AuthorizationError || e instanceof ExecutionError
    ? e.code
    : "storage_failure";

type ProposalLike = {
  state: string;
  revision: number;
  snapshotHash: string;
  snapshot: { id: string; capability: string; expiresAt: number };
};
function publicView(p: ProposalLike) {
  return {
    proposalId: p.snapshot.id,
    state: PUBLIC_STATE[p.state] ?? "unknown",
    revision: p.revision,
    snapshotHash: p.snapshotHash,
    capability: p.snapshot.capability,
    expiresAt: p.snapshot.expiresAt,
  };
}

/** The confirmation screen renders exactly the bound Watchlist write, nothing re-read. */
export function displayFromWatch(watch: unknown) {
  const w = watch as Record<string, unknown> | null;
  if (!w || typeof w !== "object") return null;
  let host: string | null = null;
  try {
    host = new URL(String(w.canonicalUrl)).hostname;
  } catch { /* none */ }
  const price = typeof w.initialPrice === "number" && Number.isFinite(w.initialPrice)
    ? w.initialPrice.toFixed(2)
    : null;
  return {
    title: String(w.title ?? ""),
    merchant: MERCHANT[String(w.source)] ?? String(w.source ?? ""),
    price,
    currency: typeof w.currency === "string" ? w.currency : null,
    host,
    imageUrl: typeof w.imageUrl === "string" ? w.imageUrl : null,
    changesCustomerData: true as const,
    effect: "Adds this item to your Watchlist (just watching, no price alert).",
    requires: ["k_plus", "ai_processing_consent"],
  };
}

type Status = Awaited<ReturnType<Executor["status"]>>;
function publicExecution(s: Status) {
  return {
    state: s.state,
    effect: s.effect,
    reason: s.reason,
    canClaimCompletion: s.canClaimCompletion === true,
    watchId: s.canClaimCompletion === true ? s.watchId : null,
    observedAt: s.observedAt,
  };
}
const notStarted = (reason: string) => ({
  state: "not_started",
  effect: "none",
  reason,
  canClaimCompletion: false,
  watchId: null,
});

/** Deterministic v4-shaped id so every retry of one approval reuses one handoff/request id. */
export async function derivedUuid(...parts: string[]): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(["oc-derived-v1", ...parts].join("\u0000")),
    ),
  ).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

type Approval = {
  proposalId: string;
  approvalOperationId: string;
  approvedRevision: number;
  snapshotHash: string;
  executionHash: string;
};
function parseApproval(body: Record<string, unknown>): Approval | null {
  const keys = [
    "proposalId",
    "approvalOperationId",
    "approvedRevision",
    "snapshotHash",
    "executionHash",
  ];
  if (Object.keys(body).some((k) => !keys.includes(k))) return null;
  const v = body as Partial<Approval>;
  return UUID4.test(String(v.proposalId)) &&
      UUID4.test(String(v.approvalOperationId)) &&
      Number.isSafeInteger(v.approvedRevision) &&
      (v.approvedRevision as number) >= 2 &&
      HEX64.test(String(v.snapshotHash)) && HEX64.test(String(v.executionHash))
    ? v as Approval
    : null;
}

export function createGovernedConfirmationHandler(deps: GovernedConfirmationDeps) {
  const note = (action: string, outcome: string) => {
    try {
      deps.emit?.({ version: "oc-confirmation-v1", action, outcome });
    } catch { /* telemetry never changes a result */ }
  };

  async function command(a: Approval) {
    return {
      proposalId: a.proposalId,
      handoffId: await derivedUuid("handoff", a.proposalId, a.approvalOperationId),
      proposalRevision: a.approvedRevision + 1,
      snapshotHash: a.snapshotHash,
      bindingHash: a.executionHash,
      requestId: await derivedUuid("request", a.proposalId, a.approvalOperationId),
    };
  }

  /** Read-only recovery; never writes a Watch and never needs the execution stage. */
  async function status(request: Request, a: Approval) {
    const executor = await deps.executor();
    return await executor.status(
      deps.principal.mint(request, "execute"),
      await command(a),
    );
  }

  /**
   * Hand off and execute one approved authorization. Idempotent: a ledger that
   * already exists is returned (or resumed when still `reserved`) without a
   * second handoff; the execution stage is checked BEFORE the approval is
   * consumed, so turning execution OFF never strands a consumed approval.
   */
  async function execute(conversationId: string, request: Request, a: Approval) {
    const controls = await deps.controls();
    if (controls.execution !== true || controls.authorization !== true) {
      return notStarted("execution_disabled");
    }
    const c = await command(a);
    const executor = await deps.executor();
    let existing: Status | null = null;
    try {
      existing = await executor.status(deps.principal.mint(request, "execute"), c);
    } catch (e) {
      if (!(e instanceof ExecutionError) || e.code !== "not_found") throw e;
    }
    if (existing?.state === "outcome_uncertain") {
      // OC-04 recovery: settles from durable evidence only; never writes a Watch.
      return publicExecution(
        await executor.reconcile(deps.principal.mint(request, "execute"), c),
      );
    }
    if (existing && existing.state !== "reserved") return publicExecution(existing);
    if (!existing) {
      await deps.serviceFor(conversationId).handoff(
        deps.principal.mint(request, "handoff"),
        {
          proposalId: a.proposalId,
          expectedRevision: a.approvedRevision,
          snapshotHash: a.snapshotHash,
          operationId: c.handoffId,
        },
      );
    }
    return publicExecution(
      await executor.execute(deps.principal.mint(request, "execute"), c),
    );
  }

  return async function handle(request: Request): Promise<Response> {
    let controls: OptionCControls;
    try {
      controls = await deps.controls();
    } catch {
      return failure("disabled");
    }
    if (controls.authorization !== true) return failure("disabled");
    let action = "inspect";
    try {
      if (request.method === "GET") {
        const url = new URL(request.url);
        const proposalId = url.searchParams.get("proposalId") ?? "";
        const conversationId = url.searchParams.get("conversationId") ?? "";
        if (!UUID4.test(proposalId) || !UUID4.test(conversationId)) {
          return failure("invalid_request");
        }
        const r = await deps.serviceFor(conversationId).inspect(request, proposalId);
        note(action, "ok");
        return reply(200, {
          proposalId: r.proposalId,
          state: PUBLIC_STATE[r.state] ?? "unknown",
          revision: r.revision,
          snapshotHash: r.snapshotHash,
          capability: r.capability,
          expiresAt: r.expiresAt,
        });
      }
      if (request.method !== "POST") return failure("invalid_request");
      let body: Record<string, unknown>;
      try {
        body = await request.clone().json();
      } catch {
        return failure("invalid_request");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return failure("invalid_request");
      }
      const { action: requested, conversationId, ...rest } = body;
      action = typeof requested === "string" ? requested : "invalid";
      if (typeof conversationId !== "string" || !UUID4.test(conversationId)) {
        return failure("invalid_request");
      }
      if (action === "present") {
        const executor = await deps.executor();
        const r = await executor.present(request, rest as never);
        note(action, "ok");
        return reply(200, {
          proposalId: r.proposalId,
          state: "awaiting_approval",
          revision: r.revision,
          snapshotHash: r.snapshotHash,
          capability: r.capability,
          expiresAt: r.expiresAt,
          confirmationToken: r.confirmationToken,
          executionHash: r.executionHash,
          display: displayFromWatch(r.watch),
        });
      }
      if (action === "decide") {
        const executor = await deps.executor();
        const r = await executor.decide(request, rest);
        const view = publicView(r.proposal as ProposalLike);
        let execution: Record<string, unknown> | null = null;
        if (rest.decision === "approve") {
          try {
            execution = await execute(conversationId, request, {
              proposalId: view.proposalId,
              approvalOperationId: String(rest.operationId),
              approvedRevision: view.revision,
              snapshotHash: view.snapshotHash,
              executionHash: String(r.executionHash),
            });
          } catch (e) {
            // The approval stands; the client resumes with `execute`.
            execution = notStarted(codeOf(e));
          }
        }
        note(action, String(execution?.state ?? "decided"));
        return reply(200, {
          ...view,
          replayed: r.replayed === true,
          executionHash: r.executionHash,
          ...(execution ? { execution } : {}),
        });
      }
      if (action === "revoke") {
        const r = await deps.serviceFor(conversationId).revoke(request, rest as never);
        note(action, "ok");
        return reply(200, publicView(r as ProposalLike));
      }
      if (action === "execute" || action === "status") {
        const a = parseApproval(rest);
        if (!a) return failure("invalid_request");
        const execution = action === "execute"
          ? await execute(conversationId, request, a)
          : publicExecution(await status(request, a));
        note(action, String(execution.state));
        return reply(200, { proposalId: a.proposalId, execution });
      }
      return failure("invalid_request");
    } catch (e) {
      const code = codeOf(e);
      note(action, code);
      return failure(code);
    }
  };
}
