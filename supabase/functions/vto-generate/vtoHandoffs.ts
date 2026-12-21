/**
 * Consolidation seams, never a request deserializer. Call only inside the
 * originating actor's validated turn/session. The current backend has no
 * durable Studio ledger and cannot authenticate a client replay of that turn.
 */
import { VTO_OUTFIT_CONTRACT_VERSION, type VtoGarmentSlot as Slot } from './vtoContract.ts';
import { validateVtoOutfitShape } from './vtoOutfit.ts';
import type { VtoOutfitFeatureConfig } from './vtoFeatureControl.ts';
import { resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vtoEligibility.ts';
import { ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION } from '../stylechat-generate/eliseVtoReplacementIntent.ts';

type Item = { slot: Slot; garment: Record<string, unknown> };
type Look = {
  lookId: string;
  elevationRole: string | null;
  components: {
    role: string;
    source: string;
    candidateId: string | null;
    vtoSlot: Slot | null;
    vtoStatus: string;
  }[];
  commerceAlternatives: { cardNumber: number }[];
};

// #802: pass validateOutfitIntelligence's successful value and lookups
// bound to its same evidence sets. Never source a card from a different turn.
export function selectedLook(
  validated: {
    contractVersion: string;
    looks: Look[];
    vtoReadiness: { autoGenerate: boolean; requiresExplicitTryOn: boolean };
  },
  lookId: string,
  card: number | null,
  config: VtoOutfitFeatureConfig,
  candidate: (id: string, owned: boolean) => Item | null,
  product: (card: number, role: string) => Item | null,
) {
  if (
    !config.enabled || validated?.contractVersion !== 'elise_outfit_intelligence_v1' ||
    validated.vtoReadiness?.autoGenerate !== false || validated.vtoReadiness.requiresExplicitTryOn !== true ||
    !Array.isArray(validated.looks) || validated.looks.length > 3 || !/^outfit_[123]$/.test(lookId)
  ) return null;
  const matches = validated.looks.filter((l) => l?.lookId === lookId);
  const look = matches[0];
  if (matches.length !== 1 || !Array.isArray(look.components) || look.components.length > 6) return null;
  if (
    card !== null && (!Number.isSafeInteger(card) || card < 1 || !look.elevationRole ||
      !Array.isArray(look.commerceAlternatives) || look.commerceAlternatives.length > 3 ||
      !look.commerceAlternatives.some((a) => a?.cardNumber === card))
  ) return null;
  const garments: Item[] = [];
  const contextOnly: number[] = [];
  let selected = false;
  for (const [i, piece] of look.components.entries()) {
    if (!piece) return null;
    if (card !== null && piece.role === look.elevationRole && piece.source === 'styling_concept') {
      const item = product(card, piece.role);
      if (selected || !item) return null;
      selected = true;
      garments.push(item);
    } else if (piece.vtoStatus === 'renderable_slot' && piece.vtoSlot) {
      if (!piece.candidateId || piece.source === 'styling_concept') return null;
      const item = candidate(piece.candidateId, piece.source === 'owned');
      if (!item || item.slot !== piece.vtoSlot) return null;
      garments.push(item);
    } else contextOnly.push(i);
  }
  if (card !== null && !selected) return null;
  const outfit = { version: VTO_OUTFIT_CONTRACT_VERSION, garments };
  const check = validateVtoOutfitShape(outfit, config);
  if (!check.ok) return { status: 'requires_selection', contextOnly, outfit: null };
  return { status: contextOnly.length ? 'partial' : 'candidate', contextOnly, outfit, autoGenerate: false };
}

type Observation = { group: string; value: string; evidence: string };
type Scan = {
  contractVersion: string;
  selectedGarment: {
    reference: { scanId: string | null; candidateId: string | null };
    category: string | null;
    attributes: Observation[];
  };
  matchExplanations: { productId: string | null; matchClass: string }[];
};
const classes = [
  'verified_exact',
  'strong_visual_match',
  'same_silhouette',
  'similar_color_or_texture',
  'similar_aesthetic',
  'category_alternative',
];
// #803 evidence describes the inspiration, never the replacement product.
// No raw description or model-authored instruction goes to the provider.
export function inspiration(
  scan: Scan | null,
  authorized: { scanId: string; candidateId: string; category: string },
  selectedProductId: string | null,
) {
  const original = resolveVtoGarmentSlot(toCanonicalVtoCategory(authorized.category));
  if (!original || !authorized.scanId || !authorized.candidateId) return null;
  if (!scan) {
    return {
      original,
      target: selectedProductId === null ? 'observed' : 'selected_product',
      match: 'unknown',
      attributes: [],
    };
  }
  const g = scan.selectedGarment;
  if (
    scan.contractVersion !== 'scanner_contextual_intelligence_v2' ||
    g?.reference?.scanId !== authorized.scanId ||
    g.reference.candidateId !== authorized.candidateId || !Array.isArray(g.attributes) ||
    g.attributes.length > 64
  ) return null;
  const attributes = g.attributes.filter((a) =>
    a &&
    [
      'color_dominant',
      'pattern',
      'silhouette',
      'proportion',
      'surface',
      'construction',
      'layering_role',
      'distinctive_detail',
    ].includes(a.group) &&
    ['observed', 'supported_inference', 'tentative', 'customer_provided'].includes(a.evidence) &&
    typeof a.value === 'string' && /^[a-z][a-z_-]{0,31}$/i.test(a.value)
  ).slice(0, 12)
    .map(({ group, value, evidence }) => ({ group, value, evidence }));
  if (selectedProductId === null) return { original, target: 'observed', match: 'original', attributes };
  if (!selectedProductId || !Array.isArray(scan.matchExplanations) || scan.matchExplanations.length > 100) {
    return null;
  }
  const rows = scan.matchExplanations.filter((m) => m?.productId === selectedProductId);
  const label = rows.length === 1 ? rows[0].matchClass : 'unknown';
  return {
    original,
    target: 'selected_product',
    match: classes.includes(label) ? label : 'unknown',
    attributes,
  };
}

type StudioLook = { id: string; requestId: string; garments: { slot: Slot; identity: string }[] };
// #800 provides actor/expiry checks, #791 owns propose/decide. Re-read both
// looks from that live session on explicit comparison, never accept image data.
export function comparison(
  previous: string,
  current: string,
  readCurrent: (id: string) => StudioLook | null,
  target?: Slot,
) {
  if (!previous || !current || previous === current) return null;
  const a = readCurrent(previous), b = readCurrent(current);
  if (
    a?.id !== previous || b?.id !== current || !a.requestId || !b.requestId || a.requestId === b.requestId
  ) return null;
  for (const look of [a, b]) {
    if (
      !Array.isArray(look.garments) || !look.garments.length || look.garments.length > 2 ||
      look.garments.some((g) => !g?.identity || !['top', 'bottom', 'full_body'].includes(g.slot)) ||
      new Set(look.garments.map((g) => g.slot)).size !== look.garments.length ||
      (look.garments.length === 2 && look.garments.some((g) => g.slot === 'full_body'))
    ) return null;
  }
  const preserved = b.garments.filter((g) =>
    a.garments.some((old) => old.slot === g.slot && old.identity === g.identity)
  ).map((g) => g.slot);
  if (
    target && (a.garments.length !== b.garments.length || !a.garments.some((g) => g.slot === target) ||
      !b.garments.some((g) => g.slot === target) || preserved.includes(target) ||
      preserved.length !== b.garments.length - 1)
  ) return null;
  return {
    previous,
    current,
    preservedReferences: preserved,
    replaced: target ?? null,
    visualPreservation: 'unverified',
    autoGenerate: false,
    eliseContext: {
      contractVersion: ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION,
      slots: b.garments.map((g) => g.slot),
      hasOriginal: true,
    },
  };
}
