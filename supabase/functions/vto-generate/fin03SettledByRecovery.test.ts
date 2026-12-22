// B42 FIN-03 -- a lost-response retry must not turn the original request's valid paid result into a
// false failure, and nothing short of the authoritative financial record may turn a failure into a
// success. Synthetic inputs only; in-memory settlement store behind the REAL read-only verifier;
// no network, no provider.
import { handleVtoRequest, type VtoHandlerDeps } from './vtoHandler.ts';
import { createMockVtoProvider } from './providers/mockProvider.ts';
import { isVtoAttemptSucceeded } from './vtoReservation.ts';
import type { VtoFeatureConfig } from './vtoFeatureControl.ts';

const eq = (a: unknown, b: unknown, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const USER_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_USER = '99999999-8888-4777-8666-555555555555';
const ATTEMPT = '33333333-4444-4555-8666-777777777777';
const OTHER_ATTEMPT = '44444444-5555-4666-8777-888888888888';
const TASK = 'task-fin03';
const PERSON = `data:image/jpeg;base64,${'A'.repeat(2048)}`;
const ENABLED: VtoFeatureConfig = { enabled: true, provider: 'mock', supportedCategories: ['top', 'outerwear', 'blazer', 'dress'], mockLatencyMs: 0, mockScenario: 'success' };
const garment = { productRef: 'prod_123', imageUrl: 'https://cdn.example.com/coat.jpg', category: 'wool coat', brand: 'Example', commerceSource: 'example' };
const body = { requestId: 'vtoreq_1_abc', origin: 'commerce_product', person: { dataUri: PERSON }, garment, requestGeneration: 'g1' };
const post = () => new Request('https://edge.local/vto-generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

type Row = { user_id: string; idempotency_key: string; attempt_id: string; status: string; provider_task_id: string | null; uncertainty_reason: string | null };

/**
 * One attempt row with the real compare-and-set semantics of settle_vto_generation_v2, served to the
 * REAL isVtoAttemptSucceeded through a PostgREST-shaped GET filter. `served` can replace what the read
 * returns to model an unreadable, duplicated or foreign record.
 */
function store() {
  const s = {
    row: null as Row | null, settles: 0, reads: [] as string[],
    served: null as null | (() => Promise<Response>),
  };
  const reserve = (u: string, k: string) => {
    if (!s.row) {
      s.row = { user_id: u, idempotency_key: k, attempt_id: ATTEMPT, status: 'in_flight', provider_task_id: null, uncertainty_reason: null };
      return Promise.resolve({ outcome: 'reserved' as const, used: 1, dailyLimit: 10, attemptId: ATTEMPT });
    }
    return Promise.resolve({ outcome: 'duplicate' as const, used: 1, dailyLimit: 10, attemptId: s.row.attempt_id, priorStatus: s.row.status, taskId: s.row.provider_task_id });
  };
  const record = (_u: string, _k: string, a: string, task: string) => {
    if (!s.row || a !== s.row.attempt_id || s.row.status !== 'in_flight') return Promise.resolve(false);
    s.row.provider_task_id = task; return Promise.resolve(true);
  };
  const settle = (_u: string, _k: string, st: string, _p: unknown, a?: string) => {
    if (!s.row || a !== s.row.attempt_id || s.row.status !== 'in_flight') return Promise.resolve(false);
    s.row.status = st; s.settles++; return Promise.resolve(true);
  };
  const rest = (path: string, init: RequestInit = {}) => {
    s.reads.push(`${init.method ?? 'GET'} ${path}`);
    if (s.served) return s.served();
    const q = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    const want = (f: string) => (q.get(f) ?? '').replace(/^eq\./, '');
    const rows = s.row && s.row.user_id === want('user_id') && s.row.idempotency_key === want('idempotency_key') &&
      s.row.attempt_id === want('attempt_id') ? [{ ...s.row }] : [];
    return Promise.resolve(new Response(JSON.stringify(rows), { status: 200 }));
  };
  const read = (u: string, k: string, a: string, t: string | null) => isVtoAttemptSucceeded(u, k, a, t, { rest: rest as never });
  return { s, reserve, record, settle, read };
}

function deps(st: ReturnType<typeof store>, provider: unknown, extra: Partial<VtoHandlerDeps> = {}): Partial<VtoHandlerDeps> {
  return {
    reviewKey: () => 'fixture-only-review-secret'.repeat(2),
    requireUser: () => Promise.resolve({ id: USER_ID, accessToken: 't', isAnonymous: false }),
    assertAccountActive: () => Promise.resolve(),
    readVtoFeatureConfig: () => Promise.resolve(ENABLED),
    resolveVtoEntitlement: () => Promise.resolve({ state: 'active' as const }),
    resolveVtoProvider: () => ({ ok: true as const, provider: provider as never }),
    reserveVtoGeneration: st.reserve as never,
    recordVtoProviderTask: st.record as never,
    completeVtoGeneration: st.settle as never,
    isVtoAttemptSucceeded: st.read as never,
    releaseVtoGeneration: () => Promise.reject(new Error('release must not be called')),
    generationTimeoutMs: 5_000,
    devScenariosAllowed: () => false,
    ...extra,
  } as Partial<VtoHandlerDeps>;
}

async function validMedia() {
  const mock = createMockVtoProvider({ scenario: 'success', latencyMs: 0 }) as unknown as { generate: (...a: unknown[]) => Promise<{ ok: boolean; media: unknown }> };
  const out = await mock.generate({ personDataUri: PERSON, garmentImageUrl: garment.imageUrl, slot: 'top', canonicalCategory: 'outerwear' }, { signal: new AbortController().signal });
  if (!out.ok) throw new Error('mock media unavailable');
  return out.media;
}

/** Original request is mid-generation (task accepted) when the duplicate arrives and recovers it. */
async function raceScenario(extra: Partial<VtoHandlerDeps> = {}) {
  const st = store(); const media = await validMedia();
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let generates = 0, recovers = 0;
  const provider = { id: 'mock',
    generate: async (_i: unknown, o: { onTaskAccepted?: (t: string) => Promise<boolean> }) => { generates++; await o.onTaskAccepted?.(TASK); await gate; return { ok: true, media }; },
    recover: (task: string) => { recovers++; eq(task, TASK, 'recovery polls the recorded task only'); return Promise.resolve({ ok: true, media }); } };
  const original = handleVtoRequest(post(), deps(st, provider, extra));
  while (!st.s.row?.provider_task_id) await new Promise((r) => setTimeout(r, 1));
  const duplicate = await handleVtoRequest(post(), deps(st, provider, extra));
  release();
  return { st, original: await original, duplicate, generates, recovers };
}

/**
 * The original request's own settlement CAS loses (returns false) and the record is then put in
 * `mutate`'s state before the verifier reads it. Proves which records may and may not yield success.
 */
async function lostSettlement(mutate: (s: ReturnType<typeof store>['s']) => void, extra: Partial<VtoHandlerDeps> = {}, reportTask = true) {
  const st = store(); const media = await validMedia();
  const provider = { id: 'mock',
    generate: async (_i: unknown, o: { onTaskAccepted?: (t: string) => Promise<boolean> }) => { if (reportTask) await o.onTaskAccepted?.(TASK); return { ok: true, media }; } };
  const res = await handleVtoRequest(post(), deps(st, provider, {
    completeVtoGeneration: () => { mutate(st.s); return Promise.resolve(false); },
    ...extra,
  }));
  return { st, res, json: await res.json() };
}

Deno.test('FIN03-1 reproduction + fix: duplicate recovers and settles first; original still returns its paid result (one generate, one settle)', async () => {
  const r = await raceScenario();
  eq(r.duplicate.status, 200, 'duplicate'); eq(r.original.status, 200, 'original');
  eq((await r.original.json()).status, 'success');
  eq(r.generates, 1, 'one paid submit'); eq(r.recovers, 1); eq(r.st.s.settles, 1, 'exactly one settlement'); eq(r.st.s.row?.status, 'succeeded');
  eq(r.st.s.reads.length, 1, 'exactly one read-only verification');
  const read = r.st.s.reads[0];
  if (!read.startsWith('GET vto_generation_requests?select=status,user_id,idempotency_key,attempt_id,provider_task_id') ||
      !read.includes(`attempt_id=eq.${ATTEMPT}`) || !read.includes(`user_id=eq.${USER_ID}`)) throw new Error('bad read ' + read);
});

Deno.test('FIN03-2 historical defect preserved as evidence: when the record cannot confirm the recovery, the original answers authorization_failed (pre-fix outcome)', async () => {
  const r = await raceScenario({ isVtoAttemptSucceeded: () => Promise.resolve(false) });
  eq(r.duplicate.status, 200); eq((await r.original.json())?.error?.code, 'authorization_failed');
  eq(r.generates, 1); eq(r.st.s.settles, 1);
});

Deno.test('FIN03-3 fail-closed: the record must confirm actor, key, attempt, succeeded and the recorded task', async () => {
  const cases: [string, (s: ReturnType<typeof store>['s']) => void][] = [
    ['settlement unknown (still in_flight)', () => {}],
    ['uncertain attempt', (s) => { s.row!.uncertainty_reason = 'provider_acceptance_unconfirmed'; }],
    ['failed', (s) => { s.row!.status = 'failed'; }],
    ['row missing', (s) => { s.row = null; }],
    ['different attempt succeeded', (s) => { s.row!.status = 'succeeded'; s.row!.attempt_id = OTHER_ATTEMPT; }],
    ['different actor in the record', (s) => { s.row!.status = 'succeeded'; s.served = () => Promise.resolve(new Response(JSON.stringify([{ ...s.row, user_id: OTHER_USER }]), { status: 200 })); }],
    ['different key in the record', (s) => { s.row!.status = 'succeeded'; s.served = () => Promise.resolve(new Response(JSON.stringify([{ ...s.row, idempotency_key: 'k'.repeat(64) }]), { status: 200 })); }],
    ['different task succeeded', (s) => { s.row!.status = 'succeeded'; s.row!.provider_task_id = 'task-other'; }],
    ['similar task id succeeded', (s) => { s.row!.status = 'succeeded'; s.row!.provider_task_id = `${TASK}-2`; }],
    ['no task on the record', (s) => { s.row!.status = 'succeeded'; s.row!.provider_task_id = null; }],
    ['record unreadable (500)', (s) => { s.row!.status = 'succeeded'; s.served = () => Promise.resolve(new Response('x', { status: 500 })); }],
    ['record read throws', (s) => { s.row!.status = 'succeeded'; s.served = () => Promise.reject(new Error('net')); }],
    ['two rows returned', (s) => { s.row!.status = 'succeeded'; s.served = () => Promise.resolve(new Response(JSON.stringify([{ ...s.row }, { ...s.row }]), { status: 200 })); }],
  ];
  for (const [name, mutate] of cases) {
    const { json } = await lostSettlement(mutate);
    eq(json?.error?.code, 'authorization_failed', name);
    eq(json?.status === 'success', false, name);
  }
});

Deno.test('FIN03-4 fail-closed: no recorded task identity means no recovery can have settled it', async () => {
  const notReported = await lostSettlement((s) => { s.row!.status = 'succeeded'; }, {}, false);
  eq(notReported.json?.error?.code, 'authorization_failed', 'provider never reported acceptance');
  eq(notReported.st.s.reads, [], 'verifier not consulted without a recorded task');
  const recordFailed = await lostSettlement((s) => { s.row!.status = 'succeeded'; s.row!.provider_task_id = TASK; },
    { recordVtoProviderTask: () => Promise.resolve(false) });
  eq(recordFailed.json?.error?.code, 'authorization_failed', 'receipt was never durably recorded by this request');
  eq(recordFailed.st.s.reads, []);
});

Deno.test('FIN03-5 fail-closed: entitlement expired, revoked or unreadable when the recovered success is reported', async () => {
  // 'denied' is the canonical K+ predicate's answer for an expired or revoked grant; 'unknown' is unreadable.
  for (const [label, state] of [['expired or revoked', 'denied'], ['unreadable', 'unknown']] as const) {
    let calls = 0;
    const { json } = await lostSettlement((s) => { s.row!.status = 'succeeded'; }, {
      resolveVtoEntitlement: () => Promise.resolve({ state: ++calls <= 2 ? 'active' : state } as never),
    });
    eq(json?.error?.code, 'authorization_failed', label);
    eq(calls, 3, `${label}: entitlement re-read at the result boundary`);
  }
  let calls = 0;
  const ok = await lostSettlement((s) => { s.row!.status = 'succeeded'; }, {
    resolveVtoEntitlement: () => { calls++; return Promise.resolve({ state: 'active' as const }); },
  });
  eq(ok.res.status, 200, 'confirmed record + active entitlement -> the paid result');
  eq(ok.json.status, 'success'); eq(calls, 3);
});

Deno.test('FIN03-6 normal success never consults the read-only check', async () => {
  const st = store(); const provider = createMockVtoProvider({ scenario: 'success', latencyMs: 0 });
  const res = await handleVtoRequest(post(), deps(st, provider));
  eq(res.status, 200); eq(st.s.reads, []); eq(st.s.settles, 1);
});

Deno.test('FIN03-7 isVtoAttemptSucceeded: GET-only, actor/key/attempt-scoped, true only for one exact succeeded row with the expected task', async () => {
  const seen: { path: string; method?: string }[] = [];
  const mk = (r: () => Promise<Response>) => ((path: string, init: RequestInit = {}) => { seen.push({ path, method: init.method }); return r(); }) as never;
  const KEY = 'k'.repeat(64);
  const good = { status: 'succeeded', user_id: USER_ID, idempotency_key: KEY, attempt_id: ATTEMPT, provider_task_id: TASK };
  const ok = (rows: unknown) => () => Promise.resolve(new Response(JSON.stringify(rows), { status: 200 }));
  eq(await isVtoAttemptSucceeded(USER_ID, KEY, ATTEMPT, TASK, { rest: mk(ok([good])) }), true);
  const falses: [string, () => Promise<Response>][] = [
    ['in_flight', ok([{ ...good, status: 'in_flight' }])], ['failed', ok([{ ...good, status: 'failed' }])], ['none', ok([])],
    ['other actor', ok([{ ...good, user_id: OTHER_USER }])], ['other key', ok([{ ...good, idempotency_key: 'j'.repeat(64) }])],
    ['other attempt', ok([{ ...good, attempt_id: OTHER_ATTEMPT }])], ['other task', ok([{ ...good, provider_task_id: 'task-x' }])],
    ['null task', ok([{ ...good, provider_task_id: null }])], ['two rows', ok([good, good])], ['not an array', ok(good)],
    ['500', () => Promise.resolve(new Response('x', { status: 500 }))], ['throws', () => Promise.reject(new Error('net'))],
  ];
  for (const [n, r] of falses) eq(await isVtoAttemptSucceeded(USER_ID, KEY, ATTEMPT, TASK, { rest: mk(r) }), false, n);
  for (const [n, a, t] of [['empty attempt', '', TASK], ['null expected task', ATTEMPT, null], ['empty expected task', ATTEMPT, '']] as const) {
    eq(await isVtoAttemptSucceeded(USER_ID, KEY, a, t, { rest: mk(ok([good])) }), false, n);
  }
  for (const c of seen) {
    eq(c.method, 'GET');
    if (!c.path.startsWith('vto_generation_requests?select=status,user_id,idempotency_key,attempt_id,provider_task_id') ||
        !c.path.includes(`user_id=eq.${USER_ID}`) || !c.path.includes(`idempotency_key=eq.${KEY}`) ||
        !c.path.includes(`attempt_id=eq.${ATTEMPT}`)) throw new Error('bad path ' + c.path);
  }
});
