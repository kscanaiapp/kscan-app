// Versioned fashion-reasoning contract (AI Stylist expansion).
//
// Shared vocabulary for garment roles, outfit structures, occasions, dress
// codes, style vibes, and style recipes. The mobile app and the
// style-outfit-generate Edge Function must agree on these values; the Edge
// Function keeps a mirrored copy (supabase/functions/style-outfit-generate/
// reasoningContract.ts) and a static contract test asserts both stay in sync.
//
// Metadata-first ranking only: no graph database, no vector database, and no
// user-facing numeric scores.

export const FASHION_REASONING_CONTRACT_VERSION = '1';
export const STYLE_OUTFIT_PROMPT_VERSION = '1';

export const GARMENT_ROLES = [
  'top',
  'bottom',
  'dress',
  'jumpsuit',
  'outerwear',
  'shoes',
  'accessory',
  'bag',
  'other',
] as const;
export type GarmentRole = (typeof GARMENT_ROLES)[number];

/** Minimum credible outfit structures, expressed as required role sets. */
export const OUTFIT_STRUCTURES = [
  ['top', 'bottom', 'shoes'],
  ['top', 'bottom', 'outerwear', 'shoes'],
  ['dress', 'shoes'],
  ['dress', 'outerwear', 'shoes'],
  ['jumpsuit', 'shoes'],
] as const;

export const OUTFIT_OCCASIONS = ['casual', 'work', 'date', 'event', 'travel', 'other'] as const;
export type OutfitOccasion = (typeof OUTFIT_OCCASIONS)[number];

export const OUTFIT_DRESS_CODES = ['relaxed', 'smart_casual', 'dressy', 'formal'] as const;
export type OutfitDressCode = (typeof OUTFIT_DRESS_CODES)[number];

export const OUTFIT_SETTINGS = ['indoor', 'outdoor', 'both'] as const;
export type OutfitSetting = (typeof OUTFIT_SETTINGS)[number];

export const STYLE_VIBES = [
  'classic',
  'minimal',
  'romantic',
  'polished',
  'relaxed',
  'bold',
  'edgy',
  'sporty',
  'streetwear',
  'preppy',
  'feminine',
  'masculine',
  'neutral',
  'trend_forward',
] as const;
export type StyleVibe = (typeof STYLE_VIBES)[number];

/** Normalized style-recipe intents: "polished but relaxed" etc. */
export const STYLE_RECIPES = [
  { id: 'polished_relaxed', label: 'Polished but relaxed', vibes: ['polished', 'relaxed'] },
  { id: 'clean_minimal', label: 'Clean and minimal', vibes: ['minimal', 'classic'] },
  { id: 'bold_event', label: 'Bold but event-appropriate', vibes: ['bold', 'polished'] },
  { id: 'romantic_comfortable', label: 'Romantic but comfortable', vibes: ['romantic', 'relaxed'] },
  { id: 'casual_elevated', label: 'Casual and elevated', vibes: ['relaxed', 'polished'] },
] as const;

/** Canonical deterministic variation order for AI suggestions. */
export const OUTFIT_VARIATIONS = ['reliable', 'elevated', 'something_different'] as const;
export type OutfitVariation = (typeof OUTFIT_VARIATIONS)[number];

export const STYLE_OUTFIT_MODES = [
  'style_item',
  'style_event',
  'swap_item',
  'restyle_remaining',
] as const;
export type StyleOutfitMode = (typeof STYLE_OUTFIT_MODES)[number];

export const MIN_OUTFIT_ITEMS = 2;
export const MAX_OUTFIT_ITEMS = 6;
export const MAX_OUTFIT_SUGGESTIONS = 3;

export function isGarmentRole(value: unknown): value is GarmentRole {
  return typeof value === 'string' && (GARMENT_ROLES as readonly string[]).includes(value);
}

export function isOutfitOccasion(value: unknown): value is OutfitOccasion {
  return typeof value === 'string' && (OUTFIT_OCCASIONS as readonly string[]).includes(value);
}

export function isOutfitDressCode(value: unknown): value is OutfitDressCode {
  return typeof value === 'string' && (OUTFIT_DRESS_CODES as readonly string[]).includes(value);
}

export function isOutfitSetting(value: unknown): value is OutfitSetting {
  return typeof value === 'string' && (OUTFIT_SETTINGS as readonly string[]).includes(value);
}

export function isOutfitVariation(value: unknown): value is OutfitVariation {
  return typeof value === 'string' && (OUTFIT_VARIATIONS as readonly string[]).includes(value);
}

/** Words that name a garment. Compounds end in their garment: "overcoat", "sweatpants", "handbag". */
const GARMENT_WORDS: ReadonlyArray<readonly [GarmentRole, readonly string[]]> = [
  ['jumpsuit', ['jumpsuit', 'romper', 'playsuit', 'overall', 'dungarees']],
  ['dress', ['dress', 'gown']],
  ['outerwear', [
    'jacket', 'coat', 'blazer', 'cardigan', 'parka', 'trench', 'vest', 'anorak', 'windbreaker', 'bomber', 'shacket', 'poncho', 'outerwear',
  ]],
  ['shoes', [
    'shoe', 'sneaker', 'boot', 'bootie', 'heel', 'loafer', 'sandal', 'flat', 'trainer', 'oxfords', 'mule', 'pump', 'slingback',
    'espadrille', 'slipper', 'brogue', 'stiletto', 'footwear',
  ]],
  ['bag', ['bag', 'tote', 'purse', 'backpack', 'clutch', 'crossbody', 'satchel']],
  ['accessory', [
    'hat', 'cap', 'beanie', 'scarf', 'scarves', 'belt', 'jewelry', 'jewellery', 'necklace', 'earring', 'bracelet', 'watch', 'sunglass',
    'glasses', 'eyewear', 'glove', 'tie', 'sock', 'beret', 'wallet', 'accessory', 'accessories',
  ]],
  ['bottom', ['pant', 'jean', 'trouser', 'skirt', 'skort', 'shorts', 'legging', 'capri', 'chino', 'jogger', 'culotte', 'slack', 'bottom']],
  ['top', [
    'top', 'shirt', 'blouse', 'tee', 'sweater', 'hoodie', 'tank', 'polo', 'knit', 'pullover', 'sweatshirt', 'camisole',
    'bodysuit', 'tunic', 'henley', 'corset', 'turtleneck',
  ]],
];

/**
 * The garment a phrase names. English puts that noun last ("dress shoes",
 * "oxford shirt", "bootcut jeans"), so the last garment word decides and the
 * words before it only describe. What follows "with", "in"... is a detail.
 */
function namedGarmentRole(phrase: string): GarmentRole | null {
  const words = phrase
    .toLowerCase()
    // The height of a shoe, not a top ("high low top" is a hem).
    .replace(/\b(hi(?:gh)?[\s-])?(?:low|mid|high)[\s-]tops?\b/g, (match, hem) => (hem ? match : 'sneaker'))
    .replace(/\bbutton[\s-](?:down|up)s?\b/g, 'shirt')
    .replace(/\b(?:quarter|half)[\s-]zips?\b/g, 'sweater')
    .replace(/\btie[\s-]dyed?\b/g, '')
    .split(/\b(?:with|in|for|over|under)\b/)[0]
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const word of words.reverse()) {
    let best = '';
    let role: GarmentRole | null = null;
    for (const [candidate, garments] of GARMENT_WORDS) {
      for (const garment of garments) {
        // The longest match wins: "sweatshirt" is not a shirt, "bootie" is not a tie.
        if (garment.length > best.length && [garment, `${garment}s`, `${garment}es`].some((form) => word.endsWith(form))) {
          best = garment;
          role = candidate;
        }
      }
    }
    if (role) return role;
    // Whole words only: "string" also ends in "ring" and "landscape" in "cape".
    if (word === 'ring' || word === 'rings') return 'accessory';
    if (word === 'cape' || word === 'capes') return 'outerwear';
  }
  return null;
}

/**
 * Maps a free-text category (from scan metadata) to a garment role.
 * Deterministic and shared with the Edge Function mirror.
 */
export function inferGarmentRole(category?: string | null, subcategory?: string | null): GarmentRole {
  // The more specific label decides; the broad category is the fallback.
  return namedGarmentRole(subcategory ?? '') ?? namedGarmentRole(category ?? '') ?? 'other';
}

/**
 * Conservative local occasion matcher for the StyleChat → visual stylist
 * bridge. Only unambiguous keywords map to an occasion; everything else
 * returns null so the normal picker shows and the text lands in the note.
 */
export function matchOccasionFromText(text?: string | null): OutfitOccasion | null {
  const lower = String(text ?? '').toLowerCase();
  if (!lower.trim()) return null;
  if (/\b(wedding|party|gala|concert|celebration|birthday|event)\b/.test(lower)) return 'event';
  if (/\b(work|office|meeting|interview|presentation)\b/.test(lower)) return 'work';
  if (/\b(date|dinner date|anniversary)\b/.test(lower)) return 'date';
  if (/\b(travel|trip|vacation|flight|airport|holiday)\b/.test(lower)) return 'travel';
  if (/\b(casual|weekend|errands|brunch|hang ?out)\b/.test(lower)) return 'casual';
  return null;
}

/**
 * Checks that a set of roles satisfies at least one canonical outfit structure.
 * Extra roles beyond a satisfied structure (accessory, bag, other) are allowed;
 * conflicting base garments (e.g. dress + bottom) are rejected.
 */
export function satisfiesOutfitStructure(roles: GarmentRole[]): boolean {
  const roleSet = new Set(roles);
  const hasDressBase = roleSet.has('dress');
  const hasJumpsuitBase = roleSet.has('jumpsuit');
  const hasSeparatesBase = roleSet.has('top') && roleSet.has('bottom');

  if (!roleSet.has('shoes')) return false;

  // Base garments must not conflict.
  const baseCount = [hasDressBase, hasJumpsuitBase, roleSet.has('top') || roleSet.has('bottom')].filter(Boolean).length;
  if (baseCount > 1) return false;

  if (hasDressBase || hasJumpsuitBase) return true;
  return hasSeparatesBase;
}
