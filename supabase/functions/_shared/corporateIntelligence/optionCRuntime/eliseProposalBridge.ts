/**
 * Elise → OC-02 proposal bridge (Phase F). Wired into stylechat-generate's
 * OC-01 turn for compatible clients only (final integration items 5, 6).
 *
 * Elise (Gemini) may only SUGGEST `{ capability: "save_watchlist", targetRef }`
 * naming an OC-01 `p_<UUID>` card it showed. This bridge:
 *  - does nothing unless the `proposals` stage is ON;
 *  - creates the proposal only through the OC-02 service, which re-authenticates,
 *    re-checks lifecycle/consent/K+ and resolves the target server-side;
 *  - returns a closed model-safe summary (`modelProposalSummary`) for the
 *    model: never ids, tokens, snapshot digests or target details, and
 *    `executed: false`;
 *  - and, separately, a client `delivery` (proposal id, revision, expiry) that
 *    the server sends ONLY to the confirmation-capable client, never to the
 *    model. The client needs it to open the confirmation screen.
 *
 * Management decision (2026-12-02): only verified, supported, direct merchant
 * listings enter the governed path. When the card is not watchable (e.g. a
 * Google search handoff or a retailer the Watchlist does not support), the
 * bridge returns the closed fallback `use_existing_save_control`: Elise points
 * the customer to the card's existing save control. That is NOT a new Option C
 * capability and the bridge never performs it.
 */
import {
  AuthorizationError,
  VERSION,
} from "../customerAuthorization/contracts.ts";
import {
  type createAuthorizationService,
  modelProposalSummary,
} from "../customerAuthorization/service.ts";
import type { OptionCControls } from "./featureControls.ts";

type Service = ReturnType<typeof createAuthorizationService>;
export type BridgeOutcome =
  | {
    status: "proposal_created";
    summary: ReturnType<typeof modelProposalSummary>;
    /** Client-only (never model) fields to open the confirmation screen. */
    delivery: { proposalId: string; revision: number; expiresAt: number };
  }
  | { status: "not_available"; executed: false }
  | {
    status: "not_watchable";
    fallback: "use_existing_save_control";
    executed: false;
  }
  | {
    status: "denied";
    reason: "consent_or_entitlement_required" | "account_unavailable";
    executed: false;
  }
  | { status: "invalid"; executed: false };

const REF =
  /^p_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function proposeFromElise(input: {
  request: Request;
  controls: () => Promise<OptionCControls>;
  service: () => Service;
  suggestion: unknown;
  serverOperationId?: string;
}): Promise<BridgeOutcome> {
  let controls: OptionCControls;
  try {
    controls = await input.controls();
  } catch {
    return { status: "not_available", executed: false };
  }
  if (controls.proposals !== true) {
    return { status: "not_available", executed: false };
  }
  const s = input.suggestion as
    | { capability?: unknown; targetRef?: unknown }
    | null;
  if (
    !s || typeof s !== "object" || Array.isArray(s) ||
    Object.keys(s).some((k) => k !== "capability" && k !== "targetRef")
  ) {
    return { status: "invalid", executed: false };
  }
  if (
    s.capability !== "save_watchlist" || typeof s.targetRef !== "string" ||
    !REF.test(s.targetRef)
  ) {
    return { status: "invalid", executed: false };
  }
  try {
    const proposal = await input.service().propose(
      input.request,
      {
        version: VERSION,
        capability: "save_watchlist",
        arguments: { targetRef: s.targetRef },
      },
      input.serverOperationId ?? crypto.randomUUID(),
    );
    return {
      status: "proposal_created",
      summary: modelProposalSummary(proposal),
      delivery: {
        proposalId: proposal.snapshot.id,
        revision: proposal.revision,
        expiresAt: proposal.snapshot.expiresAt,
      },
    };
  } catch (e) {
    const code = e instanceof AuthorizationError ? e.code : "storage_failure";
    if (code === "stale_target" || code === "target_changed") {
      return {
        status: "not_watchable",
        fallback: "use_existing_save_control",
        executed: false,
      };
    }
    if (code === "unauthorized") {
      return {
        status: "denied",
        reason: "consent_or_entitlement_required",
        executed: false,
      };
    }
    if (code === "disabled") {
      return { status: "not_available", executed: false };
    }
    return { status: "denied", reason: "account_unavailable", executed: false };
  }
}
