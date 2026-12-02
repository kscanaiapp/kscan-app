// Fake asynchronous ports intentionally mirror production Promise interfaces.
// deno-lint-ignore-file require-await
/** OC-02 B3: target resolution through the integrated OC-01 reference index. */
import assert from "node:assert/strict";
import { createOc01TargetResolver } from "./targetResolver.ts";
import { AuthorizationError, type Intent, VERSION } from "./contracts.ts";
import type { Product } from "../readOnlyTools/products.ts";
import type {
  ReferenceStore,
  StoredReference,
} from "../readOnlyTools/sessionStore.ts";
import { createAuthorizationService } from "./service.ts";
import { MemoryRepository } from "./repository.ts";

const ACTOR = {
  actorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  anonymous: false,
};
const CONVERSATION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REF = "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const intent = (
  targetRef = REF,
  capability: Intent["capability"] = "save_watchlist",
): Intent => ({ version: VERSION, capability, arguments: { targetRef } });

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
function store(
  refs: () => StoredReference[],
  calls: string[] = [],
): ReferenceStore {
  return {
    load: async (actorId, conversationId) => {
      calls.push(`${actorId}|${conversationId}`);
      return refs();
    },
    save: async () => {},
  } as ReferenceStore;
}
const stored = (p: Product): StoredReference => ({
  product: p,
  position: 1,
  batchAt: new Date().toISOString(),
});
async function stale(p: Promise<unknown>, code = "stale_target") {
  await assert.rejects(
    p,
    (e: unknown) => e instanceof AuthorizationError && e.code === code,
  );
}

Deno.env.set("KICKSCREW_ENABLED", "true");
Deno.env.delete("FARFETCH3_ENABLED");

Deno.test("B3: a live, watchable OC-01 ref in the actor's own conversation resolves to a server-derived target", async () => {
  const t = Date.now();
  const calls: string[] = [];
  const resolve = createOc01TargetResolver({
    store: store(() => [stored(product(t))], calls),
    conversationId: CONVERSATION,
    now: () => t,
  });
  const target = await resolve(ACTOR, intent());
  assert.equal(target.kind, "product");
  assert.equal(target.accountId, null);
  assert.equal(target.recordId, REF);
  assert.match(target.productId, /^url_sha256:[a-f0-9]{64}$/);
  assert.match(target.revision, /^record_sha256:[a-f0-9]{64}$/);
  assert.equal(target.checkedAt, t);
  assert.equal(target.validUntil, t + 100_000);
  assert.deepEqual(target.provenance, {
    provider: "serper",
    sourceId: "serper-123",
  });
  assert.deepEqual(
    calls,
    [`${ACTOR.actorId}|${CONVERSATION}`],
    "loads only the verified actor + bound conversation",
  );
});

Deno.test("B3: invented refs, foreign conversations and non-save capabilities are rejected", async () => {
  const t = Date.now();
  const resolve = createOc01TargetResolver({
    store: store(() => [stored(product(t))]),
    conversationId: CONVERSATION,
    now: () => t,
  });
  await stale(resolve(ACTOR, intent("p_ffffffff-ffff-4fff-8fff-ffffffffffff")));
  await stale(resolve(ACTOR, intent("https://www.kickscrew.com/products/x")));
  await stale(resolve(ACTOR, intent(REF, "remove_watch")));
  // The reference RPC returns nothing for a conversation the actor does not own.
  const foreign = createOc01TargetResolver({
    store: store(() => []),
    conversationId: CONVERSATION,
    now: () => t,
  });
  await stale(foreign(ACTOR, intent()));
  const badConversation = createOc01TargetResolver({
    store: store(() => [stored(product(t))]),
    conversationId: "not-a-uuid",
    now: () => t,
  });
  await stale(badConversation(ACTOR, intent()));
});

Deno.test("B3: search handoffs, disabled providers and expired refs are never watchable targets", async () => {
  const t = Date.now();
  const make = (p: Product) =>
    createOc01TargetResolver({
      store: store(() => [stored(p)]),
      conversationId: CONVERSATION,
      now: () => t,
    });
  await stale(
    make(
      product(t, {
        productUrl: "https://www.google.com/search?q=nike+dunk&ibp=oshop",
      }),
    )(ACTOR, intent()),
  );
  await stale(
    make(
      product(t, {
        productUrl: "https://www.farfetch.com/shopping/men/item-123.aspx",
      }),
    )(ACTOR, intent()),
  );
  await stale(
    make(
      product(t, {
        provenance: {
          provider: "serper",
          sourceId: "s",
          observedAt: t - 120_000,
          expiresAt: t,
          trust: "provider_record",
        },
      }),
    )(ACTOR, intent()),
  );
  Deno.env.delete("KICKSCREW_ENABLED");
  try {
    await stale(make(product(t))(ACTOR, intent()));
  } finally {
    Deno.env.set("KICKSCREW_ENABLED", "true");
  }
});

Deno.test("B3: an unavailable reference store is a storage failure, never an approval", async () => {
  const resolve = createOc01TargetResolver({
    store: {
      load: async () => {
        throw new Error("down");
      },
      save: async () => {},
    } as ReferenceStore,
    conversationId: CONVERSATION,
  });
  await stale(resolve(ACTOR, intent()), "storage_failure");
});

Deno.test("B3: revision is stable for the same record and changes when the offer changes", async () => {
  const t = Date.now();
  let p = product(t);
  const resolve = createOc01TargetResolver({
    store: store(() => [stored(p)]),
    conversationId: CONVERSATION,
    now: () => t,
  });
  const r1 = (await resolve(ACTOR, intent())).revision;
  assert.equal((await resolve(ACTOR, intent())).revision, r1);
  p = product(t, { price: "$99.00" });
  assert.notEqual((await resolve(ACTOR, intent())).revision, r1);
});

Deno.test("B3 end to end: a price change between proposal and approval, or ref expiry, blocks approval", async () => {
  for (const change of ["price", "expired"] as const) {
    let time = Date.now();
    let p = product(time);
    const svc = createAuthorizationService({
      enabled: () => true,
      now: () => time,
      repository: new MemoryRepository(),
      authenticate: async () => ACTOR,
      assertActive: async () => {},
      authorize: async () => ({
        allowed: true,
        aiConsent: true,
        entitled: true,
        permissionRevision: "epoch-1",
        capabilities: ["save_watchlist"],
      }),
      resolveTarget: createOc01TargetResolver({
        store: store(
          () => (change === "expired" && time > p.provenance.expiresAt
            ? []
            : [stored(p)]),
        ),
        conversationId: CONVERSATION,
        now: () => time,
      }),
      verifyCustomerOperation: async () => {},
      verifyHandoffService: async () => {},
    });
    const req = new Request("https://kscan.invalid/oc02", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const proposal = await svc.propose(req, intent(), crypto.randomUUID());
    const display = await svc.present(req, {
      proposalId: proposal.snapshot.id,
      expectedRevision: proposal.revision,
      operationId: crypto.randomUUID(),
    });
    if (change === "price") p = product(time, { price: "$80.00" });
    else time = p.provenance.expiresAt + 1;
    await assert.rejects(
      svc.decide(req, {
        proposalId: display.proposalId,
        expectedRevision: display.revision,
        snapshotHash: display.snapshotHash,
        operationId: crypto.randomUUID(),
        decision: "approve",
        confirmationToken: display.confirmationToken,
      }),
      (e: unknown) =>
        e instanceof AuthorizationError &&
        ["stale_target", "target_changed", "expired"].includes(e.code),
    );
  }
});
