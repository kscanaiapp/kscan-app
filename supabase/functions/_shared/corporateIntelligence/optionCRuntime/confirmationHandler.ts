/**
 * OC-02 customer confirmation API (B5). A request handler only: it is mounted by
 * no deployed function, so nothing is publicly reachable until a governed
 * entrypoint is added in the integration review.
 *
 *   GET  ?proposalId=<uuid>&conversationId=<uuid>   current state (lost-response recovery)
 *   POST { action: "present", conversationId, proposalId, expectedRevision, operationId }
 *   POST { action: "decide",  conversationId, proposalId, expectedRevision, snapshotHash,
 *          operationId, decision: "approve" | "reject", confirmationToken }
 *   POST { action: "revoke",  conversationId, proposalId, expectedRevision, operationId }
 *
 * - The authorization stage control is read first; OFF answers 404 and does no
 *   auth or storage work.
 * - Identity, account, consent, entitlement and target come only from the
 *   server bindings inside the OC-02 service; body ids are never trusted.
 * - There is no natural-language path: only these structured operations change
 *   state. Proposal creation is NOT exposed here (server-internal, Elise turn).
 * - Responses are a closed public projection: no actor/account id, permission
 *   epoch, challenge hash or raw dependency error. `executed` is always false;
 *   completion is reported only by the separate OC-03 status authority.
 */
import {
  AuthorizationError,
  type Code,
} from "../customerAuthorization/contracts.ts";
import type { createAuthorizationService } from "../customerAuthorization/service.ts";
import type { Product } from "../readOnlyTools/products.ts";
import type { OptionCControls } from "./featureControls.ts";

export const CONFIRMATION_API_VERSION = "oc02-confirmation-v1" as const;
type Service = ReturnType<typeof createAuthorizationService>;

export type ConfirmationHandlerDeps = {
  controls: () => Promise<OptionCControls>;
  /** Builds the OC-02 service bound to the request's verified conversation. */
  serviceFor: (conversationId: string) => Service;
  /** Server-resolved display facts for the confirmation screen (never authority). */
  displayFor?: (
    conversationId: string,
    request: Request,
    ref: string,
  ) => Promise<Product | null>;
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUS: Record<Code, number> = {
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
  storage_failure: 503,
};
/** Customer-facing state vocabulary; `consumed` is a handoff, never completion. */
const PUBLIC_STATE: Record<string, string> = {
  proposed: "proposed",
  awaiting_customer_approval: "awaiting_approval",
  approved: "approved",
  rejected: "rejected",
  expired: "expired",
  revoked: "revoked",
  consumed: "handed_off",
};

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify({ version: CONFIRMATION_API_VERSION, ...body }), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
const failure = (code: Code) =>
  reply(STATUS[code] ?? 503, { error: code, executed: false });

type ProposalLike = {
  state: string;
  revision: number;
  snapshotHash: string;
  snapshot: {
    id: string;
    capability: string;
    arguments: Record<string, unknown>;
    expiresAt: number;
  };
};
function publicView(p: ProposalLike) {
  return {
    proposalId: p.snapshot.id,
    state: PUBLIC_STATE[p.state] ?? "unknown",
    revision: p.revision,
    snapshotHash: p.snapshotHash,
    capability: p.snapshot.capability,
    arguments: structuredClone(p.snapshot.arguments),
    expiresAt: p.snapshot.expiresAt,
    executed: false,
  };
}
function display(product: Product | null) {
  if (!product) return null;
  let host: string | null = null;
  try {
    host = new URL(product.productUrl).hostname;
  } catch { /* none */ }
  return {
    title: product.title,
    merchant: product.merchant,
    price: product.price ?? null,
    currency: product.currency ?? null,
    host,
    changesCustomerData: true,
    effect: "Adds this item to your Watchlist (just watching, no price alert).",
    requires: ["k_plus", "ai_processing_consent"],
  };
}

export function createConfirmationHandler(deps: ConfirmationHandlerDeps) {
  return async function handle(request: Request): Promise<Response> {
    let controls: OptionCControls;
    try {
      controls = await deps.controls();
    } catch {
      return failure("disabled");
    }
    if (controls.authorization !== true) return failure("disabled");
    try {
      if (request.method === "GET") {
        const url = new URL(request.url);
        const proposalId = url.searchParams.get("proposalId") ?? "";
        const conversationId = url.searchParams.get("conversationId") ?? "";
        if (!UUID.test(proposalId) || !UUID.test(conversationId)) {
          return failure("invalid_request");
        }
        const r = await deps.serviceFor(conversationId).inspect(
          request,
          proposalId,
        );
        return reply(200, {
          ...r,
          state: PUBLIC_STATE[r.state] ?? "unknown",
          executed: false,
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
      const { action, conversationId, ...command } = body;
      if (typeof conversationId !== "string" || !UUID.test(conversationId)) {
        return failure("invalid_request");
      }
      const service = deps.serviceFor(conversationId);
      if (action === "present") {
        const r = await service.present(request, command as never);
        const product = deps.displayFor
          ? await deps.displayFor(
            conversationId,
            request,
            String((r.arguments as { targetRef?: unknown }).targetRef ?? ""),
          )
            .catch(() => null)
          : null;
        return reply(200, {
          proposalId: r.proposalId,
          state: "awaiting_approval",
          revision: r.revision,
          snapshotHash: r.snapshotHash,
          capability: r.capability,
          arguments: r.arguments,
          expiresAt: r.expiresAt,
          confirmationToken: r.confirmationToken,
          display: display(product),
          executed: false,
        });
      }
      if (action === "decide") {
        const r = await service.decide(request, command);
        return reply(200, {
          ...publicView(r.proposal as ProposalLike),
          replayed: r.replayed,
        });
      }
      if (action === "revoke") {
        const r = await service.revoke(request, command as never);
        return reply(200, publicView(r as ProposalLike));
      }
      return failure("invalid_request");
    } catch (e) {
      return failure(
        e instanceof AuthorizationError ? e.code : "storage_failure",
      );
    }
  };
}
