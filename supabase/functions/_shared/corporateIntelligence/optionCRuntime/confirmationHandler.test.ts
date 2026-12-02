// Fake asynchronous ports intentionally mirror production Promise interfaces.
// deno-lint-ignore-file require-await
/** B4/B5/G: confirmation API, lifecycle hostility and strict rollout controls. */
import assert from "node:assert/strict";
import { createConfirmationHandler } from "./confirmationHandler.ts";
import {
  ALL_OFF,
  OPTION_C_CONTROL_KEYS,
  readOptionCControls,
  stageEnabled,
} from "./featureControls.ts";
import { createAuthorizationService } from "../customerAuthorization/service.ts";
import { MemoryRepository } from "../customerAuthorization/repository.ts";
import {
  createAuthorityBindings,
  type EntitlementEpoch,
} from "../customerAuthorization/authorityBindings.ts";
import { createOc01TargetResolver } from "../customerAuthorization/targetResolver.ts";
import { VERSION } from "../customerAuthorization/contracts.ts";
import type { Product } from "../readOnlyTools/products.ts";
import type { ReferenceStore } from "../readOnlyTools/sessionStore.ts";

Deno.env.set("KICKSCREW_ENABLED", "true");
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REF = "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ON = Object.freeze({
  proposals: true,
  authorization: true,
  execution: false,
});

function world() {
  const w = {
    time: Date.now(),
    controls: ON as typeof ON | typeof ALL_OFF,
    authCalls: 0,
    consentDenied: false,
    consentRevision: 3,
    entitlement: {
      active: true,
      status: "active",
      expiresAt: "2027-01-01T00:00:00+00:00",
      revokedAt: null,
      updatedAt: "2026-12-01T00:00:00+00:00",
    } as EntitlementEpoch,
    accountActive: true,
    product: null as unknown as Product,
    repo: new MemoryRepository(),
  };
  w.product = product(w.time);
  return w;
}
type W = ReturnType<typeof world>;
function product(t: number, over: Partial<Product> = {}): Product {
  return {
    ref: REF,
    title: "Nike Dunk Low Panda",
    merchant: "KicksCrew",
    productUrl: "https://www.kickscrew.com/products/nike-dunk-low-panda",
    price: "$120.00",
    currency: "USD",
    provenance: {
      provider: "serper",
      sourceId: "serper-123",
      observedAt: t - 10_000,
      expiresAt: t + 100_000,
      trust: "provider_record",
    },
    ...over,
  };
}
function service(w: W, conversationId = CONV) {
  const store = {
    load:
      async () => (w.product.provenance.expiresAt > w.time
        ? [{ product: w.product, position: 1, batchAt: "x" }]
        : []),
    save: async () => {},
  } as ReferenceStore;
  return createAuthorizationService({
    enabled: () => true,
    now: () => w.time,
    repository: w.repo,
    ...createAuthorityBindings({
      requireUser: async () => {
        w.authCalls++;
        return { id: ID, isAnonymous: false };
      },
      assertAccountActive: async () => {
        if (!w.accountActive) throw new Error("inactive");
      },
      requireConsent: async () => (w.consentDenied
        ? new Response(null, { status: 403 })
        : null),
      readConsentEpoch: async () => ({
        granted: !w.consentDenied,
        policyVersion: "v2_google_gemini",
        revision: w.consentRevision,
      }),
      readEntitlementEpoch: async () =>
        w.entitlement,
    }),
    resolveTarget: createOc01TargetResolver({
      store,
      conversationId,
      now: () => w.time,
    }),
    verifyCustomerOperation: async () => {},
    verifyHandoffService: async () => {},
  });
}
function handler(w: W) {
  return createConfirmationHandler({
    controls: async () => w.controls,
    serviceFor: (c) => service(w, c),
    displayFor: async () => w.product,
  });
}
const post = (body: unknown) =>
  new Request("https://kscan.invalid/oc02/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
async function call(w: W, req: Request) {
  const res = await handler(w)(req);
  return {
    status: res.status,
    body: await res.json() as Record<string, unknown>,
  };
}
async function proposed(w: W) {
  return await service(w).propose(post({}), {
    version: VERSION,
    capability: "save_watchlist",
    arguments: { targetRef: REF },
  }, crypto.randomUUID());
}
async function presented(w: W) {
  const p = await proposed(w);
  const r = await call(
    w,
    post({
      action: "present",
      conversationId: CONV,
      proposalId: p.snapshot.id,
      expectedRevision: p.revision,
      operationId: crypto.randomUUID(),
    }),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const decideBody = (d: Record<string, unknown>, decision = "approve") => ({
  action: "decide",
  conversationId: CONV,
  proposalId: d.proposalId,
  expectedRevision: d.revision,
  snapshotHash: d.snapshotHash,
  operationId: crypto.randomUUID(),
  decision,
  confirmationToken: d.confirmationToken,
});
const FORBIDDEN =
  /actorId|accountId|permissionRevision|challengeHash|aaaaaaaa-aaaa/;

Deno.test("G: controls are strict and independent; anything but {enabled:true,version:1} is OFF", async () => {
  assert.equal(stageEnabled({ enabled: true, version: 1 }), true);
  for (
    const bad of [
      { enabled: "true", version: 1 },
      { enabled: "false", version: 1 },
      { enabled: true },
      { enabled: true, version: 2 },
      { enabled: true, version: 1, cohort: 5 },
      "true",
      true,
      null,
      [],
    ]
  ) {
    assert.equal(stageEnabled(bad), false, JSON.stringify(bad));
  }
  const c = await readOptionCControls(async () => ({
    [OPTION_C_CONTROL_KEYS.authorization]: { enabled: true, version: 1 },
  }));
  assert.deepEqual({ ...c }, {
    proposals: false,
    authorization: true,
    execution: false,
  });
  assert.deepEqual({
    ...(await readOptionCControls(async () => {
      throw new Error("down");
    })),
  }, { ...ALL_OFF });
});

Deno.test("G/B5: authorization stage OFF answers 404 and performs no auth or storage work", async () => {
  const w = world();
  w.controls = ALL_OFF;
  const r = await call(w, post({ action: "present", conversationId: CONV }));
  assert.equal(r.status, 404);
  assert.equal(w.authCalls, 0);
});

Deno.test("B5: present → approve via structured contract; public projection only, never executed", async () => {
  const w = world();
  const d = await presented(w);
  assert.equal(d.state, "awaiting_approval");
  assert.match(String(d.confirmationToken), /\./);
  assert.deepEqual(
    (d.display as Record<string, unknown>).host,
    "www.kickscrew.com",
  );
  assert.equal(d.executed, false);
  const r = await call(w, post(decideBody(d)));
  assert.equal(r.status, 200);
  assert.equal(r.body.state, "approved");
  assert.equal(r.body.executed, false);
  assert.equal(
    FORBIDDEN.test(JSON.stringify(r.body)),
    false,
    JSON.stringify(r.body),
  );
  const g = await call(
    w,
    new Request(
      `https://kscan.invalid/oc02/confirm?proposalId=${d.proposalId}&conversationId=${CONV}`,
      { method: "GET" },
    ),
  );
  assert.equal(g.body.state, "approved");
  assert.equal(FORBIDDEN.test(JSON.stringify(g.body)), false);
});

Deno.test("B4: natural-language approval and malformed operations are refused", async () => {
  const w = world();
  const d = await presented(w);
  for (
    const body of [
      { action: "decide", conversationId: CONV, message: "yes, go ahead" },
      { action: "approve", conversationId: CONV, proposalId: d.proposalId },
      { ...decideBody(d), confirmationToken: "yes" },
      { ...decideBody(d), conversationId: undefined },
      { action: "propose", conversationId: CONV },
    ]
  ) {
    const r = await call(w, post(body));
    assert.ok(
      [400, 403, 404, 409].includes(r.status),
      `${JSON.stringify(body)} → ${r.status}`,
    );
    assert.notEqual(r.body.state, "approved");
  }
});

Deno.test("B4: lost decision response is recovered by exact retry without a second approval", async () => {
  const w = world();
  const d = await presented(w);
  const body = decideBody(d);
  const first = await call(w, post(body));
  const retry = await call(w, post(body));
  assert.equal(first.body.state, "approved");
  assert.equal(retry.body.state, "approved");
  assert.equal(retry.body.replayed, true);
  assert.equal(retry.body.revision, first.body.revision);
});

Deno.test("Hostile: offer expiry during confirmation (app backgrounded) requires fresh authorization", async () => {
  const w = world();
  const d = await presented(w);
  w.time = w.product.provenance.expiresAt + 1; // customer returns after the offer lapsed
  const r = await call(w, post(decideBody(d)));
  assert.equal(r.status, 409);
  assert.ok(
    ["expired", "stale_target"].includes(String(r.body.error ?? r.body.state)),
    JSON.stringify(r.body),
  );
});

Deno.test("Hostile: changed price or listing after presentation requires fresh authorization (no substitution)", async () => {
  for (
    const change of [{ price: "$99.00" }, {
      productUrl: "https://www.kickscrew.com/products/other-shoe",
    }, { title: "Different listing" }]
  ) {
    const w = world();
    const d = await presented(w);
    w.product = product(w.time, change);
    const r = await call(w, post(decideBody(d)));
    assert.equal(r.status, 409, JSON.stringify(change));
    assert.ok(
      ["target_changed", "stale_target"].includes(String(r.body.error)),
      JSON.stringify(r.body),
    );
  }
});

Deno.test("Hostile: consent withdrawal/restoration and entitlement expiry/re-grant between presentation and approval", async () => {
  const mutations: ((w: W) => void)[] = [
    (w) => (w.consentDenied = true),
    (w) => (w.consentRevision = 4), // withdrawn then restored: new epoch
    (w) => (w.entitlement = { ...w.entitlement, active: false }),
    (
      w,
    ) => (w.entitlement = {
      ...w.entitlement,
      expiresAt: "2027-03-01T00:00:00+00:00",
    }), // lapsed then re-granted
    (w) => (w.accountActive = false),
  ];
  for (const mutate of mutations) {
    const w = world();
    const d = await presented(w);
    mutate(w);
    const r = await call(w, post(decideBody(d)));
    assert.ok([403, 409].includes(r.status), `${mutate} → ${r.status}`);
    assert.notEqual(r.body.state, "approved");
  }
});

Deno.test("Hostile: offer age — a stored offer older than the OC-01 reference lifetime can never be proposed", async () => {
  const w = world();
  w.product = product(w.time, {
    provenance: {
      provider: "serper",
      sourceId: "s",
      observedAt: w.time - 130_000,
      expiresAt: w.time - 10_000,
      trust: "provider_record",
    },
  });
  await assert.rejects(proposed(w));
});

Deno.test("B5: revoke is a terminal customer operation and blocks later approval", async () => {
  const w = world();
  const d = await presented(w);
  const rv = await call(
    w,
    post({
      action: "revoke",
      conversationId: CONV,
      proposalId: d.proposalId,
      expectedRevision: d.revision,
      operationId: crypto.randomUUID(),
    }),
  );
  assert.equal(rv.body.state, "revoked");
  const r = await call(w, post(decideBody(d)));
  assert.equal(r.status, 409);
});
