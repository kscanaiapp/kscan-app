// Governed Option C customer confirmation (Build 42). verify_jwt = true.
// Stages (app_config, default OFF): option_c_oc02_authorization gates this API;
// option_c_oc03_execution additionally gates the Watchlist write after approval.
import pg from "npm:pg@8.23.1";
import {
  assertAccountActive,
  logEvent,
  requireUser,
  rest,
} from "../_shared/deletion/common.ts";
import { existingAuthorityPorts } from "../_shared/corporateIntelligence/customerAuthorization/authorityBindings.ts";
import { createSupabaseReferenceStore } from "../_shared/corporateIntelligence/readOnlyTools/sessionStore.ts";
import { createOptionCRuntime } from "../_shared/corporateIntelligence/optionCRuntime/runtime.ts";
import { rolePinnedTransactionPool } from "../_shared/corporateIntelligence/optionCRuntime/rolePinnedPool.ts";
import {
  createOptionCEntrypoint,
  memoizeByAuthorization,
  verifyConfirmationChannel,
} from "./handler.ts";

let physical: InstanceType<typeof pg.Pool> | null = null;
function pool() {
  if (!physical) {
    const connectionString = Deno.env.get("SUPABASE_DB_URL");
    if (!connectionString) throw new Error("database_unconfigured");
    physical = new pg.Pool({
      connectionString,
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 2_000,
      application_name: "option-c-confirmation",
    });
    // An idle client error must never crash the isolate; the driver destroys it.
    physical.on("error", () => {});
  }
  return physical;
}
const transactionPool = rolePinnedTransactionPool({
  connect: () => pool().connect(),
});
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
