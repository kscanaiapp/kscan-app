// VTO 2.1 -- the Elise conversation's VTO side, behind ONE seam.
//
// The conversation hook (hooks/useStyleChat.ts) deliberately holds no VTO
// dependency. The screen hands it a callback; at each send the hook asks that
// callback for this send's VTO 2.1 context and, when the reply arrives, hands
// the reply back to `finalize`, which returns the app-owned blocks to store:
//
//   - Wardrobe Gap: only when the send was anchored on the product bound to
//     this conversation, the journey is on, and the reply's Complete the Look
//     metadata validates strictly;
//   - Replacement: only when the send described a live Studio look for this
//     actor, the journey is on, and the reply's intent validates again here.
//
// Nothing here sends, generates, reserves or persists anything itself.

import { isEliseProductAnchorContext, type EliseProductAnchor } from '../style-chat/eliseProductStylingHandoff';
import type { StyleChatHandoffContext } from '../style-chat/styleChatHandoffContext';
import { buildEliseWardrobeGapBlock } from './vtoEliseWardrobeGap';
import {
  buildEliseVtoReplacementBlock,
  buildEliseVtoReplacementContext,
  type EliseVtoReplacementContextWire,
} from './vtoEliseReplacement';
import type { VtoStudioSession } from './vtoStudioSession';

export interface EliseVto21SendContext {
  /** Request field for this send, or null (field omitted). */
  vtoReplacementContext: EliseVtoReplacementContextWire | null;
  /** The blocks this reply earns. Pure; never throws. */
  finalize(reply: { adviceMetadata?: unknown; vtoReplacementIntent?: unknown }): Record<string, unknown>[];
}

export function createEliseVto21SendContext(input: {
  actorKey: string | null;
  activeContext: StyleChatHandoffContext | null | undefined;
  productAnchor: EliseProductAnchor | null;
  wardrobeGapOn: boolean;
  replacementOn: boolean;
  studio: VtoStudioSession | null;
  nowMs?: number;
}): EliseVto21SendContext | null {
  const anchor = input.wardrobeGapOn && input.productAnchor && isEliseProductAnchorContext(input.activeContext)
    ? input.productAnchor
    : null;
  const wire = input.replacementOn ? buildEliseVtoReplacementContext(input.studio, input.actorKey, input.nowMs) : null;
  const studioSessionId = wire && input.studio ? input.studio.sessionId : null;
  if (!anchor && !wire) return null;
  return {
    vtoReplacementContext: wire,
    finalize(reply) {
      const blocks: Record<string, unknown>[] = [];
      try {
        if (anchor) {
          const gap = buildEliseWardrobeGapBlock({ anchor, adviceMetadata: reply.adviceMetadata ?? null });
          if (gap) blocks.push(gap as unknown as Record<string, unknown>);
        }
        if (wire && studioSessionId) {
          const replacement = buildEliseVtoReplacementBlock({ delivery: reply.vtoReplacementIntent, studioSessionId });
          if (replacement) blocks.push(replacement as unknown as Record<string, unknown>);
        }
      } catch {
        return [];
      }
      return blocks;
    },
  };
}
