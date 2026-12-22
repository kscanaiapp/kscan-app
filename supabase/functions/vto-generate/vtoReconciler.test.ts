// B42-REM-01A FIN-02 -- reconciliation worker. Mocked provider (status polls may be billable on the
// real gateway, so none are made), in-memory store with the compare-and-set semantics of the real
// RPCs, synthetic actors only. SQL-level concurrency is proven separately on real PostgreSQL.
import {
  classifyVtoRecovery, createVtoReconcilerDeps, reconcileVtoAttempts,
  VTO_RECONCILIATION_BATCH_MAX, type ClaimedVtoAttempt, type VtoReconcilerDeps,
} from './vtoReconciler.ts';
import type { VtoProviderOutcome } from './vtoContract.ts';

const eq = (a: unknown, b: unknown, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const U = '11111111-2222-4333-8444-555555555555';
const K = 'k'.repeat(64);
const A = (n: number) => `33333333-4444-4555-8666-${String(n).padStart(12, '0')}`;
const MEDIA = { dataUri: 'data:image/jpeg;base64,AAAA', mediaType: 'image/jpeg', width: null, height: null, billedUnits: 1 };

type Row = { status: string; task: string | null; outcome: string | null; escalated: boolean; claims: number };

/** Rows keyed by attempt id; settle/record mirror settle_vto_generation_v2 / record_vto_reconciliation_v2. */
function world(rows: Record<string, Partial<Row>>, recover: (task: string) => Promise<VtoProviderOutcome>) {
  const db: Record<string, Row> = {};
  for (const [id, r] of Object.entries(rows)) db[id] = { status: 'in_flight', task: null, outcome: null, escalated: false, claims: 0, ...r };
  const calls = { recover: [] as string[], settle: [] as string[], record: [] as string[], generate: 0, logs: [] as unknown[] };
  const deps: VtoReconcilerDeps = {
    claim: (limit) => Promise.resolve(Object.entries(db)
      .filter(([, r]) => r.status === 'in_flight' && !r.escalated && r.claims < 6).slice(0, limit)
      .map(([id, r]): ClaimedVtoAttempt => { r.claims++; return { userId: U, idempotencyKey: K, attemptId: id, providerTaskId: r.task, uncertaintyReason: null, reconciliationAttempts: r.claims }; })),
    provider: {
      id: 'mock',
      recover: (task) => { calls.recover.push(task); return recover(task); },
      // @ts-expect-error -- generate is outside the reconciler's surface; reaching it is a defect.
      generate: () => { calls.generate++; throw new Error('reconciliation must never generate'); },
    },
    settle: (_u, _k, a, action) => {
      calls.settle.push(`${a}:${action}`);
      const r = db[a]; if (!r || r.status !== 'in_flight') return Promise.resolve(false);
      r.status = action; return Promise.resolve(true);
    },
    record: (_u, _k, a, outcome) => {
      calls.record.push(`${a}:${outcome}`);
      const r = db[a]; if (!r) return Promise.resolve('not_found');
      if (outcome.startsWith('settled_')) { r.outcome = outcome; return Promise.resolve('recorded'); }
      if (r.status !== 'in_flight') return Promise.resolve('not_found');
      r.outcome = outcome;
      r.escalated = outcome === 'no_receipt' || outcome === 'anomalous_receipt' || r.claims >= 6;
      return Promise.resolve(r.escalated ? 'escalated' : 'pending');
    },
    readStatus: (_u, _k, a) => Promise.resolve(db[a]?.status ?? null),
    log: (e, f) => calls.logs.push([e, f]),
    recoverTimeoutMs: 50,
  };
  return { db, calls, deps };
}
const ok = (): Promise<VtoProviderOutcome> => Promise.resolve({ ok: true, media: MEDIA });
const fail = (failure: string, detail?: string): Promise<VtoProviderOutcome> => Promise.resolve({ ok: false, failure, detail, billable: true } as VtoProviderOutcome);

Deno.test('FIN02-1 delayed provider success settles succeeded exactly once from the recorded task only', async () => {
  const w = world({ [A(1)]: { task: 'task-1' } }, ok);
  const s = await reconcileVtoAttempts(w.deps);
  eq(s.settledSucceeded, 1); eq(w.db[A(1)].status, 'succeeded'); eq(w.calls.recover, ['task-1']);
  eq(w.calls.settle, [`${A(1)}:succeeded`]); eq(w.db[A(1)].outcome, 'settled_succeeded'); eq(w.calls.generate, 0);
  if (JSON.stringify(w.calls.logs).includes('base64') || JSON.stringify(w.calls.logs).includes('task-1') || JSON.stringify(w.calls.logs).includes(U)) throw new Error('summary leaked media or identifiers');
});

Deno.test('FIN02-2 delayed definitive provider failure settles failed (billable, quota kept); never releases', async () => {
  for (const f of ['provider_rejected_input', 'provider_moderation']) {
    const w = world({ [A(2)]: { task: 'task-2' } }, () => fail(f, 'submit_http_400'));
    const s = await reconcileVtoAttempts(w.deps);
    eq(s.settledFailed, 1, f); eq(w.db[A(2)].status, 'failed', f);
    if (w.calls.settle.some((c) => c.endsWith(':release'))) throw new Error('released');
  }
});

Deno.test('FIN02-3 provider acceptance followed by timeout / still processing stays in flight with backoff evidence', async () => {
  const w = world({ [A(3)]: { task: 'task-3' } }, () => fail('provider_busy', 'accepted_task_still_processing'));
  const s = await reconcileVtoAttempts(w.deps);
  eq(s.pending, 1); eq(s.settledSucceeded + s.settledFailed, 0); eq(w.db[A(3)].status, 'in_flight'); eq(w.db[A(3)].outcome, 'still_processing');
});

Deno.test('FIN02-4 unavailable provider status (network, gateway 401/403/429/5xx, throw, hang) never settles', async () => {
  const cases: [string, () => Promise<VtoProviderOutcome>][] = [
    ['network', () => fail('network_failure', 'receipt_poll_unavailable')],
    ['401/403', () => fail('provider_unavailable', 'submit_http_403')],
    ['429', () => fail('rate_limited', 'submit_http_429')],
    ['5xx', () => fail('provider_unavailable', 'submit_http_503_acceptance_unknown')],
    ['result fetch failed', () => fail('invalid_output', 'result_fetch_timeout')],
    ['unknown code', () => fail('unknown')],
    ['throws', () => Promise.reject(new Error('boom'))],
    ['hangs past timeout', () => new Promise(() => {})],
  ];
  for (const [n, r] of cases) {
    const w = world({ [A(4)]: { task: 'task-4' } }, r);
    const s = await reconcileVtoAttempts(w.deps);
    eq(s.pending, 1, n); eq(w.db[A(4)].status, 'in_flight', n); eq(w.db[A(4)].outcome, 'provider_unavailable', n); eq(w.calls.settle, [], n);
  }
});

Deno.test('FIN02-5 missing provider receipt: no provider call, escalated, never released', async () => {
  const w = world({ [A(5)]: { task: null } }, ok);
  const s = await reconcileVtoAttempts(w.deps);
  eq(s.escalated, 1); eq(w.calls.recover, []); eq(w.calls.settle, []); eq(w.db[A(5)].status, 'in_flight'); eq(w.db[A(5)].outcome, 'no_receipt');
});

Deno.test('FIN02-6 anomalous receipts escalate instead of settling', async () => {
  for (const [f, d] of [['invalid_output', 'receipt_missing_image_url'], ['generation_failed', 'invalid_task_receipt']]) {
    const w = world({ [A(6)]: { task: 'task-6' } }, () => fail(f, d));
    const s = await reconcileVtoAttempts(w.deps);
    eq(s.escalated, 1, d); eq(w.calls.settle, [], d); eq(w.db[A(6)].outcome, 'anomalous_receipt', d);
  }
});

Deno.test('FIN02-7 concurrent customer recovery wins the compare-and-set: counted as already settled, no second settlement', async () => {
  const w = world({ [A(7)]: { task: 'task-7' } }, async () => { w.db[A(7)].status = 'succeeded'; return { ok: true, media: MEDIA }; });
  const s = await reconcileVtoAttempts(w.deps);
  eq(s.alreadySettled, 1); eq(s.settledSucceeded, 0); eq(s.errors, 0); eq(w.db[A(7)].outcome, null, 'no reconciler audit on a row it did not settle');
});

Deno.test('FIN02-8 settlement lost and record unreadable -> error, attempt left for the next claim', async () => {
  const w = world({ [A(8)]: { task: 'task-8' } }, ok);
  w.deps.settle = () => Promise.resolve(false);
  w.deps.readStatus = () => Promise.resolve(undefined);
  const s = await reconcileVtoAttempts(w.deps);
  eq(s.errors, 1); eq(w.db[A(8)].status, 'in_flight');
});

Deno.test('FIN02-9 claim unavailable -> no provider contact at all', async () => {
  const w = world({ [A(9)]: { task: 'task-9' } }, ok);
  for (const claim of [() => Promise.resolve(null), () => Promise.reject(new Error('db down'))]) {
    w.deps.claim = claim as never;
    const s = await reconcileVtoAttempts(w.deps);
    eq(s.claimUnavailable, true); eq(w.calls.recover, []);
  }
});

Deno.test('FIN02-10 bounded batch: limit is clamped to [1, 50]', async () => {
  const seen: number[] = [];
  const w = world({}, ok);
  w.deps.claim = (l) => { seen.push(l); return Promise.resolve([]); };
  for (const l of [0, -5, 7, 51, 10_000, Number.NaN]) await reconcileVtoAttempts(w.deps, { limit: l });
  await reconcileVtoAttempts(w.deps);
  eq(seen, [1, 1, 7, VTO_RECONCILIATION_BATCH_MAX, VTO_RECONCILIATION_BATCH_MAX, 10, 10]);
});

Deno.test('FIN02-11 retry exhaustion escalates after the sixth unresolved claim; repeated passes are idempotent', async () => {
  const w = world({ [A(11)]: { task: 'task-11' } }, () => fail('provider_busy', 'accepted_task_still_processing'));
  const results = [];
  for (let i = 0; i < 8; i++) results.push(await reconcileVtoAttempts(w.deps));
  eq(results.map((r) => r.pending), [1, 1, 1, 1, 1, 0, 0, 0]);
  eq(results.map((r) => r.escalated), [0, 0, 0, 0, 0, 1, 0, 0]);
  eq(w.calls.recover.length, 6, 'no provider poll after escalation'); eq(w.db[A(11)].status, 'in_flight');
  const settledWorld = world({ [A(12)]: { task: 'task-12' } }, ok);
  await reconcileVtoAttempts(settledWorld.deps); const again = await reconcileVtoAttempts(settledWorld.deps);
  eq(again.claimed, 0); eq(settledWorld.calls.settle.length, 1, 'repeated reconciliation settles once');
});

Deno.test('FIN02-12 mixed batch: each attempt resolved only by its own evidence; cross-attempt isolation', async () => {
  const outcomes: Record<string, () => Promise<VtoProviderOutcome>> = {
    't-ok': ok, 't-rej': () => fail('provider_rejected_input', 'submit_http_400'), 't-busy': () => fail('provider_busy'),
  };
  const w = world({ [A(21)]: { task: 't-ok' }, [A(22)]: { task: 't-rej' }, [A(23)]: { task: 't-busy' }, [A(24)]: { task: null } },
    (t) => outcomes[t]());
  const s = await reconcileVtoAttempts(w.deps);
  eq([s.claimed, s.settledSucceeded, s.settledFailed, s.pending, s.escalated, s.errors], [4, 1, 1, 1, 1, 0]);
  eq([w.db[A(21)].status, w.db[A(22)].status, w.db[A(23)].status, w.db[A(24)].status], ['succeeded', 'failed', 'in_flight', 'in_flight']);
});

Deno.test('FIN02-13 classifier never maps an unrecognized or unavailable answer to a settlement', () => {
  eq(classifyVtoRecovery(null).kind, 'pending');
  eq(classifyVtoRecovery({ ok: true, media: MEDIA }).kind, 'settle');
  for (const f of ['network_failure', 'provider_timeout', 'provider_unavailable', 'rate_limited', 'cancelled', 'unknown', 'provider_busy', 'result_unavailable']) {
    eq(classifyVtoRecovery({ ok: false, failure: f } as VtoProviderOutcome).kind, 'pending', f);
  }
});

Deno.test('FIN02-14 service bindings: existing RPCs only, settle via the attempt-scoped CAS, reads are GET-only', async () => {
  const calls: { fn: string; body: Record<string, unknown> }[] = [];
  const gets: { path: string; method?: string }[] = [];
  const rpc = (fn: string, body: Record<string, unknown>) => {
    calls.push({ fn, body });
    if (fn === 'claim_vto_reconciliation_v2') return Promise.resolve(new Response(JSON.stringify([
      { user_id: U, idempotency_key: K, attempt_id: A(31), provider_task_id: 'task-31', uncertainty_reason: null, reconciliation_attempts: 1 },
      { user_id: 5, idempotency_key: K, attempt_id: A(32) }]), { status: 200 }));
    if (fn === 'settle_vto_generation_v2') return Promise.resolve(new Response('true', { status: 200 }));
    if (fn === 'record_vto_reconciliation_v2') return Promise.resolve(new Response('"recorded"', { status: 200 }));
    throw new Error('unexpected rpc ' + fn);
  };
  const rest = (path: string, init: RequestInit = {}) => { gets.push({ path, method: init.method }); return Promise.resolve(new Response('[{"status":"succeeded"}]', { status: 200 })); };
  const deps = createVtoReconcilerDeps({ id: 'ailabtools_tryon_clothes_pro', recover: () => ok() }, { rpc: rpc as never, rest: rest as never });
  const claimed = await deps.claim(5);
  eq(claimed?.length, 1, 'malformed claim rows are dropped'); eq(claimed?.[0].providerTaskId, 'task-31');
  eq(await deps.settle(U, K, A(31), 'succeeded', 'ailabtools_tryon_clothes_pro'), true);
  eq(await deps.record(U, K, A(31), 'settled_succeeded'), 'recorded');
  eq(await deps.readStatus(U, K, A(31)), 'succeeded');
  eq(calls.map((c) => c.fn), ['claim_vto_reconciliation_v2', 'settle_vto_generation_v2', 'record_vto_reconciliation_v2']);
  eq(calls[1].body.p_action, 'succeeded'); eq(calls[1].body.p_attempt_id, A(31)); eq(calls[0].body.p_limit, 5);
  eq(gets.map((g) => g.method), ['GET']);
});

Deno.test('FIN02-15 source guard: the reconciler has no release, refund, generate or quota path', async () => {
  const src = await Deno.readTextFile(new URL('./vtoReconciler.ts', import.meta.url));
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const banned of [/'release'/, /releaseVtoGeneration/, /\.generate\(/, /reserve_vto_generation/, /attempts\s*-\s*1/, /refund/i]) {
    if (banned.test(code)) throw new Error('forbidden path in reconciler: ' + banned);
  }
});
