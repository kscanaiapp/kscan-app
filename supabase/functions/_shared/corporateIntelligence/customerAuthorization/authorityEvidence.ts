/**
 * Shared, pure derivations used by BOTH the OC-02 authorization path (service-role
 * REST reads) and the OC-03 execution path (row-locked SQL reads on the mutation
 * transaction). OC-03 refuses execution unless its in-transaction permission
 * epoch and target identity are byte-identical to the OC-02 snapshot, so these
 * MUST be the only derivations of either value.
 *
 * Timestamp fields are the JSON text form PostgREST emits (`to_json(timestamptz)`),
 * which the SQL path reproduces with `to_json(col) #>> '{}'`.
 */
import { canonical, POLICY, type Target } from "./contracts.ts";
import type { Product } from "../readOnlyTools/products.ts";
import { watchProviderForUrl } from "../../../scan-identify/watchlistCapability.ts";
import { normalizeUrl } from "../../../scan-identify/shoppingProvider.ts";
import { canonicalizeUrlForIdentity } from "../../../scan-identify/qualityTuneCommerce.ts";

export const AUTHORITY_BINDING_VERSION = "oc02-authority-v1" as const;

export type ConsentEpoch = {
  granted: boolean;
  policyVersion: string;
  revision: number;
} | null;
export type EntitlementEpoch = {
  active: boolean;
  status: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  updatedAt: string | null;
};

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** The permission revision bound into every OC-02 snapshot and re-derived by OC-03. */
export function permissionEpoch(
  consent: ConsentEpoch,
  entitlement: EntitlementEpoch | null,
): Promise<string> {
  return sha256Hex(
    canonical({
      binding: AUTHORITY_BINDING_VERSION,
      policy: POLICY,
      consent,
      entitlement,
    }),
  );
}

/**
 * The only target derivation for `save_watchlist`. Returns null unless the
 * OC-01 record is live and is a direct listing the Watchlist provider registry
 * currently supports and enables (Google search handoffs never qualify).
 */
export async function targetFromProduct(
  product: Product,
  now: number,
): Promise<Target | null> {
  if (!(product.provenance.expiresAt > now)) return null;
  const url = normalizeUrl(product.productUrl);
  const identityUrl = canonicalizeUrlForIdentity(url);
  if (!url || !identityUrl || !watchProviderForUrl(url)) return null;
  return {
    kind: "product",
    recordId: product.ref,
    productId: `url_sha256:${await sha256Hex(identityUrl)}`,
    accountId: null,
    revision: `record_sha256:${await sha256Hex(canonical(product))}`,
    checkedAt: now,
    validUntil: product.provenance.expiresAt,
    provenance: {
      provider: product.provenance.provider,
      sourceId: product.provenance.sourceId,
    },
  };
}
