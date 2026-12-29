'use strict';
// B42-GATE-01: the certified bytes are started in isolation and are themselves the upload.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

test('the Staging proof promotes and restores exact bytes, never touches Production, and changes nothing it cannot undo', async (t) => {
  const { proveOnStaging } = await import(pathToFileURL(path.join(ROOT, 'scripts/prove-staging-certified-promotion.mjs')).href);
  const held = await artifact(t);
  const old = ezbrBody(Buffer.from('OLD ESZIP'));
  const run = async ({ readable = true, wrongDigest = false, outage = false } = {}) => {
    let serving = old; const uploads = [];
    const fetchImpl = async (url, init = {}) => {
      assert.equal(url.includes(PRODUCTION), false);
      if (init.method === 'OPTIONS') return new Response('ok', { status: outage && serving !== old ? 503 : 200 });
      if (url.endsWith('/body')) return new Response(readable ? serving : 'other');
      if (init.method === 'PATCH') { serving = init.body; uploads.push(sha(init.body)); return new Response('{}'); }
      return Response.json({ status: 'ACTIVE', verify_jwt: true, entrypoint_path: 'file:///old',
        ezbr_sha256: wrongDigest && serving !== old && sha(serving) !== sha(old) ? 'f'.repeat(64) : sha(serving) });
    };
    const result = await proveOnStaging({ functionName: 'f', artifact: held, runtime: RUNTIME, token: 't', fetchImpl,
      isolate: async () => {}, wait: () => new Promise((resolve) => { setImmediate(resolve); }) });
    return { result, uploads, restored: sha(serving) === sha(old) };
  };
  const good = await run();
  assert.equal(good.result.ok, true);
  assert.deepEqual(good.uploads, [held.ezbrSha256, sha(old)]);
  const unreadable = await run({ readable: false });
  assert.deepEqual([unreadable.result.ok, unreadable.result.changed, unreadable.uploads.length], [false, false, 0]);
  for (const options of [{ wrongDigest: true }, { outage: true }]) {
    const bad = await run(options);
    assert.deepEqual([bad.result.ok, bad.restored], [false, true]);
  }
});
