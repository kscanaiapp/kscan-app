// Final integration (items 1-3, 8, 9): the governed confirmation API composed
// over the REAL OC-02/OC-03 migrations (PGlite), the OC-03 executor and the
// in-process execution principal. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { world, loadModules, A, B, REF } = require(
  "./helpers/oc03ExecutionWorld",
);

const CONV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AUTH = "Bearer synthetic-customer-token";

async function rig(options = {}) {
  const w = await world(options);
  const m = loadModules();
  const controls = { proposals: true, authorization: true, execution: true };
  const principal = m.createExecutionPrincipal();
  const service = m.createAuthorizationService({
    enabled: () => true,
    repository: new m.PostgresRepository(w.database),
    authenticate: w.deps.authenticate,
    assertActive: async (a) => {
      const p = await w.database.transaction((sql) =>
        w.deps.lockAuthorization(sql, a)
      );
      if (!p.accountActive) throw Error("inactive");
    },
    authorize: (a) =>
      w.database.transaction((sql) => w.deps.lockAuthorization(sql, a)),
    resolveTarget: (a, _intent, previous) =>
      w.database.transaction((sql) =>
        w.deps.lockProduct(sql, a, previous ?? { recordId: "record-1" })
      ).then((p) => p.target),
    verifyCustomerOperation: w.deps.verifyCustomerOperation,
    verifyHandoffService: principal.verifyHandoffService,
  });
  const executor = () =>
    Promise.resolve(m.createGovernedWatchExecutor({
      ...w.deps,
      // The world's own kill flag (mid-mutation fault injection) also applies.
      enabled: () => controls.execution && w.deps.enabled(),
      authorizationEnabled: () => controls.authorization,
      verifyExecutionPrincipal: principal.verifyExecutionPrincipal,
    }));
  const events = [];
  const handle = m.createGovernedConfirmationHandler({
    controls: async () => ({ ...controls }),
    serviceFor: () => service,
    executor,
    principal,
    emit: (e) => events.push(e),
  });
  const post = async (body) => {
    const res = await handle(
      new Request("https://kscan.invalid/option-c-confirmation", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: AUTH },
        body: JSON.stringify({ conversationId: CONV, ...body }),
      }),
    );
    return { status: res.status, body: await res.json() };
  };
  const propose = () =>
    service.propose(
      w.request(),
      {
        version: "oc02-authorization-v1",
        capability: "save_watchlist",
        arguments: { targetRef: REF },
      },
      crypto.randomUUID(),
    );
  async function presented() {
    const p = await propose();
    const r = await post({
      action: "present",
      proposalId: p.snapshot.id,
      expectedRevision: 0,
      operationId: crypto.randomUUID(),
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { p, view: r.body };
  }
  const approve = (view, extra = {}) =>
    post({
      action: "decide",
      proposalId: view.proposalId,
      expectedRevision: view.revision,
      snapshotHash: view.snapshotHash,
      operationId: crypto.randomUUID(),
      decision: "approve",
      confirmationToken: view.confirmationToken,
      executionHash: view.executionHash,
      ...extra,
    });
  return {
    w,
    m,
    controls,
    principal,
    service,
    executor,
    handle,
    post,
    propose,
    presented,
    approve,
    events,
  };
}

test("OC final: present renders exactly the bound Watchlist write and approval executes once through the principal", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    assert.equal(view.version, "oc02-confirmation-v1");
    assert.equal(view.executed, false);
    assert.equal(view.state, "awaiting_approval");
    assert.match(view.executionHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(view.display, {
      title: r.w.listing.title,
      merchant: "KicksCrew",
      price: "120.00",
      currency: "USD",
      host: "www.kickscrew.com",
      imageUrl: r.w.listing.imageUrl,
      changesCustomerData: true,
      effect: "Adds this item to your Watchlist (just watching, no price alert).",
      requires: ["k_plus", "ai_processing_consent"],
    });
    for (const k of ["actorId", "accountId", "target", "permissionRevision"]) {
      assert.equal(JSON.stringify(view).includes(`"${k}"`), false, k);
    }
    const decided = await r.approve(view);
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.state, "approved");
    assert.equal(decided.body.executed, false);
    assert.equal(decided.body.execution.state, "completed");
    assert.equal(decided.body.execution.effect, "created");
    assert.equal(decided.body.execution.canClaimCompletion, true);
    assert.match(decided.body.execution.watchId, /^[0-9a-f-]{36}$/);
    assert.equal(await r.w.count(), 1);
    assert.equal(r.w.rpcCalls, 1);
    const watch = (await r.w.db.query(
      "select display_title as title, display_image_url as image, canonical_url as url, initial_price_amount::float8 as price, currency, watch_intent from public.user_commerce_watches where user_id=$1 and deleted_at is null",
      [A],
    )).rows[0];
    assert.deepEqual(
      {
        title: watch.title,
        image: watch.image,
        host: new URL(watch.url).hostname,
        price: watch.price.toFixed(2),
        currency: watch.currency,
        intent: watch.watch_intent,
      },
      {
        title: view.display.title,
        image: view.display.imageUrl,
        host: view.display.host,
        price: view.display.price,
        currency: view.display.currency,
        intent: "just_watching",
      },
      "the row written is exactly what the customer was shown",
    );
  } finally {
    await r.w.close();
  }
});

test("OC final: lost decide response resumes idempotently; replays never create a second watch", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    const operationId = crypto.randomUUID();
    const decided = await r.approve(view, { operationId });
    assert.equal(decided.body.execution.state, "completed");
    const approval = {
      proposalId: view.proposalId,
      approvalOperationId: operationId,
      approvedRevision: decided.body.revision,
      snapshotHash: view.snapshotHash,
      executionHash: view.executionHash,
    };
    for (let i = 0; i < 3; i++) {
      const again = await r.post({ action: "execute", ...approval });
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(again.body.execution.state, "completed");
      assert.equal(again.body.execution.canClaimCompletion, true);
    }
    const status = await r.post({ action: "status", ...approval });
    assert.equal(status.body.execution.canClaimCompletion, true);
    // The approval was consumed by the handoff: replaying the decision is a conflict, never a re-run.
    const replay = await r.approve(view, { operationId });
    assert.equal(replay.status, 409);
    assert.equal(await r.w.count(), 1);
    assert.equal(r.w.rpcCalls, 1);
  } finally {
    await r.w.close();
  }
});

test("OC final: a listing change after presentation is refused at approval (display integrity)", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    await r.w.db.query(
      `update public.fixture_products set listing = jsonb_set(listing,'{price}','"$99.00"') where record_id='record-1'`,
    );
    const decided = await r.approve(view);
    assert.equal(decided.status, 409);
    assert.equal(decided.body.error, "target_changed");
    assert.equal(await r.w.count(), 0);
    assert.equal(r.w.rpcCalls, 0);
  } finally {
    await r.w.close();
  }
});

test("OC final: approval must echo the presented execution hash and token; natural language is refused", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    const wrongHash = await r.approve(view, { executionHash: "f".repeat(64) });
    assert.equal(wrongHash.status, 409);
    assert.equal(wrongHash.body.error, "confirmation_required");
    const noHash = await r.post({
      action: "decide",
      proposalId: view.proposalId,
      expectedRevision: view.revision,
      snapshotHash: view.snapshotHash,
      operationId: crypto.randomUUID(),
      decision: "approve",
      confirmationToken: view.confirmationToken,
    });
    assert.equal(noHash.status, 400);
    const forgedToken = await r.approve(view, {
      confirmationToken: `${crypto.randomUUID()}.${crypto.randomUUID()}`,
    });
    // OC-03 deliberately collapses OC-02 refusal reasons on its binding path.
    assert.equal(forgedToken.status, 409);
    assert.equal(forgedToken.body.error, "authorization_invalid");
    const nl = await r.post({ action: "yes please save it" });
    assert.equal(nl.status, 400);
    const unknownKey = await r.post({
      action: "present",
      proposalId: view.proposalId,
      expectedRevision: view.revision,
      operationId: crypto.randomUUID(),
      targetRef: "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
    assert.equal(unknownKey.status, 400);
    assert.equal(await r.w.count(), 0);
  } finally {
    await r.w.close();
  }
});

test("OC final: the execution kill switch is checked before the approval is consumed; status stays available", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    const operationId = crypto.randomUUID();
    r.controls.execution = false;
    // With execution OFF the OC-03 binding path refuses a decision outright.
    const refused = await r.approve(view, { operationId });
    assert.equal(refused.status, 404);
    r.controls.execution = true;
    const decided = await r.approve(view, { operationId });
    assert.equal(decided.body.execution.state, "completed");
    r.controls.execution = false;
    const approval = {
      proposalId: view.proposalId,
      approvalOperationId: operationId,
      approvedRevision: decided.body.revision,
      snapshotHash: view.snapshotHash,
      executionHash: view.executionHash,
    };
    const resumed = await r.post({ action: "execute", ...approval });
    assert.equal(resumed.body.execution.state, "not_started");
    assert.equal(resumed.body.execution.reason, "execution_disabled");
    const status = await r.post({ action: "status", ...approval });
    assert.equal(status.status, 200);
    assert.equal(status.body.execution.state, "completed");
    assert.equal(await r.w.count(), 1);
  } finally {
    await r.w.close();
  }
});

test("OC final: execution OFF between approval and execution leaves the approval un-consumed and resumable", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    const operationId = crypto.randomUUID();
    // Approve through the binding path without the post-approval execution step.
    const decided = await (await r.executor()).decide(
      new Request("https://kscan.invalid/x", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      }),
      {
        proposalId: view.proposalId,
        expectedRevision: view.revision,
        snapshotHash: view.snapshotHash,
        operationId,
        decision: "approve",
        confirmationToken: view.confirmationToken,
        executionHash: view.executionHash,
      },
    );
    assert.equal(decided.proposal.state, "approved");
    r.controls.execution = false;
    const approval = {
      proposalId: view.proposalId,
      approvalOperationId: operationId,
      approvedRevision: decided.proposal.revision,
      snapshotHash: view.snapshotHash,
      executionHash: view.executionHash,
    };
    const off = await r.post({ action: "execute", ...approval });
    assert.equal(off.body.execution.reason, "execution_disabled");
    const notYet = await r.post({ action: "status", ...approval });
    assert.equal(notYet.status, 404, "no ledger exists yet");
    const p = (await r.w.db.query(
      "select document->>'state' as state from oc02_authorization.proposals where id=$1",
      [view.proposalId],
    )).rows[0];
    assert.equal(p.state, "approved", "approval was not consumed while execution was OFF");
    r.controls.execution = true;
    const on = await r.post({ action: "execute", ...approval });
    assert.equal(on.body.execution.state, "completed", JSON.stringify(on.body));
    assert.equal(await r.w.count(), 1);
  } finally {
    await r.w.close();
  }
});

test("OC final: a kill during the mutation rolls back atomically and never claims completion", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    r.w.fault("kill_after_rpc");
    const decided = await r.approve(view);
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.state, "approved");
    assert.equal(decided.body.execution.canClaimCompletion, false);
    assert.equal(decided.body.execution.state, "failed_no_effect");
    assert.equal(decided.body.execution.reason, "disabled");
    assert.equal(await r.w.count(), 0);
    assert.equal(r.w.rpcCalls, 1, "the write was attempted and rolled back");
  } finally {
    await r.w.close();
  }
});

test("OC final: customer requests can never act as the execution principal", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    const operationId = crypto.randomUUID();
    const ex = await r.executor();
    const customer = new Request("https://kscan.invalid/x", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: AUTH },
    });
    const forged = {
      proposalId: view.proposalId,
      handoffId: crypto.randomUUID(),
      proposalRevision: 3,
      snapshotHash: view.snapshotHash,
      bindingHash: view.executionHash,
      requestId: crypto.randomUUID(),
    };
    await assert.rejects(ex.execute(customer, forged), (e) => e.code === "unauthorized");
    await assert.rejects(ex.status(customer, forged), (e) => e.code === "unauthorized");
    await assert.rejects(
      r.service.handoff(customer, {
        proposalId: view.proposalId,
        expectedRevision: view.revision,
        snapshotHash: view.snapshotHash,
        operationId,
      }),
      (e) => e.code === "unauthorized",
    );
    // A request minted for hand-off cannot execute, and vice versa.
    await assert.rejects(
      ex.execute(r.principal.mint(customer, "handoff"), forged),
      (e) => e.code === "unauthorized",
    );
    assert.equal(await r.w.count(), 0);
  } finally {
    await r.w.close();
  }
});

test("OC final: another account cannot present, decide, execute or read a proposal it does not own", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    r.w.actor({ actorId: B, accountId: B, anonymous: false });
    const decided = await r.approve(view);
    assert.notEqual(decided.status, 200);
    const exec = await r.post({
      action: "execute",
      proposalId: view.proposalId,
      approvalOperationId: crypto.randomUUID(),
      approvedRevision: 2,
      snapshotHash: view.snapshotHash,
      executionHash: view.executionHash,
    });
    assert.notEqual(exec.status, 200);
    assert.equal(await r.w.count(), 0);
  } finally {
    await r.w.close();
  }
});

test("OC final: authorization stage OFF answers 404 for every action with zero database work", async () => {
  const r = await rig();
  try {
    const { view } = await r.presented();
    r.controls.authorization = false;
    const before = r.w.queries.length;
    for (
      const body of [
        { action: "present", proposalId: view.proposalId, expectedRevision: 1, operationId: crypto.randomUUID() },
        { action: "status", proposalId: view.proposalId },
        { action: "execute", proposalId: view.proposalId },
      ]
    ) {
      const res = await r.post(body);
      assert.equal(res.status, 404);
      assert.equal(res.body.executed, false);
    }
    assert.equal(r.w.queries.length, before);
  } finally {
    await r.w.close();
  }
});

test("OC final: derived handoff/request ids are stable per approval and distinct across approvals", async () => {
  const m = loadModules();
  const a = await m.derivedUuid("handoff", "p1", "op1");
  assert.equal(a, await m.derivedUuid("handoff", "p1", "op1"));
  assert.notEqual(a, await m.derivedUuid("request", "p1", "op1"));
  assert.notEqual(a, await m.derivedUuid("handoff", "p1", "op2"));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
