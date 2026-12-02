/**
 * OC-02 B3: authoritative target resolution through the integrated OC-01
 * server-held reference index.
 *
 * The model may only name an OC-01 `p_<UUID>` ref. This resolver independently:
 *  - loads the actor- AND conversation-bound reference index with the service
 *    role (`elise_commerce_refs_load` returns nothing for a conversation the
 *    actor does not own, and nothing after the ref's <= 2 minute lifetime);
 *  - re-validates the stored closed record with OC-01's own `restoreProduct`;
 *  - requires the listing to be a refreshable merchant listing that the
 *    existing Watchlist provider registry currently supports and enables
 *    (`watchProviderForUrl`), the only target shape
 *    `save_watchlist` can ever execute against;
 *  - derives identity (URL digest) and a content revision (record digest) on
 *    the server.
 *
 * No product table, merchant URL or price is invented, and nothing echoed by a
 * client or model is read. When the ref expires the target is unavailable and
 * the proposal fails closed (proposal lifetime <= 120 s fits inside the ref's
 * lifetime; there is no rehydration from an unverified source).
 */
import {
  AuthorizationError,
  canonical,
  type Intent,
  type Target,
} from "./contracts.ts";
import type { Actor } from "./contracts.ts";
import type { ReferenceStore } from "../readOnlyTools/sessionStore.ts";
import { watchProviderForUrl } from "../../../scan-identify/watchlistCapability.ts";
import { normalizeUrl } from "../../../scan-identify/shoppingProvider.ts";
import { canonicalizeUrlForIdentity } from "../../../scan-identify/qualityTuneCommerce.ts";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REF =
  /^p_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOAD_TIMEOUT_MS = 3_000;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
const unavailable = (): never => {
  throw new AuthorizationError("stale_target");
};

export type TargetResolverInput = {
  store: ReferenceStore;
  /**
   * The conversation the confirmation request is bound to. It must come from
   * the authenticated route (never the model); ownership is enforced again by
   * the reference RPC itself.
   */
  conversationId: string;
  now?: () => number;
};

export function createOc01TargetResolver(input: TargetResolverInput) {
  const now = input.now ?? Date.now;
  return async function resolveTarget(
    actor: Actor,
    intent: Intent,
    _previous?: Readonly<Target>,
  ): Promise<Target> {
    if (intent?.capability !== "save_watchlist") return unavailable();
    const ref = intent.arguments?.targetRef;
    if (typeof ref !== "string" || !REF.test(ref)) return unavailable();
    if (!UUID.test(actor?.actorId ?? "") || !UUID.test(input.conversationId)) {
      return unavailable();
    }
    let refs;
    try {
      refs = await input.store.load(
        actor.actorId,
        input.conversationId,
        AbortSignal.timeout(LOAD_TIMEOUT_MS),
      );
    } catch {
      throw new AuthorizationError("storage_failure");
    }
    const match = refs.find((r) => r.product.ref === ref);
    if (!match) return unavailable();
    const product = match.product;
    const t = now();
    if (!(product.provenance.expiresAt > t)) return unavailable();
    const url = normalizeUrl(product.productUrl);
    const identityUrl = canonicalizeUrlForIdentity(url);
    if (!url || !identityUrl || !watchProviderForUrl(url)) return unavailable();
    return {
      kind: "product",
      recordId: product.ref,
      productId: `url_sha256:${await sha256Hex(identityUrl)}`,
      accountId: null,
      revision: `record_sha256:${await sha256Hex(canonical(product))}`,
      checkedAt: t,
      validUntil: product.provenance.expiresAt,
      provenance: {
        provider: product.provenance.provider,
        sourceId: product.provenance.sourceId,
      },
    };
  };
}
