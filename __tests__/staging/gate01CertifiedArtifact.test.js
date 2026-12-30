'use strict';
// B42-GATE-01: the certified bytes are started in isolation and are themselves the upload.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const yaml = require('js-yaml');
const { ezbrBody, ezbrSha256 } = require('../../scripts/edge-bundle-dependency-lib.js');

const ROOT = path.join(__dirname, '..', '..');
const lib = import(pathToFileURL(path.join(ROOT, 'scripts/lib/certified-artifact.mjs')).href);
const PRODUCTION = 'wyyuqfdxucjksghsmhry';
const RUNTIME = { image: 'example.test/edge-runtime:v1', imageDigest: `sha256:${'a'.repeat(64)}` };
const eszip = Buffer.from('CERTIFIED ESZIP');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

async function artifact(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kscan-certified-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundlePath = path.join(dir, 'f.eszip');
  fs.writeFileSync(bundlePath, eszip);
  return (await lib).loadCertifiedArtifact({ bundlePath, expectedEzbrSha256: ezbrSha256(eszip) });
}

/** A container whose service answers `OPTIONS` and `POST` with the given statuses. */
function container({ options = 200, post = 401, body = '{}', boots = true, starts = true, holds = sha(eszip) } = {}) {
  const calls = [];
  const run = (args, { input } = {}) => {
    calls.push({ args, input });
    if (args[0] === 'run') return { status: starts ? 0 : 125, stdout: '' };
    if (args.includes('sha256sum')) return { status: 0, stdout: `${holds}  /candidate.eszip` };
    if (args[0] === 'exec' && !input) return { status: boots ? 0 : 1, stdout: '' };
    if (input) return { status: 0, stdout: `HTTP/1.1 ${input.startsWith('OPTIONS') ? options : post} X\r\nA: b\r\n\r\n${body}` };
    return { status: 0, stdout: '' };
  };
  return { run, calls };
}
const prove = async (t, options, extra = {}) => {
  const box = container(options);
  const { proveInIsolation } = await lib;
  const result = proveInIsolation({ artifact: await artifact(t), functionName: 'f', verifyJwt: false, ...RUNTIME,
    run: box.run, wait: async () => {}, attempts: 3, ...extra });
  return { result, calls: box.calls };
};

test('a retained bundle that is not the certified one is refused', async (t) => {
  const { loadCertifiedArtifact } = await lib;
  const held = await artifact(t);
  assert.equal(sha(held.body), ezbrSha256(eszip));
  assert.deepEqual(held.body, ezbrBody(eszip));
  fs.appendFileSync(held.bundlePath, 'x');
  assert.throws(() => loadCertifiedArtifact({ bundlePath: held.bundlePath, expectedEzbrSha256: held.ezbrSha256 }), /not the one/);
  assert.throws(() => loadCertifiedArtifact({ bundlePath: held.bundlePath }), /digest is required/);
  assert.throws(() => loadCertifiedArtifact({ bundlePath: 'missing', expectedEzbrSha256: held.ezbrSha256 }), /missing/);
});

test('the candidate runs with no network, no credential and the pinned runtime, and is always removed', async (t) => {
  const { result, calls } = await prove(t);
  assert.equal((await result).proved, true);
  const [{ args }] = calls;
  assert.equal(args[args.indexOf('--network') + 1], 'none');
  for (const flag of ['--read-only', '--cap-drop']) assert.ok(args.includes(flag), flag);
  assert.ok(args.includes(`example.test/edge-runtime@${RUNTIME.imageDigest}`), 'pinned by digest, not by tag');
  assert.deepEqual(args.filter((_, i) => args[i - 1] === '--env').map((v) => v.split('=')[1]),
    ['http://127.0.0.1:9', 'isolated', 'isolated'], 'no real address or key reaches it');
  assert.equal(calls.at(-1).args[0], 'rm');
});

for (const [name, options, message] of [
  ['does not start', { starts: false }, /could not be started/],
  ['never listens', { boots: false }, /never accepted/],
  ['is a different file', { holds: 'b'.repeat(64) }, /not the certified bundle/],
  ['fails at boot', { options: 503 }, /reachable=503/],
  ['answers without authentication', { post: 200 }, /unauthorized=200/],
  ['leaks a credential', { body: 'service_role' }, /failed its contract/],
]) {
  test(`a candidate that ${name} is refused and removed`, async (t) => {
    const { result, calls } = await prove(t, options);
    await assert.rejects(result, message);
    assert.equal(calls.at(-1).args[0], 'rm');
  });
}

test('only the gateway or a missing live secret may leave the anonymous answer to the live check', async (t) => {
  const status = async (options, extra) => (await (await prove(t, options, extra)).result).probes[1].decided_live;
  assert.equal(await status({ post: 400 }, { verifyJwt: true }), 'gateway');
  assert.equal(await status({ post: 503 }), 'live secret');
  await assert.rejects((await prove(t, { post: 400 })).result, /unauthorized=400/);
  await assert.rejects((await prove(t, { post: 503, body: 'BOOT_ERROR' })).result, /failed its contract/);
  await assert.rejects((await prove(t, {}, { verifyJwt: undefined })).result, /must be explicit/);
});

test('an upload is exactly the certified bytes, once, with an explicit authentication posture', async (t) => {
  const { uploadArtifact } = await lib;
  const { body, ezbrSha256: digest } = await artifact(t);
  const base = { projectRef: PRODUCTION, token: 't', functionName: 'f', body, ezbrSha256: digest, verifyJwt: true,
    entrypointPath: 'file:///x/index.ts', exists: true };
  const sent = [];
  const answer = (status) => async (url, init) => { sent.push({ url: new URL(url), init }); return new Response('{}', { status }); };
  await uploadArtifact({ ...base, fetchImpl: answer(200) });
  assert.equal(sent[0].init.method, 'PATCH');
  assert.equal(sha(sent[0].init.body), digest);
  assert.equal(sent[0].url.searchParams.get('verify_jwt'), 'true');
  assert.equal(sent[0].url.searchParams.get('ezbr_sha256'), digest);
  await uploadArtifact({ ...base, exists: false, fetchImpl: answer(201) });
  assert.deepEqual([sent[1].init.method, sent[1].url.searchParams.get('slug')], ['POST', 'f']);
  sent.length = 0;
  await assert.rejects(uploadArtifact({ ...base, fetchImpl: answer(500) }), /answered 500/);
  assert.equal(sent.length, 1, 'never retried');
  for (const bad of [{ body: Buffer.from('other') }, { verifyJwt: undefined }, { projectRef: 'other' }, { functionName: '../x' }, { token: '' }]) {
    await assert.rejects(uploadArtifact({ ...base, ...bad, fetchImpl: answer(200) }));
  }
  assert.equal(sent.length, 1, 'a refusal sends nothing');
});

test('the serving bytes are held for restore only when they match the reported digest', async (t) => {
  const { fetchServedArtifact } = await lib;
  const { body, ezbrSha256: digest } = await artifact(t);
  const read = (bytes, status = 200) => fetchServedArtifact({ projectRef: PRODUCTION, token: 't', functionName: 'f', ezbrSha256: digest,
    fetchImpl: async () => new Response(bytes, { status }) });
  assert.deepEqual(await read(body), body);
  assert.deepEqual(await read(eszip), body, 'an uncompressed answer is accepted when it is the same artifact');
  assert.equal(await read('other'), null);
  assert.equal(await read(body, 403), null);
});

test('the workflow proves the certified bundle before any credential, migration or replacement', () => {
  const { jobs } = yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows/production-controlled-deploy.yml'), 'utf8'));
  const { steps } = jobs['deploy-one-function'];
  const at = (name) => steps.findIndex((step) => step.name === name);
  const proof = at('Prove the certified bundle in isolation');
  assert.ok(proof === at('Re-verify deploy-bundle dependencies on the deploying runner') + 1);
  assert.deepEqual(Object.keys(steps[proof].env), ['FN'], 'the proof is given no secret');
  assert.equal(steps[proof].if ?? steps[proof]['continue-on-error'], undefined);
  assert.ok(steps.slice(0, proof).every((step) => !JSON.stringify(step).includes('secrets.')), 'nothing before it holds a secret');
  assert.match(steps[at('Deploy function')].env.CERTIFIED_BUNDLE_PATH, /runner\.temp.*certified-bundle/);
});

const proof = import(pathToFileURL(path.join(ROOT, 'scripts/prove-staging-certified-promotion.mjs')).href);
const OLD = ezbrBody(Buffer.from('OLD ESZIP'));
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

/** Staging, with faults. `on` may change what happens to a given upload or read. */
function staging(on = {}) {
  const row = (slug, body, version) => ({ slug, name: slug, status: 'ACTIVE', verify_jwt: true, version, updated_at: version,
    entrypoint_path: `file:///${slug}/index.ts`, import_map: false, ezbr_sha256: sha(body) });
  const world = { rows: [row('f', OLD, 43), row('other', Buffer.from('x'), 7)], uploads: [], reads: 0 };
  const f = () => world.rows[0];
  world.serve = (body, query) => Object.assign(f(), { ezbr_sha256: sha(body), version: f().version + 1, updated_at: f().version + 1,
    verify_jwt: query.get('verify_jwt') === 'true', entrypoint_path: query.get('entrypoint_path') });
  world.fetchImpl = async (raw, init = {}) => {
    const url = new URL(raw);
    assert.equal(raw.includes(PRODUCTION), false);
    if (init.method === 'OPTIONS') return on.options ? on.options(world, init) : new Response('ok');
    if (url.pathname.endsWith('/body')) return new Response(on.unreadable ? 'other' : OLD);
    if (init.method === 'PATCH') {
      world.uploads.push(sha(init.body));
      return (await on.upload?.(world, init.body, url.searchParams, world.uploads.length)) ?? (world.serve(init.body, url.searchParams), new Response('{}'));
    }
    world.reads += 1;
    on.read?.(world);
    return Response.json(world.rows);
  };
  return world;
}

async function trial(t, on) {
  const { prepare, run, restore } = await proof;
  const held = await artifact(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kscan-proof-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'state');
  const world = staging(on);
  const io = { dir, token: 't', fetchImpl: world.fetchImpl };
  return { world, held, dir, state: () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')),
    prepare: () => prepare({ ...io, functionName: 'f', artifact: held, runtime: RUNTIME, isolate: async () => ({ proved: true }) }),
    run: () => run({ ...io, artifact: held, wait: tick }), restore: () => restore({ ...io, wait: tick }) };
}

test('the Staging proof replaces once, restores exact bytes and settings, and will not run twice', async (t) => {
  const p = await trial(t);
  await p.prepare();
  assert.equal(sha(fs.readFileSync(path.join(p.dir, 'original.ezbr'))), sha(OLD), 'the original is on disk before any write');
  assert.equal(p.world.uploads.length, 0);
  const report = await p.run();
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.deepEqual(p.world.uploads, [p.held.ezbrSha256, sha(OLD)]);
  assert.deepEqual(report.restore.differs, []);
  assert.deepEqual(Object.keys(report.availability.statuses), ['baseline', 'candidate', 'restored']);
  await assert.rejects(p.run(), /already reached "restored"/);
  await assert.rejects(p.prepare(), /already in use/);
  assert.equal((await p.restore()).uploads, 0, 'restoring again changes nothing');
});

test('nothing is replaced without the exact original, a different candidate, or a passing isolation', async (t) => {
  const unreadable = await trial(t, { unreadable: true });
  await assert.rejects(unreadable.prepare(), /no exact way back/);
  assert.equal(fs.existsSync(unreadable.dir), false);
  const identical = await trial(t);
  identical.world.rows[0].ezbr_sha256 = identical.held.ezbrSha256;
  await assert.rejects(identical.prepare(), /already serves/);
  const { prepare } = await proof;
  await assert.rejects(prepare({ dir: identical.dir, token: 't', fetchImpl: staging().fetchImpl, functionName: 'f', artifact: identical.held,
    runtime: RUNTIME, isolate: async () => { throw new Error('failed its contract'); } }), /failed its contract/);
  const damaged = await trial(t);
  await damaged.prepare();
  fs.appendFileSync(path.join(damaged.dir, 'original.ezbr'), 'x');
  await assert.rejects(damaged.run(), /does not match its record/);
  assert.equal(damaged.world.uploads.length, 0);
});

for (const [name, change] of [
  ['a new version', (rows) => { rows[0].version += 1; }],
  ['a new authentication setting', (rows) => { rows[0].verify_jwt = false; }],
  ['a deployment of another function', (rows) => { rows[1].version += 1; }],
]) {
  test(`${name} between capture and replacement stops the trial`, async (t) => {
    const p = await trial(t);
    await p.prepare();
    change(p.world.rows);
    await assert.rejects(p.run(), /changed after it was captured/);
    assert.equal(p.world.uploads.length, 0);
    assert.equal(p.state().phase, 'prepared');
  });
}

test('an upload with no answer is never repeated, and the original goes back whether or not it landed', async (t) => {
  for (const landed of [true, false]) {
    const p = await trial(t, { upload: (world, body, query, n) => {
      if (n > 1) return undefined;
      if (landed) world.serve(body, query);
      throw new Error('socket');
    } });
    await p.prepare();
    const report = await p.run();
    assert.equal(report.ok, false);
    assert.match(report.upload_error, /unknown/);
    assert.equal(p.world.uploads.filter((d) => d === p.held.ezbrSha256).length, 1);
    assert.deepEqual([report.restore.restored_exactly, p.world.rows[0].ezbr_sha256], [true, sha(OLD)]);
  }
});

test('an unanswered upload that lands late is still undone', async (t) => {
  let late = null;
  const p = await trial(t, { read: (world) => { if (late && world.reads > late.after) { world.serve(...late.args); late = null; } },
    upload: (world, body, query, n) => { if (n > 1) return undefined; late = { after: world.reads + 30, args: [body, query] }; throw new Error('timeout'); } });
  await p.prepare();
  assert.equal((await p.run()).restore.restored_exactly, true);
  assert.deepEqual(p.world.uploads, [p.held.ezbrSha256, sha(OLD)]);
});

test('another deployment during the trial is reported and never overwritten', async (t) => {
  const foreign = Buffer.from('SOMEONE ELSE');
  const p = await trial(t, { upload: (world, body, query) => { world.serve(foreign, query); return new Response('{}'); } });
  await p.prepare();
  const report = await p.run();
  assert.deepEqual([report.ok, report.restore.restored_exactly, p.world.uploads.length], [false, false, 1]);
  assert.match(report.restore.reason, /not overwritten/);
  assert.equal(p.world.rows[0].ezbr_sha256, sha(foreign));
});

test('restored bytes with a wrong setting do not count as restored', async (t) => {
  const p = await trial(t, { upload: (world, body, query, n) => { world.serve(body, query); if (n > 1) world.rows[0].import_map = true; return new Response('{}'); } });
  await p.prepare();
  const report = await p.run();
  assert.deepEqual([report.restore.restored_exactly, report.restore.differs], [false, ['import_map']]);
  assert.equal(p.state().phase, 'replacing', 'restore can still be run');
});

test('an outage is reported, and the sampler stops even when the platform cannot be read or a request hangs', async (t) => {
  const outage = await trial(t, { options: (world) => new Response('', { status: world.uploads.length === 1 ? 503 : 200 }) });
  await outage.prepare();
  const seen = await outage.run();
  assert.deepEqual([seen.ok, seen.restore.restored_exactly], [false, true]);
  const blind = await trial(t, { read: (world) => { if (world.uploads.length) throw new Error('metadata down'); } });
  await blind.prepare();
  const report = await blind.run();
  assert.equal(report.restore.restored_exactly, false);
  assert.ok(report.availability.samples > 0);
  const { startSampler } = await proof;
  const hung = startSampler({ functionName: 'f', fetchImpl: () => new Promise(() => {}), wait: tick });
  const before = Date.now();
  await hung.stop();
  assert.ok(Date.now() - before < 5000);
  let sent = 0;
  startSampler({ functionName: 'f', fetchImpl: async () => { sent += 1; return new Response('ok'); }, wait: tick, limitMs: 0 });
  await tick(); await tick();
  assert.equal(sent, 0, 'nothing is sampled past the deadline');
});

test('a trial killed after replacement is restored by a separate process from the state directory alone', async (t) => {
  const p = await trial(t);
  await p.prepare();
  const world = path.join(path.dirname(p.dir), 'world.json');
  fs.writeFileSync(world, JSON.stringify(p.world.rows));
  // A platform that outlives each process, and a trial process that dies the moment it is replaced.
  const script = path.join(path.dirname(p.dir), 'child.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs'; import crypto from 'node:crypto';
    const { run, restore } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts/prove-staging-certified-promotion.mjs')).href)});
    const { loadCertifiedArtifact } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts/lib/certified-artifact.mjs')).href)});
    const [command, dir, world, bundlePath, expectedEzbrSha256] = process.argv.slice(2);
    const fetchImpl = async (raw, init = {}) => {
      const rows = JSON.parse(fs.readFileSync(world, 'utf8'));
      if (init.method === 'PATCH') {
        const q = new URL(raw).searchParams;
        Object.assign(rows[0], { ezbr_sha256: crypto.createHash('sha256').update(init.body).digest('hex'), version: rows[0].version + 1,
          verify_jwt: q.get('verify_jwt') === 'true', entrypoint_path: q.get('entrypoint_path') });
        fs.writeFileSync(world, JSON.stringify(rows));
        if (command === 'run') process.kill(process.pid, 'SIGKILL');
        return new Response('{}');
      }
      return init.method === 'OPTIONS' ? new Response('ok') : Response.json(rows);
    };
    const wait = () => new Promise((r) => { setImmediate(r); });
    if (command === 'run') await run({ dir, artifact: loadCertifiedArtifact({ bundlePath, expectedEzbrSha256 }), token: 't', fetchImpl, wait });
    else console.log(JSON.stringify(await restore({ dir, token: 't', fetchImpl, wait })));`);
  const child = (command) => spawnSync(process.execPath, [script, command, p.dir, world, p.held.bundlePath, p.held.ezbrSha256], { encoding: 'utf8' });
  assert.notEqual(child('run').status, 0);
  const serving = () => JSON.parse(fs.readFileSync(world, 'utf8'))[0].ezbr_sha256;
  assert.equal(serving(), p.held.ezbrSha256, 'the candidate was left serving');
  await assert.rejects(p.run(), /already reached "replacing"/);
  const after = child('restore');
  assert.equal(JSON.parse(after.stdout).restored_exactly, true, after.stderr);
  assert.equal(serving(), sha(OLD));
});

test('functions for people who cannot sign in keep their own refusal; every other function still needs one', async () => {
  const { checkProductionContract } = await import(pathToFileURL(path.join(ROOT, 'scripts/lib/production-contract-check.mjs')).href);
  const check = async (functionName, status, body, verifyJwt = false) => (await checkProductionContract({ functionName, url: 'https://x.test',
    anonKey: 'k', verifyJwt, fetchImpl: async (_url, { method }) => (method === 'OPTIONS' ? new Response('ok') : new Response(JSON.stringify(body), { status })) })).ok;
  const generic = { status: 'ok', message: 'If an eligible deletion request exists for that email, a restoration message has been sent.' };
  assert.equal(await check('deletion-status', 400, { error: 'invalid_request' }), true);
  assert.equal(await check('restore-account', 400, { error: 'Invalid or expired restoration link' }), true);
  assert.equal(await check('resend-restoration-email', 200, generic), true);
  assert.equal(await check('resend-restoration-email', 200, { ...generic, email: 'a@b.c' }), false, 'nothing extra may be returned');
  assert.equal(await check('deletion-status', 200, { state: 'pending' }), false);
  assert.equal(await check('restore-account', 401, { error: 'Unauthorized' }), false, 'a login wall would lock people out');
  assert.equal(await check('scan-identify', 400, { error: 'invalid_request' }), false);
  assert.equal(await check('deletion-status', 400, { error: 'invalid_request' }, true), false, 'only in its declared public posture');
});

test('an exact restore is believed only when the platform reports the same bytes and settings', async () => {
  const { restoreExactArtifact } = await lib;
  const ask = (change = {}, status = 200) => restoreExactArtifact({ projectRef: PRODUCTION, token: 't', functionName: 'f', body: OLD, ezbrSha256: sha(OLD),
    verifyJwt: false, entrypointPath: 'file:///old', importMapPath: null, fetchImpl: async (_url, init) => (init.method === 'PATCH'
      ? new Response('{}', { status }) : Response.json([{ slug: 'f', status: 'ACTIVE', ezbr_sha256: sha(OLD), verify_jwt: false, entrypoint_path: 'file:///old', ...change }])) });
  assert.equal(await ask(), true);
  for (const change of [{ ezbr_sha256: 'x' }, { verify_jwt: true }, { status: 'REMOVED' }, { entrypoint_path: 'file:///new' }]) assert.equal(await ask(change), false);
  assert.equal(await ask({ ezbr_sha256: 'x' }, 500), false);
});
