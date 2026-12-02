/**
 * OC-02 authority bindings (B1 verified actor, B2 consent / entitlement / permission epoch).
 *
 * Binds the OC-02 `Dependencies.authenticate`, `assertActive` and `authorize`
 * contracts to the EXISTING server authorities. Nothing here is new policy:
 *
 *  - identity      : `requireUser` (verified Supabase Auth `getUser`), never a body/model id
 *  - account       : non-anonymous via `isEligibleAccountActor`; single-account model, so
 *                    accountId is derived server-side as the verified user id
 *  - lifecycle     : `assertAccountActive` (profiles.account_status / lock / deletion)
 *  - AI consent    : `requireGeminiConsent` (current receipt + cross-device withdrawal)
 *  - entitlement   : `kplus_has_active_entitlement` (existing K+ authority; rules unchanged)
 *  - epoch         : SHA-256 over the consent permission `revision` and the entitlement
 *                    row identity, so any revocation / re-grant / lapse changes the
 *                    permission revision and invalidates an earlier OC-02 snapshot.
 *
 * Every failure, malformed answer or unavailable authority DENIES. Ports are
 * injectable for tests; the defaults read the existing authorities with the
 * service role and never trust request-body identity. Nothing imports this
 * module from a customer entrypoint; it activates nothing.
 */
import {
  assertAccountActive as existingAssertAccountActive,
  type AuthUser,
  isEligibleAccountActor,
  isValidUuid,
  requireUser as existingRequireUser,
  rest,
  rpc,
} from "../../deletion/common.ts";
import {
  GEMINI_CONSENT_VERSION,
  requireGeminiConsent,
} from "../../geminiConsent.ts";
import {
  type Actor,
  AuthorizationError,
  canonical,
  type Capability,
  POLICY,
  REGISTRY,
} from "./contracts.ts";
import type { PolicyDecision } from "./service.ts";

export const AUTHORITY_BINDING_VERSION = "oc02-authority-v1" as const;

/** Consent permission row identity (ai_processing_permissions). */
export type ConsentEpoch = {
  granted: boolean;
  policyVersion: string;
  revision: number;
} | null;
/** Entitlement identity: the boolean authority plus the row fields that change on grant/lapse/revoke. */
export type EntitlementEpoch = {
  active: boolean;
  status: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  updatedAt: string | null;
};

export type AuthorityPorts = {
  requireUser: (
    request: Request,
  ) => Promise<Pick<AuthUser, "id" | "isAnonymous">>;
  assertAccountActive: (userId: string) => Promise<void>;
  /** null = consent current; a Response (or throw) = denied. */
  requireConsent: (actorId: string) => Promise<Response | null>;
  readConsentEpoch: (actorId: string) => Promise<ConsentEpoch>;
  readEntitlementEpoch: (actorId: string) => Promise<EntitlementEpoch>;
};

/** Capabilities this binding will ever report as permitted. Execution is a separate authority. */
const PERMITTED: readonly Capability[] = Object.freeze(["save_watchlist"]);

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const deny = (): never => {
  throw new AuthorizationError("unauthorized");
};

export function createAuthorityBindings(ports: AuthorityPorts) {
  async function authenticate(request: Request): Promise<Actor> {
    let user: Pick<AuthUser, "id" | "isAnonymous">;
    try {
      user = await ports.requireUser(request);
    } catch {
      return deny();
    }
    if (!isEligibleAccountActor(user)) return deny();
    const id = user.id.toLowerCase();
    // Single-account model: the account is the verified user. A future
    // multi-account hierarchy must replace this with a server membership read.
    return { actorId: id, accountId: id, anonymous: false };
  }

  async function assertActive(actor: Actor): Promise<void> {
    if (
      !isValidUuid(actor?.actorId) || actor.actorId !== actor.accountId ||
      actor.anonymous !== false
    ) deny();
    try {
      await ports.assertAccountActive(actor.actorId);
    } catch {
      deny();
    }
  }

  async function authorize(
    actor: Actor,
    capability: Capability,
  ): Promise<PolicyDecision> {
    if (!isValidUuid(actor?.actorId) || actor.actorId !== actor.accountId) {
      deny();
    }
    const definition =
      (REGISTRY as Record<string, (typeof REGISTRY)[Capability] | undefined>)[
        capability
      ];
    if (!definition || !PERMITTED.includes(capability)) deny();
    let consentDenied: Response | null;
    let consent: ConsentEpoch;
    let entitlement: EntitlementEpoch;
    try {
      [consentDenied, consent, entitlement] = await Promise.all([
        ports.requireConsent(actor.actorId),
        ports.readConsentEpoch(actor.actorId),
        ports.readEntitlementEpoch(actor.actorId),
      ]);
    } catch {
      return deny();
    }
    const aiConsent = consentDenied === null && consent !== null &&
      consent.granted === true &&
      consent.policyVersion === GEMINI_CONSENT_VERSION &&
      Number.isSafeInteger(consent.revision) &&
      consent.revision > 0;
    const entitled = entitlement?.active === true;
    if (!aiConsent || (definition!.entitlement && !entitled)) deny();
    const permissionRevision = await sha256Hex(canonical({
      binding: AUTHORITY_BINDING_VERSION,
      policy: POLICY,
      consent,
      entitlement: definition!.entitlement ? entitlement : null,
    }));
    return {
      allowed: true,
      permissionRevision,
      aiConsent,
      entitled,
      capabilities: [capability],
    };
  }

  return { authenticate, assertActive, authorize };
}

/** Default ports: the existing deployed authorities, service-role reads, fail closed. */
export const existingAuthorityPorts: AuthorityPorts = {
  requireUser: existingRequireUser,
  assertAccountActive: existingAssertAccountActive,
  requireConsent: (actorId) => requireGeminiConsent(actorId),
  async readConsentEpoch(actorId) {
    if (!isValidUuid(actorId)) return null;
    const response = await rest(
      `ai_processing_permissions?select=granted,policy_version,revision&user_id=eq.${actorId}&limit=2`,
      { method: "GET", signal: AbortSignal.timeout(3000) },
    );
    if (!response.ok) throw new Error("consent_epoch_unavailable");
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    const row = rows[0] as Record<string, unknown>;
    return {
      granted: row.granted === true,
      policyVersion: String(row.policy_version ?? ""),
      revision: Number(row.revision),
    };
  },
  async readEntitlementEpoch(actorId) {
    if (!isValidUuid(actorId)) throw new Error("invalid_actor");
    const [activeResponse, rowResponse] = await Promise.all([
      rpc("kplus_has_active_entitlement", {
        p_user_id: actorId,
        p_entitlement_key: "k_plus",
      }),
      rest(
        `user_entitlements?select=status,expires_at,revoked_at,updated_at&user_id=eq.${actorId}&entitlement_key=eq.k_plus&limit=2`,
        { method: "GET", signal: AbortSignal.timeout(3000) },
      ),
    ]);
    if (!activeResponse.ok || !rowResponse.ok) {
      throw new Error("entitlement_unavailable");
    }
    const active = (await activeResponse.json()) === true;
    const rows: unknown = await rowResponse.json();
    if (!Array.isArray(rows) || rows.length > 1) {
      throw new Error("entitlement_ambiguous");
    }
    const row = (rows[0] ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : null);
    return {
      active,
      status: text(row.status),
      expiresAt: text(row.expires_at),
      revokedAt: text(row.revoked_at),
      updatedAt: text(row.updated_at),
    };
  },
};
