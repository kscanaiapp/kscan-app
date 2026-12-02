// Fake asynchronous ports intentionally mirror production Promise interfaces.
// deno-lint-ignore-file require-await
/**
 * OC-02 B1/B2 authority bindings: verified actor, account lifecycle, consent,
 * entitlement and the permission epoch, bound to the existing authorities.
 */
import assert from "node:assert/strict";
import {
  type AuthorityPorts,
  type ConsentEpoch,
  createAuthorityBindings,
  type EntitlementEpoch,
} from "./authorityBindings.ts";
import { AuthorizationError, type Capability, VERSION } from "./contracts.ts";
import { createAuthorizationService } from "./service.ts";
import { MemoryRepository } from "./repository.ts";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REF = "p_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function state() {
  return {
    user: { id: USER.toUpperCase(), isAnonymous: false } as {
      id: string;
      isAnonymous: boolean;
    },
    authFails: false,
    active: true,
    consentDenied: false,
    consent: {
      granted: true,
      policyVersion: "v2_google_gemini",
      revision: 3,
    } as ConsentEpoch,
    entitlement: {
      active: true,
      status: "active",
      expiresAt: "2027-01-01T00:00:00Z",
      revokedAt: null,
      updatedAt: "2026-12-01T00:00:00Z",
    } as EntitlementEpoch,
    portThrows: false,
    calls: [] as string[],
  };
}
type S = ReturnType<typeof state>;
function ports(s: S): AuthorityPorts {
  return {
    requireUser: async () => {
      s.calls.push("requireUser");
      if (s.authFails) throw new Response(null, { status: 401 });
      return s.user;
    },
    assertAccountActive: async (id) => {
      s.calls.push(`active:${id}`);
      if (!s.active) throw new Response(null, { status: 403 });
    },
    requireConsent:
      async () => (s.consentDenied
        ? new Response(null, { status: 403 })
        : null),
    readConsentEpoch: async () => {
      if (s.portThrows) throw new Error("down");
      return s.consent;
    },
    readEntitlementEpoch: async () => s.entitlement,
  };
}
const req = (body: unknown = {}) =>
  new Request("https://kscan.invalid/oc02", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
async function denied(p: Promise<unknown>, code = "unauthorized") {
  await assert.rejects(
    p,
    (e: unknown) => e instanceof AuthorizationError && e.code === code,
  );
}

Deno.test("B1: actor and account come only from verified Auth, lowercased; body identity is ignored", async () => {
  const s = state();
  const b = createAuthorityBindings(ports(s));
  const actor = await b.authenticate(
    req({ actorId: "ffffffff-ffff-4fff-8fff-ffffffffffff", accountId: "x" }),
  );
  assert.deepEqual(actor, { actorId: USER, accountId: USER, anonymous: false });
});

Deno.test("B1: anonymous, malformed and failed authentication all deny", async () => {
  const s = state();
  const b = createAuthorityBindings(ports(s));
  s.user = { id: USER, isAnonymous: true };
  await denied(b.authenticate(req()));
  s.user = { id: "not-a-uuid", isAnonymous: false };
  await denied(b.authenticate(req()));
  s.user = { id: USER, isAnonymous: false };
  s.authFails = true;
  await denied(b.authenticate(req()));
});

Deno.test("B1: lifecycle guard (deleted / locked / pending deletion) denies; forged scope denies without a lookup", async () => {
  const s = state();
  const b = createAuthorityBindings(ports(s));
  const actor = await b.authenticate(req());
  await b.assertActive(actor);
  s.active = false;
  await denied(b.assertActive(actor));
  const before = s.calls.length;
  await denied(
    b.assertActive({
      ...actor,
      accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    }),
  );
  await denied(b.assertActive({ ...actor, anonymous: true }));
  assert.equal(s.calls.length, before, "forged scopes never reach the lookup");
});

Deno.test("B2: save_watchlist requires current consent AND K+; every other capability is not permitted here", async () => {
  const s = state();
  const b = createAuthorityBindings(ports(s));
  const actor = await b.authenticate(req());
  const ok = await b.authorize(actor, "save_watchlist");
  assert.equal(ok.allowed, true);
  assert.deepEqual(ok.capabilities, ["save_watchlist"]);
  assert.match(ok.permissionRevision, /^[a-f0-9]{64}$/);
  for (
    const cap of [
      "save_closet",
      "update_saved_preference",
      "pause_watch",
      "remove_watch",
      "purchase",
    ]
  ) {
    await denied(b.authorize(actor, cap as Capability));
  }
  s.consentDenied = true;
  await denied(b.authorize(actor, "save_watchlist"));
  s.consentDenied = false;
  s.consent = {
    granted: false,
    policyVersion: "v2_google_gemini",
    revision: 4,
  };
  await denied(b.authorize(actor, "save_watchlist"));
  s.consent = null;
  await denied(b.authorize(actor, "save_watchlist"));
  s.consent = { granted: true, policyVersion: "v1_old", revision: 5 };
  await denied(b.authorize(actor, "save_watchlist"));
  s.consent = { granted: true, policyVersion: "v2_google_gemini", revision: 5 };
  s.entitlement = { ...s.entitlement, active: false };
  await denied(b.authorize(actor, "save_watchlist"));
  s.entitlement = { ...s.entitlement, active: true };
  s.portThrows = true;
  await denied(b.authorize(actor, "save_watchlist"));
});

Deno.test("B2: permission epoch is stable for unchanged authority and changes on any consent or entitlement change", async () => {
  const s = state();
  const b = createAuthorityBindings(ports(s));
  const actor = await b.authenticate(req());
  const r1 = (await b.authorize(actor, "save_watchlist")).permissionRevision;
  assert.equal(
    (await b.authorize(actor, "save_watchlist")).permissionRevision,
    r1,
  );
  s.consent = { granted: true, policyVersion: "v2_google_gemini", revision: 4 }; // withdraw + re-consent
  const r2 = (await b.authorize(actor, "save_watchlist")).permissionRevision;
  assert.notEqual(r2, r1);
  s.entitlement = {
    ...s.entitlement,
    expiresAt: "2027-02-01T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
  }; // renewal
  const r3 = (await b.authorize(actor, "save_watchlist")).permissionRevision;
  assert.notEqual(r3, r2);
});

function service(s: S) {
  let time = Date.now();
  const b = createAuthorityBindings(ports(s));
  const svc = createAuthorizationService({
    enabled: () => true,
    now: () => time,
    repository: new MemoryRepository(),
    ...b,
    resolveTarget: async () => ({
      kind: "product",
      recordId: "server-record",
      productId: "server-product",
      accountId: null,
      revision: "record-1",
      checkedAt: time,
      validUntil: time + 120_000,
      provenance: { provider: "serper", sourceId: "provider-source" },
    }),
    verifyCustomerOperation: async () => {},
    verifyHandoffService: async () => {},
  });
  return { svc, tick: (ms: number) => (time += ms) };
}
async function presentedProposal(svc: ReturnType<typeof service>["svc"]) {
  const proposal = await svc.propose(req(), {
    version: VERSION,
    capability: "save_watchlist",
    arguments: { targetRef: REF },
  }, crypto.randomUUID());
  const display = await svc.present(req(), {
    proposalId: proposal.snapshot.id,
    expectedRevision: proposal.revision,
    operationId: crypto.randomUUID(),
  });
  return {
    proposalId: display.proposalId,
    expectedRevision: display.revision,
    snapshotHash: display.snapshotHash,
    operationId: crypto.randomUUID(),
    decision: "approve" as const,
    confirmationToken: display.confirmationToken,
  };
}

Deno.test("B2 end to end: an entitlement renewal or consent re-grant between proposal and approval invalidates it", async () => {
  for (const change of ["entitlement", "consent"] as const) {
    const s = state();
    const { svc } = service(s);
    const body = await presentedProposal(svc);
    if (change === "entitlement") {
      s.entitlement = { ...s.entitlement, updatedAt: "2026-12-03T00:00:00Z" };
    } else {s.consent = {
        granted: true,
        policyVersion: "v2_google_gemini",
        revision: 9,
      };}
    await assert.rejects(
      svc.decide(req(), body),
      (e: unknown) =>
        e instanceof AuthorizationError &&
        ["policy_changed", "unauthorized"].includes(e.code),
    );
  }
});

Deno.test("B2 end to end: lapsed K+, withdrawn consent or deleted account after approval blocks the handoff", async () => {
  for (const change of ["kplus", "consent", "account"] as const) {
    const s = state();
    const { svc } = service(s);
    const body = await presentedProposal(svc);
    const approved = await svc.decide(req(), body);
    assert.equal(approved.executed, false);
    if (change === "kplus") s.entitlement = { ...s.entitlement, active: false };
    else if (change === "consent") s.consentDenied = true;
    else s.active = false;
    await assert.rejects(
      svc.handoff(req(), {
        proposalId: body.proposalId,
        expectedRevision: approved.proposal.revision,
        snapshotHash: body.snapshotHash,
        operationId: crypto.randomUUID(),
      }),
      (e: unknown) =>
        e instanceof AuthorizationError &&
        ["unauthorized", "policy_changed"].includes(e.code),
    );
  }
});

Deno.test("B2 end to end: unchanged authority approves and hands off, still never executing", async () => {
  const s = state();
  const { svc } = service(s);
  const body = await presentedProposal(svc);
  const approved = await svc.decide(req(), body);
  const receipt = await svc.handoff(req(), {
    proposalId: body.proposalId,
    expectedRevision: approved.proposal.revision,
    snapshotHash: body.snapshotHash,
    operationId: crypto.randomUUID(),
  });
  assert.equal(receipt.proposal.state, "consumed");
  assert.equal(receipt.executed, false);
});
