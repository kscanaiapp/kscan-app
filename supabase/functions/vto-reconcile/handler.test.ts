// Mock provider, in-memory claim, settle and record; no network.
import { strict as nodeAssert } from 'node:assert';
import { clampPolls, digestsMatch, handleVtoReconcile, type VtoReconcileEntrypointDeps } from './handler.ts';
import type { VtoReconcilerDeps } from '../vto-generate/vtoReconciler.ts';

const assert = (value: unknown, message?: string) => nodeAssert.ok(value, message);
const assertEquals = (a: unknown, b: unknown, message?: string) => nodeAssert.deepEqual(a, b, message);

const SECRET = 'synthetic-reconcile-secret-not-a-real-credential-0001';
async function hex(v: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function world(opts: { enabled?: boolean | undefined; maxPolls?: unknown; control?: 'throw' | 'null'; due?: number; digest?: string | null; provider?: 'null' | 'throw' | 'no_recover'; claim?: 'null'; outcome?: unknown } = {}) {
  const calls = { claim: [] as number[], recover: 0, settle: 0, record: 0, generate: 0 };
  const due = opts.due ?? 3;
  const reconcilerDeps: VtoReconcilerDeps = {
    claim: async (limit) => {
      calls.claim.push(limit);
      if (opts.claim === 'null') return null;
      return Array.from({ length: Math.min(limit, due) }, (_, i) => ({
        userId: `u${i}`, idempotencyKey: `synthetic-key-${i}-xxxxxxxx`, attemptId: `a${i}`, providerTaskId: `t${i}`,
        uncertaintyReason: null, reconciliationAttempts: 1,
      }));
    },
    provider: {
      id: 'mock',
      recover: async () => { calls.recover++; return (opts.outcome ?? { ok: false, failure: 'provider_busy' }) as never; },
      // deno-lint-ignore no-explicit-any
      ...( { generate: () => { calls.generate++; throw new Error('generate must never be reachable'); } } as any),
    },
    settle: async () => { calls.settle++; return true; },
    record: async () => { calls.record++; return 'pending'; },
    readStatus: async () => 'in_flight',
  };
  const deps: VtoReconcileEntrypointDeps = {
    expectedSecretDigest: async () => (opts.digest === undefined ? await hex(SECRET) : opts.digest),
    readControl: async () => {
      if (opts.control === 'throw') throw new Error('db down');
      if (opts.control === 'null') return null;
      return { enabled: opts.enabled as boolean, maxPollsPerPass: opts.maxPolls as number };
    },
    reconcilerDeps: async () => {
      if (opts.provider === 'throw') throw new Error('config down');
      if (opts.provider === 'null') return null;
      if (opts.provider === 'no_recover') return { ...reconcilerDeps, provider: { id: 'mock' } };
      return reconcilerDeps;
    },
  };
  return { deps, calls };
}
const post = (secret?: string) =>
  new Request('https://example.invalid/vto-reconcile', { method: 'POST', headers: secret ? { 'x-vto-reconcile-secret': secret } : {} });

Deno.test('RECON-1 non-POST, missing, wrong or unconfigured secret: no claim, no poll', async () => {
  for (const [req, w, status] of [
    [new Request('https://example.invalid/', { method: 'GET' }), world({ enabled: true }), 405],
    [post(), world({ enabled: true }), 401],
    [post('wrong-secret'), world({ enabled: true }), 401],
    [post(SECRET), world({ enabled: true, digest: null }), 503],
  ] as const) {
    const res = await handleVtoReconcile(req, w.deps);
    assertEquals(res.status, status);
    assertEquals(w.calls.claim.length + w.calls.recover, 0);
  }
});

Deno.test('RECON-2 kill switch: absent, false, non-boolean or unreadable control means no claim and no poll', async () => {
  for (const w of [world({ enabled: undefined }), world({ enabled: false }), world({ enabled: 'true' as never }), world({ control: 'throw' }), world({ control: 'null' })]) {
    const res = await handleVtoReconcile(post(SECRET), w.deps);
    const body = await res.json();
    assertEquals(body.polled ?? 0, 0);
    assertEquals(w.calls.claim.length + w.calls.recover, 0);
  }
});

Deno.test('RECON-3 enabled pass is bounded by the per-pass poll budget (clamped 1..10, default 5)', async () => {
  for (const [max, expected] of [[undefined, 5], [3, 3], [0, 1], [-4, 1], [99, 10], [Number.NaN, 5]] as const) {
    const w = world({ enabled: true, maxPolls: max, due: 50 });
    const res = await handleVtoReconcile(post(SECRET), w.deps);
    assertEquals(res.status, 200);
    assertEquals(w.calls.claim, [expected]);
    assert(w.calls.recover <= expected);
    assertEquals(w.calls.generate, 0);
  }
});

Deno.test('RECON-4 response carries counts only: no identifiers, receipts or media', async () => {
  const w = world({ enabled: true, maxPolls: 3 });
  const text = await (await handleVtoReconcile(post(SECRET), w.deps)).text();
  for (const leak of ['u0', 'a0', 't0', 'synthetic-key', 'http']) assert(!text.includes(leak), `leaked ${leak}`);
});

Deno.test('RECON-5 helpers', () => {
  assertEquals(clampPolls(7), 7);
  assert(!digestsMatch('a'.repeat(64), 'b'.repeat(64)));
  assert(digestsMatch('c'.repeat(64), 'c'.repeat(64)));
  assert(!digestsMatch('short', 'short'));
});

Deno.test('RECON-6 no pollable provider: nothing is claimed, so no attempt loses a lifetime claim', async () => {
  for (const provider of ['null', 'throw', 'no_recover'] as const) {
    const w = world({ enabled: true, provider });
    assertEquals((await handleVtoReconcile(post(SECRET), w.deps)).status, 503);
    assertEquals(w.calls.claim.length + w.calls.recover, 0);
  }
});

Deno.test('RECON-7 an unreachable claim authority is a failed pass', async () => {
  const w = world({ enabled: true, claim: 'null' });
  const res = await handleVtoReconcile(post(SECRET), w.deps);
  assertEquals(res.status, 503);
  assertEquals((await res.json()).status, 'claim_unavailable');
  assertEquals(w.calls.recover + w.calls.settle, 0);
});

Deno.test('RECON-8 a still-processing task is left alone; a definite rejection settles as failed once', async () => {
  const busy = world({ enabled: true, due: 2 });
  assertEquals((await (await handleVtoReconcile(post(SECRET), busy.deps)).json()).pending, 2);
  assertEquals([busy.calls.settle, busy.calls.record], [0, 2]);
  const refused = world({ enabled: true, due: 1, outcome: { ok: false, failure: 'provider_moderation' } });
  assertEquals((await (await handleVtoReconcile(post(SECRET), refused.deps)).json()).settledFailed, 1);
  assertEquals([refused.calls.settle, refused.calls.generate], [1, 0]);
});

Deno.test('RECON-9 the entrypoint wires the dedicated secret, the OFF-by-default control and no generation path', async () => {
  const source = await Deno.readTextFile(new URL('./index.ts', import.meta.url));
  assert(source.includes("envOptional('VTO_RECONCILE_SECRET')"));
  assert(source.includes('enabled: value?.enabled === true'));
  assert(!/\.generate\(|settle_vto|reserve_vto|SERVICE_ROLE/.test(source));
});

Deno.test('RECON-10 the deployment probe is answered without reading the secret, the control or an attempt', async () => {
  const untouched = () => { throw new Error('must not be read'); };
  const response = await handleVtoReconcile(new Request('https://example.invalid/', { method: 'OPTIONS' }),
    { expectedSecretDigest: untouched, readControl: untouched, reconcilerDeps: untouched });
  assertEquals(response.status, 204);
  assertEquals([...response.headers.keys()].some((name) => name.startsWith('access-control-')), false);
});
