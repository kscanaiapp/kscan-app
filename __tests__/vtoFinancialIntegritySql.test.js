// B42-REM-01A FIN-01 / FIN-02: the actual migrations, executed. Single-session PGlite coverage that
// runs in the governed Node suite; overlapping-session concurrency and recovery are proven on a
// disposable PostgreSQL 17 in the campaign evidence (B42-REM-01A evidence, fin-validate.cjs).
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const ACTOR = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-8888-4777-8666-555555555555';
const MIGRATIONS = [
  '20260831130000_vto_generation_reservations.sql',
  '20260831160000_vto_paid_quota_attempt_counting.sql',
  '20260902150000_vto_non_billable_attempt_release.sql',
  '20261016001500_vto_attempt_scoped_settlement.sql',
  '20261123183230_vto_fence_accepted_task_replay.sql',
  '20261221190000_vto_financial_release_guard.sql',
  '20261221190500_vto_reconciliation_escalation.sql',
  '20261229180000_vto_reconciliation_interrupted_last_claim.sql',
];
const migration = (f) => readFileSync(join(__dirname, '../supabase/migrations', f), 'utf8');

async function world(t) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`create schema auth; create table auth.users(id uuid primary key);
    create role anon; create role authenticated; create role service_role;`);
  await db.query('insert into auth.users values ($1), ($2)', [ACTOR, OTHER]);
  for (const m of MIGRATIONS) await db.exec(migration(m));
  const one = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0] ?? {})[0];
  const svc = async (sql, params = []) => {
    await db.exec('set role service_role');
    try { return await one(sql, params); } finally { await db.exec('reset role'); }
  };
  const reserve = async (key) => (await db.query('select * from public.reserve_vto_generation_v2($1, $2, 10)', [ACTOR, key])).rows[0];
  const settle = (key, attempt, action) => one('select public.settle_vto_generation_v2($1, $2, $3, $4, $5)', [ACTOR, key, attempt, action, 'test']);
  const row = (key) => db.query('select * from public.vto_generation_requests where user_id = $1 and idempotency_key = $2', [ACTOR, key]).then((r) => r.rows[0] ?? null);
  return { db, one, svc, reserve, settle, row };
}

test('FIN-01: no release path hands back an attempt with evidence of billable execution', async (t) => {
  const w = await world(t);
  const evidence = {
    receipt: (k, a) => w.one("select public.record_vto_task_v2($1, $2, $3, 'task-1', 'test')", [ACTOR, k, a]),
    uncertainty: (k, a) => w.settle(k, a, 'uncertain'),
    'result digest': (k) => w.db.query("update public.vto_generation_requests set result_digest = 'sha256:x' where idempotency_key = $1", [k]),
    'started reconciliation': (k) => w.db.query('update public.vto_generation_requests set reconciliation_attempts = 1 where idempotency_key = $1', [k]),
  };
  for (const [name, add] of Object.entries(evidence)) {
    const key = `synthetic-${name.replace(/ /g, '-')}-intent`;
    const r = await w.reserve(key);
    await add(key, r.attempt_id);
    assert.equal(await w.settle(key, r.attempt_id, 'release'), false, `v2 release with ${name}`);
    assert.equal(await w.one('select public.release_vto_generation($1, $2, null)', [ACTOR, key]), false, `v1 release with ${name}`);
    assert.equal((await w.row(key)).status, 'in_flight', `${name}: attempt stays counted`);
  }
  const bare = await w.reserve('synthetic-bare-v2-attempt');
  assert.equal(await w.one('select public.release_vto_generation($1, $2, null)', [ACTOR, 'synthetic-bare-v2-attempt']), false,
    'the legacy RPC has no attempt identity, so it never releases a v2 attempt');
  assert.equal(await w.settle('synthetic-bare-v2-attempt', bare.attempt_id, 'release'), true, 'legitimate pre-dispatch release still works');
  assert.equal(await w.row('synthetic-bare-v2-attempt'), null);
});

test('FIN-01: legacy v1 RPCs cannot take over or re-settle a v2 attempt, and service_role can no longer call them', async (t) => {
  const w = await world(t);
  const r = await w.reserve('synthetic-takeover-intent');
  await w.one("select public.record_vto_task_v2($1, $2, $3, 'task-2', 'test')", [ACTOR, 'synthetic-takeover-intent', r.attempt_id]);
  await w.db.query("update public.vto_generation_requests set updated_at = now() - interval '1 hour'");
  assert.equal((await w.db.query("select outcome from public.reserve_vto_generation($1, 'synthetic-takeover-intent', 10, 5)", [ACTOR])).rows[0].outcome, 'duplicate');
  assert.equal(await w.settle('synthetic-takeover-intent', r.attempt_id, 'succeeded'), true);
  assert.equal(await w.one("select public.complete_vto_generation($1, 'synthetic-takeover-intent', 'failed', null)", [ACTOR]), false);
  assert.equal((await w.row('synthetic-takeover-intent')).status, 'succeeded', 'terminal success is immutable');

  for (const call of [
    "select public.reserve_vto_generation('11111111-2222-4333-8444-555555555555', 'synthetic-service-role', 10, 5)",
    "select public.release_vto_generation('11111111-2222-4333-8444-555555555555', 'synthetic-service-role', null)",
    "select public.complete_vto_generation('11111111-2222-4333-8444-555555555555', 'synthetic-service-role', 'failed', null)",
  ]) await assert.rejects(w.svc(call), /permission denied/);
  // The owner session (the governed linked-SQL tooling) keeps its own grant and its own v1 rows.
  await w.db.query("select * from public.reserve_vto_generation($1, 'synthetic-owner-tooling', 10, 5)", [ACTOR]);
  assert.equal(await w.one("select public.release_vto_generation($1, 'synthetic-owner-tooling', null)", [OTHER]), false, 'foreign actor');
  assert.equal(await w.one("select public.release_vto_generation($1, 'synthetic-owner-tooling', null)", [ACTOR]), true);
  assert.equal(await w.one("select public.release_vto_generation($1, 'synthetic-owner-tooling', null)", [ACTOR]), false, 'second release');
});

test('FIN-02: reconciliation records evidence, backs off, escalates and never releases', async (t) => {
  const w = await world(t);
  const withTask = await w.reserve('synthetic-reconcile-task');
  await w.one("select public.record_vto_task_v2($1, 'synthetic-reconcile-task', $2, 'task-3', 'test')", [ACTOR, withTask.attempt_id]);
  const noTask = await w.reserve('synthetic-reconcile-lost');
  await w.db.query("update public.vto_generation_requests set reconcile_after = now() - interval '1 minute'");

  await w.db.exec('set role service_role');
  const claimed = (await w.db.query('select * from public.claim_vto_reconciliation_v2(10)')).rows;
  assert.equal(claimed.length, 2);
  assert.deepEqual((await w.db.query('select * from public.claim_vto_reconciliation_v2(10)')).rows, [], 'backoff: nothing claimable again');
  const record = (key, attempt, outcome) => w.one('select public.record_vto_reconciliation_v2($1, $2, $3, $4)', [ACTOR, key, attempt, outcome]);
  assert.equal(await record('synthetic-reconcile-task', withTask.attempt_id, 'still_processing'), 'pending');
  assert.equal(await record('synthetic-reconcile-lost', noTask.attempt_id, 'no_receipt'), 'escalated');
  assert.equal(await record('synthetic-reconcile-lost', noTask.attempt_id, 'refunded'), 'invalid');
  assert.equal(await w.one('select public.record_vto_reconciliation_v2($1, $2, $3, $4)', [OTHER, 'synthetic-reconcile-lost', noTask.attempt_id, 'no_receipt']), 'not_found');
  await w.db.exec('reset role');

  const lost = await w.row('synthetic-reconcile-lost');
  assert.equal(lost.status, 'in_flight');
  assert.equal(lost.uncertainty_reason, 'reconciliation_no_receipt');
  assert.ok(lost.reconciliation_escalated_at);
  assert.equal(lost.reconcile_after, null);
  assert.equal(await w.settle('synthetic-reconcile-lost', noTask.attempt_id, 'release'), false, 'escalated attempt is never released');
  const minutes = Number(await w.one("select round(extract(epoch from reconcile_after - now()) / 60) from public.vto_generation_requests where idempotency_key = 'synthetic-reconcile-task'"));
  assert.equal(minutes, 5, 'first backoff step');

  assert.equal(await w.settle('synthetic-reconcile-task', withTask.attempt_id, 'succeeded'), true, 'delayed success settles through the existing CAS');
  assert.equal(await w.settle('synthetic-reconcile-task', withTask.attempt_id, 'succeeded'), false, 'exactly once');
  assert.equal(await record('synthetic-reconcile-task', withTask.attempt_id, 'settled_succeeded'), 'recorded');
  assert.equal(await record('synthetic-reconcile-task', withTask.attempt_id, 'still_processing'), 'not_found', 'a settled attempt is never reopened');
});

test('FIN-02: an attempt interrupted after its last claim is escalated, never stranded or released', async (t) => {
  const w = await world(t);
  const r = await w.reserve('synthetic-interrupted-last-claim');
  await w.one("select public.record_vto_task_v2($1, 'synthetic-interrupted-last-claim', $2, 'task-9', 'test')", [ACTOR, r.attempt_id]);
  const claim = async () => {
    await w.db.query("update public.vto_generation_requests set reconcile_after = now() - interval '1 minute' where reconcile_after is not null");
    return (await w.db.query('select * from public.claim_vto_reconciliation_v2(10)')).rows.length;
  };
  for (let i = 0; i < 6; i++) assert.equal(await claim(), 1);
  // The worker stops here: record_vto_reconciliation_v2 never runs for the sixth claim.
  assert.equal(await claim(), 0, 'no seventh claim');
  const row = await w.row('synthetic-interrupted-last-claim');
  assert.ok(row.reconciliation_escalated_at, 'escalated to an operator');
  assert.equal(row.reconcile_after, null);
  assert.equal(row.status, 'in_flight');
  assert.equal(row.reconciliation_attempts, 6);
  assert.equal(row.attempts, 1, 'quota unchanged');
  assert.equal(await w.settle('synthetic-interrupted-last-claim', r.attempt_id, 'release'), false);
});

test('FIN-01/FIN-02 static: grants and signatures', () => {
  const fin01 = migration('20261221190000_vto_financial_release_guard.sql');
  const fin02 = migration('20261221190500_vto_reconciliation_escalation.sql');
  for (const sig of ['reserve_vto_generation(uuid, text, integer, integer)', 'complete_vto_generation(uuid, text, text, text)', 'release_vto_generation(uuid, text, text)']) {
    assert.match(fin01, new RegExp(`revoke execute on function public\\.${sig.replace(/[()]/g, '\\$&')} from service_role;`));
  }
  assert.doesNotMatch(fin01, /^\s*grant\s/im, 'FIN-01 grants nothing new');
  assert.doesNotMatch(fin01, /reserve_vto_generation_v2/, 'the replay fence is not rewritten');
  assert.match(fin02, /revoke all on function public\.record_vto_reconciliation_v2\(uuid,text,uuid,text\) from public,anon,authenticated;/);
  assert.match(fin02, /grant execute on function public\.record_vto_reconciliation_v2\(uuid,text,uuid,text\) to service_role;/);
  assert.doesNotMatch(fin02, /create or replace function public\.(settle_vto_generation_v2|release_vto_generation|reserve_vto_generation)/i,
    'FIN-02 redefines no settlement, release or reservation authority');
});
