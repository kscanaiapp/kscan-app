// Governed Option C customer confirmation (Build 42). verify_jwt = true.
// Stages (app_config, default OFF): option_c_oc02_authorization gates this API;
// option_c_oc03_execution additionally gates the Watchlist write after approval.
import {
  assertAccountActive,
  logEvent,
  requireUser,
  rest,
} from "../_shared/deletion/common.ts";
import { existingAuthorityPorts } from "../_shared/corporateIntelligence/customerAuthorization/authorityBindings.ts";
import { createSupabaseReferenceStore } from "../_shared/corporateIntelligence/readOnlyTools/sessionStore.ts";
import { createOptionCRuntime } from "../_shared/corporateIntelligence/optionCRuntime/runtime.ts";
import { liveTransactionPool } from "../_shared/corporateIntelligence/optionCRuntime/livePool.ts";
import {
  createOptionCEntrypoint,
  memoizeByAuthorization,
  verifyConfirmationChannel,
} from "./handler.ts";

const transactionPool = liveTransactionPool("option-c-confirmation", 3);
const store = createSupabaseReferenceStore(rest);
const metadata = (event: string) => (fields: object) =>
  logEvent(event, fields as Record<string, unknown>);

Deno.serve(createOptionCEntrypoint({
  handlerFor: () =>
    createOptionCRuntime({
      pool: transactionPool,
      store,
      verifyCustomerOperation: verifyConfirmationChannel,
      ports: {
        ...existingAuthorityPorts,
        requireUser: memoizeByAuthorization(requireUser),
        assertAccountActive,
      },
      emit: metadata("oc02_audit"),
      emitDenied: metadata("oc02_denied"),
      emitDriver: metadata("oc04_transaction"),
      emitConfirmation: metadata("oc_confirmation"),
      emitExecution: metadata("oc03_execution"),
    }).confirmationHandler,
  log: logEvent,
}));
