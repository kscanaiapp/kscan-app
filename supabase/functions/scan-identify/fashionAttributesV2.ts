/**
 * Scanner Contextual Intelligence V2 — fashion attributes with evidence.
 *
 * Intelligence A (attribute depth), B (evidence awareness) and C (brand/logo
 * safeguards).
 *
 * This module does NOT add a model call, a prompt change or a second taxonomy.
 * The Scanner prompt already asks the vision model for item_type, subtype,
 * colors, pattern, material_estimate, silhouette, fit, length, sleeve_length,
 * neckline_or_lapel, closure, distinctive_features, style_tags, occasion_tags
 * and the logo/wordmark fields. Those values are returned to the client as
 * flat strings with no indication of what was seen versus guessed. V2 maps them
 * deterministically onto CLOSED vocabularies and labels each value with:
 *
 *   evidence  observed               directly visible (color, pattern, a visible
 *                                    closure, legible wordmark)
 *             supported_inference    a visual judgement well supported by the
 *                                    image (category, silhouette, proportion)
 *             tentative              plausible but not established (material
 *                                    composition, aesthetic, formality, anything
 *                                    seen under poor capture conditions)
 *             customer_provided      stated by the customer in TextScan text
 *             verified_product_metadata  only ever from a provider-declared
 *                                    product field, never from the scan
 *   source    visual_recognition | customer_text | scan_context | commerce_metadata
 *
 * Unknown stays unknown: a group with no supported value is listed in
 * `unknownGroups`, never filled with a default.
 *
 * Hard rules encoded here (each has a test):
 *   - A suede-like surface never becomes "suede": material is always
 *     `tentative` with qualifier `appearance_only` or `model_estimate`.
 *   - A brand is surfaced only from a legible wordmark or a high-confidence
 *     classified logo (the existing resolveScannerBrandEvidence authority). A
 *     model brand guess without that evidence is a stylistic resemblance and
 *     its name is withheld.
 *   - Authenticity is never assessed; exact product identity is never claimed.
 *   - The model's confidence_score is uncalibrated. It may DOWNGRADE evidence,
 *     never upgrade it, and is never presented as a probability.
 *   - Free text from model output (which can echo text printed in the image)
 *     is sanitized to a strict character set and dropped if it looks like an
 *     instruction, URL or markup. It is data, never an instruction.
 */
import { normalizeCategory } from '../_shared/scanHelpers.ts';
import { resolveColorCertainty } from './commerceRelevanceColorMaterial.ts';
import { resolveScannerBrandEvidence } from './brandEvidence.ts';
import { V2_LIMITS } from './contextualIntelligenceV2Config.ts';

export type EvidenceState =
  | 'observed'
  | 'supported_inference'
  | 'tentative'
  | 'customer_provided'
  | 'verified_product_metadata';

export type EvidenceSource = 'visual_recognition' | 'customer_text' | 'scan_context' | 'commerce_metadata';

export type AttributeGroup =
  | 'garment_type'
  | 'silhouette'
  | 'proportion'
  | 'color_dominant'
  | 'color_secondary'
  | 'pattern'
  | 'surface'
  | 'material'
  | 'construction'
  | 'layering_role'
  | 'aesthetic'
  | 'formality'
  | 'distinctive_detail';

export const ATTRIBUTE_GROUPS: readonly AttributeGroup[] = Object.freeze([
  'garment_type', 'silhouette', 'proportion', 'color_dominant', 'color_secondary', 'pattern',
  'surface', 'material', 'construction', 'layering_role', 'aesthetic', 'formality', 'distinctive_detail',
]);

export type AttributeObservation = {
  group: AttributeGroup;
  value: string;
  evidence: EvidenceState;
  source: EvidenceSource;
  /** Present only where a value is deliberately weaker than it reads. */
  qualifier?: 'appearance_only' | 'model_estimate' | 'capture_limited';
};

export type BrandStatus =
  | 'visible_wordmark'
  | 'visible_logo'
  | 'possible_logo'
  | 'unidentified_logo'
  | 'stylistic_resemblance_not_attributed'
  | 'conflicting_evidence'
  | 'unknown';

export type BrandObservation = {
  status: BrandStatus;
  /** Only for visible_wordmark / visible_logo; a candidate name for possible_logo. */
  brand: string | null;
  established: boolean;
  method: 'vision_model';
  independentlyVerified: false;
  authenticity: 'not_assessed';
  productIdentity: 'not_established';
};

export type CaptureQuality = {
  lowLight: boolean;
  blurred: boolean;
  occluded: boolean;
  /** true when the model's own confidence is under the provisional floor. */
  lowModelConfidence: boolean;
  /** The model confidence is never a calibrated probability. */
  modelConfidenceCalibrated: false;
};

export type GarmentEvidenceStatus = 'sufficient' | 'partial' | 'insufficient';

export type GarmentAttributesV2 = {
  category: string | null;
  garmentType: string | null;
  attributes: AttributeObservation[];
  unknownGroups: AttributeGroup[];
  brand: BrandObservation;
  captureQuality: CaptureQuality;
  evidenceStatus: GarmentEvidenceStatus;
};

// ── Closed vocabularies ─────────────────────────────────────────────────────
// Each entry: canonical value -> matching patterns (word-bounded, lowercase).
// Shared with the product-side profile in attributeRankingV2.ts so the scan and
// the listing are read with exactly one vocabulary.

type Vocab = ReadonlyArray<readonly [string, RegExp]>;

const w = (src: string) => new RegExp(`(?:^|[^a-z])(?:${src})(?:$|[^a-z])`, 'i');

export const GARMENT_TYPE_VOCAB: Vocab = [
  // Compounds first: the first match wins, so 'shirt dress' and 'dress pants'
  // must resolve before the generic shirt/dress entries.
  ['dress', w('(?:shirt|sweater|slip|wrap|t-shirt|tee|knit|blazer) ?dress(?:es)?')],
  ['trousers', w('dress (?:pants|trousers|slacks)')],
  ['bomber_jacket', w('bombers?(?: jackets?)?|flight jackets?')],
  ['blazer', w('blazers?|sport ?coats?|suit jackets?|tailored jackets?')],
  ['trench_coat', w('trench(?: ?coats?)?')],
  ['puffer_jacket', w('puffers?(?: jackets?)?|down jackets?|quilted jackets?')],
  ['parka', w('parkas?')],
  ['peacoat', w('pea ?coats?')],
  ['overcoat', w('overcoats?|topcoats?|wool coats?|camel coats?')],
  ['leather_jacket', w('leather jackets?|moto(?:rcycle)? jackets?|biker jackets?')],
  ['denim_jacket', w('denim jackets?|jean jackets?|trucker jackets?')],
  ['shacket', w('shackets?|shirt jackets?|overshirts?')],
  ['jacket', w('jackets?')],
  ['coat', w('coats?')],
  ['cardigan', w('cardigans?')],
  ['vest', w('vests?|gilets?|waistcoats?')],
  ['hoodie', w('hoodies?|hooded sweatshirts?')],
  ['sweatshirt', w('sweatshirts?|crewnecks?')],
  ['sweater', w('sweaters?|jumpers?|pullovers?|knit tops?')],
  ['t_shirt', w('t-shirts?|tee shirts?|tees?|tshirts?')],
  ['shirt', w('shirts?|button[- ]?downs?|button[- ]?ups?|oxford shirts?')],
  ['blouse', w('blouses?')],
  ['polo', w('polos?(?: shirts?)?')],
  ['tank_top', w('tank tops?|tanks?|camis?(?:soles?)?')],
  ['jeans', w('jeans|denim pants')],
  ['trousers', w('trousers|slacks|pants|chinos?')],
  ['shorts', w('shorts')],
  ['leggings', w('leggings')],
  ['skirt', w('skirts?')],
  ['jumpsuit', w('jumpsuits?|rompers?|overalls?')],
  ['dress', w('dress(?:es)?|gowns?|sundress(?:es)?')],
  ['sneakers', w('sneakers?|trainers?|running shoes?')],
  ['boots', w('boots?|booties?|chelsea boots?')],
  ['loafers', w('loafers?')],
  ['heels', w('heels?|pumps?|stilettos?')],
  ['sandals', w('sandals?|slides?')],
  ['flats', w('flats|ballet flats?|ballerinas?|mules?')],
  ['handbag', w('handbags?|shoulder bags?|purses?|hobo bags?')],
  ['tote_bag', w('totes?(?: bags?)?')],
  ['crossbody_bag', w('crossbody(?: bags?)?|cross-body(?: bags?)?')],
  ['backpack', w('backpacks?')],
  ['clutch', w('clutch(?:es)?')],
  ['belt', w('belts?')],
  ['scarf', w('scarf|scarves')],
  ['hat', w('hats?|caps?|beanies?|berets?|fedoras?')],
  ['sunglasses', w('sunglasses')],
  ['watch', w('watch(?:es)?')],
  ['jewelry', w('jewelry|jewellery|necklaces?|bracelets?|earrings?|rings?')],
];

export const SILHOUETTE_VOCAB: Vocab = [
  ['oversized', w('oversized?|over-sized|slouchy')],
  ['relaxed', w('relaxed|loose(?:[- ]fit)?|easy fit')],
  ['boxy', w('boxy')],
  ['fitted', w('fitted|form[- ]fitting|bodycon|tailored fit')],
  ['slim', w('slim(?:[- ]fit)?|skinny')],
  ['structured', w('structured|tailored|sharp shoulders?')],
  ['tapered', w('tapered')],
  ['straight', w('straight(?:[- ]leg|[- ]cut|[- ]fit)?|regular fit')],
  ['a_line', w('a-line|a line')],
  ['flared', w('flared?|bootcut|boot-cut')],
  ['wrap', w('wrap')],
];

export const PROPORTION_VOCAB: Vocab = [
  ['cropped', w('cropped|crop')],
  ['longline', w('longline|long-line|elongated|longer length')],
  ['mini', w('mini')],
  ['midi', w('midi')],
  ['maxi', w('maxi|floor[- ]length')],
  ['knee_length', w('knee[- ]length')],
  ['ankle_length', w('ankle[- ]length')],
  ['hip_length', w('hip[- ]length')],
  ['wide_leg', w('wide[- ]leg|palazzo')],
  ['high_rise', w('high[- ]rise|high[- ]waist(?:ed)?')],
  ['mid_rise', w('mid[- ]rise')],
  ['low_rise', w('low[- ]rise')],
];

export const PATTERN_VOCAB: Vocab = [
  ['solid', w('solid|plain|block colou?r')],
  ['striped', w('stripes?|striped|pinstripe[ds]?|breton')],
  ['plaid', w('plaid|tartan|gingham|checks?|checked|checkered|windowpane')],
  ['houndstooth', w('houndstooth|dogtooth')],
  ['herringbone', w('herringbone')],
  ['floral', w('floral|flowers?|botanical')],
  ['polka_dot', w('polka[- ]dots?|dotted|spots?')],
  ['animal_print', w('leopard|cheetah|zebra|snake ?skin|animal print|python|croc(?:odile)?[- ]?(?:print|effect|embossed)')],
  ['camouflage', w('camo(?:uflage)?')],
  ['paisley', w('paisley')],
  ['geometric', w('geometric|abstract geometric|chevron|argyle')],
  ['graphic', w('graphic|printed logo|slogan')],
  ['abstract', w('abstract')],
  ['tie_dye', w('tie[- ]dye')],
];

export const SURFACE_VOCAB: Vocab = [
  ['suede_like', w('suede|nubuck|brushed leather')],
  ['leather_like', w('leather|faux leather|vegan leather|pleather|patent')],
  ['glossy', w('glossy|patent|shiny|high[- ]shine|lacquered|wet[- ]look')],
  ['matte', w('matte|matt')],
  ['satin_sheen', w('satin|silky|sheen')],
  ['metallic', w('metallic|lam[eé]|sequin(?:s|ed)?|glitter')],
  ['textured', w('textured|boucl[eé]|tweed|nubby|crinkled?|seersucker')],
  ['brushed', w('brushed|napped|peached')],
  ['knit', w('knit(?:ted)?|cable[- ]knit|chunky knit|ribbed knit|crochet')],
  ['ribbed', w('ribbed|rib knit')],
  ['quilted', w('quilted|padded|puffer')],
  ['denim_like', w('denim|chambray')],
  ['sheer', w('sheer|mesh|translucent|lace')],
  ['fuzzy', w('fuzzy|fleece|sherpa|shearling|faux fur|teddy|mohair')],
  ['distressed', w('distressed|ripped|washed|faded')],
  ['corduroy', w('corduroy|cord')],
  ['velvet', w('velvet|velour|velveteen')],
];

export const MATERIAL_VOCAB: Vocab = [
  ['leather', w('leather')],
  ['suede', w('suede|nubuck')],
  ['denim', w('denim')],
  ['wool', w('wool|merino|tweed|flannel')],
  ['cashmere', w('cashmere')],
  ['cotton', w('cotton|poplin|jersey|canvas|twill')],
  ['linen', w('linen')],
  ['silk', w('silk')],
  ['satin', w('satin')],
  ['knit', w('knit|knitted')],
  ['nylon', w('nylon|technical shell|ripstop')],
  ['polyester', w('polyester')],
  ['corduroy', w('corduroy')],
  ['velvet', w('velvet')],
  ['shearling', w('shearling|sherpa')],
  ['faux_leather', w('faux leather|vegan leather|pleather|pu leather')],
];

export const CONSTRUCTION_VOCAB: Vocab = [
  ['zip_front', w('zip(?:per)?[- ]?(?:front|up|closure)|full[- ]zip|zippered|zip')],
  ['button_front', w('button[- ]?(?:front|down|up|closure)|buttoned|buttons')],
  ['double_breasted', w('double[- ]breasted')],
  ['single_breasted', w('single[- ]breasted')],
  ['snap_front', w('snap(?:[- ]front|[- ]buttons?)?|press studs?')],
  ['drawstring', w('drawstrings?|drawcord')],
  ['belted', w('belted|self[- ]tie belt|tie[- ]waist')],
  ['hooded', w('hood(?:ed)?')],
  ['notch_lapel', w('notch(?:ed)? lapels?')],
  ['peak_lapel', w('peak(?:ed)? lapels?')],
  ['shawl_collar', w('shawl collar')],
  ['lapels', w('lapels?')],
  ['stand_collar', w('stand(?:[- ]up)? collar|mandarin collar|funnel neck')],
  ['point_collar', w('point collar|spread collar|collared|shirt collar')],
  ['crew_neck', w('crew[- ]?neck|round neck')],
  ['v_neck', w('v[- ]neck')],
  ['turtleneck', w('turtle ?neck|roll ?neck|mock neck')],
  ['ribbed_hem', w('ribbed (?:hem|waistband|trim)|rib(?:bed)? hem|elastic hem')],
  ['ribbed_cuffs', w('ribbed cuffs?|rib(?:bed)? cuffs?')],
  ['patch_pockets', w('patch pockets?')],
  ['flap_pockets', w('flap pockets?')],
  ['welt_pockets', w('welt pockets?|slit pockets?')],
  ['cargo_pockets', w('cargo pockets?|cargo')],
  ['pleats', w('pleat(?:s|ed)')],
  ['ruffles', w('ruffles?|ruffled|frills?')],
  ['long_sleeve', w('long[- ]sleeves?(?:d)?')],
  ['short_sleeve', w('short[- ]sleeves?(?:d)?')],
  ['sleeveless', w('sleeveless|strapless')],
  ['puff_sleeve', w('puff(?:ed)? sleeves?')],
  ['epaulettes', w('epaulettes?|shoulder straps?')],
  ['storm_flap', w('storm flaps?|gun flap')],
  ['contrast_stitching', w('contrast stitch(?:ing)?|topstitch(?:ing|ed)?')],
  ['visible_hardware', w('hardware|buckles?|grommets?|eyelets?|studs?|studded|chain')],
  ['lace_up', w('lace[- ]?up|laces')],
  ['platform_sole', w('platform|chunky sole|lug sole')],
];

export const AESTHETIC_VOCAB: Vocab = [
  ['minimal', w('minimal(?:ist)?|clean|understated|simple')],
  ['contemporary', w('contemporary|modern')],
  ['classic', w('classic|timeless|heritage|traditional')],
  ['streetwear', w('streetwear|street style|urban|skate')],
  ['sporty', w('sporty|athleisure|athletic|sportswear')],
  ['bohemian', w('boho|bohemian')],
  ['preppy', w('preppy|collegiate')],
  ['romantic', w('romantic|feminine|delicate')],
  ['edgy', w('edgy|grunge|punk|rock')],
  ['utilitarian', w('utility|utilitarian|workwear|military|cargo')],
  ['vintage', w('vintage|retro|70s|80s|90s|y2k')],
  ['glamorous', w('glam(?:orous)?|luxe|evening glam')],
  ['western', w('western|cowboy')],
  ['tailored', w('tailored|sartorial')],
];

export const FORMALITY_VOCAB: Vocab = [
  ['casual', w('casual|everyday|weekend|relaxed casual|lounge')],
  ['smart_casual', w('smart casual|smart-casual|elevated casual')],
  ['business', w('business|office|work|professional|corporate')],
  ['evening', w('evening|formal|cocktail|black tie|party|gala')],
  ['athletic', w('athletic|gym|training|running|workout|sport')],
];

/** Color words used to read listings and refinement text (display -> canonical). */
export const COLOR_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ['black', w('black|jet|onyx')],
  ['white', w('white|optic white')],
  ['cream', w('cream|ivory|ecru|off[- ]white|bone|oatmeal')],
  ['gray', w('gr[ae]y|charcoal|heather|slate')],
  ['brown', w('brown|chocolate|espresso|coffee|mocha|cognac|chestnut|tan|tobacco')],
  ['camel', w('camel|caramel')],
  ['beige', w('beige|khaki|stone|sand|taupe|nude')],
  ['navy', w('navy|midnight')],
  ['blue', w('blue|cobalt|denim blue|indigo|sky blue|light blue|royal blue')],
  ['green', w('green|olive|khaki green|sage|emerald|forest|hunter')],
  ['red', w('red|scarlet|crimson|cherry')],
  ['burgundy', w('burgundy|oxblood|wine|maroon|bordeaux')],
  ['pink', w('pink|blush|rose|fuchsia|magenta')],
  ['purple', w('purple|lilac|lavender|violet|plum|mauve')],
  ['yellow', w('yellow|mustard|lemon|butter')],
  ['orange', w('orange|rust|terracotta|burnt orange|coral')],
  ['gold', w('gold(?:en)?')],
  ['silver', w('silver')],
  ['multicolor', w('multi[- ]?colou?r(?:ed)?|rainbow')],
];

const LAYERING_BY_CATEGORY: Readonly<Record<string, string>> = {
  outerwear: 'outerwear',
  blazer: 'outerwear',
  top: 'base_layer',
  dress: 'one_piece',
  pants: 'bottom',
  footwear: 'footwear',
  bag: 'carried_accessory',
  accessory: 'worn_accessory',
};

const MID_LAYER_TYPES = new Set(['cardigan', 'vest', 'sweater', 'hoodie', 'sweatshirt', 'shacket']);

export function matchVocab(vocab: Vocab, text: string, limit = 4): string[] {
  const out: string[] = [];
  if (!text) return out;
  for (const [value, re] of vocab) {
    if (re.test(text)) {
      out.push(value);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function firstVocab(vocab: Vocab, text: string): string | null {
  return matchVocab(vocab, text, 1)[0] ?? null;
}

export function canonicalColorWord(text: string): string | null {
  return firstVocab(COLOR_WORDS, text);
}

export function vocabularyValues(vocab: Vocab): string[] {
  return vocab.map(([value]) => value);
}

// ── Untrusted free text ─────────────────────────────────────────────────────

const INSTRUCTION_LIKE =
  /\b(ignore|disregard|instruction|instructions|system|prompt|assistant|developer|override|execute|admin|password|token|api[ _-]?key|secret|credential|click|visit|download|install|purchase now|buy now)\b/i;
const MARKUP_OR_URL = /(https?:|www\.|[<>{}\[\]`$\\]|\.(?:com|net|org|io|ly)\b|@|\bdata:|\bbase64\b|[A-Za-z0-9+/=]{24,})/i;

/**
 * Model output can echo text printed on a garment or a sign in the photo. It
 * is bounded descriptive data, never an instruction: anything that looks like
 * one, or like a URL or markup, is dropped rather than repaired.
 */
export function sanitizeFreeText(value: unknown, maxLength: number = V2_LIMITS.maxFreeTextLength): string | null {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed || collapsed.length > maxLength * 3) return null;
  if (INSTRUCTION_LIKE.test(collapsed) || MARKUP_OR_URL.test(collapsed)) return null;
  const cleaned = collapsed.replace(/[^\p{L}\p{N} '&/,.\-]/gu, '').trim();
  if (cleaned.length < 2) return null;
  return cleaned.slice(0, maxLength).trim();
}

/** Word-bounded literal matcher for a sanitized value; undefined when nothing usable remains. */
function literalRe(value: string): RegExp | undefined {
  const letters = value.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  return letters.length >= 2 ? w(letters) : undefined;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function strArray(value: unknown, max = 12): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const s = str(entry);
    if (s) out.push(s.slice(0, 120));
    if (out.length >= max) break;
  }
  return out;
}

// ── Capture quality ─────────────────────────────────────────────────────────

/** Provisional floor; the model score is uncalibrated, so this only downgrades. */
export const LOW_MODEL_CONFIDENCE_FLOOR = 0.5;

export function assessCaptureQuality(id: Record<string, unknown>): CaptureQuality {
  const note = `${str(id.scan_quality_note)} ${str(id.visual_observation)}`.toLowerCase();
  const confidence = typeof id.confidence_score === 'number' && Number.isFinite(id.confidence_score)
    ? id.confidence_score
    : null;
  return {
    lowLight: /\b(low[- ]light|dim(?:ly)?|dark (?:image|photo|lighting)|underexposed|poor lighting|shadow(?:ed|s)? obscur)/.test(note),
    blurred: /\b(blur(?:red|ry)?|out of focus|motion blur|grainy|pixelated)\b/.test(note),
    occluded: /\b(occlu(?:ded|sion)|partially (?:visible|hidden|obscured|cropped)|cut off|cropped out|obstructed|hidden behind)\b/.test(note),
    lowModelConfidence: confidence !== null && confidence < LOW_MODEL_CONFIDENCE_FLOOR,
    modelConfidenceCalibrated: false,
  };
}

// ── Brand (Intelligence C) ──────────────────────────────────────────────────

export function classifyBrandObservation(id: Record<string, unknown>): BrandObservation {
  const base = {
    method: 'vision_model' as const,
    independentlyVerified: false as const,
    authenticity: 'not_assessed' as const,
    productIdentity: 'not_established' as const,
  };
  const evidence = resolveScannerBrandEvidence(id);
  if (evidence.conflict) return { ...base, status: 'conflicting_evidence', brand: null, established: false };
  if (evidence.verified && evidence.brand) {
    const brand = sanitizeFreeText(evidence.brand, 60);
    if (brand) {
      return {
        ...base,
        status: evidence.source === 'wordmark' ? 'visible_wordmark' : 'visible_logo',
        brand,
        established: true,
      };
    }
  }
  if (id.logo_detected === true) {
    const candidate = sanitizeFreeText(id.logo_brand, 60);
    const conf = str(id.logo_confidence).toLowerCase();
    if (candidate && (conf === 'medium' || conf === 'low')) {
      return { ...base, status: 'possible_logo', brand: candidate, established: false };
    }
    return { ...base, status: 'unidentified_logo', brand: null, established: false };
  }
  // A brand guess with no legible wordmark and no confident logo is a design
  // resemblance. Its name is withheld so a look-alike is never labelled as a
  // luxury brand.
  if (str(id.brand_guess)) {
    return { ...base, status: 'stylistic_resemblance_not_attributed', brand: null, established: false };
  }
  return { ...base, status: 'unknown', brand: null, established: false };
}

// ── Attribute extraction (Intelligence A + B) ───────────────────────────────

export type ExtractOptions = {
  /** 'text' when the identification came from a TextScan query. */
  inputMode: 'image' | 'text';
  /** Original TextScan query (used ONLY to mark customer-stated values). */
  customerText?: string;
};

export function extractGarmentAttributesV2(
  rawIdentification: unknown,
  options: ExtractOptions,
): GarmentAttributesV2 {
  const id = rawIdentification && typeof rawIdentification === 'object' && !Array.isArray(rawIdentification)
    ? rawIdentification as Record<string, unknown>
    : {};
  const quality = assessCaptureQuality(id);
  const isText = options.inputMode === 'text';
  const customerText = isText ? str(options.customerText).toLowerCase().slice(0, 600) : '';
  const source: EvidenceSource = isText ? 'customer_text' : 'visual_recognition';
  const attributes: AttributeObservation[] = [];
  const seen = new Set<string>();

  const captureLimited = quality.lowLight || quality.blurred || quality.lowModelConfidence;

  /** Evidence for a value: customer-stated beats inferred; capture problems downgrade. */
  const evidenceFor = (base: EvidenceState, value: string, re?: RegExp): {
    evidence: EvidenceState;
    qualifier?: AttributeObservation['qualifier'];
  } => {
    if (isText) {
      const stated = re ? re.test(customerText) : customerText.includes(value.replace(/_/g, ' '));
      return stated ? { evidence: 'customer_provided' } : { evidence: 'tentative', qualifier: 'model_estimate' };
    }
    if (captureLimited && (base === 'observed' || base === 'supported_inference')) {
      return { evidence: 'tentative', qualifier: 'capture_limited' };
    }
    return { evidence: base };
  };

  const push = (
    group: AttributeGroup,
    value: string | null,
    base: EvidenceState,
    re?: RegExp,
    forcedQualifier?: AttributeObservation['qualifier'],
  ) => {
    if (!value || attributes.length >= V2_LIMITS.maxAttributes) return;
    const key = `${group}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    const ev = evidenceFor(base, value, re);
    const qualifier = forcedQualifier ?? ev.qualifier;
    attributes.push({ group, value, evidence: ev.evidence, source, ...(qualifier ? { qualifier } : {}) });
  };

  const vocabRe = (vocab: Vocab, value: string): RegExp | undefined =>
    vocab.find(([v]) => v === value)?.[1];

  // Garment identity (existing canonical category authority, then a closed type).
  const itemType = str(id.item_type);
  const subtype = str(id.subtype);
  const category = normalizeCategory(itemType || subtype) || null;
  const knownCategory = category && category !== 'NON_FASHION' && LAYERING_BY_CATEGORY[category] ? category : null;
  const garmentType = firstVocab(GARMENT_TYPE_VOCAB, `${subtype} ${itemType}`);
  if (garmentType) push('garment_type', garmentType, 'supported_inference', vocabRe(GARMENT_TYPE_VOCAB, garmentType));

  // Silhouette and proportion.
  const shapeText = `${str(id.silhouette)} ${str(id.fit)}`;
  for (const v of matchVocab(SILHOUETTE_VOCAB, shapeText, 3)) {
    push('silhouette', v, 'supported_inference', vocabRe(SILHOUETTE_VOCAB, v));
  }
  const featureText = strArray(id.distinctive_features).join(' | ');
  const proportionText = `${str(id.length)} ${str(id.silhouette)} ${subtype} ${featureText}`;
  for (const v of matchVocab(PROPORTION_VOCAB, proportionText, 3)) {
    push('proportion', v, 'supported_inference', vocabRe(PROPORTION_VOCAB, v));
  }

  // Color: the existing v122 resolver keeps display distinctions (camel != brown).
  const primary = resolveColorCertainty(id.primary_color);
  if (primary) {
    const display = sanitizeFreeText(primary.displayColor, 32);
    if (display) push('color_dominant', display.toLowerCase(), 'observed', literalRe(display));
  }
  for (const c of strArray(id.secondary_colors, 4)) {
    const display = sanitizeFreeText(c, 32);
    if (display) push('color_secondary', display.toLowerCase(), 'observed', literalRe(display));
  }

  // Pattern.
  const patternText = `${str(id.pattern)} | ${featureText}`;
  for (const v of matchVocab(PATTERN_VOCAB, patternText, 2)) push('pattern', v, 'observed', vocabRe(PATTERN_VOCAB, v));

  // Surface appearance is what the camera sees; material composition is not.
  const materialText = str(id.material_estimate);
  const surfaceText = `${materialText} | ${featureText} | ${str(id.visual_observation)}`;
  for (const v of matchVocab(SURFACE_VOCAB, surfaceText, 3)) push('surface', v, 'observed', vocabRe(SURFACE_VOCAB, v));
  const material = firstVocab(MATERIAL_VOCAB, materialText);
  if (material) {
    const appearanceOnly = /\b(look|like|effect|appearance|appears|style|faux|imitation|possibly|likely)\b/i.test(materialText) ||
      material === 'suede' || material === 'leather' || material === 'cashmere' || material === 'silk';
    // Never stronger than tentative for a scan, whatever the model says: a photo
    // cannot establish fiber composition. A customer may STATE a material in
    // TextScan; that is recorded as theirs, not as a verified fact.
    const key = `material:${material}`;
    if (attributes.length < V2_LIMITS.maxAttributes && !seen.has(key)) {
      seen.add(key);
      const stated = isText && (vocabRe(MATERIAL_VOCAB, material)?.test(customerText) ?? false);
      attributes.push({
        group: 'material',
        value: material,
        evidence: stated ? 'customer_provided' : 'tentative',
        source,
        ...(stated ? {} : { qualifier: appearanceOnly ? 'appearance_only' as const : 'model_estimate' as const }),
      });
    }
  }

  // Construction: explicit closure/neckline/sleeve fields are direct observations.
  const constructionText = [str(id.closure), str(id.neckline_or_lapel), str(id.sleeve_length), featureText].join(' | ');
  for (const v of matchVocab(CONSTRUCTION_VOCAB, constructionText, 6)) {
    push('construction', v, 'observed', vocabRe(CONSTRUCTION_VOCAB, v));
  }

  // Layering role is derived from the category; mid-layer only for knit/vest types.
  if (knownCategory) {
    const role = garmentType && MID_LAYER_TYPES.has(garmentType) ? 'mid_layer' : LAYERING_BY_CATEGORY[knownCategory];
    if (role) push('layering_role', role, 'supported_inference');
  }

  // Aesthetic and formality are interpretations: never stronger than tentative.
  const styleText = strArray(id.style_tags).join(' | ');
  for (const v of matchVocab(AESTHETIC_VOCAB, styleText, 3)) {
    push('aesthetic', v, isText ? 'supported_inference' : 'tentative', vocabRe(AESTHETIC_VOCAB, v), isText ? undefined : 'model_estimate');
  }
  const occasionText = `${strArray(id.occasion_tags).join(' | ')} | ${styleText}`;
  for (const v of matchVocab(FORMALITY_VOCAB, occasionText, 2)) {
    push('formality', v, isText ? 'supported_inference' : 'tentative', vocabRe(FORMALITY_VOCAB, v), isText ? undefined : 'model_estimate');
  }

  // Distinctive details that no closed group captured: sanitized, bounded.
  let details = 0;
  for (const feature of strArray(id.distinctive_features)) {
    if (details >= V2_LIMITS.maxDistinctiveDetails) break;
    const captured = matchVocab(CONSTRUCTION_VOCAB, feature, 1).length > 0 ||
      matchVocab(PATTERN_VOCAB, feature, 1).length > 0 ||
      matchVocab(PROPORTION_VOCAB, feature, 1).length > 0;
    if (captured) continue;
    const clean = sanitizeFreeText(feature);
    if (!clean) continue;
    push('distinctive_detail', clean.toLowerCase(), 'observed');
    details += 1;
  }

  // Unknown groups: listed, never defaulted.
  const present = new Set(attributes.map((a) => a.group));
  const unknownGroups = ATTRIBUTE_GROUPS.filter((g) =>
    !present.has(g) && g !== 'color_secondary' && g !== 'distinctive_detail'
  );

  const brand = classifyBrandObservation(id);
  const established = (g: AttributeGroup) =>
    attributes.some((a) => a.group === g && (a.evidence === 'observed' || a.evidence === 'supported_inference' || a.evidence === 'customer_provided'));
  const strongGroups = ['silhouette', 'proportion', 'pattern', 'surface', 'construction'].filter((g) =>
    established(g as AttributeGroup)
  ).length;
  let evidenceStatus: GarmentEvidenceStatus;
  if (!knownCategory) evidenceStatus = 'insufficient';
  else if (
    !quality.occluded && !captureLimited && established('color_dominant') && strongGroups >= 2
  ) evidenceStatus = 'sufficient';
  else evidenceStatus = 'partial';

  return {
    category: knownCategory,
    garmentType,
    attributes,
    unknownGroups,
    brand,
    captureQuality: quality,
    evidenceStatus,
  };
}

/** Values of one group (helper for intent/ranking). */
export function valuesOf(attrs: GarmentAttributesV2 | AttributeObservation[], group: AttributeGroup): string[] {
  const list = Array.isArray(attrs) ? attrs : attrs.attributes;
  return list.filter((a) => a.group === group).map((a) => a.value);
}
