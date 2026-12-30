#!/usr/bin/env node
/**
 * Governed Edge Function test runner (Deno).
 *
 * WHY THIS EXISTS: `scripts/run-all-tests.js` discovers `__tests__/**.test.js` and
 * runs them under `node --test`. The Edge Functions are Deno modules with `.ts`
 * import specifiers and Deno globals, so their tests cannot run under Node and
 * were therefore not covered by any npm script — they had to be remembered and
 * invoked by hand, which is exactly how a suite stops being run.
 *
 * This registers them. Discovery is done here in Node rather than delegated to a
 * shell glob, for the same portability reason the Node runner gives: `**` is not
 * portable across cmd.exe / PowerShell / bash.
 *
 * `--allow-read`, `--allow-env`, and `--allow-run` are required and load-bearing:
 * several tests read their own function source to assert wiring, exercise env
 * flag overrides, and launch the nested `deno check` compile gate. Without
 * those grants Deno fails the suite for permissions reasons that look exactly
 * like product regressions.
 *
 * `--allow-env` is required for the same reason: the commerce funnel suites set
 * and restore provider-key and feature-flag env vars to exercise flag-on and
 * flag-off behaviour. Denied, they fail as `NotCapable`, which reads exactly
 * like a behavioural regression and hides nine real invariants -- including the
 * MODE B image-payload and provider-privacy checks.
 *
 * `--allow-run=deno` is scoped deliberately to the Deno binary alone. Exactly one
 * test needs it: the typecheck gate that shells out to `deno check` to prove the
 * Edge Function still compiles. Blanket `--allow-run` is not granted.
 *
 * No network permission is granted. These suites are deterministic: no Supabase,
 * no provider call, no live model.
 *
 * Usage:  node scripts/run-backend-tests.js [functionDir ...]
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FUNCTIONS_DIR = path.join(ROOT, 'supabase', 'functions');
const TEST_SUFFIX = '.test.ts';

/**
 * The governed identification/styling closures.
 *
 * Deliberately an explicit list, not "every directory under functions/". A new
 * function appearing should be a decision to include it, not an accident of
 * directory layout — and the release gates speak about these by name.
 *
 * `style-outfit-generate` was added in Build 3 Phase 4, and it was a decision:
 * it hosts the versioned private Dressing Room contract, it is deployed
 * (project wyyuqfdxucjksghsmhry, ACTIVE), and it had no backend coverage at all
 * before that phase. Discovery also found its `index.ts` had drifted between the
 * platform branches while nothing in the repository objected — precisely the
 * Phase 2A failure this list exists to prevent.
 */
/**
 * `vto-generate` joined in VTO Alpha Foundation 01, and it was a decision: it
 * is the only place a generation provider is ever called, it holds the
 * identity / kill-switch / K+ / eligibility chain, and its guards are only
 * meaningful if they actually run. Registering it here is what makes
 * `npm run test:backend` cover them.
 */
/**
 * `handle-user-deletion` joined in RP-06A, and it was a decision: the lineage
 * reconciliation split the intake into a thin `index.ts` plus a
 * dependency-injected `handler.ts` precisely so its ordering and absence
 * invariants (token hash persisted before the email, raw token never
 * persisted or logged, no second lifecycle, the Auth ban and global session
 * revocation that production performs) could be driven directly. Those 26
 * assertions were written but registered nowhere, so nothing ran them --
 * the same "asserted but never executed" hole VTO-GATE-001 below describes.
 * Registering it here is what makes `npm run test:backend` enforce them.
 */
/**
 * `process-account-deletions` joined with DEL-01, and it was a decision: it is
 * the irreversible purge worker, and its post-Auth-delete failure handling
 * (a request stranded as `deactivated` with `user_id` NULL, unclaimable and with
 * its RevenueCat mirror unretired) can only be proven by driving the real
 * Deno.serve handler against a fake backend, not by grepping its source.
 */
const GOVERNED = [
  'black-owned-catalog-sync',
  'black-owned-discovery',
  'scan-identify',
  'handle-user-deletion',
  'process-account-deletions',
  // B35-F-012: keep private image signing response validation in the default gate.
  'shared-room-image-url',
  'stylechat-generate',
  // Speech owns paid dispatch and entitlement guards; keep its provider-free
  // tests in the default gate so dependency/authorization drift cannot hide.
  'stylist-speech',
  'style-outfit-generate',
  'commerce-watch-refresh',
  'vto-generate',
  'vto-reconcile',
  // SEC-B35-KPLUS-001: the Early Access server hold had only a source-text test; its behavior
  // (closed campaign => zero grant and zero RevenueCat calls) is now executed under the governed runner.
  'kplus-activate',
  // Option C governed confirmation entrypoint (channel, closed failures, principal).
  'option-c-confirmation',
  '_shared',
];

/**
 * Governed backend dependency lock (Build 42 dependency reproducibility repair).
 *
 * The suite runs against a COMMITTED, FROZEN lockfile so that every checkout
 * and every CI run resolves the same backend dependency graph. Without it the
 * graph floated: a floating `npm:@supabase/supabase-js@2` resolved to the
 * registry's latest when its function was tested alone, but was de-duplicated
 * onto the exact `@2.105.4` pins when the whole suite ran, so the same test
 * could pass or fail depending only on which other files shared the graph.
 *
 *   - `--frozen`: a run may never write the lock. A resolution the lock does
 *     not already record fails the run ("The lockfile is out of date") instead
 *     of silently updating it, so dependency drift needs a reviewed change.
 *   - The lock is NOT the repository-root `deno.lock`. That path stays an
 *     ignored per-run artifact (see .gitignore): ad-hoc `deno check` runs and
 *     the pinned workflow commands still write it, and a tracked file they
 *     modified would trip verify-backend-authority.js's AUTHORITY_TREE_DIRTY
 *     deploy preflight.
 *   - `DENO_NO_PACKAGE_JSON=1`: the root package.json is the MOBILE app's
 *     dependency authority (npm + package-lock.json). Letting Deno read it
 *     would copy every mobile dependency range into this lock, so any mobile
 *     dependency change would fail the backend suite. Backend code imports
 *     only explicit `npm:` / `jsr:` / URL specifiers, never package.json
 *     bare names (scripts/check-supabase-js-pins.js guards the Supabase pin).
 *
 * `--update-lock` is the only way to rewrite it: an explicit, reviewed act.
 */
const BACKEND_LOCK = 'config/deno-backend.lock';
const args = process.argv.slice(2);
const updateLock = args.includes('--update-lock');
const requested = args.filter((arg) => arg !== '--update-lock');
const targets = requested.length > 0 ? requested : GOVERNED;

const found = [];
const missing = [];

/**
 * VTO-GATE-001. Discovery is RECURSIVE.
 *
 * It used to be a single readdirSync of each function's top level, which
 * silently excluded every test in a subdirectory. `vto-generate/providers/`
 * is exactly that case: aiLabToolsProvider.test.ts (the whole contract suite
 * for the only real generation vendor) and mockProvider.test.ts were never
 * executed by `npm run test:backend` at all, so their guards were asserted
 * but never run by the gate that is supposed to enforce them.
 *
 * This is the same defect scripts/run-all-tests.js was rewritten to fix on
 * the Node side -- see its header, which explains that a non-recursive
 * pattern silently dropped `__tests__/glasses/`. The Node runner was
 * repaired; this one kept the bug.
 *
 * `node_modules` is excluded for the same reason the Node runner excludes it.
 */
function walkForTests(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...walkForTests(full));
    } else if (entry.isFile() && entry.name.endsWith(TEST_SUFFIX)) {
      out.push(full);
    }
  }
  return out;
}

for (const name of targets) {
  const dir = path.join(FUNCTIONS_DIR, name);
  if (!fs.existsSync(dir)) {
    missing.push(name);
    continue;
  }
  for (const file of walkForTests(dir)) {
    found.push(path.relative(ROOT, file));
  }
}

console.log('─'.repeat(64));
console.log('Backend (Deno) test discovery');
console.log(`Function directories: ${targets.join(', ')}`);
for (const name of missing) console.log(`  ABSENT  ${name} — no such function directory`);
console.log(`Total backend test files: ${found.length}`);
for (const file of found) console.log(`  ${file}`);
console.log('─'.repeat(64));

if (found.length === 0) {
  // Never report a passing backend suite because discovery found nothing.
  console.error('No backend test files discovered — refusing to report a passing suite.');
  process.exit(1);
}

if (!updateLock && !fs.existsSync(path.join(ROOT, BACKEND_LOCK))) {
  console.error(`Governed backend lock ${BACKEND_LOCK} is missing — refusing to resolve an unlocked graph.`);
  process.exit(1);
}
console.log(`Dependency lock: ${BACKEND_LOCK} (${updateLock ? 'UPDATING — review the diff' : 'frozen'})`);

const lockArgs = [`--lock=${BACKEND_LOCK}`, updateLock ? '--frozen=false' : '--frozen'];
const result = spawnSync('deno', ['test', '--allow-read', '--allow-env', '--allow-run=deno', ...lockArgs, ...found], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, DENO_NO_PACKAGE_JSON: '1' },
  shell: process.platform === 'win32',
});

if (result.error) {
  console.error(`Failed to launch deno: ${result.error.message}`);
  console.error('Install Deno, or run the gate on a machine that has it.');
  process.exit(1);
}

process.exit(result.status == null ? 1 : result.status);
