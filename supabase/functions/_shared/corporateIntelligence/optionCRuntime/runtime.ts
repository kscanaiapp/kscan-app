/**
 * Option C runtime composition (B6; final integration items 1-4). Composed by
 * the governed `option-c-confirmation` entrypoint and, for proposal creation
 * only, by the Elise turn.
 *
 * Durable persistence: `PostgresRepository` over OC-04's
 * `createTransactionDatabase` — one physical connection from BEGIN to
 * COMMIT/ROLLBACK, bounded acquisition and whole-transaction deadlines, and an
 * uncertain COMMIT is reported, never replayed. MemoryRepository is never used
 * here. The physical pool (the role-pinned `pg` pool in livePool.ts over the project's reserved
 * database URL) is constructed by the governed entrypoint and passed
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
import {
  createGovernedConfirmationHandler,
  type GovernedConfirmationDeps,
} from "./governedConfirmation.ts";
import {
  createExecutionPrincipal,
  type ExecutionPrincipal,
} from "./executionPrincipal.ts";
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
  /**
   * Separate execution principal (OC-02 handoff + OC-03 executor). Defaults to
   * a fresh in-process principal: only requests this runtime mints itself pass.
   */
  principal?: ExecutionPrincipal;
  verifyHandoffService?: Dependencies["verifyHandoffService"];
  verifyExecutionPrincipal?: (request: Request) => Promise<void>;
  ports?: AuthorityPorts;
  controls?: () => Promise<OptionCControls>;
  limits?: { acquireTimeoutMs: number; transactionTimeoutMs: number };
  now?: () => number;
  emitDriver?: (event: DriverEvent) => void;
  emit?: Dependencies["emit"];
  emitDenied?: Dependencies["emitDenied"];
  emitConfirmation?: GovernedConfirmationDeps["emit"];
  emitExecution?: (event: Record<string, unknown>) => void;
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
  const principal = input.principal ?? createExecutionPrincipal();
  const verifyHandoffService = input.verifyHandoffService ??
    principal.verifyHandoffService;
  const verifyExecutionPrincipal = input.verifyExecutionPrincipal ??
    principal.verifyExecutionPrincipal;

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
      verifyHandoffService,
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
    principal,
    /**
     * Governed customer confirmation API (authorization stage). Presentation and
     * approval bind the exact OC-03 Watchlist write; execution after approval
     * runs only through `principal` and only while the execution stage is ON.
     */
    confirmationHandler: createGovernedConfirmationHandler({
      controls,
      serviceFor: (conversationId) => serviceFor(conversationId, true),
      executor: () => executor(),
      principal,
      emit: input.emitConfirmation,
    }),
    executor,
  };

  /**
   * OC-03 executor gated by the `execution` AND `authorization` stages (read
   * per call), bound to the real in-transaction guards and the execution
   * principal: a request the principal did not mint is always refused.
   */
  async function executor() {
    const c = await controls();
    return createGovernedWatchExecutor({
      database,
      enabled: () => c.execution === true,
      authorizationEnabled: () => c.authorization === true,
      authenticate: bindings.authenticate,
      verifyCustomerOperation: input.verifyCustomerOperation,
      verifyExecutionPrincipal,
      lockAuthorization: lockAuthorizationRows,
      lockProduct: lockOc01Product,
      emit: input.emitExecution,
    });
  }
}
