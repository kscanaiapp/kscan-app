/**
 * The ONLY module that opens a direct PostgreSQL connection (Option C).
 *
 * One small `pg` pool per isolate over the project's reserved SUPABASE_DB_URL
 * (no new secret), wrapped by `rolePinnedTransactionPool` so every transaction
 * runs as the reviewed `service_role`. `pg` is pinned to the exact version the
 * real-PostgreSQL certification used. Loaded only when an Option C stage is ON
 * (the confirmation entrypoint, or the Elise turn via dynamic import).
 */
import pg from "npm:pg@8.23.1";
import type { TransactionPool } from "../governedExecution/transactionDriver.ts";
import { rolePinnedTransactionPool } from "./rolePinnedPool.ts";

let physical: InstanceType<typeof pg.Pool> | null = null;

function pool(applicationName: string, max: number) {
  if (!physical) {
    const connectionString = Deno.env.get("SUPABASE_DB_URL");
    if (!connectionString) throw new Error("database_unconfigured");
    physical = new pg.Pool({
      connectionString,
      max,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 2_000,
      application_name: applicationName,
    });
    // An idle client error must never crash the isolate; the driver destroys it.
    physical.on("error", () => {});
  }
  return physical;
}

export function liveTransactionPool(
  applicationName: string,
  max = 3,
): TransactionPool {
  return rolePinnedTransactionPool({
    connect: () => pool(applicationName, max).connect(),
  });
}
