// Fake asynchronous ports intentionally mirror production Promise interfaces.
// deno-lint-ignore-file require-await
/** Phase G/H: runtime composition honours each independent stage before any database work. */
import assert from "node:assert/strict";
import { createOptionCRuntime } from "./runtime.ts";
import { ALL_OFF } from "./featureControls.ts";
import { VERSION } from "../customerAuthorization/contracts.ts";
import type { ReferenceStore } from "../readOnlyTools/sessionStore.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function runtime(controls: typeof ALL_OFF, principal = false) {
  let connects = 0;
  const rt = createOptionCRuntime({
    pool: {
      connect: async () => {
        connects++;
        throw new Error("no database in this test");
      },
    },
    store: { load: async () => [], save: async () => {} } as ReferenceStore,
    verifyCustomerOperation: async () => {},
    ...(principal ? { verifyExecutionPrincipal: async () => {} } : {}),
    controls: async () => controls,
    ports: {
      requireUser: async () => ({ id: ID, isAnonymous: false }),
      assertAccountActive: async () => {},
      requireConsent: async () => null,
      readConsentEpoch: async () => ({
        granted: true,
        policyVersion: "v2_google_gemini",
        revision: 1,
      }),
      readEntitlementEpoch: async () => ({
        active: true,
        status: "active",
        expiresAt: null,
        revokedAt: null,
        updatedAt: null,
      }),
    },
  });
  return { rt, connects: () => connects };
}
const req = () =>
  new Request("https://kscan.invalid/x", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
const command = {
  proposalId: crypto.randomUUID(),
  handoffId: crypto.randomUUID(),
  proposalRevision: 4,
  snapshotHash: "a".repeat(64),
  bindingHash: "b".repeat(64),
  requestId: crypto.randomUUID(),
};

Deno.test("G: proposals stage OFF refuses proposal creation before any database work", async () => {
  const { rt, connects } = runtime(ALL_OFF);
  const svc = await rt.proposalService(CONV);
  await assert.rejects(
    svc.propose(req(), {
      version: VERSION,
      capability: "save_watchlist",
      arguments: { targetRef: "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
    }, crypto.randomUUID()),
    /disabled/,
  );
  assert.equal(connects(), 0);
});

Deno.test("G: execution stage OFF (even with authorization ON) refuses execution before any database work", async () => {
  const { rt, connects } = runtime({
    proposals: true,
    authorization: true,
    execution: false,
  }, true);
  const ex = await rt.executor();
  const r = await ex.execute(req(), command).catch((e: Error) => e);
  assert.ok(
    r instanceof Error ||
      (r as { canClaimCompletion: boolean }).canClaimCompletion === false,
  );
  assert.equal(connects(), 0);
});

Deno.test("G: execution ON but authorization OFF still refuses (stages are independent, both required)", async () => {
  const { rt, connects } = runtime({
    proposals: false,
    authorization: false,
    execution: true,
  }, true);
  const ex = await rt.executor();
  const r = await ex.execute(req(), command).catch((e: Error) => e);
  assert.ok(
    r instanceof Error ||
      (r as { canClaimCompletion: boolean }).canClaimCompletion === false,
  );
  assert.equal(connects(), 0);
});

Deno.test("G: confirmation API answers 404 with every stage OFF", async () => {
  const { rt, connects } = runtime(ALL_OFF);
  const res = await rt.confirmationHandler(req());
  assert.equal(res.status, 404);
  assert.equal(connects(), 0);
});
