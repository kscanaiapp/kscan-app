'use strict';

// Build 42 dependency reproducibility repair: Supabase JS pin governance.
//
// The real tree must pass; every way of re-introducing an uncontrolled
// supabase-js resolution must fail (mutation fixtures in a throwaway tree);
// comments, documentation and the mobile package.json must never be flagged;
// and the governed runner must use the committed lock frozen, without the
// mobile package.json, while the repository-root deno.lock stays ignored.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const guard = require('../../scripts/check-supabase-js-pins.js');

const PIN = `npm:@supabase/supabase-js@${guard.GOVERNED_VERSION}`;
const realLock = JSON.parse(fs.readFileSync(path.join(ROOT, guard.BACKEND_LOCK), 'utf8'));

function world(files, { lock = realLock } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sbpin-'));
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  if (lock !== null) {
    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, guard.BACKEND_LOCK), typeof lock === 'string' ? lock : JSON.stringify(lock));
  }
  return root;
}
const fn = (body) => ({ 'supabase/functions/demo/index.ts': body });

test('PIN-001 the real backend tree passes: every supabase-js import is the governed exact version', () => {
  const { violations, pinned } = guard.checkTree(ROOT);
  assert.deepEqual(violations, []);
  assert.ok(pinned >= 18, `expected the 18 governed imports, saw ${pinned}`);
});

test('PIN-002 every floating or alternative supabase-js declaration fails', () => {
  const bad = [
    "import { createClient } from 'npm:@supabase/supabase-js@2';",
    "import { createClient } from 'npm:@supabase/supabase-js@2.105';",
    "import { createClient } from 'npm:@supabase/supabase-js@^2.105.4';",
    "import { createClient } from 'npm:@supabase/supabase-js@~2.105.4';",
    "import { createClient } from 'npm:@supabase/supabase-js';",
    "import { createClient } from 'npm:@supabase/supabase-js@2.120.0';",
    "import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';",
    "import { createClient } from 'jsr:@supabase/supabase-js@2';",
    "const { createClient } = await import('npm:@supabase/supabase-js@2');",
    "import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';",
    "export { createClient } from 'npm:@supabase/supabase-js@2';",
    "export * from \"npm:@supabase/supabase-js@2\";",
    "import 'npm:@supabase/supabase-js@2';",
  ];
  for (const line of bad) {
    const { violations } = guard.checkTree(world(fn(line)));
    assert.equal(violations.length, 1, `not flagged: ${line}`);
    assert.match(violations[0], /supabase\/functions\/demo\/index\.ts:1:/);
  }
});

test('PIN-003 comments, documentation, other packages and the governed pin are not flagged', () => {
  const root = world({
    'supabase/functions/demo/index.ts': [
      '// historically: npm:@supabase/supabase-js@2 floated',
      '/* import { createClient } from "npm:@supabase/supabase-js@2"; */',
      `import { createClient } from '${PIN}';`,
      "const note = 'see supabase-js docs';",
      "import { Pool } from 'npm:pg@8.23.1';",
    ].join('\n'),
    'supabase/functions/demo/README.md': "import { createClient } from 'npm:@supabase/supabase-js@2';",
    'package.json': JSON.stringify({ dependencies: { '@supabase/supabase-js': '^2.105.4' } }),
  });
  assert.deepEqual(guard.checkTree(root).violations, []);
});

test('PIN-004 a Deno config or import map in the backend scope may only map the governed version', () => {
  const ok = world({ 'supabase/functions/demo/deno.json': JSON.stringify({ imports: { '@supabase/supabase-js': PIN } }) });
  assert.deepEqual(guard.checkTree(ok).violations, []);
  const bad = world({ 'supabase/functions/demo/deno.json': JSON.stringify({ imports: { '@supabase/supabase-js': 'npm:@supabase/supabase-js@2' } }) });
  assert.match(guard.checkTree(bad).violations.join('\n'), /import map entry/);
  const map = world({ 'supabase/functions/import_map.json': JSON.stringify({ imports: { 'supabase': 'https://esm.sh/@supabase/supabase-js@2' } }) });
  assert.match(guard.checkTree(map).violations.join('\n'), /import map entry/);
});

test('PIN-005 lock drift fails: missing lock, other version, second version, mobile package.json in the lock', () => {
  const src = fn(`import { createClient } from '${PIN}';`);
  assert.match(guard.checkTree(world(src, { lock: null })).violations.join('\n'), /missing/);
  assert.match(guard.checkTree(world(src, { lock: '{not json' })).violations.join('\n'), /not valid JSON/);

  const drifted = structuredClone(realLock);
  drifted.specifiers[PIN] = '2.120.0';
  assert.match(guard.checkTree(world(src, { lock: drifted })).violations.join('\n'), /resolves to 2\.120\.0/);

  const second = structuredClone(realLock);
  second.specifiers['npm:@supabase/supabase-js@2'] = '2.120.0';
  second.npm['@supabase/supabase-js@2.120.0'] = second.npm[`@supabase/supabase-js@${guard.GOVERNED_VERSION}`];
  const secondViolations = guard.checkTree(world(src, { lock: second })).violations.join('\n');
  assert.match(secondViolations, /non-governed specifier npm:@supabase\/supabase-js@2\b/);
  assert.match(secondViolations, /expected exactly/);

  const mobile = structuredClone(realLock);
  mobile.workspace = { packageJson: { dependencies: ['npm:@supabase/supabase-js@^2.105.4'] } };
  assert.match(guard.checkTree(world(src, { lock: mobile })).violations.join('\n'), /package\.json/);
});

test('PIN-006 the committed lock records exactly one supabase-js and its exact sub-packages', () => {
  const supa = Object.keys(realLock.npm).filter((k) => k.startsWith('@supabase/'));
  for (const sub of ['auth-js', 'functions-js', 'postgrest-js', 'realtime-js', 'storage-js', 'supabase-js']) {
    assert.ok(supa.includes(`@supabase/${sub}@${guard.GOVERNED_VERSION}`), `${sub} not locked at ${guard.GOVERNED_VERSION}`);
  }
  assert.equal(supa.filter((k) => k.startsWith('@supabase/supabase-js@')).length, 1);
  assert.equal(realLock.workspace, undefined, 'the backend lock must not carry the mobile package.json');
  assert.deepEqual(guard.EXCEPTIONS, [], 'exceptions require management approval and are currently none');
});

test('PIN-007 the governed runner uses the committed lock frozen, without package.json; deno.lock stays ignored', () => {
  const runner = fs.readFileSync(path.join(ROOT, 'scripts/run-backend-tests.js'), 'utf8');
  const code = guard.stripComments(runner);
  assert.match(code, /const BACKEND_LOCK = 'config\/deno-backend\.lock';/);
  assert.match(code, /`--lock=\$\{BACKEND_LOCK\}`, updateLock \? '--frozen=false' : '--frozen'/);
  assert.match(code, /\.\.\.lockArgs, \.\.\.found\]/);
  assert.match(code, /DENO_NO_PACKAGE_JSON: '1'/);
  assert.match(code, /const updateLock = args\.includes\('--update-lock'\);/);
  assert.match(code, /refusing to resolve an unlocked graph/);

  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim());
  assert.ok(ignore.includes('deno.lock'), 'the root per-run deno.lock must stay ignored (deploy preflight)');
  assert.ok(!ignore.some((l) => l && !l.startsWith('#') && /deno-backend\.lock|^config\/?$|^\*\.lock$/.test(l)), 'the governed lock must not be ignored');
});
