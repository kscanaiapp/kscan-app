/**
 * Option C inside the Elise OC-01 turn (final integration items 5, 6).
 *
 * Elise may PROPOSE one Watchlist save; she never performs it. A proposal is
 * created only when ALL of these hold for this request:
 *  - the client advertises `oc02-confirmation-v1` (it can show the
 *    confirmation screen); otherwise the turn is byte-identical to today's
 *    read-only decline;
 *  - the message is a Watchlist save request and nothing else that is
 *    unsupported (buy, checkout, cart, Closet, alerts stay declined);
 *  - the customer has live OC-01 cards and the planner names exactly one;
 *  - the `proposals` stage is ON (read only on such a turn: no extra I/O on
 *    ordinary turns).
 * The model receives only trusted guidance; the client receives a separate
 * structured `optionCProposal` delivery. Elise's prose may never claim the
 * item is saved: a completion claim is replaced by server-authored copy.
 */
import type { BridgeOutcome } from '../_shared/corporateIntelligence/optionCRuntime/eliseProposalBridge.ts';

export const OPTION_C_CLIENT_CAPABILITY = 'oc02-confirmation-v1' as const;
export const OPTION_C_DELIVERY_VERSION = 'oc02-proposal-delivery-v1' as const;

export function clientAdvertisesOptionC(header: string | null): boolean {
  if (typeof header !== 'string' || header.length > 256) return false;
  return header.split(',').map((c) => c.trim()).includes(OPTION_C_CLIENT_CAPABILITY);
}

/** Server ports; present only for a confirmation-capable client. */
export type OptionCTurnPort = {
  /** `proposals` stage, read lazily on a candidate save turn only. */
  enabled: () => Promise<boolean>;
  /** Bridge to OC-02 for one OC-01 card ref (`p_<uuid>`). Never throws. */
  propose: (targetRef: string) => Promise<BridgeOutcome>;
};

const WATCHLIST_SAVE =
  /\b(?:add (?:it|this|that|one|(?:#|number )?\d|the \w+(?: \w+)?)? ?to (?:my )?watch ?list|(?:save|track|watch) (?:it|this|that|one|#?\d|number \d|the \w+(?: one)?)(?: for me)?(?: (?:to|in|on) (?:my )?watch ?list)?)\b/i;
const OTHER_UNSUPPORTED =
  /\b(?:buy|purchase|check ?out|pay for|place (?:an |the )?order|order (?:it|this|that|them|one|#?\d)|(?:to|in|into) (?:my )?(?:cart|shopping bag|closet|wardrobe)|price alert|set (?:a |an )?alert|notify me|target price)\b/i;

/** A Watchlist save request that asks for nothing else unsupported. */
export function isWatchlistSaveRequest(message: string): boolean {
  const m = message.slice(0, 600);
  return WATCHLIST_SAVE.test(m) && !OTHER_UNSUPPORTED.test(m);
}

export type OptionCDelivery =
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'awaiting_confirmation';
    conversationId: string;
    proposalId: string;
    revision: number;
    expiresAt: number;
    resultNumber: number;
    executed: false;
  }
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'not_watchable';
    fallback: 'use_existing_save_control';
    resultNumber: number;
    executed: false;
  }
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'denied';
    reason: 'consent_or_entitlement_required' | 'account_unavailable';
    executed: false;
  }
  | {
    version: typeof OPTION_C_DELIVERY_VERSION;
    status: 'needs_selection' | 'unavailable';
    executed: false;
  };

export type OptionCTurnResult = {
  delivery: OptionCDelivery;
  /** Trusted guidance for the model (no ids, tokens or target details). */
  guidance: string;
};

const GUIDANCE: Record<OptionCDelivery['status'], string> = {
  awaiting_confirmation:
    'Watchlist: a save of the result the customer chose has been PREPARED, not done. It needs the customer\'s approval on the confirmation screen in the app. Do not say it is saved, added, tracked or done; say it is ready for them to review and confirm.',
  not_watchable:
    'Watchlist: this item cannot be saved to the Watchlist from chat. Tell the customer they can use the save button on that product card. Do not say it is saved.',
  denied:
    'Watchlist: saving from chat is not available for this account right now (it requires K+ and AI processing consent). Do not say anything was saved.',
  needs_selection:
    'Watchlist: it is not clear which single result the customer wants saved. Ask which numbered result to save. Do not say anything was saved.',
  unavailable:
    'Watchlist: saving from chat is not available right now. Do not say anything was saved; the customer can use the save button on a product card.',
};

export function optionCResult(
  outcome: BridgeOutcome | null,
  conversationId: string,
  resultNumber: number | null,
): OptionCTurnResult {
  const v = OPTION_C_DELIVERY_VERSION;
  let delivery: OptionCDelivery;
  if (resultNumber === null || !outcome) {
    delivery = { version: v, status: resultNumber === null ? 'needs_selection' : 'unavailable', executed: false };
  } else if (outcome.status === 'proposal_created') {
    delivery = {
      version: v,
      status: 'awaiting_confirmation',
      conversationId,
      proposalId: outcome.delivery.proposalId,
      revision: outcome.delivery.revision,
      expiresAt: outcome.delivery.expiresAt,
      resultNumber,
      executed: false,
    };
  } else if (outcome.status === 'not_watchable') {
    delivery = { version: v, status: 'not_watchable', fallback: 'use_existing_save_control', resultNumber, executed: false };
  } else if (outcome.status === 'denied') {
    delivery = { version: v, status: 'denied', reason: outcome.reason, executed: false };
  } else {
    delivery = { version: v, status: 'unavailable', executed: false };
  }
  return { delivery, guidance: GUIDANCE[delivery.status] };
}

/** Server-authored replacement when Elise claims an effect that has not happened. */
export const OPTION_C_FALLBACK_COPY: Record<OptionCDelivery['status'], string> = {
  awaiting_confirmation: 'I\'ve set that up for your Watchlist. Review the details and confirm to save it.',
  not_watchable: 'I can\'t save that one from here, but you can tap the save button on its product card.',
  denied: 'Saving to your Watchlist from chat isn\'t available for your account right now. You can still use the save button on a product card.',
  needs_selection: 'Which one would you like me to set up for your Watchlist? Tell me its number.',
  unavailable: 'I can\'t save that from chat right now, but you can tap the save button on a product card.',
};

const COMPLETION_CLAIM =
  /\b(?:i(?:'ve| have)?\s+(?:just\s+)?(?:saved|added|tracked|put|placed)\b|(?:has|have)\s+been\s+(?:saved|added)|(?:is|are)\s+(?:now\s+)?(?:saved|in your watch ?list|on your watch ?list)|(?:now|already)\s+(?:tracking|watching)\b|saved (?:it|that|this) (?:to|in|for))/i;

/** Replaces the whole reply when it claims a completed save (completion comes only from OC-03). */
export function enforceOptionCProse(text: string, status: OptionCDelivery['status']): { text: string; replaced: boolean } {
  return COMPLETION_CLAIM.test(text)
    ? { text: OPTION_C_FALLBACK_COPY[status], replaced: true }
    : { text, replaced: false };
}
