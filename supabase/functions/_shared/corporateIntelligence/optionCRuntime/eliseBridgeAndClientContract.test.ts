// Fake asynchronous ports intentionally mirror production Promise interfaces.
// deno-lint-ignore-file require-await
/** Phase F: Elise proposal bridge and the client confirmation contract. */
import assert from "node:assert/strict";
import { proposeFromElise } from "./eliseProposalBridge.ts";
import { allowedActions, parseConfirmationResponse } from "./clientContract.ts";
import { createConfirmationHandler } from "./confirmationHandler.ts";
import { ALL_OFF } from "./featureControls.ts";
import { createAuthorizationService } from "../customerAuthorization/service.ts";
import { MemoryRepository } from "../customerAuthorization/repository.ts";
import { createOc01TargetResolver } from "../customerAuthorization/targetResolver.ts";
import type { Product } from "../readOnlyTools/products.ts";
import type { ReferenceStore } from "../readOnlyTools/sessionStore.ts";

Deno.env.set("KICKSCREW_ENABLED", "true");
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REF = "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ON = { proposals: true, authorization: true, execution: false };

function setup(
  productUrl = "https://www.kickscrew.com/products/nike-dunk-low-panda",
  authorize = true,
) {
  const t = Date.now();
  const p: Product = {
    ref: REF,
    title: "Nike Dunk Low Panda",
    merchant: "KicksCrew",
    productUrl,
    price: "$120.00",
    currency: "USD",
    provenance: {
      provider: "serper",
      sourceId: "serper-1",
      observedAt: t - 5_000,
      expiresAt: t + 100_000,
      trust: "provider_record",
    },
  };
  const repo = new MemoryRepository();
  const service = () =>
    createAuthorizationService({
      enabled: () => true,
      now: () => t,
      repository: repo,
      authenticate: async () => ({
        actorId: ID,
        accountId: ID,
        anonymous: false,
      }),
      assertActive: async () => {},
      authorize: async () => ({
        allowed: authorize,
        aiConsent: authorize,
        entitled: authorize,
        permissionRevision: "epoch",
        capabilities: ["save_watchlist"],
      }),
      resolveTarget: createOc01TargetResolver({
        store: {
          load: async () => [{ product: p, position: 1, batchAt: "x" }],
          save: async () => {},
        } as ReferenceStore,
        conversationId: CONV,
        now: () => t,
      }),
      verifyCustomerOperation: async () => {},
    });
  return { service, p };
}
const req = () =>
  new Request("https://kscan.invalid/elise", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });

Deno.test("F: Elise can only suggest; the bridge returns a closed summary with no ids, tokens or execution", async () => {
  const { service } = setup();
  const r = await proposeFromElise({
    request: req(),
    controls: async () => ON,
    service,
    suggestion: { capability: "save_watchlist", targetRef: REF },
  });
  assert.equal(r.status, "proposal_created");
  const created = r as Extract<typeof r, { status: "proposal_created" }>;
  // The MODEL part carries no ids, tokens, digests or target details.
  const text = JSON.stringify(created.summary);
  assert.equal(
    /aaaaaaaa|confirmationToken|snapshotHash|kickscrew\.com|[0-9a-f]{8}-[0-9a-f]{4}/
      .test(text),
    false,
    text,
  );
  // The client-only delivery carries exactly what opens the confirmation screen.
  assert.deepEqual(Object.keys(created.delivery).sort(), [
    "expiresAt",
    "proposalId",
    "revision",
  ]);
  assert.equal(
    /aaaaaaaa|confirmationToken|snapshotHash|kickscrew\.com/.test(
      JSON.stringify(created.delivery),
    ),
    false,
  );
  assert.equal(
    (r as { summary: { executed: boolean } }).summary.executed,
    false,
  );
});

Deno.test("F: proposals stage OFF, malformed or broadened suggestions never create a proposal", async () => {
  const { service } = setup();
  assert.equal(
    (await proposeFromElise({
      request: req(),
      controls: async () => ALL_OFF,
      service,
      suggestion: { capability: "save_watchlist", targetRef: REF },
    })).status,
    "not_available",
  );
  for (
    const suggestion of [
      { capability: "purchase", targetRef: REF },
      { capability: "remove_watch", targetRef: REF },
      {
        capability: "save_watchlist",
        targetRef: "https://www.kickscrew.com/products/x",
      },
      { capability: "save_watchlist", targetRef: REF, targetPrice: 10 },
      { capability: "save_watchlist", targetRef: REF, userId: ID },
      "save it",
    ]
  ) {
    assert.equal(
      (await proposeFromElise({
        request: req(),
        controls: async () => ON,
        service,
        suggestion,
      })).status,
      "invalid",
      JSON.stringify(suggestion),
    );
  }
});

Deno.test("F (management decision): a search handoff or unsupported retailer gets the existing-save fallback, never a governed save", async () => {
  for (
    const url of [
      "https://www.google.com/search?q=nike+dunk&ibp=oshop",
      "https://www.farfetch.com/shopping/item-1.aspx",
    ]
  ) {
    const { service } = setup(url);
    const r = await proposeFromElise({
      request: req(),
      controls: async () => ON,
      service,
      suggestion: { capability: "save_watchlist", targetRef: REF },
    });
    assert.deepEqual(r, {
      status: "not_watchable",
      fallback: "use_existing_save_control",
      executed: false,
    });
  }
  const denied = setup(undefined, false);
  assert.equal(
    (await proposeFromElise({
      request: req(),
      controls: async () => ON,
      service: denied.service,
      suggestion: { capability: "save_watchlist", targetRef: REF },
    })).status,
    "denied",
  );
});

Deno.test("F: the client contract parses every real handler response and refuses executed:true or a leaked token", async () => {
  const { service, p } = setup();
  const proposal = await service().propose(req(), {
    version: "oc02-authorization-v1",
    capability: "save_watchlist",
    arguments: { targetRef: REF },
  }, crypto.randomUUID());
  const handle = createConfirmationHandler({
    controls: async () => ON,
    serviceFor: () => service(),
    displayFor: async () => p,
  });
  const post = (b: unknown) =>
    new Request("https://kscan.invalid/c", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(b),
    });
  const presented = await (await handle(
    post({
      action: "present",
      conversationId: CONV,
      proposalId: proposal.snapshot.id,
      expectedRevision: proposal.revision,
      operationId: crypto.randomUUID(),
    }),
  )).json();
  const view = parseConfirmationResponse(presented);
  assert.ok(
    view && "state" in view && view.state === "awaiting_approval" &&
      view.confirmationToken,
  );
  assert.deepEqual(allowedActions(view.state), ["approve", "reject", "revoke"]);
  const decided = await (await handle(post({
    action: "decide",
    conversationId: CONV,
    proposalId: view.proposalId,
    expectedRevision: view.revision,
    snapshotHash: view.snapshotHash,
    operationId: crypto.randomUUID(),
    decision: "reject",
    confirmationToken: view.confirmationToken,
  }))).json();
  const after = parseConfirmationResponse(decided);
  assert.ok(after && "state" in after && after.state === "rejected");
  assert.deepEqual(allowedActions(after.state), []);
  const error = parseConfirmationResponse(
    await (await handle(post({ action: "decide", conversationId: CONV })))
      .json(),
  );
  assert.ok(error && "error" in error);
  assert.equal(
    parseConfirmationResponse({ ...presented, executed: true }),
    null,
  );
  assert.equal(
    parseConfirmationResponse({ ...decided, confirmationToken: "x.y" }),
    null,
    "a token outside awaiting_approval is refused",
  );
});
