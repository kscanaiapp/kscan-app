/**
 * Scanner Contextual Intelligence V2 — outfit inspiration context.
 *
 * Intelligence I (multi-garment context) and J (structured inspiration).
 *
 * Input is ONLY what the existing multi-item detection already produced and
 * sanitized (`sanitizeDetectedGarments`): candidate ids, category/subtype,
 * optional normalized bounds and per-garment identification. There is no second
 * detector and no extra model call.
 *
 * What this describes, and how strongly:
 *   - components      each detected garment: role, colors, prominence.
 *   - relationships   layered_over / worn_with / shares_color_family. Spatial
 *                     relationships are `supported_inference` only when both
 *                     garments carry bounds that support them; without bounds
 *                     they are `tentative`. Nothing is inferred about garments
 *                     that were not detected.
 *   - palette         dominant colors weighted by visible area (or detection
 *                     order without bounds), accents from small accessories.
 *   - visualAnchor    the clearly most prominent garment, or null with a
 *                     stated reason. Never guessed when sizes are similar.
 *
 * What this deliberately does NOT do (owned by Advanced Outfit Intelligence /
 * Elise): create new outfits, judge compatibility, personalize, find wardrobe
 * gaps or recommend purchases. It also never triggers commerce per garment:
 * `commercePerComponent` is always false and the selected garment stays the
 * only discovery target unless the customer explicitly asks for more.
 */
import { normalizeCategory } from '../_shared/scanHelpers.ts';
import { canonicalColorWord, type EvidenceState, firstVocab, GARMENT_TYPE_VOCAB, sanitizeFreeText } from './fashionAttributesV2.ts';
import { V2_LIMITS } from './contextualIntelligenceV2Config.ts';

export type OutfitRole =
  | 'outerwear'
  | 'mid_layer'
  | 'top'
  | 'bottom'
  | 'one_piece'
  | 'footwear'
  | 'bag'
  | 'accessory';

export type OutfitComponent = {
  candidateId: string;
  role: OutfitRole;
  category: string;
  garmentType: string | null;
  colorFamilies: string[];
  prominence: 'primary' | 'secondary' | 'minor' | 'unknown';
  /** Share of the frame covered by its bounds, rounded; null without bounds. */
  areaShare: number | null;
  partiallyVisible: boolean;
  isSelected: boolean;
};

export type OutfitRelationship = {
  type: 'layered_over' | 'worn_with' | 'shares_color_family';
  from: string;
  to: string;
  evidence: EvidenceState;
  basis: 'overlapping_bounds' | 'vertical_adjacency' | 'role_only' | 'color_family';
};

export type OutfitContextV2 = {
  components: OutfitComponent[];
  relationships: OutfitRelationship[];
  palette: { dominant: string[]; accents: string[] };
  visualAnchor: string | null;
  anchorBasis: 'largest_visible_area' | 'no_clear_anchor' | 'no_spatial_evidence' | 'single_component';
  selectedCandidateId: string | null;
  coverage: 'detected_components_only';
  commercePerComponent: false;
  evidenceStatus: 'supported' | 'partial' | 'single_garment';
};

type Bounds = { x: number; y: number; width: number; height: number };

export type OutfitGarmentInput = {
  candidateId: string;
  category?: string;
  subtype?: string;
  label?: string;
  bounds?: Bounds;
  identification?: Record<string, unknown>;
};

const MID_LAYER_TYPES = new Set(['cardigan', 'vest', 'sweater', 'hoodie', 'sweatshirt', 'shacket']);
const ROLE_BY_CATEGORY: Readonly<Record<string, OutfitRole>> = {
  outerwear: 'outerwear',
  blazer: 'outerwear',
  top: 'top',
  pants: 'bottom',
  dress: 'one_piece',
  footwear: 'footwear',
  bag: 'bag',
  accessory: 'accessory',
};
const TORSO_ROLES = new Set<OutfitRole>(['top', 'mid_layer', 'one_piece']);

function str(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function roleFor(g: OutfitGarmentInput): { role: OutfitRole; category: string; garmentType: string | null } | null {
  const id = g.identification ?? {};
  const text = `${str(g.subtype)} ${str(id.subtype)} ${str(g.category)} ${str(id.item_type)} ${str(g.label)}`;
  const garmentType = firstVocab(GARMENT_TYPE_VOCAB, text);
  const category = normalizeCategory(str(g.category) || str(id.item_type) || str(g.subtype) || str(g.label));
  // Skirts normalize to 'dress' in the existing taxonomy; for outfit roles a
  // skirt is a bottom.
  if (garmentType === 'skirt') return { role: 'bottom', category: category || 'dress', garmentType };
  const role = ROLE_BY_CATEGORY[category];
  if (!role) return null;
  if (role === 'top' && garmentType && MID_LAYER_TYPES.has(garmentType)) return { role: 'mid_layer', category, garmentType };
  if (role === 'outerwear' && garmentType && (garmentType === 'vest' || garmentType === 'cardigan')) {
    return { role: 'mid_layer', category, garmentType };
  }
  return { role, category, garmentType };
}

function colorFamilies(id: Record<string, unknown>): string[] {
  const out: string[] = [];
  const primary = canonicalColorWord(str(id.primary_color));
  if (primary) out.push(primary);
  if (Array.isArray(id.secondary_colors)) {
    for (const c of id.secondary_colors.slice(0, 3)) {
      const fam = canonicalColorWord(str(c));
      if (fam && !out.includes(fam)) out.push(fam);
    }
  }
  return out.slice(0, 3);
}

function validBounds(b: unknown): Bounds | null {
  if (!b || typeof b !== 'object') return null;
  const r = b as Record<string, unknown>;
  const nums = ['x', 'y', 'width', 'height'].map((k) => r[k]);
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const [x, y, width, height] = nums as number[];
  if (width <= 0 || height <= 0 || x < 0 || y < 0 || x > 1 || y > 1 || width > 1 || height > 1) return null;
  return { x, y, width, height };
}

function overlapRatio(a: Bounds, b: Bounds): number {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 ? inter / smaller : 0;
}

/** b sits below a, sharing horizontal extent: a top worn with a bottom. */
function verticallyAdjacent(upper: Bounds, lower: Bounds): boolean {
  const upperCenter = upper.y + upper.height / 2;
  const lowerCenter = lower.y + lower.height / 2;
  if (lowerCenter <= upperCenter) return false;
  const horizontal = Math.max(0, Math.min(upper.x + upper.width, lower.x + lower.width) - Math.max(upper.x, lower.x));
  const gap = lower.y - (upper.y + upper.height);
  return horizontal > 0.25 * Math.min(upper.width, lower.width) && gap < 0.15;
}

export function buildOutfitContextV2(
  garments: OutfitGarmentInput[] | null | undefined,
  selectedCandidateId: string | null,
): OutfitContextV2 | null {
  const input = Array.isArray(garments) ? garments.slice(0, V2_LIMITS.maxOutfitComponents) : [];
  const resolved: Array<{ g: OutfitGarmentInput; bounds: Bounds | null; role: OutfitRole; category: string; garmentType: string | null }> = [];
  for (const g of input) {
    if (!g || typeof g.candidateId !== 'string' || !g.candidateId.trim()) continue;
    const r = roleFor(g);
    if (!r) continue;
    resolved.push({ g, bounds: validBounds(g.bounds), ...r });
  }
  if (resolved.length === 0) return null;

  const withBounds = resolved.filter((r) => r.bounds !== null);
  const allHaveBounds = withBounds.length === resolved.length;
  const areas = resolved.map((r) => (r.bounds ? r.bounds.width * r.bounds.height : null));
  const totalArea = areas.reduce<number>((sum, a) => sum + (a ?? 0), 0);

  const components: OutfitComponent[] = resolved.map((r, i) => {
    const id = r.g.identification ?? {};
    const note = `${str(id.scan_quality_note)} ${str(id.visual_observation)}`.toLowerCase();
    const area = areas[i];
    const share = area !== null && totalArea > 0 ? Math.round((area / totalArea) * 100) / 100 : null;
    let prominence: OutfitComponent['prominence'] = 'unknown';
    if (share !== null && allHaveBounds) prominence = share >= 0.35 ? 'primary' : share >= 0.12 ? 'secondary' : 'minor';
    return {
      candidateId: sanitizeFreeText(r.g.candidateId, 64) ?? `item-${i + 1}`,
      role: r.role,
      category: r.category,
      garmentType: r.garmentType,
      colorFamilies: colorFamilies(id),
      prominence,
      areaShare: allHaveBounds ? share : null,
      partiallyVisible: /\b(occlu|partially|cut off|cropped out|obstructed|hidden)/.test(note),
      isSelected: selectedCandidateId !== null && r.g.candidateId === selectedCandidateId,
    };
  });

  const relationships: OutfitRelationship[] = [];
  const add = (rel: OutfitRelationship) => {
    if (relationships.length < V2_LIMITS.maxOutfitRelationships) relationships.push(rel);
  };
  for (let i = 0; i < resolved.length; i++) {
    for (let j = 0; j < resolved.length; j++) {
      if (i === j) continue;
      const a = resolved[i];
      const b = resolved[j];
      const outer = a.role === 'outerwear' && (TORSO_ROLES.has(b.role));
      const mid = a.role === 'mid_layer' && (b.role === 'top' || b.role === 'one_piece');
      if (outer || mid) {
        if (a.bounds && b.bounds) {
          if (overlapRatio(a.bounds, b.bounds) >= 0.2) {
            add({ type: 'layered_over', from: components[i].candidateId, to: components[j].candidateId, evidence: 'supported_inference', basis: 'overlapping_bounds' });
          }
        } else {
          add({ type: 'layered_over', from: components[i].candidateId, to: components[j].candidateId, evidence: 'tentative', basis: 'role_only' });
        }
      }
      // A top (or the layer over it) worn with a bottom. A one-piece has no
      // separate bottom to pair with.
      const torsoWithBottom = (a.role === 'top' || a.role === 'mid_layer' || a.role === 'outerwear') && b.role === 'bottom';
      if (torsoWithBottom) {
        if (a.bounds && b.bounds) {
          if (verticallyAdjacent(a.bounds, b.bounds)) {
            add({ type: 'worn_with', from: components[i].candidateId, to: components[j].candidateId, evidence: 'supported_inference', basis: 'vertical_adjacency' });
          }
        } else {
          add({ type: 'worn_with', from: components[i].candidateId, to: components[j].candidateId, evidence: 'tentative', basis: 'role_only' });
        }
      }
    }
  }
  for (let i = 0; i < components.length; i++) {
    for (let j = i + 1; j < components.length; j++) {
      const shared = components[i].colorFamilies.find((c) => c !== 'multicolor' && components[j].colorFamilies.includes(c));
      if (shared) {
        add({ type: 'shares_color_family', from: components[i].candidateId, to: components[j].candidateId, evidence: 'observed', basis: 'color_family' });
      }
    }
  }

  // Palette: weight each component's primary color by area (or order).
  const weights = new Map<string, number>();
  const accents: string[] = [];
  components.forEach((c, i) => {
    const primary = c.colorFamilies[0];
    if (!primary) return;
    const weight = c.areaShare ?? 1 / (i + 1);
    if (c.role === 'accessory' || c.role === 'bag' || c.role === 'footwear') {
      if (c.prominence === 'minor' || c.prominence === 'unknown') {
        if (!accents.includes(primary)) accents.push(primary);
        return;
      }
    }
    weights.set(primary, (weights.get(primary) ?? 0) + weight);
    for (const secondary of c.colorFamilies.slice(1)) {
      weights.set(secondary, (weights.get(secondary) ?? 0) + weight * 0.25);
    }
  });
  const dominant = [...weights.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c).slice(0, 3);
  const accentList = accents.filter((c) => !dominant.includes(c)).slice(0, 3);

  // Anchor: only when one garment is clearly the most prominent.
  let visualAnchor: string | null = null;
  let anchorBasis: OutfitContextV2['anchorBasis'];
  if (components.length === 1) {
    visualAnchor = components[0].candidateId;
    anchorBasis = 'single_component';
  } else if (!allHaveBounds) {
    anchorBasis = 'no_spatial_evidence';
  } else {
    const ranked = components
      .map((c, i) => ({ id: c.candidateId, area: areas[i] ?? 0 }))
      .sort((a, b) => b.area - a.area);
    if (ranked[0].area >= ranked[1].area * 1.3) {
      visualAnchor = ranked[0].id;
      anchorBasis = 'largest_visible_area';
    } else {
      anchorBasis = 'no_clear_anchor';
    }
  }

  return {
    components,
    relationships,
    palette: { dominant, accents: accentList },
    visualAnchor,
    anchorBasis,
    selectedCandidateId: selectedCandidateId && components.some((c) => c.isSelected) ? selectedCandidateId : null,
    coverage: 'detected_components_only',
    commercePerComponent: false,
    evidenceStatus: components.length === 1
      ? 'single_garment'
      : allHaveBounds && !components.some((c) => c.partiallyVisible)
      ? 'supported'
      : 'partial',
  };
}
