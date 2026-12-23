// scanCommerceRouter.ts — Camera-scan live commerce fallback for image mode.
//
// Phase 3 scope (provider modernization + expansion):
//   Discovery (retailer-neutral, run in bounded parallel):
//     - Serper Shopping / Brave Web Search fallback (unchanged)
//     - Poshmark resale search (new)
//   Enrichment (URL-driven only — neither API offers keyword search; proven
//   live during Phase 3 contract discovery, see the kicksCrewProvider.ts
//   header):
//     - KicksCrew, for any discovered kickscrew.com product URL, sneaker
//       scans only (unchanged routing gate)
//   v124 identity-aware ranking and v125 query-intelligence are untouched by
//   this phase — only provider orchestration changed, because the old
//   sequential "KicksCrew/Farfetch keyword search first" cascade cannot work
//   against URL-driven-only provider contracts.
//
// Backend-only. No API keys, headers, raw provider payloads, or user PII are
// logged or returned to the mobile app.

import {
  getShoppingResults,
  normalizeUrl as normalizeShoppingUrl,
  type RecommendedProduct,
} from './shoppingProvider.ts';
import type { Expansion } from '../_shared/brandSearchExpansion.ts';
import {
  enrichKicksCrewProductByUrl,
  isKicksCrewProductUrl,
  type KicksCrewProduct,
} from './kicksCrewProvider.ts';
import { searchPoshmarkProducts, type PoshmarkProduct } from './poshmarkProvider.ts';
import { isQualityTuneEnabled, QUALITY_TUNE_MIN_VALID_PRODUCTS } from './qualityTuneConfig.ts';
import {
  buildWeightedCommerceQueries,
  filterAndDedupeProducts,
  hasUsableImage,
  hasValidPurchaseUrl,
  shouldRunFallbackQuery,
  type CommerceRelevanceOptions,
} from './qualityTuneCommerce.ts';
import { agreementBandFromScore } from './commerceRelevanceAgreement.ts';
import type { ScannerCategoryRoute } from './scannerCategoryRoute.ts';
import type { CommerceIdentityEvidence } from './scannerQualityGate.ts';
import type { CommerceQueryStrategy } from './commerceRetrievalConfig.ts';
import {
  ENRICHMENT_DEADLINE_MS,
  FAST_COMMERCE_DEADLINE_MS,
  FAST_COMMERCE_SUFFICIENT_RESULTS,
  MAX_ENRICHMENT_CANDIDATES,
  providerDeadlineMs,
} from './commerceFunnelConfig.ts';
import { collectBounded, EMPTY_SHELF_GRACE_MS } from './commerceFastPath.ts';
import {
  chooseVri03FallbackQuery,
  type Vri03CommerceFlags,
  vri03CacheSuffix,
  VRI03_MIN_FALLBACK_BUDGET_MS,
} from './vri03ScanImprovements.ts';
import { normalizeCategory } from '../_shared/scanHelpers.ts';
import {
  buildCommerceCacheKey,
  commerceCacheGet,
  commerceCacheSet,
  fingerprintQuery,
  type CommerceCacheKeyInput,
} from './commerceResultCache.ts';

// ── Types ────────────────────────────────────────────────────────────────────

export type ScanCommerceInput = {
  /** Server-resolved preference; never taken from request/model arguments. */
  expansion?: Expansion;
  signal?: AbortSignal;
  identification: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  searchQueries?: string[];
  originalText?: string;
  mode: 'image' | 'text';
  limit?: number;
  /** VRI-03 H3/H4 (fast path only). Omit for exact v127 behavior. */
  vri03?: Vri03CommerceFlags;
  /** Internal: prevent recursive quality-tune fallback loops. */
  disableQualityFallback?: boolean;
  /** v121 intelligence — omit for exact v120 commerce query construction */
  qualityDetailLevel?: 'specific' | 'moderate' | 'broad';
  materialAllowed?: boolean;
  brandAllowed?: boolean;
  /** v122 commerce relevance — omit for exact v121 behavior */
  relevanceEnabled?: boolean;
  relevanceRoute?: ScannerCategoryRoute;
  qualityBand?: 'high' | 'moderate' | 'low' | null;
  /**
   * v123 TextScan parity: when true, mode=text is accepted by this router.
   * Callers must gate with BACKEND_TEXTSCAN_COMMERCE_PARITY_ENABLED.
   * Image mode is unchanged regardless of this flag.
   */
  allowTextMode?: boolean;
  /**
   * v124 commerce identity — omit for exact repaired-v123 behavior.
   *
   * `commerceIdentityEnabled` governs provider brand normalization;
   * `commerceIdentity` carries the graded evidence used by the ranker.
   * Neither affects query construction, provider order, or provider count.
   */
  commerceIdentityEnabled?: boolean;
  commerceIdentity?: CommerceIdentityEvidence;
  /**
   * v125 commerce retrieval enrichment — omit for exact v124 query
   * construction. Independent of `commerceIdentityEnabled` so that
   * `v124 ON + v125 OFF` remains a valid, independently rollback-able state.
   * Changes query content only: provider set, order, timeouts, concurrency,
   * early-exit threshold, and fallback conditions are all untouched.
   */
  commerceRetrievalEnabled?: boolean;
};

export type ScanCommerceProvider = 'kickscrew' | 'poshmark' | 'serper' | 'brave' | 'none';

export type ScanCommerceResult = {
  products: RecommendedProduct[];
  provider: ScanCommerceProvider;
  providersTried: string[];
  query: string;
  count: number;
  errorType?: string;
  /**
   * v125 query-strategy classification. Bounded enum, diagnostics only — never
   * required by clients and never carries the query string itself.
   */
  queryStrategy?: CommerceQueryStrategy;
  /** Quality-tune diagnostics (never required by clients). */
  qualityTune?: {
    fallbackUsed: boolean;
    productsBeforeDedupe: number;
    productsAfterDedupe: number;
    categoryMismatchRemovals: number;
    identityKeyTypesUsed: string[];
    productsBeforeFilter?: number;
    retailerCount?: number;
  };
};

// ── Constants ────────────────────────────────────────────────────────────────

// Generic words that weaken a query when they dominate and no concrete signal
// (brand, color, material, distinctive detail) is present.
const GENERIC_WORDS = new Set([
  'stylish',
  'cute',
  'nice',
  'fashion',
  'outfit',
  'clothes',
  'top',
  'bottom',
  'shirt',
  'pants',
  'dress',
  'shoes',
  'bag',
  'item',
  'thing',
  'look',
  'casual',
  'trendy',
  'modern',
  'chic',
  'elegant',
  'classic',
  'simple',
  'basic',
  'versatile',
  'comfortable',
  'pretty',
  'beautiful',
  'gorgeous',
  'lovely',
  'cool',
  'awesome',
  'amazing',
  'perfect',
  'ideal',
  'great',
  'good',
  'best',
  'popular',
  'new',
  'latest',
  'designer',
  'luxury',
  'premium',
  'high',
  'quality',
  'vintage',
  'retro',
  'contemporary',
]);

const FILLER_WORDS = new Set([
  'with', 'and', 'the', 'a', 'an', 'of', 'for', 'featuring', 'some', 'plus', 'in', 'to', 'on', 'at', 'by',
]);

const TRACKING_PARAMS = new Set([
  'ref',
  'source',
  'affiliate_id',
  'irclickid',
  'clickid',
  'campaign',
  'gclid',
  'fbclid',
  'msclkid',
  'mc_eid',
  'mc_cid',
  '_hsenc',
  '_hsmi',
]);

const MAX_QUERY_LEN = 200;
const MAX_RESULTS = 10;

// ── Phase 3: discovery/enrichment orchestration bounds ─────────────────────
//
// One explicit outer deadline for the whole discovery fan-out, matching the
// existing shoppingProvider.ts per-provider timeout (4.5s) rather than
// inventing a new budget. Providers that do not answer in time are dropped
// (partial-result salvage), never awaited past the deadline.
const GLOBAL_DISCOVERY_DEADLINE_MS = 4_500;
// Enrichment is a second network hop per candidate — bounded intentionally so
// a large discovery pool cannot fan out into an unbounded number of extra
// requests. Enrichment only runs for candidates that already resolved to the
// matching retailer's domain.
const MAX_KICKSCREW_ENRICH = 2;

const SNEAKER_KEYWORDS = new Set([
  'sneaker',
  'sneakers',
  'trainer',
  'trainers',
  'running shoe',
  'running shoes',
  'basketball shoe',
  'basketball shoes',
  'tennis shoe',
  'tennis shoes',
  'skate shoe',
  'skate shoes',
  'athletic shoe',
  'athletic shoes',
  'high-top',
  'high top',
  'low-top',
  'low top',
  'mid-top',
  'mid top',
  'retro sneaker',
  'retro sneakers',
]);

const SNEAKER_BRANDS = [
  'nike',
  'jordan',
  'air jordan',
  'adidas',
  'yeezy',
  'new balance',
  'asics',
  'puma',
  'converse',
  'reebok',
  'vans',
  'saucony',
  'on running',
  'hoka',
  'hoka one one',
  'salomon',
  'brooks',
];

const SNEAKER_MODELS = [
  'air force',
  'air force 1',
  'af1',
  'dunk',
  'dunk low',
  'dunk high',
  'air max',
  'jordan 1',
  'jordan 3',
  'jordan 4',
  'jordan 11',
  'aj1',
  'aj3',
  'aj4',
  'aj11',
  'samba',
  'gazelle',
  'campus',
  'forum',
  'superstar',
  'ultraboost',
  'yeezy 350',
  'yeezy 500',
  'yeezy 700',
  'yeezy slide',
  '990',
  '991',
  '992',
  '993',
  '327',
  '550',
  '574',
  'gel-kayano',
  'gel kayano',
  'gel-lyte',
  'gel lyte',
  'gt-2160',
  'gt 2160',
  'chuck taylor',
  'chuck 70',
  'one star',
  'old skool',
  'sk8-hi',
  'sk8 hi',
  'authentic',
  'eras',
  'club c',
  'classic leather',
  'question mid',
  'kamikaze',
  'hurricane',
  'shadow 6000',
  'xt-6',
  'xt 6',
  'speedcross',
  'ghost',
  'glycerin'
];

const NON_SNEAKER_FOOTWEAR = new Set([
  'boot',
  'boots',
  'ankle boot',
  'ankle boots',
  'chelsea boot',
  'chelsea boots',
  'hiking boot',
  'hiking boots',
  'sandal',
  'sandals',
  'slide',
  'slides',
  'flip-flop',
  'flip-flops',
  'flip flop',
  'flip flops',
  'dress shoe',
  'dress shoes',
  'oxford',
  'oxfords',
  'loafer',
  'loafers',
  'heel',
  'heels',
  'pump',
  'pumps',
  'ballet flat',
  'ballet flats',
  'slipper',
  'slippers',
  'moccasin',
  'moccasins',
  'wedge',
  'wedges',
  'espadrille',
  'espadrilles',
]);

// ── Helpers ──────────────────────────────────────────────────────────────────

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function collapseSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function usableField(v: unknown): string {
  const s = str(v);
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'unknown' || low === 'n/a' || low === 'none' || low === 'null') return '';
  return s;
}

export function isNonFashionIdentification(
  identification: Record<string, unknown> | undefined,
): boolean {
  if (!identification) return false;
  if (identification.non_fashion === true) return true;
  const itemType = str(identification.item_type).toLowerCase();
  if (itemType === 'non_fashion' || itemType === 'non-fashion') return true;
  return false;
}

/**
 * Normalize a product URL for deduplication.
 * Strips common tracking params including utm_*, ref, source, affiliate_id,
 * irclickid, clickid, and campaign in addition to the params handled by the
 * underlying shopping provider.
 */
export function normalizeProductUrl(url: unknown): string | undefined {
  const firstPass = normalizeShoppingUrl(url);
  if (!firstPass) return undefined;
  try {
    const parsed = new URL(firstPass);
    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (TRACKING_PARAMS.has(lower) || lower.startsWith('utm_')) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return firstPass;
  }
}

/**
 * Build a commerce-grade query from Gemini image output.
 *
 * Priority:
 *   1. searchQueries[0]
 *   2. brand_guess
 *   3. visible_brand_text
 *   4. brand (from attributes)
 *   5. item_type
 *   6. category (from attributes)
 *   7. subtype
 *   8. primary_color
 *   9. color (from attributes)
 *   10. material_estimate
 *   11. material (from attributes)
 *   12. silhouette
 *   13. style_tags
 */
export function buildScanCommerceQuery(input: ScanCommerceInput): string {
  const identification = input.identification || {};
  const attributes = input.attributes || {};

  const searchQueries = Array.isArray(input.searchQueries)
    ? input.searchQueries
    : Array.isArray(identification.search_queries)
    ? (identification.search_queries as unknown[])
    : [];
  const firstQuery = usableField(searchQueries[0]);
  if (firstQuery) return cleanQuery(firstQuery);

  const brand =
    usableField(identification.brand_guess) ||
    usableField(identification.visible_brand_text) ||
    usableField(attributes.brand);

  const category =
    usableField(identification.item_type) ||
    usableField(attributes.category) ||
    usableField(identification.subtype);

  const color =
    usableField(identification.primary_color) ||
    usableField(attributes.color) ||
    usableField((identification.secondary_colors as string[])?.[0]);

  const material =
    usableField(identification.material_estimate) || usableField(attributes.material);

  const silhouette = usableField(identification.silhouette);

  const styleTags = Array.isArray(identification.style_tags)
    ? (identification.style_tags as unknown[]).filter((x): x is string => typeof x === 'string').join(' ')
    : '';

  const structured = [brand, category, color, material, silhouette, styleTags]
    .filter(Boolean)
    .join(' ');
  if (structured.trim()) return cleanQuery(structured);

  const text = usableField(input.originalText);
  if (text) return cleanQuery(text);

  return '';
}

function cleanQuery(raw: string): string {
  const words = collapseSpaces(raw).split(' ');
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const w of words) {
    const lw = w.toLowerCase();
    if (!lw) continue;
    if (FILLER_WORDS.has(lw)) continue;
    if (seen.has(lw)) continue;
    seen.add(lw);
    kept.push(w);
  }
  return kept.join(' ').slice(0, MAX_QUERY_LEN);
}

/**
 * Weak-query heuristic.
 * A query is too weak if it is empty, shorter than 3 characters, has fewer
 * than 3 meaningful words with no brand signal, or is mostly generic words.
 */
/**
 * The canonical categories `normalizeCategory` resolves a garment noun to.
 * Anything it echoes back unchanged (a colour, an adjective, a brand) is not
 * a garment. Single source of truth: this set is exactly the return vocabulary
 * of `normalizeCategory` in _shared/scanHelpers.ts, so a taxonomy addition
 * there is picked up here without a second list to maintain.
 */
const CANONICAL_GARMENT_CATEGORIES: ReadonlySet<string> = new Set([
  'blazer', 'outerwear', 'dress', 'pants', 'top', 'footwear', 'bag', 'accessory',
]);

/**
 * Garment nouns `normalizeCategory` does not resolve to a canonical category.
 *
 * SCAN-007: the shared taxonomy in _shared/scanHelpers.ts has no mapping for
 * skirt, jumpsuit, romper, vest, swimsuit, socks, tights, overalls or suit,
 * among others. Extending it is a cross-feature change — TextScan, Elise,
 * closet intake and catalog retrieval all read the same function — so it is
 * recorded for owner decision rather than made here.
 *
 * This set exists ONLY to keep the weak-query gate from rejecting real
 * garments while that gap stands. It is a retrievability test, not a
 * taxonomy: nothing downstream reads it, it never labels a garment, and it
 * never selects a query template or a catalog category.
 */
const UNMAPPED_GARMENT_NOUNS: ReadonlySet<string> = new Set([
  'skirt', 'skirts', 'romper', 'rompers', 'jumpsuit', 'jumpsuits', 'bodysuit', 'bodysuits',
  'vest', 'vests', 'waistcoat', 'waistcoats', 'kimono', 'kimonos', 'poncho', 'ponchos',
  'swimsuit', 'swimsuits', 'bikini', 'bikinis', 'lingerie', 'socks', 'tights',
  'mules', 'clogs', 'espadrilles', 'overalls', 'dungarees', 'cape', 'capes',
  'shawl', 'shawls', 'turtleneck', 'turtlenecks', 'camisole', 'camisoles',
  'eyewear', 'glasses', 'headband', 'headbands', 'bowtie', 'bowties',
  'suit', 'suits', 'tuxedo', 'tuxedos',
  'sweatshirt', 'sweatshirts', 'crewneck', 'henley', 'tunic', 'tunics', 'jersey', 'corset', 'corsets',
  'kurta', 'kaftan', 'caftan', 'sari', 'saree', 'kilt', 'kilts', 'skort', 'skorts', 'capris', 'shacket',
  'slippers', 'slides', 'flip-flops', 'moccasins', 'brogues', 'stilettos', 'wedges',
  'eyeglasses', 'fedora', 'beret', 'headscarf', 'bandana', 'necktie', 'neckties', 'cufflinks', 'brooch',
  'wristwatch',
]);

/** True when a single query token names a garment in the project's taxonomy. */
function isGarmentNoun(word: string): boolean {
  const lower = word.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!lower) return false;
  if (CANONICAL_GARMENT_CATEGORIES.has(normalizeCategory(lower))) return true;
  return UNMAPPED_GARMENT_NOUNS.has(lower);
}

export function isWeakQuery(query: string): boolean {
  const cleaned = cleanQuery(query);
  if (!cleaned) return true;
  if (cleaned.length < 3) return true;

  const words = cleaned.split(' ').filter(Boolean);
  const meaningful = words.filter((w) => !GENERIC_WORDS.has(w.toLowerCase()));

  if (meaningful.length < 3) {
    // A concrete term + a named garment is enough to be meaningful even with
    // <3 words: "white hoodie", "blue jeans", "brown loafers" are perfectly
    // retrievable commerce queries.
    //
    // SCAN-006: this used to test the garment with a seven-token allowlist
    // (polo / blazer / handbag / sneakers / coat / dress / trench), so every
    // other category — hoodie, jeans, t-shirt, bag, boots, skirt, scarf,
    // sunglasses — was rejected here, before any provider call, and the
    // client rendered that as "No strong shopping match found." Measured live
    // over the repo's QA fixtures, 6 of 13 detected garments (46%) were lost
    // this way. It bites hardest on the multi-item detection path, whose
    // candidates carry only item_type + subtype + primary_color and so very
    // often produce exactly two meaningful words.
    //
    // The vocabulary is now the project's own taxonomy rather than a
    // hand-written list. The gate itself is unchanged: an all-generic query
    // ("stylish outfit") and a query naming no garment ("black navy") are
    // rejected exactly as before.
    if (meaningful.length === 0) return true;
    return !words.some(isGarmentNoun);
  }

  const genericCount = words.length - meaningful.length;
  const mostlyGeneric = genericCount > 0 && genericCount / words.length > 0.5;
  if (!mostlyGeneric) return false;

  // Even if mostly generic, keep the query if there are enough concrete tokens.
  return meaningful.length < 4;
}

/**
 * Determine whether the scanned item is likely a sneaker/streetwear footwear
 * item that should route to KicksCrew first.
 *
 * Rules:
 *   - Explicit non-sneaker footwear categories block KicksCrew unless a strong
 *     sneaker model signal is also present.
 *   - Sneaker-specific keywords or models trigger KicksCrew.
 *   - A sneaker brand paired with a footwear/sneaker context triggers KicksCrew.
 *   - The word "shoe" alone is not enough; it needs a sneaker keyword, model,
 *     or sneaker brand.
 */
export function isSneakerIdentification(
  identification: Record<string, unknown> | undefined,
  attributes: Record<string, unknown> | undefined,
  searchQueries?: string[],
  originalText?: string,
): boolean {
  if (!identification) identification = {};
  if (!attributes) attributes = {};

  const corpusParts: string[] = [];
  corpusParts.push(str(identification.item_type));
  corpusParts.push(str(identification.itemType));
  corpusParts.push(str(identification.category));
  corpusParts.push(str(attributes.category));
  corpusParts.push(str(identification.subtype));
  corpusParts.push(str(identification.brand_guess));
  corpusParts.push(str(identification.brand));
  corpusParts.push(str(attributes.brand));
  corpusParts.push(str(identification.visible_brand_text));
  corpusParts.push(str(identification.material_estimate));
  corpusParts.push(str(attributes.material));
  corpusParts.push(str(identification.silhouette));
  corpusParts.push(str(attributes.style));
  corpusParts.push(str(originalText));

  if (Array.isArray(identification.style_tags)) {
    for (const t of identification.style_tags as unknown[]) {
      corpusParts.push(str(t));
    }
  }
  if (Array.isArray(attributes.styleTags)) {
    for (const t of attributes.styleTags as unknown[]) {
      corpusParts.push(str(t));
    }
  }

  const queryList = Array.isArray(searchQueries)
    ? searchQueries
    : Array.isArray(identification.search_queries)
    ? (identification.search_queries as unknown[])
    : [];
  for (const q of queryList) corpusParts.push(str(q));

  const corpus = collapseSpaces(corpusParts.join(' ')).toLowerCase();
  if (!corpus) return false;

  const hasSneakerKeyword = Array.from(SNEAKER_KEYWORDS).some((kw) => corpus.includes(kw));
  const hasSneakerModel = SNEAKER_MODELS.some((m) => corpus.includes(m));
  const hasSneakerBrand = SNEAKER_BRANDS.some((b) => corpus.includes(b));

  const explicitNonSneaker = Array.from(NON_SNEAKER_FOOTWEAR).some((cat) => corpus.includes(cat));

  // Strong model signal overrides an otherwise non-sneaker footwear word.
  if (explicitNonSneaker && !hasSneakerModel && !hasSneakerKeyword) return false;

  if (hasSneakerKeyword) return true;
  if (hasSneakerModel) return true;

  // "shoe" alone is not enough; require a sneaker brand plus a footwear word.
  if (hasSneakerBrand && (corpus.includes('sneaker') || corpus.includes('shoe') || corpus.includes('trainer'))) {
    return true;
  }

  // Brand + model already handled above via hasSneakerModel; brand + a generic
  // footwear word without sneaker context is not sufficient.
  return false;
}

// ── Safe logging ─────────────────────────────────────────────────────────────

function logCommerce(
  provider: string,
  latencyMs: number,
  count: number,
  catalogCount: number,
  errorType?: string,
): void {
  console.log(
    '[CommerceRouter] provider=%s latencyMs=%d count=%d catalogCount=%d error=%s',
    provider,
    latencyMs,
    count,
    catalogCount,
    errorType ?? 'none',
  );
}

// ── Provider result merging ──────────────────────────────────────────────────

function normalizeToRecommendedProduct(
  p: KicksCrewProduct | PoshmarkProduct,
  includeBrand = false,
): RecommendedProduct {
  return {
    id: p.id,
    title: p.title,
    source: p.source,
    price: p.price,
    type: p.type,
    imageUrl: p.imageUrl,
    productUrl: p.productUrl,
    commerceType: p.commerceType,
    // v124: provider brand was previously discarded at this boundary.
    ...(includeBrand && p.brand ? { brand: p.brand } : {}),
  };
}

function dedupeProductsByUrl(products: RecommendedProduct[]): RecommendedProduct[] {
  const out: RecommendedProduct[] = [];
  const seen = new Set<string>();
  for (const p of products) {
    const normalized = normalizeProductUrl(p.productUrl);
    if (normalized) {
      if (seen.has(normalized)) continue;
      seen.add(normalized);
    }
    out.push(p);
  }
  return out;
}

// ── Phase 3: bounded parallel discovery + URL-driven enrichment ────────────

/**
 * Races a promise against a shared deadline instead of rejecting on timeout,
 * so a slow discovery provider degrades to "no result" rather than failing
 * the whole fan-out — partial-result salvage, not an error path.
 */
function withDeadline<T>(promise: Promise<T>, timeoutMs: number, onTimeout: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(onTimeout), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(onTimeout);
      },
    );
  });
}

/**
 * Enrich the bounded subset of a candidate pool whose productUrl already
 * resolves to the given retailer's domain. Returns the pool with matching
 * entries replaced by their enriched version when enrichment succeeds;
 * candidates that fail enrichment (or were never attempted, past the bound)
 * are left exactly as discovered — enrichment can only improve a candidate,
 * never remove one.
 */
async function enrichDiscoveredUrls(
  pool: RecommendedProduct[],
  opts: {
    matchesDomain: (url: string | undefined) => boolean;
    enrich: (url: string) => Promise<{ product: { productUrl: string } & Partial<RecommendedProduct> | null }>;
    cap: number;
    includeBrand: boolean;
  },
): Promise<RecommendedProduct[]> {
  const candidates = pool.filter((p) => opts.matchesDomain(p.productUrl)).slice(0, opts.cap);
  if (candidates.length === 0) return pool;

  const results = await Promise.allSettled(
    candidates.map((c) => opts.enrich(c.productUrl as string)),
  );

  const enrichedByUrl = new Map<string, RecommendedProduct>();
  for (const result of results) {
    if (result.status !== 'fulfilled' || !result.value.product) continue;
    const p = result.value.product as unknown as KicksCrewProduct;
    enrichedByUrl.set(p.productUrl.toLowerCase(), normalizeToRecommendedProduct(p, opts.includeBrand));
  }
  if (enrichedByUrl.size === 0) return pool;

  return pool.map((p) => {
    const key = (p.productUrl || '').toLowerCase();
    return enrichedByUrl.get(key) ?? p;
  });
}

// ── Shared query resolution (v127) ──────────────────────────────────────────

type ResolvedCommerceQueries = {
  qualityEnabled: boolean;
  identityEnabled: boolean;
  relevanceOpts: CommerceRelevanceOptions | undefined;
  query: string;
  fallbackQuery: string;
  queryStrategy: CommerceQueryStrategy | undefined;
};

/**
 * Build the commerce queries for a request.
 *
 * Extracted verbatim from the Phase 3 inline block so the fast path and the
 * legacy path cannot drift into two different query builders. The v125
 * construction it delegates to is unchanged — this only decides which options
 * to pass, exactly as before.
 */
function resolveCommerceQueries(input: ScanCommerceInput): ResolvedCommerceQueries {
  const qualityEnabled = isQualityTuneEnabled();
  const identityEnabled = input.commerceIdentityEnabled === true;
  const retrievalEnabled = input.commerceRetrievalEnabled === true;
  const relevanceOpts: CommerceRelevanceOptions | undefined =
    input.relevanceEnabled && input.relevanceRoute
      ? {
        enabled: true,
        categoryRoute: input.relevanceRoute,
        qualityBand: input.qualityBand,
        ...(identityEnabled && input.commerceIdentity
          ? { commerceIdentity: input.commerceIdentity }
          : {}),
      }
      : undefined;

  let query = '';
  let fallbackQuery = '';
  let queryStrategy: CommerceQueryStrategy | undefined;

  if (qualityEnabled) {
    if (input.disableQualityFallback) {
      // Forced single fallback attempt — use provided query only.
      const forced = Array.isArray(input.searchQueries) && typeof input.searchQueries[0] === 'string'
        ? input.searchQueries[0].trim()
        : '';
      query = forced || buildScanCommerceQuery(input);
    } else {
      const weighted = buildWeightedCommerceQueries({
        identification: input.identification,
        attributes: input.attributes,
        searchQueries: input.searchQueries,
        originalText: input.originalText,
        ...(input.qualityDetailLevel
          ? {
            detailLevel: input.qualityDetailLevel,
            materialAllowed: input.materialAllowed,
            brandAllowed: input.brandAllowed,
          }
          : {}),
        ...(relevanceOpts
          ? {
            relevanceRoute: relevanceOpts.categoryRoute,
            qualityBand: relevanceOpts.qualityBand,
            materialAllowed: input.materialAllowed,
            brandAllowed: input.brandAllowed,
            detailLevel: input.qualityDetailLevel,
          }
          : {}),
        ...(retrievalEnabled && input.commerceIdentity
          ? { commerceIdentity: input.commerceIdentity }
          : {}),
      });
      query = weighted.primary;
      fallbackQuery = weighted.fallback;
      queryStrategy = weighted.strategy;
    }
  } else {
    query = buildScanCommerceQuery(input);
  }

  // The lists above cannot name every garment. When a query already carries the
  // identified name, adding the category makes it searchable; dropping it would
  // tell the customer nothing matched for a search that never ran.
  const name = str(input.identification?.subtype).toLowerCase();
  if (name && query.toLowerCase().includes(name) && isWeakQuery(query)) {
    query = cleanQuery(`${query} ${str(input.identification?.item_type)}`);
  }

  return { qualityEnabled, identityEnabled, relevanceOpts, query, fallbackQuery, queryStrategy };
}

// ── v127: fast commerce path + deferred enrichment ──────────────────────────

export type FastCommerceMarketContext = {
  locale?: string | null;
  currency?: string | null;
  country?: string | null;
};

export type EnrichmentCandidate = {
  productUrl: string;
  retailer: 'kickscrew';
};

export type ProviderTiming = {
  provider: string;
  durationMs: number | null;
  resultCount: number;
  outcome: 'success' | 'zero_result' | 'timeout' | 'disabled' | 'no_key' | 'error';
};

export type FastCommerceResult = {
  products: RecommendedProduct[];
  provider: ScanCommerceProvider;
  providersTried: string[];
  query: string;
  count: number;
  errorType?: string;
  queryStrategy?: CommerceQueryStrategy;
  /** v127 funnel diagnostics. Bounded values only — never a query string. */
  funnel: {
    cacheHit: boolean;
    cacheKey: string;
    cacheAgeMs: number | null;
    cacheLookupMs: number;
    discoveryMs: number;
    earlyExit: boolean;
    deadlineMs: number;
    providers: ProviderTiming[];
    salvagedFromPartial: boolean;
  };
  /** Bounded set of URLs worth a deferred enrichment hop. */
  enrichmentCandidates: EnrichmentCandidate[];
  /**
   * Filter/dedupe diagnostics — mirrors ScanCommerceResult's own
   * `qualityTune` shape so MODE A and MODE B outcome telemetry share one
   * normalized contract. Computed by the unchanged v124 filter this
   * function already runs; simply not previously surfaced to the caller.
   * Absent on a cache-hit response, since those stats were produced at
   * cache-write time and were never stored alongside the cached products.
   */
  qualityTune?: {
    fallbackUsed: boolean;
    productsBeforeDedupe: number;
    productsAfterDedupe: number;
    categoryMismatchRemovals: number;
    identityKeyTypesUsed: string[];
    productsBeforeFilter?: number;
    retailerCount?: number;
    /**
     * Accuracy-telemetry repair: the highest agreement score among ranked
     * candidates, and its deterministic band. `stats.agreementScores` is
     * already descending-order (built from `dedupedScored`, sorted by score
     * before diversity reranking touches order) — this is its first element,
     * not a new computation.
     */
    topAgreementScore?: number | null;
    topAgreementBand?: string | null;
  };
};

function providerOutcomeFor(
  errorType: string | undefined,
  count: number,
  timedOut: boolean,
): ProviderTiming['outcome'] {
  if (timedOut) return 'timeout';
  if (errorType === 'disabled') return 'disabled';
  if (errorType === 'no_key') return 'no_key';
  if (errorType === 'timeout') return 'timeout';
  if (errorType === 'no_results' || errorType === 'empty_query') return 'zero_result';
  if (errorType) return 'error';
  return count > 0 ? 'success' : 'zero_result';
}
/**
 * Whether an empty deferred-commerce shelf can benefit from an immediate user retry.
 *
 * no_results is a completed search with no acceptable offers; structural input
 * outcomes cannot change by tapping Retry. Provider/runtime failures remain retryable.
 */
const NON_RETRYABLE_EMPTY_ERROR_TYPES = new Set([
  'no_results',
  'empty_query',
  'weak_query',
  'non_fashion',
  'wrong_mode',
]);

export function isCommerceEmptyRetryable(errorType?: string): boolean {
  const normalized = typeof errorType === 'string' ? errorType.trim().toLowerCase() : '';
  return !NON_RETRYABLE_EMPTY_ERROR_TYPES.has(normalized);
}

/**
 * Fast commerce retrieval (v127).
 *
 * The first commerce shelf optimizes for time-to-first-useful-offer, not for
 * provider completeness:
 *
 *   1. A sanitized result cache is consulted before any network call.
 *   2. Discovery providers run concurrently against ONE budget, and the call
 *      returns as soon as enough rankable candidates exist.
 *   3. URL enrichment does not run here at all — it is returned as a bounded
 *      candidate list for a deferred hop, because KicksCrew (~2.6s) costs
 *      most of this entire budget.
 *
 * Ranking is untouched: the pool is handed to the same v124 filter the Phase 3
 * path uses. This function decides what we retrieve and how long we wait, never
 * what wins.
 */
export async function getFastCommerceResults(
  input: ScanCommerceInput & { market?: FastCommerceMarketContext },
): Promise<FastCommerceResult> {
  const started = Date.now();
  const providersTried: string[] = [];
  const providers: ProviderTiming[] = [];

  const emptyFunnel = (cacheKey: string) => ({
    cacheHit: false,
    cacheKey,
    cacheAgeMs: null,
    cacheLookupMs: 0,
    discoveryMs: 0,
    earlyExit: false,
    deadlineMs: FAST_COMMERCE_DEADLINE_MS,
    providers,
    salvagedFromPartial: false,
  });

  if (input.mode !== 'image' && !(input.mode === 'text' && input.allowTextMode === true)) {
    return {
      products: [], provider: 'none', providersTried, query: '', count: 0,
      errorType: 'wrong_mode', funnel: emptyFunnel(''), enrichmentCandidates: [],
    };
  }
  if (isNonFashionIdentification(input.identification)) {
    return {
      products: [], provider: 'none', providersTried, query: '', count: 0,
      errorType: 'non_fashion', funnel: emptyFunnel(''), enrichmentCandidates: [],
    };
  }

  const resolved = resolveCommerceQueries(input);
  const query = resolved.query;
  const expansion: Expansion | undefined = input.expansion ? {
    ...input.expansion,
    merge: (primary, additional, limit) => input.expansion!.merge(primary, additional, limit, resolved.relevanceOpts),
  } : undefined;

  if (!query || isWeakQuery(query)) {
    return {
      products: [], provider: 'none', providersTried, query, count: 0,
      errorType: 'weak_query', funnel: emptyFunnel(''), enrichmentCandidates: [],
      ...(resolved.queryStrategy ? { queryStrategy: resolved.queryStrategy } : {}),
    };
  }

  // ── 1. Cache ──────────────────────────────────────────────────────────────
  const id = (input.identification || {}) as Record<string, unknown>;
  const identity = input.commerceIdentity;
  const cacheKeyInput: CommerceCacheKeyInput = {
    category: usableField(id.item_type),
    subtype: usableField(id.subtype),
    // Only evidence v124 graded usable may key the cache — a weak guess must
    // not fragment it, exactly as it must not reach a provider query.
    brand: identity && (identity.brandGrade === 'verified' || identity.brandGrade === 'plausible')
      ? identity.brand
      : null,
    exactItemHypothesis:
      identity && (identity.exactMatchGrade === 'verified' || identity.exactMatchGrade === 'plausible')
        ? identity.exactItemHypothesis
        : null,
    queryFingerprint: fingerprintQuery(query),
    locale: input.market?.locale ?? null,
    currency: input.market?.currency ?? null,
    country: input.market?.country ?? null,
  };
  // VRI-03 cohorts must never read or write a non-cohort shelf (or vice versa).
  const cacheKey = buildCommerceCacheKey(cacheKeyInput) + vri03CacheSuffix(input.vri03);
  const cacheStarted = Date.now();
  const lookup = input.expansion ? { hit: false, entry: null, ageMs: null } : commerceCacheGet(cacheKey);
  const cacheLookupMs = Date.now() - cacheStarted;

  if (lookup.hit && lookup.entry) {
    const cachedProducts = lookup.entry.products;
    return {
      products: cachedProducts,
      provider: cachedProducts.length > 0 ? labelCachedProvider(cachedProducts[0]) : 'none',
      providersTried: lookup.entry.providersTried,
      query,
      count: cachedProducts.length,
      ...(resolved.queryStrategy ? { queryStrategy: resolved.queryStrategy } : {}),
      funnel: {
        cacheHit: true,
        cacheKey,
        cacheAgeMs: lookup.ageMs ?? null,
        cacheLookupMs,
        discoveryMs: 0,
        earlyExit: true,
        deadlineMs: FAST_COMMERCE_DEADLINE_MS,
        providers,
        salvagedFromPartial: false,
      },
      enrichmentCandidates: selectEnrichmentCandidates(cachedProducts, input),
    };
  }

  // ── 2. Bounded parallel discovery ─────────────────────────────────────────
  const limit = Math.max(1, Math.min(10, input.limit ?? 8));
  const discoveryStarted = Date.now();
  const remaining = () => Math.max(0, FAST_COMMERCE_DEADLINE_MS - (Date.now() - started));
  // Invariant: no provider may be handed a deadline longer than the budget that
  // remains for the whole fan-out.
  const perProviderMs = providerDeadlineMs(remaining(), FAST_COMMERCE_DEADLINE_MS);
  // The calls below may outlive the first-paint deadline only by the empty-shelf
  // grace, and are only waited for while there is nothing to show.
  const providerCallMs = perProviderMs + EMPTY_SHELF_GRACE_MS;

  providersTried.push('serper');
  const outcome = await collectBounded<
    { kind: 'shopping'; value: Awaited<ReturnType<typeof getShoppingResults>> } |
    { kind: 'poshmark'; value: Awaited<ReturnType<typeof searchPoshmarkProducts>> }
  >(
    [
      {
        key: 'shopping',
        promise: getShoppingResults({ query, limit, timeoutMs: providerCallMs, ...(expansion ? { expansion, signal: input.signal } : {}) })
          .then((value) => ({ kind: 'shopping' as const, value })),
        onTimeout: {
          kind: 'shopping',
          value: { products: [], provider: 'none' as const, query, errorType: 'timeout' },
        },
      },
      {
        key: 'poshmark',
        // Poshmark ranged to 13.9s in Phase 3 measurement. It runs in parallel
        // and is accepted when it is quick; it can never make the shelf wait.
        promise: searchPoshmarkProducts(query, { limit, timeoutMs: providerCallMs })
          .then((value) => ({ kind: 'poshmark' as const, value })),
        onTimeout: {
          kind: 'poshmark',
          value: { products: [], provider: 'poshmark' as const, query, errorType: 'timeout' },
        },
      },
    ],
    {
      deadlineMs: perProviderMs,
      graceMs: EMPTY_SHELF_GRACE_MS,
      hasUsable: (settled) => settled.some((s) =>
        s.value.products.some((p) => hasValidPurchaseUrl(p) && hasUsableImage(p))
      ),
      // Counts candidates that can survive filterAndDedupeProducts' first
      // structural gate (valid purchase URL + usable image), not raw provider
      // counts. Raw counts let 3 candidates that are ALL later rejected
      // (missing image, invalid/demo URL) close this gate early — abandoning
      // a still-running provider that might have supplied the only real
      // offers, and returning an empty final shelf despite "enough" raw
      // candidates having arrived. This does not run the full filter (no
      // category-match, no dedup): that needs the identification/relevance
      // route this closure doesn't have, and would make an early-exit check
      // itself the expensive thing it exists to avoid.
      isSufficient: (settled) => {
        let usable = 0;
        for (const s of settled) {
          for (const p of s.value.products) {
            if (hasValidPurchaseUrl(p) && hasUsableImage(p)) usable += 1;
          }
        }
        return usable >= FAST_COMMERCE_SUFFICIENT_RESULTS;
      },
    },
  );
  const discoveryMs = Date.now() - discoveryStarted;

  const shoppingSettled = (outcome.values.get('shopping') as { kind: 'shopping'; value: Awaited<ReturnType<typeof getShoppingResults>> }).value;
  const poshmarkSettled = (outcome.values.get('poshmark') as { kind: 'poshmark'; value: Awaited<ReturnType<typeof searchPoshmarkProducts>> }).value;

  providers.push({
    provider: shoppingSettled.provider === 'brave' ? 'brave' : 'serper',
    durationMs: outcome.durationsMs.get('shopping') ?? null,
    resultCount: shoppingSettled.products.length,
    outcome: providerOutcomeFor(
      shoppingSettled.errorType,
      shoppingSettled.products.length,
      outcome.timedOutKeys.includes('shopping'),
    ),
  });
  providers.push({
    provider: 'poshmark',
    durationMs: outcome.durationsMs.get('poshmark') ?? null,
    resultCount: poshmarkSettled.products.length,
    outcome: providerOutcomeFor(
      poshmarkSettled.errorType,
      poshmarkSettled.products.length,
      outcome.timedOutKeys.includes('poshmark'),
    ),
  });

  const shoppingProviderLabel: ScanCommerceProvider = shoppingSettled.provider === 'brave'
    ? 'brave'
    : shoppingSettled.provider === 'serper'
    ? 'serper'
    : 'none';
  if (shoppingProviderLabel === 'brave') providersTried.push('brave');
  if (poshmarkSettled.errorType !== 'disabled' && poshmarkSettled.errorType !== 'no_key') {
    providersTried.push('poshmark');
  }

  const poshmarkProducts = poshmarkSettled.products.map((p) =>
    normalizeToRecommendedProduct(p, resolved.identityEnabled)
  );
  let pool = dedupeProductsByUrl([...shoppingSettled.products, ...poshmarkProducts]);
  const vri03 = input.vri03;

  // ── 3. Unchanged v124 ranking ─────────────────────────────────────────────
  // VRI-03 H4 (default OFF): score the whole bounded pool (≤ 2 providers ×
  // limit) BEFORE truncating, instead of cutting to 10 in provider order first.
  let merged = vri03?.h4 ? pool : pool.slice(0, MAX_RESULTS);
  let qualityTune: FastCommerceResult['qualityTune'];
  let vri03FallbackUsed = false;
  if (resolved.qualityEnabled) {
    let filtered = filterAndDedupeProducts(
      merged,
      input.identification || {},
      resolved.relevanceOpts,
    );
    merged = filtered.products.slice(0, MAX_RESULTS);

    // VRI-03 H3 (default OFF): the fast path used to compute a fallback query
    // and never send it. On a thin shelf, send exactly ONE fallback query to
    // the primary shopping provider, bounded by what remains of the existing
    // fast-path deadline. Products still come only from the provider.
    if (vri03?.h3 && merged.length < QUALITY_TUNE_MIN_VALID_PRODUCTS && remaining() >= VRI03_MIN_FALLBACK_BUDGET_MS) {
      const choice = chooseVri03FallbackQuery({
        primary: query,
        searchQueries: Array.isArray(input.identification?.search_queries)
          ? input.identification.search_queries as unknown[]
          : input.searchQueries,
        computedFallback: resolved.fallbackQuery,
        isWeak: isWeakQuery,
      });
      if (choice) {
        const fbBudget = providerDeadlineMs(remaining(), FAST_COMMERCE_DEADLINE_MS);
        providersTried.push('serper');
        const fbStarted = Date.now();
        const fb = await withDeadline(
          getShoppingResults({ query: choice.query, limit, timeoutMs: fbBudget }),
          fbBudget,
          { products: [], provider: 'none' as const, query: choice.query, errorType: 'timeout' },
        );
        providers.push({
          provider: 'serper',
          durationMs: Date.now() - fbStarted,
          resultCount: fb.products.length,
          outcome: providerOutcomeFor(fb.errorType, fb.products.length, fb.errorType === 'timeout'),
        });
        if (fb.products.length > 0) {
          vri03FallbackUsed = true;
          // Without H4, keep the primary's original top-10 window and add the
          // fallback's results to it; with H4, score everything retrieved.
          const rescoring = vri03.h4
            ? dedupeProductsByUrl([...pool, ...fb.products])
            : dedupeProductsByUrl([...pool.slice(0, MAX_RESULTS), ...fb.products]);
          pool = dedupeProductsByUrl([...pool, ...fb.products]);
          filtered = filterAndDedupeProducts(
            rescoring,
            input.identification || {},
            resolved.relevanceOpts,
          );
          merged = filtered.products.slice(0, MAX_RESULTS);
        }
        console.log(
          '[scan-identify] vri03_fallback source=%s sent=true results=%d shelf=%d durationMs=%d',
          choice.source, fb.products.length, merged.length, Date.now() - fbStarted,
        );
      }
    }

    const topScore = filtered.stats.agreementScores?.[0];
    qualityTune = {
      fallbackUsed: vri03FallbackUsed,
      productsBeforeDedupe: filtered.stats.productsBeforeDedupe,
      productsAfterDedupe: filtered.stats.productsAfterDedupe,
      categoryMismatchRemovals: filtered.stats.categoryMismatchRemovals,
      identityKeyTypesUsed: filtered.stats.identityKeyTypesUsed,
      productsBeforeFilter: filtered.stats.productsBeforeFilter,
      retailerCount: filtered.stats.retailerCount,
      topAgreementScore: typeof topScore === 'number' ? topScore : null,
      topAgreementBand: typeof topScore === 'number' ? agreementBandFromScore(topScore) : null,
    };
  }

  const discoveryErrorType = shoppingSettled.errorType ?? poshmarkSettled.errorType;
  // A provider can report a configuration/status error while another provider
  // returned real candidates that the quality/relevance filter rejected. Once
  // retrieval produced candidates and the governed filter reduced them to zero,
  // the user-facing truth is a completed empty search (no_results), not the
  // incidental status of whichever provider supplied the first error string.
  const allDiscoveredCandidatesFiltered =
    merged.length === 0 && pool.length > 0;
  const finalErrorType = merged.length > 0
    ? undefined
    : allDiscoveredCandidatesFiltered
      ? 'no_results'
      : (discoveryErrorType ?? 'no_results');
  const provider: ScanCommerceProvider = merged.length > 0
    ? labelCachedProvider(merged[0], shoppingProviderLabel)
    : 'none';

  if (merged.length > 0) {
    if (!input.expansion) commerceCacheSet(cacheKey, { products: merged, query, providersTried });
  }

  return {
    products: merged,
    provider,
    providersTried,
    query,
    count: merged.length,
    errorType: finalErrorType,
    ...(resolved.queryStrategy ? { queryStrategy: resolved.queryStrategy } : {}),
    funnel: {
      cacheHit: false,
      cacheKey,
      cacheAgeMs: null,
      cacheLookupMs,
      discoveryMs,
      earlyExit: outcome.earlyExit,
      deadlineMs: perProviderMs,
      providers,
      // A straggler was dropped but the shelf still has offers — the defining
      // partial-salvage case.
      salvagedFromPartial: outcome.timedOutKeys.length > 0 && merged.length > 0,
    },
    enrichmentCandidates: selectEnrichmentCandidates(merged, input),
    ...(qualityTune ? { qualityTune } : {}),
  };
}

function labelCachedProvider(
  p: RecommendedProduct,
  shoppingLabel: ScanCommerceProvider = 'serper',
): ScanCommerceProvider {
  if (p.source === 'KicksCrew') return 'kickscrew';
  if (p.source === 'Poshmark') return 'poshmark';
  return shoppingLabel;
}

/**
 * Bounded set of offers the user can already see that are worth a second hop.
 *
 * Selection is by retailer domain only — the same rule Phase 3 used to decide
 * enrichment eligibility — so this cannot become a back door for provider
 * preference. The KicksCrew sneaker gate is applied here unchanged.
 */
export function selectEnrichmentCandidates(
  products: RecommendedProduct[],
  input: Pick<ScanCommerceInput, 'identification' | 'attributes' | 'searchQueries' | 'originalText'>,
): EnrichmentCandidate[] {
  const out: EnrichmentCandidate[] = [];
  const isSneaker = isSneakerIdentification(
    input.identification,
    input.attributes,
    input.searchQueries,
    input.originalText,
  );
  if (isSneaker) {
    for (const p of products) {
      if (out.length >= MAX_ENRICHMENT_CANDIDATES) break;
      if (isKicksCrewProductUrl(p.productUrl)) {
        out.push({ productUrl: p.productUrl as string, retailer: 'kickscrew' });
      }
    }
  }
  return out.slice(0, MAX_ENRICHMENT_CANDIDATES);
}

export type EnrichmentResult = {
  products: RecommendedProduct[];
  attempted: number;
  succeeded: number;
  durationMs: number;
  providers: ProviderTiming[];
};

/**
 * Deferred URL enrichment (v127).
 *
 * Runs against offers the user can already see. Merges richer fields into the
 * existing offer by URL identity, so an enriched result replaces its own
 * discovery record rather than appearing as a second product — the caller can
 * apply the returned list wholesale without deduping again.
 */
export async function enrichCommerceOffers(
  products: RecommendedProduct[],
  candidates: EnrichmentCandidate[],
  opts?: { includeBrand?: boolean; deadlineMs?: number },
): Promise<EnrichmentResult> {
  const started = Date.now();
  const providers: ProviderTiming[] = [];
  const bounded = candidates.slice(0, MAX_ENRICHMENT_CANDIDATES);

  if (bounded.length === 0) {
    return { products, attempted: 0, succeeded: 0, durationMs: 0, providers };
  }

  const deadlineMs = Math.max(0, opts?.deadlineMs ?? ENRICHMENT_DEADLINE_MS);
  const outcome = await collectBounded<{ url: string; product: RecommendedProduct | null }>(
    bounded.map((c) => ({
      key: `${c.retailer}:${c.productUrl}`,
      promise: enrichKicksCrewProductByUrl(c.productUrl).then((r) => ({
        url: c.productUrl,
        product: r.product
          ? normalizeToRecommendedProduct(
            r.product as unknown as KicksCrewProduct,
            opts?.includeBrand === true,
          )
          : null,
      })),
      onTimeout: { url: c.productUrl, product: null },
    })),
    { deadlineMs },
  );

  const enrichedByUrl = new Map<string, RecommendedProduct>();
  for (const [key, value] of outcome.values) {
    const retailer = key.split(':')[0]!;
    const timedOut = outcome.timedOutKeys.includes(key);
    providers.push({
      provider: retailer,
      durationMs: outcome.durationsMs.get(key) ?? null,
      resultCount: value.product ? 1 : 0,
      outcome: providerOutcomeFor(undefined, value.product ? 1 : 0, timedOut),
    });
    if (value.product) {
      enrichedByUrl.set(value.url.toLowerCase(), value.product);
    }
  }

  const merged = enrichedByUrl.size === 0
    ? products
    : products.map((p) => enrichedByUrl.get((p.productUrl || '').toLowerCase()) ?? p);

  return {
    products: merged,
    attempted: bounded.length,
    succeeded: enrichedByUrl.size,
    durationMs: Date.now() - started,
    providers,
  };
}

// ── Public entry point ───────────────────────────────────────────────────────

/**
 * Get live commerce results for a camera scan.
 *
 * Phase 3 routing:
 *   1. Serper/Brave (retailer-neutral) and Poshmark (resale) run in bounded
 *      parallel against one shared deadline. A straggler is dropped, not
 *      awaited — its results are simply absent, not an error.
 *   2. Any discovered kickscrew.com product URL is enriched via KicksCrew
 *      (bounded count, sneaker scans only — unchanged gate). It cannot
 *      discover candidates from a query; it is URL-driven enrichment only
 *      (proven live, not assumed).
 *   3. The enriched pool feeds the unchanged v124/v125 quality-tune filter,
 *      dedupe, and brand-neutral fallback-query recursion.
 *
 * Provider failures are caught and surfaced only as safe diagnostics; the scan
 * itself never fails because of commerce. No provider identity ever carries a
 * ranking bonus — v124 stays the sole relevance authority.
 */
export async function getScanCommerceResults(
  input: ScanCommerceInput,
): Promise<ScanCommerceResult> {
  const started = Date.now();
  const providersTried: string[] = [];

  if (input.mode !== 'image' && !(input.mode === 'text' && input.allowTextMode === true)) {
    return {
      products: [],
      provider: 'none',
      providersTried,
      query: '',
      count: 0,
      errorType: 'wrong_mode',
    };
  }

  if (isNonFashionIdentification(input.identification)) {
    return {
      products: [],
      provider: 'none',
      providersTried,
      query: '',
      count: 0,
      errorType: 'non_fashion',
    };
  }

  const resolved = resolveCommerceQueries(input);
  const qualityEnabled = resolved.qualityEnabled;
  const identityEnabled = resolved.identityEnabled;
  const relevanceOpts = resolved.relevanceOpts;
  const expansion: Expansion | undefined = input.expansion ? {
    ...input.expansion,
    merge: (primary, additional, limit) => input.expansion!.merge(primary, additional, limit, relevanceOpts),
  } : undefined;
  const fallbackQuery = resolved.fallbackQuery;
  let query = resolved.query;
  const queryStrategy = resolved.queryStrategy;

  if (!query || isWeakQuery(query)) {
    return {
      products: [],
      provider: 'none',
      providersTried,
      query,
      count: 0,
      errorType: 'weak_query',
      ...(queryStrategy ? { queryStrategy } : {}),
    };
  }

  const limit = Math.max(1, Math.min(10, input.limit ?? 8));
  const isSneaker = isSneakerIdentification(
    input.identification,
    input.attributes,
    input.searchQueries,
    input.originalText,
  );

  // ── 1. Bounded parallel discovery: Serper/Brave + Poshmark ──────────────────
  //
  // KicksCrew offers no keyword search (proven live — see its provider
  // file), so discovery is retailer-neutral text search only.
  // Both discovery calls race the same deadline; a straggler is dropped, not
  // awaited — partial-result salvage, not a hard failure.
  providersTried.push('serper');
  const poshmarkAttempted = { tried: false };
  const [shoppingSettled, poshmarkSettled] = await Promise.all([
    withDeadline(
      getShoppingResults({ query, limit, ...(expansion ? { expansion, signal: input.signal } : {}) }),
      GLOBAL_DISCOVERY_DEADLINE_MS,
      { products: [], provider: 'none' as const, query, errorType: 'timeout' },
    ),
    withDeadline(
      (async () => {
        poshmarkAttempted.tried = true;
        return searchPoshmarkProducts(query, { limit });
      })(),
      GLOBAL_DISCOVERY_DEADLINE_MS,
      { products: [], provider: 'poshmark' as const, query, errorType: 'timeout' },
    ),
  ]);

  const shoppingProvider: ScanCommerceProvider = shoppingSettled.provider === 'brave'
    ? 'brave'
    : shoppingSettled.provider === 'serper'
    ? 'serper'
    : 'none';
  if (shoppingProvider === 'brave') providersTried.push('brave');
  if (poshmarkAttempted.tried && poshmarkSettled.errorType !== 'disabled' && poshmarkSettled.errorType !== 'no_key') {
    providersTried.push('poshmark');
  }

  const poshmarkProducts = poshmarkSettled.products.map((p) =>
    normalizeToRecommendedProduct(p, identityEnabled)
  );

  // Priority order: retailer-neutral shopping results first, Poshmark resale
  // additive after — dedupe collapses any URL overlap.
  let pool = dedupeProductsByUrl([...shoppingSettled.products, ...poshmarkProducts]);

  // ── 2. URL-driven enrichment ─────────────────────────────────────────────
  //
  // KicksCrew cannot discover candidates from a query — it can only enrich a
  // product URL K Scan already has. Scan the discovered pool for matching-domain
  // URLs (bounded) and enrich in place; enrichment never removes a candidate,
  // it only strengthens one already present.
  //
  // KicksCrew stays sneaker-gated, exactly as before Phase 3.
  if (isSneaker) {
    const kickscrewCandidateCount = pool.filter((p) => isKicksCrewProductUrl(p.productUrl)).length;
    if (kickscrewCandidateCount > 0) providersTried.push('kickscrew');
    pool = await enrichDiscoveredUrls(pool, {
      matchesDomain: isKicksCrewProductUrl,
      enrich: enrichKicksCrewProductByUrl,
      cap: MAX_KICKSCREW_ENRICH,
      includeBrand: identityEnabled,
    });
  }

  function labelProvider(p: RecommendedProduct): ScanCommerceProvider {
    if (p.source === 'KicksCrew') return 'kickscrew';
    if (p.source === 'Poshmark') return 'poshmark';
    return shoppingProvider;
  }

  const discoveryErrorType = shoppingSettled.errorType ?? poshmarkSettled.errorType;

  let merged = pool.slice(0, MAX_RESULTS);
  let provider: ScanCommerceProvider = merged.length > 0 ? labelProvider(merged[0]) : 'none';

  let qualityTuneMeta: ScanCommerceResult['qualityTune'];
  let fallbackUsed = false;

  if (qualityEnabled) {
    const filtered = filterAndDedupeProducts(
      merged,
      input.identification || {},
      relevanceOpts,
    );
    merged = filtered.products.slice(0, MAX_RESULTS);
    qualityTuneMeta = {
      fallbackUsed: false,
      productsBeforeDedupe: filtered.stats.productsBeforeDedupe,
      productsAfterDedupe: filtered.stats.productsAfterDedupe,
      categoryMismatchRemovals: filtered.stats.categoryMismatchRemovals,
      identityKeyTypesUsed: filtered.stats.identityKeyTypesUsed,
      productsBeforeFilter: filtered.stats.productsBeforeFilter,
      retailerCount: filtered.stats.retailerCount,
    };

    if (
      !input.disableQualityFallback &&
      fallbackQuery &&
      fallbackQuery !== query &&
      shouldRunFallbackQuery(merged.length, QUALITY_TUNE_MIN_VALID_PRODUCTS)
    ) {
      const fallbackResult = await getScanCommerceResults({
        ...input,
        searchQueries: [fallbackQuery],
        disableQualityFallback: true,
      });
      fallbackUsed = true;
      // Prefer fallback only when it improves valid coverage; otherwise keep primary.
      if (fallbackResult.products.length > merged.length) {
        merged = fallbackResult.products;
        provider = fallbackResult.provider;
        for (const p of fallbackResult.providersTried) {
          if (!providersTried.includes(p)) providersTried.push(p);
        }
        query = fallbackQuery;
      }
      qualityTuneMeta = {
        fallbackUsed: true,
        productsBeforeDedupe: fallbackResult.qualityTune?.productsBeforeDedupe ?? qualityTuneMeta.productsBeforeDedupe,
        productsAfterDedupe: merged.length,
        categoryMismatchRemovals:
          (qualityTuneMeta.categoryMismatchRemovals || 0) +
          (fallbackResult.qualityTune?.categoryMismatchRemovals || 0),
        identityKeyTypesUsed: [
          ...new Set([
            ...(qualityTuneMeta.identityKeyTypesUsed || []),
            ...(fallbackResult.qualityTune?.identityKeyTypesUsed || []),
          ]),
        ],
      };
    } else if (qualityTuneMeta) {
      qualityTuneMeta.fallbackUsed = fallbackUsed;
    }

    provider = merged.length > 0 ? provider : 'none';
  }

  logCommerce(provider, Date.now() - started, merged.length, 0, discoveryErrorType);

  return {
    products: merged,
    provider,
    providersTried,
    query,
    count: merged.length,
    errorType: merged.length > 0 ? undefined : (discoveryErrorType ?? 'no_results'),
    ...(queryStrategy ? { queryStrategy } : {}),
    ...(qualityTuneMeta ? { qualityTune: qualityTuneMeta } : {}),
  };
}
