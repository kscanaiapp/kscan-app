/**
 * Client contract for the OC-02 confirmation API (`oc02-confirmation-v1`), Phase F.
 * Dependency-free so the Build 42 mobile line can copy it verbatim.
 *
 * The confirmation screen must show: the action (`display.effect`), the item
 * (`display.title`, `merchant`, `price`, `host`), requirements (`display.requires`),
 * that customer data changes (`display.changesCustomerData`), approve/reject
 * controls, the current state and expiry. It must NEVER show "saved/done" from
 * this contract: `executed` is always false here; completion comes only from the
 * separate OC-03 status authority (`canClaimCompletion`).
 *
 * Released binaries contain no confirmation UI; nothing here is customer-reachable
 * until a governed entrypoint, the `authorization` stage and a new client ship.
 */
export const CLIENT_CONFIRMATION_VERSION = "oc02-confirmation-v1" as const;
export type ConfirmationState =
  | "proposed"
  | "awaiting_approval"
  | "approved"
  | "rejected"
  | "expired"
  | "revoked"
  | "handed_off";
export type ConfirmationDisplay = {
  title: string;
  merchant: string;
  price: string | null;
  currency: string | null;
  host: string | null;
  changesCustomerData: true;
  effect: string;
  requires: string[];
};
export type ConfirmationView = {
  version: typeof CLIENT_CONFIRMATION_VERSION;
  proposalId: string;
  state: ConfirmationState;
  revision: number;
  snapshotHash: string;
  capability: "save_watchlist";
  expiresAt: number;
  confirmationToken?: string;
  display?: ConfirmationDisplay | null;
  replayed?: boolean;
  executed: false;
};
export type ConfirmationError = {
  version: typeof CLIENT_CONFIRMATION_VERSION;
  error: string;
  executed: false;
};
const STATES: readonly ConfirmationState[] = [
  "proposed",
  "awaiting_approval",
  "approved",
  "rejected",
  "expired",
  "revoked",
  "handed_off",
];

/** Strict parse; anything unexpected (including executed !== false) is rejected. */
export function parseConfirmationResponse(
  value: unknown,
): ConfirmationView | ConfirmationError | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== CLIENT_CONFIRMATION_VERSION || v.executed !== false) {
    return null;
  }
  if (typeof v.error === "string") {
    return {
      version: CLIENT_CONFIRMATION_VERSION,
      error: v.error,
      executed: false,
    };
  }
  if (
    typeof v.proposalId !== "string" ||
    !STATES.includes(v.state as ConfirmationState) ||
    !Number.isSafeInteger(v.revision) || typeof v.snapshotHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(v.snapshotHash) ||
    v.capability !== "save_watchlist" ||
    typeof v.expiresAt !== "number"
  ) return null;
  if (
    v.confirmationToken !== undefined &&
    (typeof v.confirmationToken !== "string" || v.state !== "awaiting_approval")
  ) {
    return null;
  }
  return {
    version: CLIENT_CONFIRMATION_VERSION,
    proposalId: v.proposalId,
    state: v.state as ConfirmationState,
    revision: v.revision as number,
    snapshotHash: v.snapshotHash,
    capability: "save_watchlist",
    expiresAt: v.expiresAt,
    ...(typeof v.confirmationToken === "string"
      ? { confirmationToken: v.confirmationToken }
      : {}),
    ...(v.display && typeof v.display === "object"
      ? { display: v.display as ConfirmationDisplay }
      : {}),
    ...(typeof v.replayed === "boolean" ? { replayed: v.replayed } : {}),
    executed: false,
  };
}

/** Actions a confirmation screen may offer in each state. */
export function allowedActions(
  state: ConfirmationState,
): readonly ("approve" | "reject" | "revoke")[] {
  if (state === "awaiting_approval") return ["approve", "reject", "revoke"];
  if (state === "proposed" || state === "approved") return ["revoke"];
  return [];
}
