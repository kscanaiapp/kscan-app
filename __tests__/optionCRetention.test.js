// Option C B7 retention and account-deletion proofs on the GOVERNED migrations
// (PGlite: logical proofs only; multi-connection certification is the OC-04 harness).
const test = require("node:test");
const assert = require("node:assert/strict");
const { world, A } = require("./helpers/oc03ExecutionWorld");

/** Fixture-only time travel: superuser moves retention clocks into the past. */
async function age(w, { proposals = false, ledger = false } = {}) {
  await w.db.exec("reset role");
  if (proposals) {
    await w.db.exec("alter table oc02_authorization.proposals disable trigger proposal_transition");
    await w.db.exec("update oc02_authorization.proposals set retain_until = 0, document = jsonb_set(document, '{snapshot,retainUntil}', '0')");
    await w.db.exec("alter table oc02_authorization.proposals enable trigger proposal_transition");
  }
  if (ledger) {
    await w.db.exec("alter table oc03_execution.ledger disable trigger ledger_guard");
    await w.db.exec("update oc03_execution.ledger set retain_until = clock_timestamp() - interval '1 second'");
    await w.db.exec("alter table oc03_execution.ledger enable trigger ledger_guard");
  }
  await w.db.exec("set role service_role");
}
const n = async (w, sql) => (await w.db.query(sql)).rows[0].n;

test("B7: 7-day proposal cleanup keeps execution evidence; replay after cleanup cannot execute again", async () => {
  const w = await world();
  try {
    const c = await w.approved();
    const done = await w.executor.execute(w.request(), c);
    assert.equal(done.state, "completed");
    assert.equal(await w.count(), 1);
    await age(w, { proposals: true });
    assert.ok((await w.repository.purge(Date.now())) >= 1);
    assert.equal(await n(w, "select count(*)::int n from oc02_authorization.proposals"), 0);
    assert.equal(await n(w, "select count(*)::int n from oc03_execution.ledger where state='completed'"), 1, "execution evidence survives proposal cleanup");
    // Same command, and a fresh request id: neither re-executes nor creates a second Watch.
    const replay = await w.executor.execute(w.request(), c);
    const fresh = await w.executor.execute(w.request(), { ...c, requestId: crypto.randomUUID() });
    for (const r of [replay, fresh]) assert.notEqual(r.state === "completed" && r.watchId !== done.watchId, true);
    assert.equal(w.rpcCalls, 1, "no second mutation after cleanup");
    assert.equal(await w.count(), 1);
  } finally {
    await w.close();
  }
});

test("B7: proposal cleanup never removes a proposal whose execution is still pending", async () => {
  const w = await world();
  try {
    const c = await w.approved();
    w.fault("after_rpc"); // leave the ledger non-terminal
    await w.executor.execute(w.request(), c).catch(() => {});
    w.fault(null);
    const pending = await n(w, "select count(*)::int n from oc03_execution.ledger where state in ('reserved','executing','outcome_uncertain')");
    assert.ok(pending >= 1, "the after_rpc fault must leave a non-terminal ledger row");
    await age(w, { proposals: true });
    await w.repository.purge(Date.now());
    assert.equal(await n(w, "select count(*)::int n from oc02_authorization.proposals"), 1, "binding kept for reconciliation");
    assert.equal(await n(w, "select count(*)::int n from oc03_execution.bindings"), 1);
  } finally {
    await w.close();
  }
});

test("B7: 90-day ledger purge removes only terminal evidence, via the definer function only", async () => {
  const w = await world();
  try {
    const c = await w.approved();
    await w.executor.execute(w.request(), c);
    await assert.rejects(w.db.query("delete from oc03_execution.ledger"), /permission denied/i, "service role has no direct DELETE");
    assert.equal((await w.db.query("select oc03_execution.purge_retained_ledger(100) as n")).rows[0].n, 0, "nothing before retain_until");
    await age(w, { ledger: true });
    assert.equal((await w.db.query("select oc03_execution.purge_retained_ledger(100) as n")).rows[0].n, 1);
    assert.equal(await n(w, "select count(*)::int n from oc03_execution.audit"), 0, "audit cascades with its ledger row");
    await assert.rejects(w.db.query("select oc03_execution.purge_retained_ledger(0)"), /invalid purge limit/);
  } finally {
    await w.close();
  }
});

test("B7: account deletion cascades every Option C row (no orphaned authorization or evidence)", async () => {
  const w = await world();
  try {
    const c = await w.approved();
    await w.executor.execute(w.request(), c);
    await w.db.exec("reset role");
    const before = await n(w, "select (select count(*) from oc02_authorization.proposals) + (select count(*) from oc02_authorization.receipts) + (select count(*) from oc02_authorization.audit) + (select count(*) from oc03_execution.ledger) + (select count(*) from oc03_execution.bindings) as n");
    assert.ok(before > 0);
    await w.db.query("delete from auth.users where id=$1", [A]);
    for (const t of ["oc02_authorization.proposals", "oc02_authorization.receipts", "oc02_authorization.audit", "oc02_authorization.limits", "oc03_execution.ledger", "oc03_execution.bindings", "oc03_execution.audit", "oc03_execution.limits"]) {
      assert.equal(await n(w, `select count(*)::int n from ${t}`), 0, t);
    }
  } finally {
    await w.close();
  }
});
