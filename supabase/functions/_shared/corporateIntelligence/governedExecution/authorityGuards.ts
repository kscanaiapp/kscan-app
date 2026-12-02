/**
 * OC-03 transactional guards bound to the REAL authority tables (Phase D).
 *
 * Runs on the execution transaction's own physical connection. Every authority
 * row it reads is locked FOR SHARE, so a concurrent consent withdrawal,
 * entitlement change, account-state change or OC-01 reference deletion either
 * commits before these reads (and is seen) or waits until the mutation commits.
 * There is no REST, model or provider I/O here.
 *
 * Values are derived with the SAME functions the OC-02 path uses
 * (`permissionEpoch`, `targetFromProduct`); OC-03 refuses execution unless both
 * are byte-identical to the approved snapshot.
 *
 * Rules (deliberately no looser than OC-02's REST bindings):
 *  - account active  : exactly one profiles row, status 'active', not locked
 *  - AI consent      : current ai_processing receipt AND a permission row with
 *                      granted = true at the current policy version
 *  - entitlement     : existing kplus_has_active_entitlement(actor, 'k_plus')
 *  - product         : exactly one live OC-01 reference for this actor + ref,
 *                      re-validated by OC-01 `restoreProduct`, then mapped
 *                      to a direct-listing target or refused
 */
import { type Actor, type Target } from "../customerAuthorization/contracts.ts";
import type { Sql } from "../customerAuthorization/repository.ts";
import type { PolicyDecision } from "../customerAuthorization/service.ts";
import {
  type ConsentEpoch,
  type EntitlementEpoch,
  permissionEpoch,
  targetFromProduct,
} from "../customerAuthorization/authorityEvidence.ts";
import { GEMINI_CONSENT_VERSION } from "../../geminiConsent.ts";
import { restoreProduct } from "../readOnlyTools/sessionStore.ts";
import type { RecommendedProduct } from "../../../scan-identify/shoppingProvider.ts";
import { ensure, type VerifiedProduct } from "./contracts.ts";
import { clock } from "./store.ts";

const text = (v: unknown) => (typeof v === "string" ? v : null);

export async function lockAuthorizationRows(
  sql: Sql,
  actor: Actor,
): Promise<PolicyDecision & { accountActive: boolean }> {
  const profile = await sql.query<
    { account_status: string | null; locked: boolean }
  >(
    "select account_status, account_locked_at is not null as locked from public.profiles where id = $1 for share",
    [actor.actorId],
  );
  const receipt = await sql.query(
    "select 1 from public.legal_acceptances where user_id = $1 and acceptance_type = 'ai_processing' and policy_version = $2 limit 1 for share",
    [actor.actorId, GEMINI_CONSENT_VERSION],
  );
  const permission = await sql.query<
    { granted: boolean; policy_version: string; revision: string | number }
  >(
    "select granted, policy_version, revision from public.ai_processing_permissions where user_id = $1 for share",
    [actor.actorId],
  );
  const entitlementRows = await sql.query<
    {
      status: string | null;
      expires_at: string | null;
      revoked_at: string | null;
      updated_at: string | null;
    }
  >(
    "select status, to_json(expires_at) #>> '{}' as expires_at, to_json(revoked_at) #>> '{}' as revoked_at, to_json(updated_at) #>> '{}' as updated_at from public.user_entitlements where user_id = $1 and entitlement_key = 'k_plus' for share",
    [actor.actorId],
  );
  const access = await sql.query<{ active: boolean }>(
    "select public.kplus_has_active_entitlement($1, 'k_plus') as active",
    [actor.actorId],
  );

  const accountActive = profile.rows.length === 1 &&
    profile.rows[0].account_status === "active" &&
    profile.rows[0].locked === false;
  const consent: ConsentEpoch = permission.rows.length === 1
    ? {
      granted: permission.rows[0].granted === true,
      policyVersion: String(permission.rows[0].policy_version ?? ""),
      revision: Number(permission.rows[0].revision),
    }
    : null;
  const aiConsent = receipt.rows.length === 1 && consent !== null &&
    consent.granted &&
    consent.policyVersion === GEMINI_CONSENT_VERSION &&
    Number.isSafeInteger(consent.revision) &&
    consent.revision > 0;
  // More than one k_plus row would make the epoch ambiguous: fail closed.
  ensure(
    entitlementRows.rows.length <= 1 && access.rows.length === 1,
    "unauthorized",
  );
  const row = entitlementRows.rows[0];
  const entitlement: EntitlementEpoch = {
    active: access.rows[0].active === true,
    status: text(row?.status),
    expiresAt: text(row?.expires_at),
    revokedAt: text(row?.revoked_at),
    updatedAt: text(row?.updated_at),
  };
  const entitled = entitlement.active;
  return {
    accountActive,
    allowed: accountActive && aiConsent && entitled,
    aiConsent,
    entitled,
    capabilities: aiConsent && entitled ? ["save_watchlist"] : [],
    permissionRevision: await permissionEpoch(consent, entitlement),
  };
}

export async function lockOc01Product(
  sql: Sql,
  actor: Actor,
  target: Readonly<Target>,
): Promise<VerifiedProduct> {
  ensure(
    target?.kind === "product" && typeof target.recordId === "string",
    "target_changed",
  );
  const now = await clock(sql);
  const rows = await sql.query<{ record: unknown }>(
    "select record from public.elise_commerce_session_refs_v2 where actor_id = $1 and ref = $2 and expires_at > clock_timestamp() for share",
    [actor.actorId, target.recordId],
  );
  ensure(rows.rows.length === 1, "target_changed");
  const product = restoreProduct(rows.rows[0].record, now);
  ensure(product !== null && product.ref === target.recordId, "target_changed");
  const current = await targetFromProduct(product!, now);
  ensure(current !== null, "target_changed");
  const listing: RecommendedProduct = {
    id: product!.provenance.sourceId,
    title: product!.title,
    source: product!.merchant,
    type: "retail",
    productUrl: product!.productUrl,
    ...(product!.price ? { price: product!.price } : {}),
    ...(product!.currency ? { currency: product!.currency } : {}),
    ...(product!.imageUrl ? { imageUrl: product!.imageUrl } : {}),
  } as RecommendedProduct;
  return { target: current!, listing };
}
