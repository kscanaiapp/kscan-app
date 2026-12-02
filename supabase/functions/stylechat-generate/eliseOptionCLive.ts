/**
 * Live Option C proposal creation for the Elise turn (dynamic import only).
 * Creates an OC-02 proposal through the governed service; it never presents,
 * approves, hands off or executes. Identity, lifecycle, consent, K+ and target
 * are re-resolved server-side by the OC-02 service from the customer's own
 * verified request; the model's suggestion is only `{ capability, targetRef }`.
 */
import { logEvent, rest } from '../_shared/deletion/common.ts';
import { createSupabaseReferenceStore } from '../_shared/corporateIntelligence/readOnlyTools/sessionStore.ts';
import { createOptionCRuntime } from '../_shared/corporateIntelligence/optionCRuntime/runtime.ts';
import { liveTransactionPool } from '../_shared/corporateIntelligence/optionCRuntime/livePool.ts';
import { type BridgeOutcome, proposeFromElise } from '../_shared/corporateIntelligence/optionCRuntime/eliseProposalBridge.ts';
import type { OptionCControls } from '../_shared/corporateIntelligence/optionCRuntime/featureControls.ts';

const pool = liveTransactionPool('stylechat-generate-option-c', 2);
const store = createSupabaseReferenceStore(rest);
const metadata = (event: string) => (fields: object) => logEvent(event, fields as Record<string, unknown>);

export async function proposeWithLiveRuntime(
  request: Request,
  conversationId: string,
  targetRef: string,
  controls: () => Promise<OptionCControls>,
): Promise<BridgeOutcome> {
  const runtime = createOptionCRuntime({
    pool,
    store,
    controls,
    // Not a confirmation route: no customer confirmation operation is accepted here.
    verifyCustomerOperation: () => Promise.reject(new Error('not_a_confirmation_route')),
    emit: metadata('oc02_audit'),
    emitDenied: metadata('oc02_denied'),
    emitDriver: metadata('oc04_transaction'),
  });
  const service = await runtime.proposalService(conversationId);
  return await proposeFromElise({
    request,
    controls,
    service: () => service,
    suggestion: { capability: 'save_watchlist', targetRef },
  });
}
