// VTO 2.1 -- the ONE entry point the Elise bubble uses for VTO 2.1 blocks.
//
// `isEliseVto21BlockType` says whether a stored block belongs to VTO 2.1;
// `EliseVto21Block` renders it (Wardrobe Gap or Replacement), each of which
// re-validates the stored block and re-checks its journey gate at render.
// An unreadable or gated block renders nothing -- never the generic view.

import React from 'react';
import type { StyleChatUiBlock } from '../../services/style-chat/types';
import { ELISE_STYLE_WITH_MY_WARDROBE_PROMPT } from '../../services/style-chat/eliseProductStylingHandoff';
import { ELISE_WARDROBE_GAP_BLOCK_TYPE } from '../../services/vto/vtoEliseWardrobeGap';
import { ELISE_VTO_REPLACEMENT_BLOCK_TYPE } from '../../services/vto/vtoEliseReplacement';
import { EliseWardrobeGapBlock } from './EliseWardrobeGapBlock';
import { EliseReplacementProposalBlock } from './EliseReplacementProposalBlock';

export function isEliseVto21BlockType(type: unknown): boolean {
  return type === ELISE_WARDROBE_GAP_BLOCK_TYPE || type === ELISE_VTO_REPLACEMENT_BLOCK_TYPE;
}

export function EliseVto21Block({
  block,
  onPrefillComposer,
}: {
  block: StyleChatUiBlock;
  onPrefillComposer?: (text: string) => void;
}) {
  if (block?.type === ELISE_WARDROBE_GAP_BLOCK_TYPE) {
    return (
      <EliseWardrobeGapBlock
        block={block}
        onAskAgain={onPrefillComposer ? () => onPrefillComposer(ELISE_STYLE_WITH_MY_WARDROBE_PROMPT) : undefined}
      />
    );
  }
  if (block?.type === ELISE_VTO_REPLACEMENT_BLOCK_TYPE) {
    return <EliseReplacementProposalBlock block={block} />;
  }
  return null;
}
