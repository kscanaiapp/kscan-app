// deno-lint-ignore-file require-await
/** Final integration item 4: every Option C transaction runs as the reviewed execution role. */
import assert from "node:assert/strict";
import { EXECUTION_ROLE, rolePinnedTransactionPool } from "./rolePinnedPool.ts";
import { createTransactionDatabase } from "../governedExecution/transactionDriver.ts";
import { createExecutionPrincipal } from "./executionPrincipal.ts";

function fakePool(currentUser: string | (() => string)) {
  const log: string[] = [];
  const released: (boolean | undefined)[] = [];
  return {
    log,
    released,
    pool: {
      connect: async () => ({
        query: async (text: string) => {
          log.push(text);
          if (text.startsWith("select current_user")) {
            return {
              rows: [{
                role: typeof currentUser === "function" ? currentUser() : currentUser,
              }],
            };
          }
          return { rows: [{ ok: 1 }] };
        },
        release: (destroy?: boolean) => released.push(destroy),
      }),
    },
  };
}

Deno.test("item 4: role is pinned with SET LOCAL right after BEGIN and verified before the body runs", async () => {
  const f = fakePool(EXECUTION_ROLE);
  const db = createTransactionDatabase(rolePinnedTransactionPool(f.pool), {
    acquireTimeoutMs: 500,
    transactionTimeoutMs: 1_000,
  });
  const out = await db.transaction(async (sql) => {
    await sql.query("select 1");
    return "done";
  });
  assert.equal(out, "done");
  assert.deepEqual(f.log.slice(0, 3), [
    "BEGIN",
    "set local role service_role",
    "select current_user as role",
  ]);
  assert.equal(f.log.at(-1), "COMMIT");
  assert.deepEqual(f.released, [undefined], "healthy connection returned to the pool");
});

Deno.test("item 4: an unverified role fails closed before the body and destroys the connection", async () => {
  const f = fakePool("postgres");
  const db = createTransactionDatabase(rolePinnedTransactionPool(f.pool), {
    acquireTimeoutMs: 500,
    transactionTimeoutMs: 1_000,
  });
  let ran = false;
  await assert.rejects(db.transaction(async () => {
    ran = true;
  }));
  assert.equal(ran, false);
  assert.equal(f.log.includes("COMMIT"), false);
  assert.deepEqual(f.released, [true], "the connection is destroyed, never reused");
});

Deno.test("item 4: only BEGIN triggers the role pin (no per-statement overhead)", async () => {
  const f = fakePool(EXECUTION_ROLE);
  const pool = rolePinnedTransactionPool(f.pool);
  const c = await pool.connect();
  await c.query("select 1");
  await c.query("begin");
  assert.deepEqual(f.log, [
    "select 1",
    "begin",
    "set local role service_role",
    "select current_user as role",
  ]);
});

Deno.test("item 3: principal requests are unforgeable, purpose-bound and carry only the customer token", async () => {
  const p = createExecutionPrincipal();
  const customer = new Request("https://kscan.invalid/x", {
    method: "POST",
    headers: {
      Authorization: "Bearer t",
      "X-Forwarded-For": "1.2.3.4",
      Cookie: "c=1",
    },
  });
  await assert.rejects(p.verifyExecutionPrincipal(customer));
  await assert.rejects(p.verifyHandoffService(customer));
  const exec = p.mint(customer, "execute");
  const hand = p.mint(customer, "handoff");
  await p.verifyExecutionPrincipal(exec);
  await p.verifyHandoffService(hand);
  await assert.rejects(p.verifyExecutionPrincipal(hand));
  await assert.rejects(p.verifyHandoffService(exec));
  // A copy (clone or re-construction) is never the principal.
  await assert.rejects(p.verifyExecutionPrincipal(exec.clone()));
  await assert.rejects(p.verifyExecutionPrincipal(new Request(exec)));
  // Another runtime's principal does not recognise it.
  await assert.rejects(createExecutionPrincipal().verifyExecutionPrincipal(exec));
  assert.equal(exec.headers.get("authorization"), "Bearer t");
  assert.equal(exec.headers.get("x-forwarded-for"), null);
  assert.equal(exec.headers.get("cookie"), null);
  assert.equal(new URL(exec.url).hostname, "option-c.internal");
});
