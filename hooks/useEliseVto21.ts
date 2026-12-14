// VTO 2.1 -- the Elise screen's single VTO seam.
//
// Gives the conversation screen (a) the send-context callback the
// conversation hook calls at each send, and (b) nothing else. Both journeys
// are gated here by their mount table and experience control (default OFF),
// and again when their blocks render.

import { useCallback } from 'react';
import { currentActorScopeKey } from '../services/actorScope';
import type { EliseProductAnchor } from '../services/style-chat/eliseProductStylingHandoff';
import type { StyleChatHandoffContext } from '../services/style-chat/styleChatHandoffContext';
import { createEliseVto21SendContext, type EliseVto21SendContext } from '../services/vto/vtoEliseConversation';
import { isVto21EliseJourneyEnabled } from '../services/vto/vtoResultStyling';
import { getVtoStudioSession } from '../services/vto/vtoStudioSessionStore';
import { useVtoOutfitControls } from './useVtoOutfitGates';

export function useEliseVto21SendContext(productAnchor: EliseProductAnchor | null) {
  const { experiences } = useVtoOutfitControls();
  const wardrobeGapOn = isVto21EliseJourneyEnabled('style_with_wardrobe', experiences);
  const replacementOn = isVto21EliseJourneyEnabled('replacement', experiences);
  return useCallback(
    (activeContext: StyleChatHandoffContext | null | undefined): EliseVto21SendContext | null => {
      if (!wardrobeGapOn && !replacementOn) return null;
      return createEliseVto21SendContext({
        actorKey: currentActorScopeKey(),
        activeContext,
        productAnchor,
        wardrobeGapOn,
        replacementOn,
        studio: replacementOn ? getVtoStudioSession() : null,
      });
    },
    [productAnchor, wardrobeGapOn, replacementOn],
  );
}
