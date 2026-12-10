/**
 * Build 42 / VTO 2.1 -- Elise replacement intent (server half).
 *
 * Lets Elise SUGGEST one change to the customer's active Try-On Studio look
 * ("swap the trousers for something I own", "try it in navy", "back to the
 * original") as a closed, typed value the mobile replacement engine already
 * understands (services/vto/vtoReplacement.ts, `parseVtoReplacementIntent`).
 *
 * WHAT THIS IS
 *   - A suggestion. The client re-validates it with its own strict parser,
 *     plans it with the existing planner, and shows a before/after proposal the
 *     customer must explicitly accept. Elise never selects a garment, never
 *     generates, never saves, never purchases, never touches an entitlement.
 *   - Separate from the `<actions>` contract on purpose. That contract is
 *     navigation-only and has a second, looser validator (E-2) that can replace
 *     its output; a garment-change intent must not share either path. It rides
 *     its own tag, its own validator and its own response field.
 *
 * WHAT IS REJECTED (the whole intent, never repaired)
 *   - unknown kinds, extra keys, out-of-vocabulary values, non-strings;
 *   - anything carrying an id, a URL, a product, a price or an instruction
 *     (impossible by construction: only `kind` and one vocabulary key survive);
 *   - an intent the customer's look cannot take (replace_top on a dress look,
 *     restore_original with no original), judged against the request context;
 *   - more than one intent, or an intent when the request carried no Studio
 *     context.
 *
 * Flag: ELISE_VTO_REPLACEMENT_INTENT_V1_ENABLED (default OFF). Off -> the
 * request field is ignored, no instruction is added, no tag is stripped, and
 * the response is byte-identical to before.
 *
 * Pure: no network, no clock, no randomness, no model call.
 */

export const ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION = 'elise_vto_replacement_intent_v1';
export const ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION = 'elise_vto_replacement_context_v1';

/**
 * Closed vocabularies. These MUST equal the mobile engine's
 * VTO_REPLACEMENT_INTENT_KINDS / _COLORS / _OCCASIONS / _BUDGETS exactly; both
 * sides pin the same literal lists in their tests.
 */
export const ELISE_VTO_REPLACEMENT_INTENT_KINDS = [
  'replace_top',
  'replace_bottom',
  'replace_full_body',
  'prefer_owned',
  'prefer_commerce',
  'change_color',
  'change_occasion',
  'change_budget',
  'restore_original',
] as const;
export type EliseVtoReplacementIntentKind = (typeof ELISE_VTO_REPLACEMENT_INTENT_KINDS)[number];

export const ELISE_VTO_REPLACEMENT_COLORS = [
  'black', 'white', 'grey', 'navy', 'blue', 'green', 'red', 'pink', 'purple',
  'yellow', 'orange', 'brown', 'beige', 'cream',
] as const;
export const ELISE_VTO_REPLACEMENT_OCCASIONS = ['casual', 'smart_casual', 'work', 'evening', 'weekend'] as const;
export const ELISE_VTO_REPLACEMENT_BUDGETS = ['lower', 'similar'] as const;

const VALUE_KEY: Partial<Record<EliseVtoReplacementIntentKind, { key: string; allowed: readonly string[] }>> = {
  change_color: { key: 'color', allowed: ELISE_VTO_REPLACEMENT_COLORS },
  change_occasion: { key: 'occasion', allowed: ELISE_VTO_REPLACEMENT_OCCASIONS },
  change_budget: { key: 'budget', allowed: ELISE_VTO_REPLACEMENT_BUDGETS },
};

export type EliseVtoReplacementIntent =
  | { kind: Exclude<EliseVtoReplacementIntentKind, 'change_color' | 'change_occasion' | 'change_budget'> }
  | { kind: 'change_color'; color: string }
  | { kind: 'change_occasion'; occasion: string }
  | { kind: 'change_budget'; budget: string };

export type EliseVtoStudioSlot = 'top' | 'bottom' | 'full_body';

/** What the client says the active Studio look has. Shape only, no identity. */
export interface EliseVtoReplacementContext {
  slots: EliseVtoStudioSlot[];
  hasOriginal: boolean;
}

export interface EliseVtoReplacementIntentDelivery {
  contractVersion: typeof ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION;
  intent: EliseVtoReplacementIntent;
}

const SLOTS: readonly EliseVtoStudioSlot[] = ['top', 'bottom', 'full_body'];
const CONTEXT_KEYS = ['contractVersion', 'slots', 'hasOriginal'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strict read of the request's `vtoReplacementContext`. It carries only the
 * SHAPE of the active look (which slots exist, whether an original exists) --
 * never a garment, id, image or product. Anything else -> null.
 */
export function parseEliseVtoReplacementContext(raw: unknown): EliseVtoReplacementContext | null {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== CONTEXT_KEYS.length || keys.some((key) => !CONTEXT_KEYS.includes(key))) return null;
  if (raw.contractVersion !== ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION) return null;
  if (typeof raw.hasOriginal !== 'boolean') return null;
  if (!Array.isArray(raw.slots) || raw.slots.length === 0 || raw.slots.length > SLOTS.length) return null;
  const slots: EliseVtoStudioSlot[] = [];
  for (const slot of raw.slots) {
    if (typeof slot !== 'string' || !(SLOTS as readonly string[]).includes(slot)) return null;
    if (slots.includes(slot as EliseVtoStudioSlot)) return null;
    slots.push(slot as EliseVtoStudioSlot);
  }
  // A full-body look has no separate top or bottom.
  if (slots.includes('full_body') && slots.length > 1) return null;
  return { slots, hasOriginal: raw.hasOriginal };
}

/** Prompt block, appended only when the flag is on AND the context is valid. */
export function buildEliseVtoReplacementInstructions(context: EliseVtoReplacementContext): string {
  const pieces = context.slots.includes('full_body') ? 'a one-piece garment' : context.slots.join(' and ');
  return [
    'TRY-ON STUDIO REPLACEMENT SUGGESTIONS:',
    `The customer has an active try-on look made of ${pieces}.`,
    'When, and only when, the customer asks to change ONE thing about that look, you may suggest it by appending exactly one tag after your reply text:',
    '<vto_intent>{"kind":"replace_bottom"}</vto_intent>',
    'Allowed kinds: replace_top, replace_bottom, replace_full_body, prefer_owned, prefer_commerce, restore_original, change_color (add "color": one of black, white, grey, navy, blue, green, red, pink, purple, yellow, orange, brown, beige, cream), change_occasion (add "occasion": one of casual, smart_casual, work, evening, weekend), change_budget (add "budget": lower or similar).',
    'Never include garment names, ids, links, prices, or any other field. Never say you changed, generated, saved or bought anything: the customer chooses a replacement and decides whether to keep it.',
  ].join('\n');
}

/**
 * Splits model output into visible text and the raw intent. EVERY tag is
 * stripped from the visible text; only a text with exactly one parseable tag
 * yields a raw intent.
 */
export function extractEliseVtoReplacementIntentBlock(rawText: string): { text: string; rawIntent: unknown } {
  const text = typeof rawText === 'string' ? rawText : '';
  const matches = [...text.matchAll(/<vto_intent>([\s\S]*?)<\/vto_intent>/gi)];
  const cleaned = text
    .replace(/<vto_intent>[\s\S]*?<\/vto_intent>/gi, ' ')
    .replace(/<\/?vto_intent>/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  if (matches.length !== 1) return { text: cleaned, rawIntent: null };
  try {
    return { text: cleaned, rawIntent: JSON.parse(matches[0][1]) };
  } catch {
    return { text: cleaned, rawIntent: null };
  }
}

/** Whether this intent can apply to a look of this shape. */
function applicable(intent: EliseVtoReplacementIntent, context: EliseVtoReplacementContext): boolean {
  switch (intent.kind) {
    case 'replace_top':
      return context.slots.includes('top');
    case 'replace_bottom':
      return context.slots.includes('bottom');
    case 'replace_full_body':
      return context.slots.includes('full_body');
    case 'restore_original':
      return context.hasOriginal;
    default:
      return true;
  }
}

/**
 * Strict validation. Returns the delivery, or null for anything that is not
 * EXACTLY one known, applicable intent. Never repairs, never substitutes.
 */
export function validateEliseVtoReplacementIntent(
  raw: unknown,
  context: EliseVtoReplacementContext | null,
): EliseVtoReplacementIntentDelivery | null {
  if (!context || !isRecord(raw)) return null;
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(ELISE_VTO_REPLACEMENT_INTENT_KINDS as readonly string[]).includes(kind)) {
    return null;
  }
  const spec = VALUE_KEY[kind as EliseVtoReplacementIntentKind];
  const allowedKeys = spec ? ['kind', spec.key] : ['kind'];
  const keys = Object.keys(raw);
  if (keys.length !== allowedKeys.length || keys.some((key) => !allowedKeys.includes(key))) return null;
  let intent: EliseVtoReplacementIntent;
  if (spec) {
    const value = raw[spec.key];
    if (typeof value !== 'string' || !spec.allowed.includes(value)) return null;
    intent = { kind, [spec.key]: value } as EliseVtoReplacementIntent;
  } else {
    intent = { kind } as EliseVtoReplacementIntent;
  }
  if (!applicable(intent, context)) return null;
  return { contractVersion: ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION, intent };
}
