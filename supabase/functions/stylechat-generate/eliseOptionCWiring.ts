/**
 * Option C port for the Elise turn. Built only for a client advertising
 * `oc02-confirmation-v1`. Reads the stage controls at most once per request,
 * and only on a candidate Watchlist-save turn. The Option C runtime and its
 * direct database pool are loaded by dynamic import ONLY when a proposal is
 * actually attempted, so ordinary Elise turns load and do nothing extra.
 */
import {
  appConfigControlReader,
  type OptionCControls,
  readOptionCControls,
} from '../_shared/corporateIntelligence/optionCRuntime/featureControls.ts';
import type { OptionCTurnPort } from './eliseOptionCTurn.ts';

export function optionCPortFor(
  request: Request,
  conversationId: string,
  readControls: () => Promise<OptionCControls> = () => readOptionCControls(appConfigControlReader),
): OptionCTurnPort {
  let cached: Promise<OptionCControls> | null = null;
  const controls = () => (cached ??= readControls());
  return {
    enabled: async () => (await controls()).proposals === true,
    propose: async (targetRef) => {
      try {
        const live = await import('./eliseOptionCLive.ts');
        return await live.proposeWithLiveRuntime(request, conversationId, targetRef, controls);
      } catch {
        return { status: 'not_available', executed: false };
      }
    },
  };
}
