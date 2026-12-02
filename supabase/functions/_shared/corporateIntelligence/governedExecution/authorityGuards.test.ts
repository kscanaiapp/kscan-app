// Fake asynchronous ports intentionally mirror production Promise interfaces.
// deno-lint-ignore-file require-await
/** Phase D: OC-03 in-transaction guards on the real authority tables. */
import assert from "node:assert/strict";
import { lockAuthorizationRows, lockOc01Product } from "./authorityGuards.ts";
import { createAuthorityBindings } from "../customerAuthorization/authorityBindings.ts";
import { createOc01TargetResolver } from "../customerAuthorization/targetResolver.ts";
import { VERSION } from "../customerAuthorization/contracts.ts";
import type { Sql } from "../customerAuthorization/repository.ts";
import type { Product } from "../readOnlyTools/products.ts";
import type { ReferenceStore } from "../readOnlyTools/sessionStore.ts";
import { watchSpec } from "./watchlist.ts";
import { ExecutionError } from "./contracts.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACTOR = { actorId: ID, accountId: ID, anonymous: false };
const REF = "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
Deno.env.set("KICKSCREW_ENABLED", "true");

type World = {
  profile: { account_status: string; locked: boolean }[];
  receipt: number;
  permission: { granted: boolean; policy_version: string; revision: string }[];
  entitlement: {
    status: string | null;
    expires_at: string | null;
    revoked_at: string | null;
    updated_at: string | null;
  }[];
  active: boolean;
  refs: { record: unknown }[];
  now: number;
  queries: string[];
};
function world(): World {
  const now = Date.now();
  return {
    profile: [{ account_status: "active", locked: false }],
    receipt: 1,
    permission: [{
      granted: true,
      policy_version: "v2_google_gemini",
      revision: "3",
    }], // bigint arrives as text from pg
    entitlement: [{
      status: "active",
      expires_at: "2027-01-01T00:00:00+00:00",
      revoked_at: null,
      updated_at: "2026-12-01T00:00:00+00:00",
    }],
    active: true,
    refs: [{ record: product(now) }],
    now,
    queries: [],
  };
}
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
function sql(w: World): Sql {
  return {
    async query(text: string) {
      w.queries.push(text);
      const rows = (r: unknown[]) => ({ rows: r as never[] });
      if (text.includes("from public.profiles")) return rows(w.profile);
      if (text.includes("from public.legal_acceptances")) {
        return rows(
          Array.from({ length: w.receipt }, () => ({ "?column?": 1 })),
        );
      }
      if (text.includes("from public.ai_processing_permissions")) {
        return rows(w.permission);
      }
      if (text.includes("from public.user_entitlements")) {
        return rows(w.entitlement);
      }
      if (text.includes("kplus_has_active_entitlement")) {
        return rows([{ active: w.active }]);
      }
      if (text.includes("clock_timestamp())*1000")) {
        return rows([{ now: w.now }]);
      }
      if (text.includes("elise_commerce_session_refs_v2")) return rows(w.refs);
      throw new Error(`unexpected query: ${text}`);
    },
  };
}
/** The OC-02 REST view of the same world. */
function rest(w: World) {
  return createAuthorityBindings({
    requireUser: async () => ({ id: ID, isAnonymous: false }),
    assertAccountActive: async () => {},
    requireConsent: async () => null,
    readConsentEpoch: async () => ({
      granted: w.permission[0].granted,
      policyVersion: w.permission[0].policy_version,
      revision: Number(w.permission[0].revision),
    }),
    readEntitlementEpoch: async () => ({
      active: w.active,
      status: w.entitlement[0]?.status ?? null,
      expiresAt: w.entitlement[0]?.expires_at ?? null,
      revokedAt: w.entitlement[0]?.revoked_at ?? null,
      updatedAt: w.entitlement[0]?.updated_at ?? null,
    }),
  });
}

Deno.test("D: every authority read is row-locked on the execution connection and parameterized", async () => {
  const w = world();
  await lockAuthorizationRows(sql(w), ACTOR);
  await lockOc01Product(
    sql(w),
    ACTOR,
    await createOc01TargetResolver({
      store: store(w),
      conversationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      now: () => w.now,
    })(ACTOR, intent()),
  );
  for (
    const q of w.queries.filter((q) =>
      /from public\.(profiles|legal_acceptances|ai_processing_permissions|user_entitlements|elise_commerce_session_refs_v2)/
        .test(q)
    )
  ) {
    assert.match(q, /for share$/, q);
    assert.match(q, /\$1/, q);
  }
});

Deno.test("D: cross-path equality — OC-03's in-transaction epoch equals the OC-02 REST epoch for the same state", async () => {
  const w = world();
  const tx = await lockAuthorizationRows(sql(w), ACTOR);
  const approved = await rest(w).authorize(ACTOR, "save_watchlist");
  assert.equal(tx.permissionRevision, approved.permissionRevision);
  assert.equal(
    tx.allowed && tx.accountActive && tx.aiConsent && tx.entitled,
    true,
  );
  w.permission = [{ ...w.permission[0], revision: "4" }]; // withdraw + restore consent
  assert.notEqual(
    (await lockAuthorizationRows(sql(w), ACTOR)).permissionRevision,
    approved.permissionRevision,
  );
  w.permission = [{ ...w.permission[0], revision: "3" }];
  w.entitlement = [{
    ...w.entitlement[0],
    expires_at: "2027-02-01T00:00:00+00:00",
  }]; // lapse + re-grant
  assert.notEqual(
    (await lockAuthorizationRows(sql(w), ACTOR)).permissionRevision,
    approved.permissionRevision,
  );
});

Deno.test("D: account, consent and entitlement changes are seen inside the transaction and deny", async () => {
  const cases: [string, (w: World) => void][] = [
    [
      "locked account",
      (w) => (w.profile = [{ account_status: "active", locked: true }]),
    ],
    [
      "pending deletion",
      (
        w,
      ) => (w.profile = [{
        account_status: "pending_deletion",
        locked: false,
      }]),
    ],
    ["missing profile", (w) => (w.profile = [])],
    [
      "withdrawn consent",
      (w) => (w.permission = [{ ...w.permission[0], granted: false }]),
    ],
    ["no consent receipt", (w) => (w.receipt = 0)],
    ["no permission row", (w) => (w.permission = [])],
    ["expired K+", (w) => (w.active = false)],
  ];
  for (const [name, mutate] of cases) {
    const w = world();
    mutate(w);
    const d = await lockAuthorizationRows(sql(w), ACTOR);
    assert.equal(d.allowed, false, name);
  }
  const ambiguous = world();
  ambiguous.entitlement = [ambiguous.entitlement[0], ambiguous.entitlement[0]];
  await assert.rejects(
    lockAuthorizationRows(sql(ambiguous), ACTOR),
    (e: unknown) => e instanceof ExecutionError && e.code === "unauthorized",
  );
});

const intent = () => ({
  version: VERSION,
  capability: "save_watchlist" as const,
  arguments: { targetRef: REF },
});
function store(w: World): ReferenceStore {
  return {
    load: async () =>
      w.refs.map((r) => ({
        product: r.record as Product,
        position: 1,
        batchAt: "x",
      })),
    save: async () => {},
  } as ReferenceStore;
}

Deno.test("D: the in-transaction product target is identical to the OC-02 target and yields a valid just_watching spec", async () => {
  const w = world();
  const approvedTarget = await createOc01TargetResolver({
    store: store(w),
    conversationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    now: () => w.now,
  })(ACTOR, intent());
  const verified = await lockOc01Product(sql(w), ACTOR, approvedTarget);
  const project = (t: typeof approvedTarget) => ({ ...t, checkedAt: 0 });
  assert.deepEqual(project(verified.target), project(approvedTarget));
  const spec = watchSpec(verified);
  assert.equal(spec.source, "kickscrew");
  assert.equal(spec.watchIntent, "just_watching");
  assert.equal(spec.targetPrice, null);
  assert.equal(spec.initialPrice, 120);
});

Deno.test("D: an expired, deleted, changed or duplicated reference never executes and is never substituted", async () => {
  const base = world();
  const approved = await createOc01TargetResolver({
    store: store(base),
    conversationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    now: () => base.now,
  })(ACTOR, intent());
  const changed = world();
  changed.refs = [{ record: product(changed.now, { price: "$80.00" }) }];
  const verified = await lockOc01Product(sql(changed), ACTOR, approved);
  assert.notEqual(
    verified.target.revision,
    approved.revision,
    "a changed price is a different target revision (OC-03 then refuses target_changed)",
  );
  for (
    const mutate of [
      (w: World) => (w.refs = []),
      (w: World) => (w.refs = [w.refs[0], w.refs[0]]),
      (
        w: World,
      ) => (w.refs = [{
        record: product(w.now, {
          productUrl: "https://www.google.com/search?q=nike",
        }),
      }]),
      (w: World) => (w.now = w.now + 200_000),
    ]
  ) {
    const w = world();
    mutate(w);
    await assert.rejects(
      lockOc01Product(sql(w), ACTOR, approved),
      (e: unknown) =>
        e instanceof ExecutionError && e.code === "target_changed",
    );
  }
});
