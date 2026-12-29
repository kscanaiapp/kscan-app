const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href);
const production = 'wyyuqfdxucjksghsmhry';
const staging = 'yzqjvdfgefveprobvvyw';
const commit = 'a'.repeat(40);

test('Watchlist recovery preserves only imported cross-function dependencies', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kscan-watch-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lib = await load('scripts/lib/function-bundle-capture.mjs');
  const sources = {
    'commerce-watch-refresh/index.ts': 'import {observe} from "../scan-identify/observe.ts"; Deno.serve(observe);',
    'scan-identify/observe.ts': 'export {observe} from "./provider.ts";',
    'scan-identify/provider.ts': 'export const observe = () => new Response("original");',
  };
  const write = (file, bytes) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), bytes);
  };
  for (const [file, bytes] of Object.entries(sources)) write(file, bytes);
  const verify = () => {
    const tree = lib.digestTree(root);
    const capture = lib.buildCaptureManifest({ functionName: 'commerce-watch-refresh', projectRef: production,
      liveVersion: 10, verifyJwt: false, ezbrSha256: 'b'.repeat(64), status: 'ACTIVE',
      files: tree.files, treeDigest: tree.treeDigest, bundleLayout: 'functions-root' });
    return lib.verifyCapture({ capture, captureRoot: root, expected: { functionName: 'commerce-watch-refresh', productionRef: production } });
  };
  assert.deepEqual(verify().problems, []);
  // Sharing a directory with an imported dependency must not authorize extra files.
  write('scan-identify/unrelated.ts', 'export const unrelated = true;');
  assert.equal(verify().ok, false);
  write('commerce-watch-refresh/index.ts', sources['commerce-watch-refresh/index.ts'] + '\n// import "../scan-identify/unrelated.ts";');
  assert.equal(verify().ok, false, 'a comment cannot authorize unrelated source');
  fs.rmSync(path.join(root, 'scan-identify/unrelated.ts'));
  fs.rmSync(path.join(root, 'scan-identify/provider.ts'));
  assert.equal(verify().ok, false, 'the captured dependency closure must be complete');
  write('scan-identify/provider.ts', sources['scan-identify/provider.ts']);
  write('commerce-watch-refresh/index.ts', 'import "../../outside.ts";');
  assert.equal(verify().ok, false, 'an imported path cannot escape the captured root');
});

async function fixture(t, jwt = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kscan-recovery-regression-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = path.join(root, 'original-runner');
  const files = path.join(original, 'files');
  const sources = { 'scan-identify/index.ts': 'import {handler} from "./handler.ts"; import "../_shared/config.json"; Deno.serve(handler);',
    'scan-identify/handler.ts': 'export const handler = () => new Response("PRIVATE ORIGINAL SOURCE");',
    '_shared/config.json': '{"safe":true}', 'scan-identify/deno.jsonc': '{/* original runtime */}',
    'scan-identify/assets/template.html': '<p>Original asset</p>', '_shared/assets/engine.wasm': 'wasm fixture' };
  for (const [relative, bytes] of Object.entries(sources)) {
    fs.mkdirSync(path.dirname(path.join(files, relative)), { recursive: true });
    fs.writeFileSync(path.join(files, relative), bytes);
  }
  const lib = await load('scripts/lib/function-bundle-capture.mjs');
  const tree = lib.digestTree(files);
  const capture = lib.buildCaptureManifest({ functionName: 'scan-identify', projectRef: production,
    liveVersion: 172, verifyJwt: jwt, ezbrSha256: 'b'.repeat(64), status: 'ACTIVE',
    files: tree.files, treeDigest: tree.treeDigest, bundleLayout: 'functions-root' });
  const capturePath = path.join(original, 'capture.json');
  fs.writeFileSync(capturePath, JSON.stringify(capture));
  const manifest = { target: production, function_name: 'scan-identify', prior_version: 172,
    prior_bundle_hash: 'b'.repeat(64), new_source_commit: commit, verify_jwt: !jwt, capture_path: capturePath };
  const recovery = await load('scripts/lib/production-recovery.mjs');
  const bytes = recovery.packRecovery(manifest, capturePath);
  const reference = { bucket: recovery.RECOVERY_BUCKET, object: `controlled/123-1/${commit}.json`,
    sha256: recovery.recoveryHash(bytes), function_name: 'scan-identify', source_commit: commit, target: production };
  return { root, original, sources, capture, manifest, bytes, reference, recovery };
}

async function restoreOnlyTransferred(t, jwt = false) {
  const fixtureData = await fixture(t, jwt);
  const { root, original, bytes, reference, recovery, sources } = fixtureData;
  fs.rmSync(original, { recursive: true, force: true });
  const transferred = recovery.unpackRecovery(bytes, path.join(root, 'fresh-runner'), reference);
  const manifest = JSON.parse(fs.readFileSync(transferred.manifestPath, 'utf8'));
  const captureRoot = path.join(path.dirname(manifest.capture_path), 'files');
  const rollback = await load('scripts/rollback-production-function.mjs');
  let calls = 0;
  const result = rollback.restoreCapturedBundle({ functionName: 'scan-identify', captureRoot,
    files: transferred.plan.files, verifyJwt: transferred.plan.verifyJwt, bundleLayout: transferred.plan.bundleLayout,
    entrypoint: transferred.plan.entrypoint,
    run: (args, { cwd }) => {
      calls++;
      assert.deepEqual(args.slice(0, 3), ['functions', 'deploy', 'scan-identify']);
      assert.ok(args.includes(production));
      assert.equal(args.includes('--no-verify-jwt'), !jwt);
      const config = fs.readFileSync(path.join(cwd, 'supabase/config.toml'), 'utf8');
      assert.match(config, /entrypoint = "\.\/functions\/scan-identify\/index\.ts"/);
      assert.match(config, new RegExp(`verify_jwt = ${jwt}`));
      const staticFiles = JSON.parse(config.match(/^static_files = (.*)$/m)[1]);
      // Both CLI API StaticPatterns and Docker --static consume this list.
      // Emulate exact-pattern upload selection, including runtime-read assets.
      assert.deepEqual(staticFiles.sort(), Object.keys(sources).map((file) => `./functions/${file}`).sort());
      const selected = staticFiles.map((file) => fs.readFileSync(path.join(cwd, 'supabase', file), 'utf8'));
      assert.ok(selected.includes('<p>Original asset</p>'));
      assert.ok(selected.includes('wasm fixture'));
      for (const [relative, expected] of Object.entries(sources)) {
        assert.equal(fs.readFileSync(path.join(cwd, 'supabase/functions', relative), 'utf8'), expected);
      }
    } });
  assert.equal(calls, 1);
  return { ...fixtureData, transferred, result };
}

test('ROLLBACK-01 capture includes every required file and valid manifest', async (t) => {
  const f = await fixture(t);
  const transferred = f.recovery.unpackRecovery(f.bytes, path.join(f.root, 'fresh'), f.reference);
  assert.deepEqual(transferred.plan.files.sort(), Object.keys(f.sources).sort());
  assert.equal(transferred.plan.priorVersion, 172);
  assert.ok(transferred.plan.capturedAt);
});

test('ROLLBACK-02 restore runs with original runner deleted, only transferred bytes', async (t) => {
  const restored = await restoreOnlyTransferred(t);
  assert.equal(fs.existsSync(restored.original), false);
  assert.equal(restored.result.fileCount, 6);
});

test('ROLLBACK-03 corrupted package, modified and missing captured file fail closed', async (t) => {
  const f = await fixture(t);
  assert.throws(() => f.recovery.unpackRecovery(Buffer.from('tampered'), path.join(f.root, 'bad'), f.reference), /integrity/);
  for (const change of ['modified', 'missing']) {
    const pkg = JSON.parse(f.bytes);
    if (change === 'modified') pkg.files[0].bytes = Buffer.from('corrupted source').toString('base64');
    else pkg.files.pop();
    const bytes = Buffer.from(JSON.stringify(pkg));
    assert.throws(() => f.recovery.unpackRecovery(bytes, path.join(f.root, change),
      { ...f.reference, sha256: f.recovery.recoveryHash(bytes) }), /unusable|inventory/);
  }
});

test('ROLLBACK-04 original JWT is restored for both postures despite opposite failed-deploy value', async (t) => {
  await restoreOnlyTransferred(t, false);
  await restoreOnlyTransferred(t, true);
});

test('ROLLBACK-05 health and synthetic failures automatically restore and record failed deployment', async (t) => {
  for (const failure of ['health', 'synthetic', 'ambiguous CLI write']) {
    const f = await fixture(t);
    let restored = 0;
    let result;
    await assert.rejects(f.recovery.recoverAfterFailure({ attempted: () => true,
      operation: async () => { throw new Error(failure); },
      recover: async () => { await restoreOnlyTransferred(t); restored++; },
      record: (record) => { result = record; } }), /failed; original bundle restored/);
    assert.equal(restored, 1);
    assert.equal(result.ok, false);
    assert.equal(result.rollback_succeeded, true);
  }
});

test('ROLLBACK-06 Staging and foreign project restoration are rejected', async (t) => {
  const f = await fixture(t);
  for (const target of [staging, 'foreign-project']) {
    const pkg = JSON.parse(f.bytes); pkg.manifest.target = target;
    const bytes = Buffer.from(JSON.stringify(pkg));
    assert.throws(() => f.recovery.unpackRecovery(bytes, path.join(f.root, target),
      { ...f.reference, sha256: f.recovery.recoveryHash(bytes) }), /identity/);
  }
});

test('ROLLBACK-07 successful verification never rolls back', async (t) => {
  const f = await fixture(t); let recovered = 0; let recorded = 0;
  assert.equal(await f.recovery.recoverAfterFailure({ attempted: () => true, operation: async () => 'verified',
    recover: async () => { recovered++; }, record: () => { recorded++; } }), 'verified');
  assert.equal(recovered, 0); assert.equal(recorded, 0);
});

test('ROLLBACK-08 recovery failure records critical failure and instructions, never success', async (t) => {
  const f = await fixture(t); let result;
  await assert.rejects(f.recovery.recoverAfterFailure({ attempted: () => true,
    operation: async () => { throw new Error('validation'); },
    recover: async () => { throw new Error('restore failed'); }, record: (record) => { result = record; } }), /CRITICAL/);
  assert.equal(result.ok, false); assert.equal(result.rollback_succeeded, false);
  assert.equal(result.critical_recovery_failure, true); assert.match(result.next_action, /stop promotions/i);
});

function memoryStorage({ publicBucket = false, leak = false, failed = false } = {}) {
  const objects = new Map();
  const fetchImpl = async (url, options) => {
    const route = new URL(url).pathname.replace('/storage/v1', '');
    const authorized = options.headers?.apikey === 'private-server-key';
    if (failed) return new Response('', { status: 503 });
    if (route.startsWith('/bucket/')) return Response.json({ id: 'production-function-recovery', public: publicBucket });
    if (!authorized) return new Response('', { status: leak ? 200 : 403 });
    if (options.method === 'POST') { objects.set(route.replace('/object/', ''), Buffer.from(options.body)); return new Response('{}'); }
    const key = route.replace('/object/authenticated/', '');
    return objects.has(key) ? new Response(objects.get(key)) : new Response('', { status: 404 });
  };
  return { objects, fetchImpl };
}

test('ROLLBACK-09 recovery source stays private; public bucket/access and unavailable storage refuse replacement', async (t) => {
  const f = await fixture(t);
  for (const options of [{ publicBucket: true }, { leak: true }, { failed: true }]) {
    const memory = memoryStorage(options);
    const store = f.recovery.privateRecoveryStore({ key: 'private-server-key', anonKey: 'publishable', fetchImpl: memory.fetchImpl });
    await assert.rejects(store.upload(f.bytes, f.reference), /private|confidentiality|unavailable/);
  }
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/production-controlled-deploy.yml'), 'utf8');
  for (const block of workflow.split(/- name: Upload/).slice(1)) {
    const upload = block.split(/\n {6}- name:|\n {2}[a-z]/)[0];
    assert.doesNotMatch(upload, /production-function-captures|capture\.json|\/files\/|production-private-recovery/);
  }
  assert.doesNotMatch(JSON.stringify(f.reference), /PRIVATE ORIGINAL SOURCE|private-server-key/);
});

test('ROLLBACK-10 interruption recovery works from private reference with no runner or artifact filesystem', async (t) => {
  const f = await fixture(t);
  const memory = memoryStorage();
  const store = f.recovery.privateRecoveryStore({ key: 'private-server-key', anonKey: 'publishable', fetchImpl: memory.fetchImpl });
  await store.upload(f.bytes, f.reference);
  fs.rmSync(f.original, { recursive: true, force: true });
  const reference = await store.readReference({ runId: '123', attempt: '1', sourceCommit: commit });
  const { recover } = await load('scripts/recover-production-function.mjs');
  let restored = false;
  const result = await recover(reference, { store, destination: path.join(f.root, 'interruption-runner'),
    rollback: async (manifestPath) => { assert.ok(fs.existsSync(JSON.parse(fs.readFileSync(manifestPath)).capture_path)); restored = true; } });
  assert.equal(restored, true); assert.equal(result.ok, true);
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/production-function-recovery.yml'), 'utf8');
  assert.match(workflow, /environment: production/);
  assert.match(workflow, /group: kscan-production-deployment/);
  assert.match(workflow, /RESTORE PRODUCTION CAPTURE/);
});

test('ROLLBACK-11 interruption recovery puts the exact serving bytes back and rebuilds only when it cannot', async (t) => {
  const f = await fixture(t);
  const body = Buffer.from('EZBR exact serving bytes');
  const manifest = { ...f.manifest, prior_bundle_hash: f.recovery.recoveryHash(body) };
  const capturePath = path.join(f.root, 'exact.json');
  fs.writeFileSync(capturePath, JSON.stringify({ ...f.capture, ezbr_sha256: manifest.prior_bundle_hash }));
  fs.cpSync(path.join(f.original, 'files'), path.join(f.root, 'files'), { recursive: true });
  const settings = { verify_jwt: false, entrypoint_path: 'file:///old/index.ts' };
  const bytes = f.recovery.packRecovery(manifest, capturePath, { body, ...settings });
  assert.throws(() => f.recovery.packRecovery(manifest, capturePath, { body: Buffer.from('other'), ...settings }), /identity mismatch/);
  const reference = { ...f.reference, sha256: f.recovery.recoveryHash(bytes) };
  const { recover } = await load('scripts/recover-production-function.mjs');
  const attempt = async (name, confirmed) => {
    const seen = { rollbacks: 0 };
    const result = await recover(reference, { store: { download: async () => bytes }, destination: path.join(f.root, name),
      restoreExact: async (exact) => { seen.exact = exact; return confirmed; }, rollback: async () => { seen.rollbacks += 1; } });
    return { ...seen, method: result.method };
  };
  const exact = await attempt('exact', true);
  assert.deepEqual([exact.method, exact.rollbacks], ['exact_prior_artifact', 0]);
  assert.deepEqual([exact.exact.body, exact.exact.verifyJwt, exact.exact.entrypointPath], [body, false, 'file:///old/index.ts']);
  const rebuilt = await attempt('rebuilt', false);
  assert.deepEqual([rebuilt.method, rebuilt.rollbacks], ['captured_source', 1]);
});

test('safe pre-write refusals do not restore an untouched function', async (t) => {
  const f = await fixture(t); let restored = 0;
  await assert.rejects(f.recovery.recoverAfterFailure({ attempted: () => false,
    operation: async () => { throw new Error('stale capture'); }, recover: async () => { restored++; }, record: () => {} }), /before replacement/);
  assert.equal(restored, 0);
});

test('no-cost contract probes reject boot/auth/contract/leak failures and never send provider inputs', async () => {
  const { checkProductionContract } = await load('scripts/lib/production-contract-check.mjs');
  const run = (bad) => checkProductionContract({ functionName: 'scan-identify', url: `https://${production}.supabase.co`,
    anonKey: 'publishable', verifyJwt: false, fetchImpl: async (url, options) => {
      assert.equal(options.headers.Authorization, undefined);
      assert.doesNotMatch(options.body || '', /imageBase64|textQuery|identification|searchQueries/);
      if (options.method === 'OPTIONS') return new Response(bad === 'boot' ? 'BOOT_ERROR' : 'ok');
      if (options.body === '{') return Response.json({ error: bad === 'leak' ? 'sb_secret_sensitive' : 'Invalid JSON' }, { status: 400 });
      if (options.body.includes('contractVersion')) return Response.json({ error: { code: bad === 'contract' ? 'WRONG' : 'UNSUPPORTED_CONTRACT_VERSION' } }, { status: 400 });
      return Response.json({ error: 'commerce_only_auth_required' }, { status: bad === 'auth' ? 200 : 401 });
    } });
  assert.equal((await run()).ok, true);
  for (const bad of ['boot', 'leak', 'contract', 'auth']) assert.equal((await run(bad)).ok, false, bad);
});

test('private recovery checks reviewed RLS and reuses protected credential without generation or logging', async () => {
  const { managedRecoveryStore, verifyRecoveryPolicies } = await load('scripts/lib/production-recovery.mjs');
  const policies = require('../fixtures/productionRecoveryReviewedPolicies.json').map((row) => ({ ...row, rls_enabled: true }));
  assert.doesNotThrow(() => verifyRecoveryPolicies(policies));
  for (const mutation of [[], policies.map((row) => ({ ...row, rls_enabled: false })),
    [...policies, { policyname: 'Everyone can read', qual: 'true', rls_enabled: true }],
    policies.map((row) => ({ ...row, qual: 'true' }))]) assert.throws(() => verifyRecoveryPolicies(mutation), /RLS|policies/);
  let creates = 0; let bucketExists = false;
  const fetchImpl = async (url, options) => {
    assert.ok(url.startsWith(`https://api.supabase.com/v1/projects/${production}`) || url.startsWith(`https://${production}.supabase.co`));
    if (url.endsWith('/database/query')) {
      assert.match(JSON.parse(options.body).query, /^select /);
      return Response.json(policies);
    }
    if (url.endsWith('/api-keys?reveal=true')) {
      assert.equal(options.method, undefined);
      return Response.json([{ name: 'service_role', api_key: 'private-server-key' }]);
    }
    if (url.endsWith('/bucket') && options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), { id: 'production-function-recovery', name: 'production-function-recovery',
        public: false, file_size_limit: 20971520, allowed_mime_types: ['application/json'] });
      creates++; bucketExists = true; return Response.json({});
    }
    assert.ok(url.endsWith('/bucket/production-function-recovery'));
    assert.equal(options.headers.apikey, 'private-server-key');
    return bucketExists ? Response.json({ id: 'production-function-recovery', public: false }) : new Response('', { status: 404 });
  };
  await managedRecoveryStore({ token: 'protected-management-token', anonKey: 'publishable', prepare: true, fetchImpl });
  assert.equal(creates, 1);
  await managedRecoveryStore({ token: 'protected-management-token', anonKey: 'publishable', prepare: true, fetchImpl });
  assert.equal(creates, 1);
  await assert.rejects(managedRecoveryStore({ token: 'token', anonKey: 'publishable', fetchImpl: async () => new Response('sb_secret_sensitive', { status: 403 }) }),
    (error) => !error.message.includes('sb_secret_sensitive') && /denied/.test(error.message));
});

test('ROLLBACK-09 failed capture child stderr is never re-emitted by the parent', () => {
  const helper = pathToFileURL(path.join(ROOT, 'scripts/lib/private-function-capture.mjs')).href;
  const probe = `import {runPrivateCapture} from ${JSON.stringify(helper)}; import {execFileSync} from 'node:child_process';
    try { runPrivateCapture('scan-identify', {exec: (bin, args, options) => execFileSync(process.execPath,
      ['-e', 'process.stderr.write("PRIVATE_FAKE_SOURCE_AND_KEY");process.exit(1)'], options)}); }
    catch (error) {console.error(error.message);process.exitCode=1;}`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLI output withheld/);
  assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE_FAKE_SOURCE_AND_KEY/);
});

test('capture diagnostics reveal fixed failure categories but never expose credential-bearing child output', async () => {
  const { safeCaptureFailureCode, runPrivateCapture } = await load('scripts/lib/private-function-capture.mjs');
  const fake = 'Production capture download server-api failed [BUNDLE_FORMAT] PRIVATE_TOKEN' +
    '\\nProduction capture download legacy-local failed [LOCAL_UNBUNDLER] SECRET_SOURCE';
  assert.equal(safeCaptureFailureCode(fake), 'API_BUNDLE_FORMAT+LEGACY_LOCAL_UNBUNDLER');
  assert.equal(safeCaptureFailureCode('PRIVATE_TOKEN unauthorized raw text'), 'STAGE_UNDETERMINED');
  assert.equal(safeCaptureFailureCode('Production capture stage [ENTRYPOINT]\nProduction capture stage [DOWNLOAD_LAYOUT]\nPRIVATE_TOKEN'), 'STAGE_DOWNLOAD_LAYOUT');
  assert.equal(safeCaptureFailureCode('Production capture stage [PRIVATE_TOKEN]'), 'STAGE_UNDETERMINED');
  assert.throws(() => runPrivateCapture('scan-identify', { exec: () => {
    const err = new Error('PRIVATE_TOKEN'); err.stderr = fake; throw err;
  } }), (err) => err.message.includes('API_BUNDLE_FORMAT+LEGACY_LOCAL_UNBUNDLER') &&
    !err.message.includes('PRIVATE_TOKEN') && !err.message.includes('SECRET_SOURCE'));
});

test('unreadable, empty and malformed live inventories cannot become new-function deletion plans', async () => {
  const { parseFunctionInventory } = await load('scripts/deploy-production-function.mjs');
  for (const response of ['invalid JSON', '{}', '[]', '[null]', '[{}]', '{"functions":{}}']) {
    assert.throws(() => parseFunctionInventory(response));
  }
  const rows = [{ slug: 'scan-identify', version: 172, verify_jwt: false }];
  assert.deepEqual(parseFunctionInventory(JSON.stringify(rows)), rows);
  assert.deepEqual(parseFunctionInventory(JSON.stringify({ functions: rows })), rows);
  assert.throws(() => parseFunctionInventory(JSON.stringify([...rows, ...rows])), /Ambiguous/);
});

test('actual download accepts only known CLI cache and refuses source escapes', async (t) => {
  const { downloadLiveBundle } = await load('scripts/capture-production-function.mjs');
  for (const bookkeeping of [null, 'supabase/.temp/cli-latest', 'supabase/.temp/unexpected-source.ts', 'escaped.ts']) {
    let scratch;
    const run = (args, { cwd }) => {
      scratch = cwd;
      t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
      const entrypoint = path.join(cwd, 'supabase/functions/scan-identify/index.ts');
      fs.mkdirSync(path.dirname(entrypoint), { recursive: true });
      fs.writeFileSync(entrypoint, 'Deno.serve(() => new Response("ok"));');
      if (bookkeeping) {
        const file = path.join(cwd, bookkeeping);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'v2.109.1');
      }
    };
    if (bookkeeping && bookkeeping !== 'supabase/.temp/cli-latest') {
      assert.throws(() => downloadLiveBundle('scan-identify', { run }), /outside the recoverable/);
    } else {
      const result = downloadLiveBundle('scan-identify', { run });
      assert.equal(result.downloaded, path.join(scratch, 'supabase/functions'));
    }
  }
});

test('capture validates the CLI linked-project cache without accepting escaped source or foreign targets', async (t) => {
  const { downloadLiveBundle } = await load('scripts/capture-production-function.mjs');
  for (const metadata of [
    { ref: 'wyyuqfdxucjksghsmhry', name: 'Production', organization_id: 'org', organization_slug: 'org' },
    { ref: 'yzqjvdfgefveprobvvyw' },
    { ref: 'wyyuqfdxucjksghsmhry', source: 'hidden source' },
    { ref: 'wyyuqfdxucjksghsmhry', name: {} },
  ]) {
    const run = (args, { cwd }) => {
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const entrypoint = path.join(cwd, 'supabase/functions/scan-identify/index.ts');
      fs.mkdirSync(path.dirname(entrypoint), { recursive: true });
      fs.writeFileSync(entrypoint, 'Deno.serve(() => new Response("ok"));');
      fs.mkdirSync(path.join(cwd, 'supabase/.temp'), { recursive: true });
      fs.writeFileSync(path.join(cwd, 'supabase/.temp/linked-project.json'), JSON.stringify(metadata));
    };
    if (metadata.name === 'Production') {
      const result = downloadLiveBundle('scan-identify', { run });
      assert.ok(fs.existsSync(path.join(result.downloaded, 'scan-identify/index.ts')));
      assert.ok(!fs.existsSync(path.join(result.downloaded, '.temp/linked-project.json')));
    } else {
      assert.throws(() => downloadLiveBundle('scan-identify', { run }), /invalid target or schema/);
    }
  }
});

test('capture uses server-side CLI unbundling before a legacy fallback, without weakening capture validation', async (t) => {
  const { downloadLiveBundle } = await load('scripts/capture-production-function.mjs');
  const calls = [];
  const run = (args, { cwd }) => {
    calls.push([...args]);
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    if (args.includes('--use-api')) {
      const error = new Error('invalid eszip v2 PRIVATE_SOURCE_TOKEN');
      error.stderr = 'SECRET_SENSITIVE_MATERIAL';
      throw error;
    }
    const entrypoint = path.join(cwd, 'supabase/functions/scan-identify/index.ts');
    fs.mkdirSync(path.dirname(entrypoint), { recursive: true });
    fs.writeFileSync(entrypoint, 'Deno.serve(() => new Response("ok"));');
    const sibling = path.join(cwd, 'supabase/functions/_shared/helpers.ts');
    fs.mkdirSync(path.dirname(sibling), { recursive: true });
    fs.writeFileSync(sibling, 'export const ok = true;');
  };
  const result = downloadLiveBundle('scan-identify', { run });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('--use-api'), 'server-side unbundling must be first');
  assert.ok(!calls[1].includes('--use-api'), 'bounded fallback uses legacy mode');
  assert.equal(path.basename(result.downloaded), 'functions');
  assert.ok(fs.existsSync(path.join(result.downloaded, '_shared/helpers.ts')));
});

test('failed capture never prints CLI source, tokens, or raw error output', () => {
  const helper = pathToFileURL(path.join(ROOT, 'scripts/capture-production-function.mjs')).href;
  const probe = `import { downloadLiveBundle } from ${JSON.stringify(helper)};
    downloadLiveBundle('scan-identify', { run: () => {
      const error = new Error('PRIVATE_SOURCE_MATERIAL invalid eszip v2');
      error.stderr = 'SUPABASE_SECRET_VALUE';
      throw error;
    } });`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /server-api failed \[BUNDLE_FORMAT\]/);
  assert.match(result.stderr, /legacy-local failed \[BUNDLE_FORMAT\]/);
  assert.match(result.stderr, /replacement refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SOURCE_MATERIAL|SUPABASE_SECRET_VALUE/);
});

test('candidate identity rejects stale source, wrong metadata and entrypoint; exact same-source no-op is explicit', async (t) => {
  const f = await fixture(t);
  const { verifyCandidateIdentity } = await load('scripts/lib/production-candidate-identity.mjs');
  const approved = path.join(f.root, 'approved-functions');
  fs.cpSync(path.join(f.original, 'files'), approved, { recursive: true });
  const captured = { capture_path: path.join(f.original, 'capture.json') };
  const deployed = { version: 172, ezbr_sha256: 'b'.repeat(64), status: 'ACTIVE', verify_jwt: false };
  const input = { captured, deployed, prior: deployed, priorCapture: f.capture,
    sourceRoot: approved, functionName: 'scan-identify', projectRef: production, verifyJwt: false,
    expectedEzbrSha256: 'b'.repeat(64) };
  assert.equal(verifyCandidateIdentity(input).same_source_noop, true);
  // B42-GATE-01: the approved source is not enough; the deployed artifact must
  // be the bundle the gate certified, and the digest is mandatory.
  assert.throws(() => verifyCandidateIdentity({ ...input, expectedEzbrSha256: 'e'.repeat(64) }),
    /Deployed artifact digest differs from the bundle the deploy-bundle gate certified/);
  for (const missing of [undefined, null, '', 'B'.repeat(64), 'b'.repeat(63), `${'b'.repeat(64)}\n`]) {
    assert.throws(() => verifyCandidateIdentity({ ...input, expectedEzbrSha256: missing }), /Certified artifact digest/);
  }
  fs.writeFileSync(path.join(approved, 'scan-identify/handler.ts'), 'NEW APPROVED CANDIDATE');
  assert.throws(() => verifyCandidateIdentity(input), /differs from approved candidate/);
  fs.writeFileSync(path.join(approved, 'scan-identify/handler.ts'), f.sources['scan-identify/handler.ts']);
  assert.throws(() => verifyCandidateIdentity({ ...input, priorCapture: { ...f.capture, tree_digest: 'wrong' } }), /Unchanged deployment/);
  assert.throws(() => verifyCandidateIdentity({ ...input, deployed: { ...deployed, version: 173 } }), /identity/);
  const invalid = { ...f.capture, entrypoint: 'scan-identify/handler.ts' };
  fs.writeFileSync(captured.capture_path, JSON.stringify(invalid));
  assert.throws(() => verifyCandidateIdentity(input), /identity/);
  const next = { ...f.capture, live_version: 173, ezbr_sha256: 'c'.repeat(64) };
  fs.writeFileSync(captured.capture_path, JSON.stringify(next));
  const nextInput = { ...input, deployed: { ...deployed, version: 173, ezbr_sha256: next.ezbr_sha256 },
    expectedEzbrSha256: next.ezbr_sha256 };
  assert.equal(verifyCandidateIdentity(nextInput).same_source_noop, false);
  assert.equal(verifyCandidateIdentity(nextInput).artifact_digest_verified, true);
  // A changed deploy whose artifact is the PRIOR certified bundle is not this candidate.
  assert.throws(() => verifyCandidateIdentity({ ...nextInput, expectedEzbrSha256: 'b'.repeat(64) }), /Deployed artifact digest differs/);
  fs.rmSync(path.join(f.original, 'files/_shared/config.json'));
  const { digestTree, verifyCapture } = await load('scripts/lib/function-bundle-capture.mjs');
  const tree = digestTree(path.join(f.original, 'files'));
  const missingDependency = { ...next, files: tree.files, file_count: tree.files.length, tree_digest: tree.treeDigest };
  fs.writeFileSync(captured.capture_path, JSON.stringify(missingDependency));
  assert.ok(verifyCapture({ capture: missingDependency, captureRoot: path.join(f.original, 'files'),
    expected: { functionName: 'scan-identify', productionRef: production } }).problems.includes('captured import dependency is missing'));
  assert.throws(() => verifyCandidateIdentity(nextInput), /identity/);
});

test('type-only imports are erased by the bundler and are not required in the deployed closure', async (t) => {
  const f = await fixture(t);
  const { verifyCandidateIdentity } = await load('scripts/lib/production-candidate-identity.mjs');
  const { digestTree, verifyCapture, buildCaptureManifest } = await load('scripts/lib/function-bundle-capture.mjs');
  const approved = path.join(f.root, 'approved-functions');
  const filesDir = path.join(f.original, 'files');
  const handler = 'import type { Shape } from "./types.ts"; export type { Shape } from "./types.ts";\n' +
    'export const handler = (): Response => new Response("ok");';
  fs.writeFileSync(path.join(filesDir, 'scan-identify/handler.ts'), handler);
  fs.cpSync(filesDir, approved, { recursive: true });
  // The approved checkout has the type module; the bundle does not, exactly as a deployed ESZIP.
  fs.writeFileSync(path.join(approved, 'scan-identify/types.ts'), 'export interface Shape { a: string }');
  const tree = digestTree(filesDir);
  const capture = buildCaptureManifest({ functionName: 'scan-identify', projectRef: production, liveVersion: 173,
    verifyJwt: false, ezbrSha256: 'c'.repeat(64), status: 'ACTIVE', files: tree.files, treeDigest: tree.treeDigest,
    bundleLayout: 'functions-root' });
  const capturePath = path.join(f.original, 'capture.json');
  fs.writeFileSync(capturePath, JSON.stringify(capture));
  assert.equal(verifyCapture({ capture, captureRoot: filesDir,
    expected: { functionName: 'scan-identify', productionRef: production } }).ok, true);
  const deployed = { version: 173, ezbr_sha256: capture.ezbr_sha256, status: 'ACTIVE', verify_jwt: false };
  assert.equal(verifyCandidateIdentity({ captured: { capture_path: capturePath }, deployed, prior: null, priorCapture: null,
    sourceRoot: approved, functionName: 'scan-identify', projectRef: production, verifyJwt: false,
    expectedEzbrSha256: capture.ezbr_sha256 }).verified, true);
  // A runtime import of the same missing module is still refused.
  fs.writeFileSync(path.join(filesDir, 'scan-identify/handler.ts'), handler.replace('import type', 'import'));
  const runtimeTree = digestTree(filesDir);
  const runtime = { ...capture, files: runtimeTree.files, file_count: runtimeTree.files.length, tree_digest: runtimeTree.treeDigest };
  assert.ok(verifyCapture({ capture: runtime, captureRoot: filesDir,
    expected: { functionName: 'scan-identify', productionRef: production } }).problems.includes('captured import dependency is missing'));
});

test('ZAP baseline retains complete passive scan and reports while avoiding failing automation framework', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/zap-baseline-staging.yml'), 'utf8');
  assert.match(workflow, /zap-baseline\.py\s*\\\s*--autooff/);
  // Legacy startup writes zap.out in CWD; /zap/wrk is root-owned in the
  // pinned image, while reports/config are explicitly rooted there by ZAP.
  assert.match(workflow, /--workdir \/zap\s*\\/);
  assert.doesNotMatch(workflow, /--workdir \/zap\/wrk\s*\\/);
  for (const required of ['-t "${ZAP_STAGING_URL}"', '-c .zap/baseline-rules.tsv', '-m 3', '-T 10',
    '-J zap-out/zap-baseline-report.json', 'Operational failure: zap-baseline-report.json missing']) {
    assert.ok(workflow.includes(required), required);
  }
});

test('actual deployment rejects stale candidate and rolls back; exact same source and changed approved candidate succeed', () => {
  // B42-GATE-01: a deployed artifact that is not the gate-certified bundle is
  // rolled back even when its source matches, and no deployment starts
  // without the certified digest.
  for (const mode of ['stale-candidate', 'same-source', 'changed-success', 'artifact-mismatch', 'missing-digest',
    'isolation-failure', 'unknown-outcome', 'recapture', 'restore-refused']) {
    const result = spawnSync(process.execPath, ['--experimental-vm-modules',
      path.join(ROOT, '__tests__/helpers/productionDeployMainProbe.mjs'), ROOT, mode], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${mode}: ${result.stdout}\n${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).passed, true);
  }
});

test('fresh Production runners install locked parser dependencies before recovery tests or replacement', () => {
  const yaml = require('js-yaml');
  const workflow = yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows/production-controlled-deploy.yml'), 'utf8'));
  for (const name of ['source-validation', 'deploy-one-function']) {
    const steps = workflow.jobs[name].steps;
    const node = steps.findIndex((step) => step.uses?.startsWith('actions/setup-node@'));
    const install = steps.findIndex((step) => step.run === 'npm ci --ignore-scripts');
    const use = steps.findIndex((step) => /deploy-production-function|productionRecoverySafety/.test(step.run || ''));
    assert.ok(node >= 0 && install > node && use > install, `${name} installs before importing candidate verifier`);
  }
});

test('option-c-confirmation reachable probe: only its own 405 invalid_request passes; a CORS 2xx or gateway 405 fails', async () => {
  const { checkProductionContract } = await load('scripts/lib/production-contract-check.mjs');
  const run = (options) => checkProductionContract({
    functionName: 'option-c-confirmation', url: 'https://example.invalid', anonKey: 'anon', verifyJwt: true,
    fetchImpl: async (_url, init) => {
      if (init.method === 'OPTIONS') {
        if (options === 'cors') return new Response('ok', { status: 200 });
        if (options === 'gateway') return new Response('Method Not Allowed', { status: 405 });
        return Response.json({ error: 'invalid_request' }, { status: 405 });
      }
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    },
  });
  assert.equal((await run('function')).ok, true);
  assert.equal((await run('cors')).ok, false);
  assert.equal((await run('gateway')).ok, false);
  const other = await checkProductionContract({
    functionName: 'stylechat-generate', url: 'https://example.invalid', anonKey: 'anon', verifyJwt: true,
    fetchImpl: async (_url, init) => init.method === 'OPTIONS'
      ? Response.json({ error: 'invalid_request' }, { status: 405 })
      : Response.json({ error: 'unauthorized' }, { status: 401 }),
  });
  assert.equal(other.ok, false, 'other functions still require a 2xx OPTIONS');
});

test('restored source cannot certify a missing or different executable', async (t) => {
  const { capture } = await fixture(t, false);
  const { matchesRestoredArtifact } = await load('scripts/rollback-production-function.mjs');
  const restored = { ...capture, ok: true, live_version: capture.live_version + 2 };
  assert.equal(matchesRestoredArtifact(capture, restored), true);
  for (const change of [
    { ezbr_sha256: 'c'.repeat(64) }, { ezbr_sha256: undefined }, { status: 'FAILED' },
    { function_name: 'other' }, { target: 'other' }, { live_version: 1 },
    { verify_jwt: true }, { tree_digest: 'different' }, { ok: false },
  ]) {
    assert.equal(matchesRestoredArtifact(capture, { ...restored, ...change }), false);
  }
  const malformed = { ...restored, ezbr_sha256: 'invalid' };
  assert.equal(matchesRestoredArtifact(malformed, malformed), false);
  const script = fs.readFileSync('scripts/rollback-production-function.mjs', 'utf8');
  assert.ok(script.includes('if (!matchesRestoredArtifact(capture, restoredCapture))'));
});
