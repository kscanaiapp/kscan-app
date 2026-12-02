// deno-lint-ignore-file require-await
/** Governed Option C entrypoint: channel, identity memoisation, closed failures. */
import assert from "node:assert/strict";
import {
  clientAdvertisesOptionC,
  createOptionCEntrypoint,
  memoizeByAuthorization,
  verifyConfirmationChannel,
} from "./handler.ts";
import { createOptionCRuntime } from "../_shared/corporateIntelligence/optionCRuntime/runtime.ts";
import { ALL_OFF } from "../_shared/corporateIntelligence/optionCRuntime/featureControls.ts";
import type { ReferenceStore } from "../_shared/corporateIntelligence/readOnlyTools/sessionStore.ts";

const req = (headers: Record<string, string>, method = "POST") =>
  new Request("https://kscan.invalid/option-c-confirmation", {
    method,
    headers,
    ...(method === "POST" ? { body: "{}" } : {}),
  });
const CAP = { "x-kscan-client-capabilities": "oc01-products-v1, oc02-confirmation-v1" };

Deno.test("channel: requires bearer, the confirmation capability and no browser Origin", async () => {
  await verifyConfirmationChannel(req({ Authorization: "Bearer abc", ...CAP }));
  await assert.rejects(verifyConfirmationChannel(req({ ...CAP })));
  await assert.rejects(verifyConfirmationChannel(req({ Authorization: "Basic abc", ...CAP })));
  await assert.rejects(verifyConfirmationChannel(req({ Authorization: "Bearer abc" })));
  await assert.rejects(
    verifyConfirmationChannel(req({ Authorization: "Bearer abc", ...CAP, Origin: "https://evil.example" })),
  );
  assert.equal(clientAdvertisesOptionC("oc02-confirmation-v10"), false);
  assert.equal(clientAdvertisesOptionC("x".repeat(300)), false);
  assert.equal(clientAdvertisesOptionC(null), false);
});

Deno.test("identity: verified once per request token; failures are never cached", async () => {
  let calls = 0;
  let fail = true;
  const resolve = memoizeByAuthorization(async (_r: Request) => {
    calls++;
    if (fail) throw new Error("no");
    return { id: "u" };
  });
  const a = req({ Authorization: "Bearer a" });
  await assert.rejects(resolve(a));
  fail = false;
  assert.deepEqual(await resolve(a), { id: "u" });
  assert.deepEqual(await resolve(req({ Authorization: "Bearer a" })), { id: "u" });
  assert.equal(calls, 2);
  await resolve(req({ Authorization: "Bearer b" }));
  assert.equal(calls, 3);
});

Deno.test("entrypoint: stages OFF answer a closed 404 with no database connection", async () => {
  let connects = 0;
  const serve = createOptionCEntrypoint({
    handlerFor: () =>
      createOptionCRuntime({
        pool: {
          connect: async () => {
            connects++;
            throw new Error("no database");
          },
        },
        store: { load: async () => [], save: async () => {} } as ReferenceStore,
        verifyCustomerOperation: verifyConfirmationChannel,
        controls: async () => ALL_OFF,
      }).confirmationHandler,
  });
  const r = await serve(req({ Authorization: "Bearer a", ...CAP }));
  assert.equal(r.status, 404);
  const body = await r.json();
  assert.equal(body.executed, false);
  assert.equal(body.error, "disabled");
  assert.equal(connects, 0);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

Deno.test("entrypoint: other methods are refused and an unexpected throw is a closed 503", async () => {
  const logs: Record<string, unknown>[] = [];
  const serve = createOptionCEntrypoint({
    handlerFor: () => async () => {
      throw new Error("SECRET internal detail");
    },
    log: (_e, f) => logs.push(f),
  });
  assert.equal((await serve(req({}, "PUT"))).status, 405);
  const r = await serve(req({ Authorization: "Bearer a", ...CAP }));
  assert.equal(r.status, 503);
  const text = await r.text();
  assert.equal(text.includes("SECRET"), false);
  assert.equal(JSON.stringify(logs).includes("SECRET"), false);
});

Deno.test("runtime: a customer request can never drive the executor, even with every stage ON", async () => {
  const rt = createOptionCRuntime({
    pool: { connect: async () => Promise.reject(new Error("no database")) },
    store: { load: async () => [], save: async () => {} } as ReferenceStore,
    verifyCustomerOperation: verifyConfirmationChannel,
    controls: async () => ({ proposals: true, authorization: true, execution: true }),
    ports: {
      requireUser: async () => ({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", isAnonymous: false }),
      assertAccountActive: async () => {},
      requireConsent: async () => null,
      readConsentEpoch: async () => ({ granted: true, policyVersion: "v", revision: 1 }),
      readEntitlementEpoch: async () => ({ active: true, status: null, expiresAt: null, revokedAt: null, updatedAt: null }),
    },
  });
  const ex = await rt.executor();
  const command = {
    proposalId: crypto.randomUUID(),
    handoffId: crypto.randomUUID(),
    proposalRevision: 3,
    snapshotHash: "a".repeat(64),
    bindingHash: "b".repeat(64),
    requestId: crypto.randomUUID(),
  };
  const customer = req({ Authorization: "Bearer a", ...CAP });
  await assert.rejects(ex.execute(customer, command), (e: { code?: string }) => e.code === "unauthorized");
  await assert.rejects(ex.status(customer, command), (e: { code?: string }) => e.code === "unauthorized");
});
