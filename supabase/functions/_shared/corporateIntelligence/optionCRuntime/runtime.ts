/**
 * Option C runtime composition (B6). Not imported by any deployed entrypoint.
 *
 * Durable persistence: `PostgresRepository` over OC-04's
 * `createTransactionDatabase` — one physical connection from BEGIN to
 * COMMIT/ROLLBACK, bounded acquisition and whole-transaction deadlines, and an
 * uncertain COMMIT is reported, never replayed. MemoryRepository is never used
 * here. The physical pool (e.g. `pg` Pool over the project's reserved
 * SUPABASE_DB_URL) is constructed by the future governed entrypoint and passed
 * in; this module reads no credential and adds no dependency.
 *
 * Stages are independent: `proposals` gates proposal creation (Elise turn),
 * `authorization` gates the confirmation API, `execution` gates OC-03.
 */
import {
  createAuthorizationService,
  type Dependencies,
} from "../customerAuthorization/service.ts";
import { PostgresRepository } from "../customerAuthorization/repository.ts";
import {
  type AuthorityPorts,
  createAuthorityBindings,
  existingAuthorityPorts,
} from "../customerAuthorization/authorityBindings.ts";
import { createOc01TargetResolver } from "../customerAuthorization/targetResolver.ts";
import type { ReferenceStore } from "../readOnlyTools/sessionStore.ts";
import {
  createTransactionDatabase,
  type DriverEvent,
  type TransactionPool,
} from "../governedExecution/transactionDriver.ts";
import {
  appConfigControlReader,
  type OptionCControls,
  readOptionCControls,
} from "./featureControls.ts";
import { createConfirmationHandler } from "./confirmationHandler.ts";
import { createGovernedWatchExecutor } from "../governedExecution/coordinator.ts";
import {
  lockAuthorizationRows,
  lockOc01Product,
} from "../governedExecution/authorityGuards.ts";

export const DEFAULT_LIMITS = Object.freeze({
  acquireTimeoutMs: 2_000,
  transactionTimeoutMs: 5_000,
});

export type OptionCRuntimeInput = {
  pool: TransactionPool;
  store: ReferenceStore;
  verifyCustomerOperation: Dependencies["verifyCustomerOperation"];
  verifyHandoffService?: Dependencies["verifyHandoffService"];
  /** OC-03 service principal guard; omitted means execution is refused. */
  verifyExecutionPrincipal?: (request: Request) => Promise<void>;
  ports?: AuthorityPorts;
  controls?: () => Promise<OptionCControls>;
  limits?: { acquireTimeoutMs: number; transactionTimeoutMs: number };
  now?: () => number;
  emitDriver?: (event: DriverEvent) => void;
  emit?: Dependencies["emit"];
  emitDenied?: Dependencies["emitDenied"];
};

export function createOptionCRuntime(input: OptionCRuntimeInput) {
  const database = createTransactionDatabase(input.pool, {
    ...(input.limits ?? DEFAULT_LIMITS),
    emit: input.emitDriver,
  });
  const repository = new PostgresRepository(database);
  const bindings = createAuthorityBindings(
    input.ports ?? existingAuthorityPorts,
  );
  const controls = input.controls ??
    (() => readOptionCControls(appConfigControlReader));

  function serviceFor(conversationId: string, enabled: boolean) {
    return createAuthorizationService({
      enabled: () => enabled === true,
      ...bindings,
      resolveTarget: createOc01TargetResolver({
        store: input.store,
        conversationId,
        now: input.now,
      }),
      verifyCustomerOperation: input.verifyCustomerOperation,
      verifyHandoffService: input.verifyHandoffService,
      repository,
      now: input.now,
      emit: input.emit,
      emitDenied: input.emitDenied,
    });
  }

  return {
    database,
    controls,
    /** Elise turn: proposal creation gated by the `proposals` stage only. */
    async proposalService(conversationId: string) {
      return serviceFor(conversationId, (await controls()).proposals);
    },
    /** Customer confirmation API gated by the `authorization` stage only. */
    confirmationHandler: createConfirmationHandler({
      controls,
      serviceFor: (conversationId) => serviceFor(conversationId, true),
      displayFor: async (conversationId, request, ref) => {
        const actor = await bindings.authenticate(request);
        const refs = await input.store.load(
          actor.actorId,
          conversationId,
          AbortSignal.timeout(3_000),
        );
        return refs.find((r) => r.product.ref === ref)?.product ?? null;
      },
    }),
    /**
     * OC-03 executor gated by the `execution` AND `authorization` stages (read
     * per call), bound to the real in-transaction guards. Without an execution
     * principal guard every call is refused.
     */
    async executor() {
      const c = await controls();
      return createGovernedWatchExecutor({
        database,
        enabled: () => c.execution === true,
        authorizationEnabled: () => c.authorization === true,
        authenticate: bindings.authenticate,
        verifyCustomerOperation: input.verifyCustomerOperation,
        verifyExecutionPrincipal: input.verifyExecutionPrincipal ??
          (() => Promise.reject(new Error("execution_principal_unconfigured"))),
        lockAuthorization: lockAuthorizationRows,
        lockProduct: lockOc01Product,
      });
    },
  };
}
