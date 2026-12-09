// Maintenance Cycle 01 -- MC01-SEC-01: governed app_config flags fail closed.
//
// FINDING. `_shared/deletion/common.ts#readAppConfigFlag` and a private copy in
// `reconcile-orphan-media/index.ts` both returned `Boolean(rows[0].value.enabled)`.
// JavaScript coercion makes the malformed string "false" read as TRUE, and both
// readers collapse "row absent", "malformed" and "lookup failed" into `false`.
//
//   * commerce-watch-refresh: a kill switch `{"enabled":"false"}` started the
//     Watchlist sweep (preventative -- Production and Staging both hold a real
//     boolean `true` today, read-only verified 2026-12-09).
//   * reconcile-orphan-media: `dryRun = envDryRun || dryRunFlag || !enabled`.
//     The dry-run flag is INVERTED, so with the sweep enabled an unreadable,
//     absent, or falsy-malformed dry-run row resolved to LIVE storage removal --
//     the exact defect the account-deletion worker already repaired (see
//     __tests__/deletionWorkerActivationSafety.test.js). Latent: neither
//     environment has any orphan_media_sweep_* row, so the sweep is OFF.
//
// HOW THIS FILE PROVES IT. The REAL sweepMode.ts and the REAL workerMode.ts
// (layered on the REAL common.ts) are transpiled and executed in a vm sandbox.
// The functions' Deno.serve entrypoints cannot run under Node, so their wiring
// is asserted from source. The pre-repair behaviour is reproduced from the
// legacy reader text (kept verbatim below as LEGACY_READER) so the negative
// control shows the matrix really distinguishes old from new.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const FUNCTIONS = path.join(ROOT, 'supabase', 'functions');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const COMMON_PATH = path.join(FUNCTIONS, '_shared', 'deletion', 'common.ts');
const WORKER_MODE_PATH = path.join(FUNCTIONS, '_shared', 'deletion', 'workerMode.ts');
const SWEEP_MODE_PATH = path.join(FUNCTIONS, 'reconcile-orphan-media', 'sweepMode.ts');
const ORPHAN_FN = read('supabase', 'functions', 'reconcile-orphan-media', 'index.ts');
const WATCH_FN = read('supabase', 'functions', 'commerce-watch-refresh', 'index.ts');

function transpileSource(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
}

function runSource(source, filename, fetchImpl, requireMap = {}) {
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (spec) => (spec in requireMap ? requireMap[spec] : {}),
    console: { log() {}, warn() {}, error() {} },
    fetch: fetchImpl,
    Deno: { env: { get: (k) => ({ SUPABASE_URL: 'https://x.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })[k] } },
    Response, TextEncoder, JSON, Array, Object, String, Boolean, Number, Promise, Date, Math, URL,
    crypto, encodeURIComponent,
  };
  sandbox.module.exports = sandbox.exports;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(transpileSource(source), sandbox, { filename });
  return sandbox.module.exports;
}

const runFile = (file, fetchImpl, requireMap) =>
  runSource(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file), fetchImpl, requireMap);

function loadWorkerMode(fetchImpl) {
  const common = runFile(COMMON_PATH, fetchImpl);
  return runFile(WORKER_MODE_PATH, fetchImpl, { './common.ts': common });
}
const loadSweepMode = () => runFile(SWEEP_MODE_PATH, async () => { throw new Error('unused'); });

/** A fetch-like lookup answering the app_config query with a chosen outcome. */
function respond({ status = 200, body = [], invalidJson = false, throws = null } = {}) {
  return async () => {
    if (throws) throw throws;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (invalidJson) throw new Error('not json');
        return body;
      },
    };
  };
}

const timeoutError = () => Object.assign(new Error('The signal has been aborted'), { name: 'TimeoutError' });

// Every configuration shape the brief requires, with the state it must yield.
const CASES = [
  ['boolean true', { body: [{ value: { enabled: true } }] }, 'explicit_true'],
  ['boolean false', { body: [{ value: { enabled: false } }] }, 'explicit_false'],
  ['string "true"', { body: [{ value: { enabled: 'true' } }] }, 'malformed'],
  ['string "false"', { body: [{ value: { enabled: 'false' } }] }, 'malformed'],
  ['number 1', { body: [{ value: { enabled: 1 } }] }, 'malformed'],
  ['number 0', { body: [{ value: { enabled: 0 } }] }, 'malformed'],
  ['empty string', { body: [{ value: { enabled: '' } }] }, 'malformed'],
  ['enabled: null', { body: [{ value: { enabled: null } }] }, 'malformed'],
  ['enabled field missing', { body: [{ value: { updatedAt: 'x' } }] }, 'malformed'],
  ['value null', { body: [{ value: null }] }, 'missing'],
  ['row missing', { body: [] }, 'missing'],
  ['value is an array', { body: [{ value: [true] }] }, 'malformed'],
  ['value is a string', { body: [{ value: 'true' }] }, 'malformed'],
  ['rows not an array', { body: { enabled: true } }, 'malformed'],
  ['invalid JSON', { invalidJson: true }, 'malformed'],
  ['HTTP 500', { status: 500 }, 'read_error'],
  ['HTTP 401', { status: 401 }, 'read_error'],
  ['network failure', { throws: new Error('network down') }, 'read_error'],
  ['timeout', { throws: timeoutError() }, 'read_error'],
];

const STATES = ['explicit_true', 'explicit_false', 'missing', 'malformed', 'read_error'];

// ── reconcile-orphan-media: the real sweepMode.ts ──────────────────────────

test('orphan sweep reader: every configuration shape is classified, never coerced', async () => {
  const { readSweepFlagState } = loadSweepMode();
  for (const [label, outcome, expected] of CASES) {
    assert.equal(await readSweepFlagState(respond(outcome)), expected, label);
  }
});

test('orphan sweep resolver: exactly ONE of the 25 flag combinations removes objects', () => {
  const { resolveOrphanSweepDryRun } = loadSweepMode();
  const live = [];
  for (const enabled of STATES) {
    for (const dryRun of STATES) {
      if (resolveOrphanSweepDryRun({ enabled, dryRun, envDryRun: false }) === false) live.push(`${enabled}/${dryRun}`);
    }
  }
  assert.deepEqual(live, ['explicit_true/explicit_false']);
});

test('orphan sweep resolver: THE REPAIR -- enabled plus an uncertain dry-run flag stays dry run', () => {
  const { resolveOrphanSweepDryRun } = loadSweepMode();
  for (const dryRun of ['missing', 'malformed', 'read_error']) {
    assert.equal(resolveOrphanSweepDryRun({ enabled: 'explicit_true', dryRun, envDryRun: false }), true, dryRun);
  }
});

test('orphan sweep resolver: the environment override forces safety from every state', () => {
  const { resolveOrphanSweepDryRun } = loadSweepMode();
  for (const enabled of STATES) {
    for (const dryRun of STATES) {
      assert.equal(resolveOrphanSweepDryRun({ enabled, dryRun, envDryRun: true }), true, `${enabled}/${dryRun}`);
    }
  }
});

test('orphan sweep wiring: both flags go through the strict reader and the strict resolver', () => {
  assert.match(ORPHAN_FN, /from '\.\/sweepMode\.ts'/);
  assert.match(ORPHAN_FN, /readSweepFlag\('orphan_media_sweep_enabled'\)/);
  assert.match(ORPHAN_FN, /readSweepFlag\('orphan_media_sweep_dry_run'\)/);
  assert.match(
    ORPHAN_FN,
    /const dryRun = resolveOrphanSweepDryRun\(\{ enabled: enabledState, dryRun: dryRunState, envDryRun \}\)/,
  );
  const executable = ORPHAN_FN.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!/Boolean\(/.test(executable), 'no Boolean() coercion of a governed flag may remain');
  assert.ok(!/envDryRun \|\| dryRunFlag \|\| !enabled/.test(executable), 'the collapsed formula must be gone');
});

// ── commerce-watch-refresh: the real readAppConfigFlagState ─────────────────

test('watchlist kill switch: only an explicit boolean true runs the sweep', async () => {
  for (const [label, outcome, expected] of CASES) {
    const { readAppConfigFlagState } = loadWorkerMode(respond(outcome));
    const state = await readAppConfigFlagState('watchlist_worker_enabled');
    assert.equal(state, expected, label);
    assert.equal(state === 'explicit_true', label === 'boolean true', `${label} must ${label === 'boolean true' ? '' : 'not '}enable the sweep`);
  }
});

test('watchlist wiring: the worker gates on explicit_true from the strict reader', () => {
  assert.match(WATCH_FN, /import \{ readAppConfigFlagState \} from '\.\.\/_shared\/deletion\/workerMode\.ts';/);
  assert.match(
    WATCH_FN,
    /const enabled = \(await readAppConfigFlagState\('watchlist_worker_enabled'\)\) === 'explicit_true';/,
  );
});

// ── Regression guard: the coercing reader has no executable caller ─────────

function listTs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTs(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

test('guard: no Edge Function calls the Boolean-coercing readAppConfigFlag', () => {
  // common.ts still exports it: editing common.ts would move every governed
  // bundle that imports it (scan-identify, stylechat-generate, ...). The export
  // is inert while nothing calls it, and this guard keeps it that way.
  const offenders = [];
  for (const file of listTs(FUNCTIONS)) {
    const executable = fs.readFileSync(file, 'utf8').split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    if (/\breadAppConfigFlag\s*\(/.test(executable) && !file.endsWith(path.join('deletion', 'common.ts'))) {
      offenders.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(offenders, [], 'use readAppConfigFlagState (or a strict local reader) instead');
});

// ── Negative control: the legacy reader really failed these cases ──────────

// Verbatim body of the pre-repair reader (both copies were identical in effect).
const LEGACY_READER = `
export async function legacyRead(lookup: () => Promise<Response>): Promise<boolean> {
  const response = await lookup();
  if (!response.ok) return false;
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows[0]?.value) return false;
  return Boolean(rows[0].value.enabled);
}`;

test('negative control: the legacy reader enabled on "false" and went LIVE on an unreadable dry-run flag', async () => {
  const { legacyRead } = runSource(LEGACY_READER, 'legacyReader.ts', async () => {});
  assert.equal(await legacyRead(respond({ body: [{ value: { enabled: 'false' } }] })), true,
    'legacy: the string "false" coerced to an ENABLED kill switch');
  const enabled = await legacyRead(respond({ body: [{ value: { enabled: true } }] }));
  for (const outcome of [{ status: 500 }, { body: [] }, { body: [{ value: { enabled: 0 } }] }]) {
    const dryRunFlag = await legacyRead(respond(outcome));
    assert.equal(false || dryRunFlag || !enabled, false,
      `legacy: enabled + dry-run ${JSON.stringify(outcome)} resolved to LIVE removal`);
  }
});
