// VTO Evolution 2.1 -- Intelligent Garment Replacement.
//
// "Swap the trousers for something I own", "try it in navy", "back to the
// original": one piece of the Studio's active look changes, everything else
// provably stays, and nothing happens until the customer accepts.
//
// THE CONTRACT
//   1. An INTENT is a closed, typed value (`parseVtoReplacementIntent`). It can
//      come from a Studio control or from Elise, but either way it is data: any
//      unknown kind, extra key or out-of-vocabulary value is rejected whole.
//      An intent never carries a garment, a product, a price or an instruction.
//   2. A PLAN (`planVtoReplacement`) says what the intent means for the current
//      selection: choose an option for one slot, reorder options, refine the
//      search, or restore the original. It never picks a garment.
//   3. A PROPOSAL (`proposeVtoReplacement`) is the explicit before/after
//      record for ONE customer-chosen option: original selection, target slot,
//      original identity, proposed identity, the identities that stay, the
//      source, the eligibility of the result and the decision ('pending').
//   4. A DECISION (`decideVtoReplacement`) accepts or rejects. Accepting
//      against a selection that has moved on since the proposal is refused as
//      'stale' -- a replacement can never land on a look it was not made for.
//
// WHAT NEVER HAPPENS HERE: a generation, a reservation, a provider call, a
// save, a Closet or Watchlist write, a purchase, or an entitlement change.
// Applying an accepted proposal is `setVtoStudioActiveSelection`; restoring is
// `revertVtoStudioToOriginal`; comparing is the existing compare. None of them
// generates. A new try-on of the accepted look is the customer's separate,
// explicit action through the existing governed request.

import type { VtoGarmentInput, VtoGarmentSlot } from '../../types/vto';
import {
  placeVtoOutfitGarment,
  resolveVtoOutfitRequestPlan,
  vtoGarmentIdentity,
  vtoOutfitSelectionKey,
  type VtoOutfitGates,
  type VtoOutfitSelection,
} from './vtoOutfitSelection';
import type { VtoPieceOption } from './vtoInspiration';

export const VTO_REPLACEMENT_CONTRACT_VERSION = 1;

export const VTO_REPLACEMENT_INTENT_KINDS = [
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
export type VtoReplacementIntentKind = (typeof VTO_REPLACEMENT_INTENT_KINDS)[number];

/** Closed vocabularies. Nothing outside them is accepted from any source. */
export const VTO_REPLACEMENT_COLORS = [
  'black', 'white', 'grey', 'navy', 'blue', 'green', 'red', 'pink', 'purple',
  'yellow', 'orange', 'brown', 'beige', 'cream',
] as const;
export const VTO_REPLACEMENT_OCCASIONS = ['casual', 'smart_casual', 'work', 'evening', 'weekend'] as const;
/** Relative only. No price is ever invented. */
export const VTO_REPLACEMENT_BUDGETS = ['lower', 'similar'] as const;

export type VtoReplacementIntent =
  | { kind: 'replace_top' | 'replace_bottom' | 'replace_full_body' | 'prefer_owned' | 'prefer_commerce' | 'restore_original' }
  | { kind: 'change_color'; color: (typeof VTO_REPLACEMENT_COLORS)[number] }
  | { kind: 'change_occasion'; occasion: (typeof VTO_REPLACEMENT_OCCASIONS)[number] }
  | { kind: 'change_budget'; budget: (typeof VTO_REPLACEMENT_BUDGETS)[number] };

const VALUE_KEY: Partial<Record<VtoReplacementIntentKind, { key: string; allowed: readonly string[] }>> = {
  change_color: { key: 'color', allowed: VTO_REPLACEMENT_COLORS },
  change_occasion: { key: 'occasion', allowed: VTO_REPLACEMENT_OCCASIONS },
  change_budget: { key: 'budget', allowed: VTO_REPLACEMENT_BUDGETS },
};

/**
 * Strict parse. Returns null for anything that is not EXACTLY one known
 * intent: unknown kind, extra keys (a garment, a URL, "generate": true), a
 * missing or out-of-vocabulary value, or a non-object.
 */
export function parseVtoReplacementIntent(raw: unknown): VtoReplacementIntent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== 'string' || !(VTO_REPLACEMENT_INTENT_KINDS as readonly string[]).includes(kind)) return null;
  const valueSpec = VALUE_KEY[kind as VtoReplacementIntentKind];
  const allowedKeys = valueSpec ? ['kind', valueSpec.key] : ['kind'];
  const keys = Object.keys(record);
  if (keys.length !== allowedKeys.length || keys.some((k) => !allowedKeys.includes(k))) return null;
  if (valueSpec) {
    const value = record[valueSpec.key];
    if (typeof value !== 'string' || !valueSpec.allowed.includes(value)) return null;
    return { kind, [valueSpec.key]: value } as VtoReplacementIntent;
  }
  return { kind } as VtoReplacementIntent;
}

export type VtoReplacementPlan =
  /** Offer options for this slot; the customer picks one. */
  | { action: 'choose_option'; slot: VtoGarmentSlot }
  /** Show owned (or commerce) options first. Changes no garment. */
  | { action: 'reorder'; prefer: 'owned' | 'commerce' }
  /** Narrow a search the customer runs. Changes no garment. */
  | { action: 'refine'; facet: 'color' | 'occasion' | 'budget'; value: string }
  /** Back to the selection the Studio started from. No generation. */
  | { action: 'restore' }
  /** The intent does not apply to this selection, with the reason. */
  | { action: 'not_applicable'; reason: 'slot_absent' | 'no_original' | 'already_original' };

export function planVtoReplacement(
  intent: VtoReplacementIntent,
  context: { active: VtoOutfitSelection; original: VtoOutfitSelection | null },
): VtoReplacementPlan {
  const { active, original } = context;
  switch (intent.kind) {
    case 'replace_top':
      // Replacing the upper half of a dress is a full-body change, not a top.
      return active.fullBody ? { action: 'not_applicable', reason: 'slot_absent' } : { action: 'choose_option', slot: 'top' };
    case 'replace_bottom':
      return active.fullBody ? { action: 'not_applicable', reason: 'slot_absent' } : { action: 'choose_option', slot: 'bottom' };
    case 'replace_full_body':
      return { action: 'choose_option', slot: 'full_body' };
    case 'prefer_owned':
      return { action: 'reorder', prefer: 'owned' };
    case 'prefer_commerce':
      return { action: 'reorder', prefer: 'commerce' };
    case 'change_color':
      return { action: 'refine', facet: 'color', value: intent.color };
    case 'change_occasion':
      return { action: 'refine', facet: 'occasion', value: intent.occasion };
    case 'change_budget':
      return { action: 'refine', facet: 'budget', value: intent.budget };
    case 'restore_original':
      if (!original) return { action: 'not_applicable', reason: 'no_original' };
      return vtoOutfitSelectionKey(original) === vtoOutfitSelectionKey(active)
        ? { action: 'not_applicable', reason: 'already_original' }
        : { action: 'restore' };
  }
}

/** Stable reorder for `reorder` plans. Same options, nothing added or dropped. */
export function reorderVtoReplacementOptions(options: readonly VtoPieceOption[], prefer: 'owned' | 'commerce'): VtoPieceOption[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort((a, b) => Number(b.option.origin === prefer) - Number(a.option.origin === prefer) || a.index - b.index)
    .map((entry) => entry.option);
}

export type VtoReplacementDecision = 'pending' | 'accepted' | 'rejected' | 'stale';

export type VtoReplacementEligibility =
  | { ok: true; plan: 'single' | 'outfit' }
  | { ok: false; reason: 'slot_mismatch' | 'unsupported_category' | 'outfit_unavailable' | 'inline_limit' | 'needs_top' | 'same_garment' };

export interface VtoReplacementProposal {
  version: typeof VTO_REPLACEMENT_CONTRACT_VERSION;
  /** vtoOutfitSelectionKey of the selection this proposal was made against. */
  baseSelectionKey: string;
  targetSlot: VtoGarmentSlot;
  originalIdentity: string | null;
  proposedIdentity: string;
  /** Identities that stay in the look, in slot order. */
  unchangedIdentities: string[];
  /** Identities the change removes besides the target (e.g. a dress replaced by a top). */
  removedIdentities: string[];
  source: 'owned' | 'commerce';
  eligibility: VtoReplacementEligibility;
  decision: VtoReplacementDecision;
  /** The selection that accepting would apply; null when not eligible. */
  proposedSelection: VtoOutfitSelection | null;
}

function slotGarment(selection: VtoOutfitSelection, slot: VtoGarmentSlot): VtoGarmentInput | null {
  return slot === 'full_body' ? selection.fullBody : selection[slot];
}

function identities(selection: VtoOutfitSelection): string[] {
  return [selection.top, selection.fullBody, selection.bottom]
    .filter((g): g is VtoGarmentInput => Boolean(g))
    .map(vtoGarmentIdentity);
}

/**
 * The before/after record for one chosen option. Pure: computes what WOULD
 * happen and whether the result is servable; applies nothing.
 */
export function proposeVtoReplacement(
  active: VtoOutfitSelection,
  targetSlot: VtoGarmentSlot,
  option: VtoPieceOption,
  gates: VtoOutfitGates,
): VtoReplacementProposal {
  const original = slotGarment(active, targetSlot);
  const proposedIdentity = vtoGarmentIdentity(option.garment);
  // Typed against the contract so literal fields (version, decision) keep
  // their literal types when spread into the proposal below.
  const base: Pick<
    VtoReplacementProposal,
    'version' | 'baseSelectionKey' | 'targetSlot' | 'originalIdentity' | 'proposedIdentity' | 'source' | 'decision'
  > = {
    version: VTO_REPLACEMENT_CONTRACT_VERSION,
    baseSelectionKey: vtoOutfitSelectionKey(active),
    targetSlot,
    originalIdentity: original ? vtoGarmentIdentity(original) : null,
    proposedIdentity,
    source: option.origin,
    decision: 'pending',
  };
  const refuse = (reason: Extract<VtoReplacementEligibility, { ok: false }>['reason']): VtoReplacementProposal => ({
    ...base,
    unchangedIdentities: identities(active),
    removedIdentities: [],
    eligibility: { ok: false, reason },
    proposedSelection: null,
  });

  if (base.originalIdentity === proposedIdentity) return refuse('same_garment');
  const placed = placeVtoOutfitGarment(active, option.garment, gates);
  if (placed.ok === false) return refuse(placed.reason);
  if (placed.slot !== targetSlot) return refuse('slot_mismatch');

  const before = new Set(identities(active));
  const after = identities(placed.selection);
  const unchanged = after.filter((id) => id !== proposedIdentity && before.has(id));
  const removed = [...before].filter((id) => !after.includes(id) && id !== base.originalIdentity);
  const plan = resolveVtoOutfitRequestPlan(placed.selection, gates);
  const eligibility: VtoReplacementEligibility = plan.kind === 'single' || plan.kind === 'outfit'
    ? { ok: true, plan: plan.kind }
    : { ok: false, reason: plan.kind === 'needs_top' ? 'needs_top' : 'outfit_unavailable' };
  return {
    ...base,
    unchangedIdentities: unchanged,
    removedIdentities: removed,
    eligibility,
    proposedSelection: eligibility.ok ? placed.selection : null,
  };
}

export type VtoReplacementDecisionOutcome =
  | { proposal: VtoReplacementProposal; apply: VtoOutfitSelection }
  | { proposal: VtoReplacementProposal; apply: null };

/**
 * Record the customer's decision. Only a pending, eligible proposal made
 * against the CURRENT selection can be accepted; anything else returns
 * `apply: null`. Decisions are final: a decided proposal cannot be re-decided.
 */
export function decideVtoReplacement(
  proposal: VtoReplacementProposal,
  currentActive: VtoOutfitSelection,
  decision: 'accept' | 'reject',
): VtoReplacementDecisionOutcome {
  if (proposal.decision !== 'pending') return { proposal, apply: null };
  if (decision === 'reject') return { proposal: { ...proposal, decision: 'rejected' }, apply: null };
  if (vtoOutfitSelectionKey(currentActive) !== proposal.baseSelectionKey) {
    return { proposal: { ...proposal, decision: 'stale', proposedSelection: null }, apply: null };
  }
  if (!proposal.eligibility.ok || !proposal.proposedSelection) return { proposal, apply: null };
  return { proposal: { ...proposal, decision: 'accepted' }, apply: proposal.proposedSelection };
}

export const VTO_REPLACEMENT_COPY = Object.freeze({
  intents: Object.freeze({
    replace_top: 'Swap the top',
    replace_bottom: 'Swap the bottom',
    replace_full_body: 'Swap the outfit piece',
    prefer_owned: 'Show what I own first',
    prefer_commerce: 'Show items to shop first',
    change_color: 'Try another colour',
    change_occasion: 'Style for another occasion',
    change_budget: 'Look at lower-priced options',
    restore_original: 'Back to original selection',
  }),
  before: 'Now',
  after: 'With this change',
  stays: 'Stays the same',
  accept: 'Use this change',
  reject: 'Keep current look',
  stale: 'Your look changed since this suggestion. Choose again.',
  notVisualizedYet: 'This change has not been tried on yet. Tap Try it on to see it.',
});
