// VTO Evolution 2.1 §23 -- Studio session integrity (PR-E).
//
// The first three tests were written as reproductions against the VTO 2.0
// session (#789) and FAILED there: a ticket from an expired session landed in
// the new one, look ids repeated across sessions, and four maximum-size
// results (~43M characters) stayed resident. They pass only with the repairs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
function loadModule(relative, requireMap = {}, globals = {}) {
  const out = ts.transpileModule(fs.readFileSync(path.join(ROOT, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const sandbox = { console, exports: mod.exports, module: mod, URL, process: { env: {} }, __DEV__: false, setTimeout, clearTimeout, Date,
    require: (s) => { if (Object.prototype.hasOwnProperty.call(requireMap, s)) return requireMap[s]; throw new Error(`Unexpected import in ${relative}: ${s}`); }, ...globals };
  vm.createContext(sandbox);
  new vm.Script(out, { filename: relative }).runInContext(sandbox);
  return mod.exports;
}
const types = loadModule('types/vto.ts');
const elig = loadModule('services/vto/vtoEligibility.ts', { '../../types/vto': types });
const sel = loadModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': elig });
const studio = loadModule('services/vto/vtoStudioSession.ts', { '../../types/vto': types, './vtoOutfitSelection': sel });

const MIN = 60 * 1000;
const RESULT = (id, dataUri = 'data:image/png;base64,AAAA') => ({ requestId: id, dataUri, mediaType: 'image/png', width: 1, height: 1 });
const TOP = { productRef: 'p1', imageUrl: 'https://cdn.example.com/p1.jpg', category: 'top', brand: 'B', commerceSource: 'x' };

test('REPRO stale ticket: a ticket from an expired session cannot land in its replacement', () => {
  let s = studio.createVtoStudioSession('actor-a', 0);
  const begun = studio.beginVtoStudioGeneration(s, 0);
  s = studio.ensureVtoStudioSession(begun.session, 'actor-a', 31 * MIN);
  assert.notEqual(s.sessionId, begun.session.sessionId);
  const fresh = studio.beginVtoStudioGeneration(s, 31 * MIN);
  const late = studio.recordVtoStudioLook(fresh.session, 'actor-a', begun.pending, RESULT('old'), 31 * MIN + 1);
  assert.equal(late.recorded, false);
  assert.equal(late.reason, 'stale');
  // ...and the new session's own ticket still lands.
  assert.equal(studio.recordVtoStudioLook(fresh.session, 'actor-a', fresh.pending, RESULT('new'), 31 * MIN + 2).recorded, true);
});

test('REPRO id reuse: look ids and request keys never repeat across sessions of one actor', () => {
  const keys = new Set(); const ids = new Set();
  for (let i = 0; i < 5; i += 1) {
    const b = studio.beginVtoStudioGeneration(studio.createVtoStudioSession('actor-a', i * 40 * MIN), i * 40 * MIN);
    const r = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, RESULT(`r${i}`), i * 40 * MIN + 1);
    assert.ok(!keys.has(b.pending.requestKey) && !ids.has(r.look.id));
    keys.add(b.pending.requestKey); ids.add(r.look.id);
  }
});

test('REPRO memory: maximum-size results are bounded by the resident budget; newest always kept', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(Math.ceil((8 * 1024 * 1024) / 3) * 4);
  let s = studio.createVtoStudioSession('actor-a', 0);
  const released = [];
  for (let i = 0; i < 4; i += 1) {
    const b = studio.beginVtoStudioGeneration(s, i);
    const out = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, RESULT(`r${i}`, big), i);
    released.push(...out.evictedAll.map((l) => l.requestId));
    s = out.session;
    assert.equal(s.looks[0].requestId, `r${i}`, 'newest is kept');
  }
  const chars = s.looks.reduce((n, l) => n + l.dataUri.length, 0);
  assert.ok(chars <= studio.VTO_STUDIO_MAX_RESIDENT_RESULT_CHARS, `${chars}`);
  assert.deepEqual(released, ['r0', 'r1']);
  // Typical results are untouched by the budget: four small looks all stay.
  let t = studio.createVtoStudioSession('actor-b', 0);
  for (let i = 0; i < 4; i += 1) {
    const b = studio.beginVtoStudioGeneration(t, i);
    t = studio.recordVtoStudioLook(b.session, 'actor-b', b.pending, RESULT(`s${i}`, 'data:image/png;base64,' + 'A'.repeat(1_500_000)), i).session;
  }
  assert.equal(t.looks.length, 4);
});

test('a look released by the budget also leaves the compare tray', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(11_000_000);
  let s = studio.createVtoStudioSession('actor-a', 0);
  let b = studio.beginVtoStudioGeneration(s, 0);
  s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, RESULT('r0', big), 0).session;
  const firstId = s.looks[0].id;
  s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: firstId }, 1);
  for (let i = 1; i < 3; i += 1) {
    b = studio.beginVtoStudioGeneration(s, i);
    s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, RESULT(`r${i}`, big), i).session;
  }
  assert.ok(!s.looks.some((l) => l.id === firstId));
  assert.ok(!s.compare.some((e) => e.kind === 'look' && e.lookId === firstId));
});

test('no garment bytes are retained: selections and looks hold references only', () => {
  const inline = { productRef: 'inline', imageUrl: '', category: 'top', brand: null, commerceSource: null,
    source: { type: 'user_supplied_garment', contentHash: 'c'.repeat(64), contentHashVersion: 'sha256-normalized-v1' } };
  let s = studio.startVtoStudioSelection(studio.createVtoStudioSession('actor-a', 0), { top: inline, bottom: null, fullBody: null }, 0);
  const b = studio.beginVtoStudioGeneration(s, 1);
  s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, RESULT('r'), 2).session;
  const withoutResult = JSON.stringify({ ...s, looks: s.looks.map(({ dataUri, ...rest }) => rest) });
  assert.doesNotMatch(withoutResult, /base64|data:|file:\/\/|content:\/\/|imageBase64|bytes/i);
});

// ── Store: real expiry and actor-boundary release ───────────────────────────

function storeWorld() {
  let nowMs = 1_000_000; let actor = 'actor-a#1';
  const timers = [];
  const FakeDate = { now: () => nowMs };
  const fakeSetTimeout = (fn, ms) => { const t = { fn, at: nowMs + ms, cleared: false, unrefs: 0, unref() { this.unrefs += 1; } }; timers.push(t); return t; };
  const fakeClearTimeout = (t) => { if (t) t.cleared = true; };
  const store = loadModule('services/vto/vtoStudioSessionStore.ts', {
    '../actorScope': { currentActorScopeKey: () => actor },
    '../../types/vto': types, './vtoOutfitSelection': sel, './vtoStudioSession': studio,
  }, { Date: FakeDate, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  const advance = (ms) => {
    nowMs += ms;
    for (const t of timers.filter((x) => !x.cleared && x.at <= nowMs)) { t.cleared = true; t.fn(); }
  };
  // Time passes with JS suspended (app in the background): no timer runs.
  const suspend = (ms) => { nowMs += ms; };
  return { store, advance, suspend, timers, setActor: (a) => { actor = a; }, live: () => timers.filter((t) => !t.cleared).length };
}

test('expiry is real: an idle session with looks is released by its timer without any access', () => {
  const w = storeWorld();
  let notified = 0; w.store.subscribeVtoStudioSession(() => { notified += 1; });
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const ticket = w.store.studioBeginGeneration();
  assert.equal(w.store.studioRecordResult(ticket, RESULT('r1')), true);
  const before = notified;
  w.advance(studio.VTO_STUDIO_SESSION_TTL_MS + 2);
  assert.ok(notified > before, 'listeners were told the session ended');
  // Internal state is gone: the next read is a fresh, empty session.
  assert.equal(w.store.getVtoStudioSession().looks.length, 0);
  // The old ticket cannot land in the replacement.
  assert.equal(w.store.studioRecordResult(ticket, RESULT('late')), false);
});

test('activity postpones expiry; only one timer is ever pending', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  w.advance(studio.VTO_STUDIO_SESSION_TTL_MS - 1000);
  w.store.studioRevertToOriginal(); // activity
  w.advance(2000);
  assert.equal(w.store.getVtoStudioSession().active.top.productRef, 'p1', 'still alive after activity');
  assert.equal(w.live(), 1);
});

test('reset releases looks immediately and cancels the expiry timer', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const t = w.store.studioBeginGeneration();
  w.store.studioRecordResult(t, RESULT('r1'));
  w.store.resetVtoStudioSession();
  assert.equal(w.live(), 0);
  assert.equal(w.store.getVtoStudioSession().looks.length, 0);
});

test('account switch: a ticket from actor A cannot land after the switch to B', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const t = w.store.studioBeginGeneration();
  w.setActor('actor-b#2');
  w.store.resetVtoStudioSession(); // what the actor boundary now calls
  assert.equal(w.store.studioRecordResult(t, RESULT('r1')), false);
  assert.equal(w.store.getVtoStudioSession().actorKey, 'actor-b#2');
});

test('the app actor boundary releases the Studio workspace in the same reset', () => {
  const ctx = fs.readFileSync(path.join(ROOT, 'contexts/AuthSessionContext.tsx'), 'utf8');
  assert.ok(ctx.includes("import { resetVtoStudioSession } from '../services/vto/vtoStudioSessionStore'"));
  const fn = ctx.slice(ctx.indexOf('function resetActorScopedRuntimeState'), ctx.indexOf('export function AuthSessionProvider'));
  const a = fn.indexOf('resetVtoAtActorBoundary();'); const b = fn.indexOf('resetVtoStudioSession();');
  assert.ok(a > 0 && b > a, 'released right after the VTO request reset');
});

// ── PR-E completion: disposal, backgrounding, repeated switches, late callbacks ──

test('timer disposal: the expiry timer never holds the host open, and commits never stack timers', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  for (let i = 0; i < 25; i += 1) w.store.studioRevertToOriginal();
  assert.equal(w.live(), 1, 'one pending timer however many commits');
  assert.ok(w.timers.every((t) => t.unrefs === 1), 'every timer handle was unref\'d exactly once');
  w.store.resetVtoStudioSession();
  assert.equal(w.live(), 0, 'reset disposes the timer');
});

test('backgrounding: a session idle past its TTL while JS was suspended is gone on the first read after foregrounding', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const t = w.store.studioBeginGeneration();
  w.store.studioRecordResult(t, RESULT('r1'));
  w.suspend(studio.VTO_STUDIO_SESSION_TTL_MS + 5);
  assert.equal(w.store.getVtoStudioSession().looks.length, 0, 'expired by the clock, not only by the timer');
  // The overdue timer then fires on resume: it must not touch the NEW session.
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  w.advance(0);
  assert.equal(w.store.getVtoStudioSession().active.top.productRef, 'p1', 'the fresh session survives the stale timer');
});

test('backgrounding briefly (inside the TTL) keeps the workspace', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const t = w.store.studioBeginGeneration();
  w.store.studioRecordResult(t, RESULT('r1'));
  w.suspend(60_000);
  w.advance(0);
  assert.equal(w.store.getVtoStudioSession().looks.length, 1);
});

test('repeated account switches A -> B -> A -> B: every boundary starts empty and no ticket crosses it', () => {
  const w = storeWorld();
  const tickets = [];
  const actors = ['actor-a#1', 'actor-b#2', 'actor-a#3', 'actor-b#4'];
  const sessionIds = new Set();
  for (const actor of actors) {
    w.setActor(actor);
    w.store.resetVtoStudioSession();
    const s = w.store.getVtoStudioSession();
    assert.equal(s.actorKey, actor);
    assert.equal(s.looks.length, 0, `${actor} starts empty`);
    assert.ok(!sessionIds.has(s.sessionId), 'session ids are never reused');
    sessionIds.add(s.sessionId);
    for (const old of tickets) assert.equal(w.store.studioRecordResult(old, RESULT('late')), false, `old ticket refused for ${actor}`);
    w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
    tickets.push(w.store.studioBeginGeneration());
  }
  assert.equal(w.store.getVtoStudioSession().looks.length, 0);
});

test('a switch without an explicit reset still refuses the previous actor\'s ticket', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const t = w.store.studioBeginGeneration();
  w.setActor('actor-b#2');
  assert.equal(w.store.studioRecordResult(t, RESULT('r1')), false);
  assert.equal(w.store.getVtoStudioSession().looks.length, 0);
});

test('a late callback cannot repopulate cleared state, and listeners are not handed the old look', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const t = w.store.studioBeginGeneration();
  w.store.resetVtoStudioSession();
  let seen = [];
  w.store.subscribeVtoStudioSession(() => { seen.push(w.store.getVtoStudioSession().looks.length); });
  assert.equal(w.store.studioRecordResult(t, RESULT('late')), false);
  assert.equal(w.store.getVtoStudioSession().looks.length, 0);
  assert.ok(seen.every((n) => n === 0), 'no notification ever exposes a look');
  // Settling the stale ticket (a cancel path) is also a no-op.
  w.store.studioSettlePending(t);
  assert.equal(w.store.getVtoStudioSession().pending, null);
});

test('pending-request identity: a ticket is bound to its session and sequence, not merely to the actor', () => {
  const w = storeWorld();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const first = w.store.studioBeginGeneration();
  const second = w.store.studioBeginGeneration(); // supersedes the first
  assert.notEqual(first.requestKey, second.requestKey);
  assert.equal(w.store.studioRecordResult(first, RESULT('r-first')), false, 'a superseded ticket is refused');
  assert.equal(w.store.studioRecordResult(second, RESULT('r-second')), true);
  // Same actor, new session (after reset): sequence numbers restart, keys do not collide.
  w.store.resetVtoStudioSession();
  w.store.studioStartSelection({ top: TOP, bottom: null, fullBody: null });
  const again = w.store.studioBeginGeneration();
  assert.notEqual(again.requestKey, second.requestKey);
  assert.equal(w.store.studioRecordResult(second, RESULT('replay')), false, 'a replayed ticket from the old session is refused');
});
