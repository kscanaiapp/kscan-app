/**
 * Option C physical-connection pool binding (final integration, item 4).
 *
 * Adapts a `pg`-style pool (one physical connection per checkout) to OC-04's
 * `TransactionPool`. The project's reserved SUPABASE_DB_URL logs in as a
 * privileged role, so every transaction is narrowed IMMEDIATELY after BEGIN to
 * the reviewed execution role with `SET LOCAL ROLE` and verified with
 * `current_user` before the transaction body may run. The reviewed privileges
 * are the governed migrations' grants to `service_role` (20261202052900 /
 * 20261202052906): private schemas, no ledger DELETE, purge by definer
 * function only. These are exactly the privileges the real-PostgreSQL
 * certification exercised (its pool also runs as `service_role`).
 *
 * `SET LOCAL` lasts for the transaction only, so it is correct on a direct or a
 * transaction-pooled connection and can never leak to another checkout. If the
 * role cannot be assumed or verified the transaction fails before its body runs
 * and the connection is destroyed (the driver releases it as unusable).
 *
 * This module imports no driver and reads no credential; the entrypoint passes
 * the pool in.
 */
import type {
  TransactionClient,
  TransactionPool,
} from "../governedExecution/transactionDriver.ts";

export const EXECUTION_ROLE = "service_role" as const;

export type PgClientLike = {
  query: (
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[] }>;
  release: (destroy?: boolean) => void;
};
export type PgPoolLike = { connect: () => Promise<PgClientLike> };

const BEGIN = /^\s*begin\s*;?\s*$/i;

export function rolePinnedTransactionPool(pool: PgPoolLike): TransactionPool {
  return {
    async connect(): Promise<TransactionClient> {
      const client = await pool.connect();
      return {
        async query<R = Record<string, unknown>>(
          statement: string,
          parameters?: unknown[],
        ): Promise<{ rows: R[] }> {
          const result = await client.query(statement, parameters);
          if (BEGIN.test(statement)) {
            await client.query(`set local role ${EXECUTION_ROLE}`);
            const who = await client.query("select current_user as role");
            if (who.rows[0]?.role !== EXECUTION_ROLE) {
              throw new Error("execution_role_unverified");
            }
          }
          return { rows: result.rows as R[] };
        },
        release(destroy?: boolean) {
          client.release(destroy === true ? true : undefined);
        },
      };
    },
  };
}
