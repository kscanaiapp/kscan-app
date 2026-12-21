import type { ActorScope } from '../actorScope';
import type { EliseCommerceResults } from './eliseCommerceResults';
import type { VtoGarmentInput } from '../../types/vto';
import { buildVtoGarmentFromCommerceRecord } from '../vto/vtoCommerceGarment';
import { closetServerIdFromCandidate } from '../vto/vtoEliseWardrobeGap';
import {
  EMPTY_VTO_OUTFIT_SELECTION,
  placeVtoOutfitGarment,
  resolveVtoOutfitRequestPlan,
  type VtoOutfitGates,
} from '../vto/vtoOutfitSelection';

const strategies = {
  wardrobe_first: 'Wardrobe First',
  wardrobe_elevation: 'Wardrobe Elevation',
  style_discovery: 'Style Discovery',
};
const role = (s: unknown) => typeof s === 'string' && /^[a-z_]{1,32}$/.test(s) ? s.replace(/_/g, ' ') : '';
type Piece = { slot: 'top' | 'bottom' | 'full_body'; closetId?: string; product?: VtoGarmentInput };
export type Choice = { key: string; label: string; pieces: Piece[]; extra: string[] };
export type Review = {
  scope: ActorScope;
  turns: { title: string; summary: string; choices: Choice[] }[];
  guidance: string;
};

// Only the authenticated live reply supplies choices. No reconstruction from saved
// messages, model prose, route parameters or the customer's next commerce turn.
export function readOutfitReview(
  reply: any,
  commerce: EliseCommerceResults | null,
  scope: ActorScope,
): Review | null {
  const block = reply?.outfitIntelligence;
  if (
    !scope?.actorId || typeof scope.requestId !== 'string' || !scope.requestId || !block ||
    block.contractVersion !== 'elise_outfit_intelligence_v1' ||
    block.vtoReadiness?.autoGenerate !== false || block.vtoReadiness?.requiresExplicitTryOn !== true ||
    !Array.isArray(block.looks) || block.looks.length > 3
  ) return null;
  const offers = Array.isArray(reply.outfitReviewOptions) && reply.outfitReviewOptions.length <= 12
    ? reply.outfitReviewOptions
    : [];
  const turns: Review['turns'] = [];
  const seen = new Set<string>();
  for (const look of block.looks) {
    if (
      !look || typeof look.strategy !== 'string' || !Object.hasOwn(strategies, look.strategy) ||
      typeof look.lookId !== 'string' || !/^outfit_[123]$/.test(look.lookId) || seen.has(look.lookId) ||
      !Array.isArray(look.components) || !look.components.length || look.components.length > 6 ||
      !Array.isArray(look.commerceAlternatives) || look.commerceAlternatives.length > 3 ||
      look.components.some((p: any) => !role(p?.role))
    ) return null;
    seen.add(look.lookId);
    const choices: Choice[] = [];
    for (const offer of offers) {
      if (
        offer?.lookId !== look.lookId || !Array.isArray(offer.pieces) ||
        offer.pieces.length < 1 || offer.pieces.length > 2 || !Array.isArray(offer.contextOnly) ||
        offer.contextOnly.length + offer.pieces.length !== look.components.length
      ) continue;
      const pieces: Piece[] = [];
      const extra: string[] = [];
      let cardTitle = '';
      for (const [i, p] of look.components.entries()) {
        if (offer.contextOnly.includes(i)) {
          extra.push(role(p.role));
          continue;
        }
        const item = offer.pieces[pieces.length];
        if (
          !item || !['top', 'bottom', 'full_body'].includes(item.slot) ||
          pieces.some((x) => x.slot === item.slot)
        ) break;
        if (
          p.source === 'styling_concept' && p.role === look.elevationRole && !cardTitle &&
          Number.isInteger(offer.card) && item.cardNumber === offer.card && commerce?.status === 'ready' &&
          look.commerceAlternatives.some((a: any) => a?.cardNumber === offer.card)
        ) {
          if (
            !Array.isArray(commerce.products) ||
            commerce.products.filter((c) => c?.number === offer.card).length !== 1
          ) break;
          const card = commerce.products.find((c) => c.number === offer.card);
          if (!card?.imageUrl || typeof item.category !== 'string') break;
          const product = buildVtoGarmentFromCommerceRecord({ ...card, category: item.category });
          if (!product?.imageUrl) break;
          pieces.push({ slot: item.slot, product });
          cardTitle = ' · Product ' + card.number + ' · ' + card.title;
        } else {
          if (
            p.relationship !== 'owned' || typeof p.candidateId !== 'string' ||
            item.candidateId !== p.candidateId || p.vtoSlot !== item.slot || p.vtoStatus !== 'renderable_slot'
          ) break;
          const closetId = closetServerIdFromCandidate(p.candidateId);
          if (!closetId) break;
          pieces.push({ slot: item.slot, closetId });
        }
      }
      if (
        pieces.length !== offer.pieces.length || pieces.length + extra.length !== look.components.length ||
        (offer.card !== null) !== Boolean(cardTitle)
      ) continue;
      const key = look.lookId + '-' + (offer.card ?? 'closet');
      if (!choices.some((x) => x.key === key)) {
        choices.push({
          key,
          pieces,
          extra,
          label: 'Select ' + pieces.map((p) => role(p.slot)).join(' + ') + cardTitle,
        });
      }
    }
    turns.push({
      title: strategies[look.strategy as keyof typeof strategies],
      choices,
      summary: look.components.map((p: any) =>
        role(p.role) +
        (p.relationship === 'owned' ? ' (Closet)' : p.source === 'styling_concept' ? ' (idea)' : '')
      ).join(' · '),
    });
  }
  const gap = role(block.prioritizedGaps?.[0]?.role);
  const verdict = role(block.wardrobeInvestment?.verdict);
  if (!turns.length && !verdict && !gap) return null;
  return {
    scope,
    turns,
    guidance: [
      gap && 'Consider a ' + gap + ' to round out the look.',
      verdict && 'Based on reviewed items: ' + verdict + '.',
    ].filter(Boolean).join(' '),
  };
}

export function resolveChoice(
  choice: Choice,
  gates: VtoOutfitGates,
  byId: Map<string, { garment: VtoGarmentInput }>,
  turn: string,
) {
  let selection = EMPTY_VTO_OUTFIT_SELECTION;
  for (const piece of choice.pieces) {
    const garment = piece.product ?? byId.get(piece.closetId ?? '')?.garment;
    if (
      !garment || (piece.closetId && (garment.source?.type !== 'closet_item' ||
        garment.source.closetItemId.toLowerCase() !== piece.closetId.toLowerCase()))
    ) return null;
    const placed = placeVtoOutfitGarment(
      selection,
      { ...garment, reviewContext: turn + ':' + choice.key },
      gates,
    );
    if (!placed.ok || placed.slot !== piece.slot || placed.replaced.length) return null;
    selection = placed.selection;
  }
  const plan = resolveVtoOutfitRequestPlan(selection, gates);
  if (plan.kind === 'outfit' && choice.pieces.length === 2) {
    return { selection, primary: plan.top, bottom: plan.bottom };
  }
  if (plan.kind === 'single' && choice.pieces.length === 1) {
    return { selection, primary: plan.garment, bottom: null };
  }
  return null;
}
