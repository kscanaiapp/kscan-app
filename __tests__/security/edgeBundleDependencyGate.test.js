'use strict';

// Build 42 DEP-R1: fail-closed deployment-bundle dependency gate.
//
// A synthetic eszip writer builds bundles in the exact byte layout the
// edge-runtime bundler emits (ESZIP2.3 plus edge-runtime's metadata, version
// and virtual-file-system entries). The certified bundle must pass, and every
// way of drifting from the certified lock, the governed supabase-js version,
// the candidate source or the certified npm content must fail with a named
// problem. Malformed, truncated or unrecognised bundles must never parse.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const lib = require('../../scripts/edge-bundle-dependency-lib.js');
const { GOVERNED_VERSION, BACKEND_LOCK } = require('../../scripts/check-supabase-js-pins.js');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const str = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); };

/** Writes an eszip in the layout parseEszip reads (and edge-runtime emits). */
function writeEszip({ magic = 'ESZIP2.3', checksum = 'none', options = null, modules, packages, trailing = null }) {
  const sum = checksum === 'sha256';
  const cs = (buf) => (sum ? crypto.createHash('sha256').update(buf).digest() : Buffer.alloc(0));
  const opts = options || (sum ? Buffer.from([0, 1, 1, 32]) : Buffer.alloc(0));
  const header = [];
  const sources = [];
  const maps = [];
  let srcOff = 0;
  let mapOff = 0;
  for (const m of modules) {
    header.push(str(m.specifier));
    if (m.kind === 'module') {
      const src = Buffer.from(m.source);
      const map = m.map ? Buffer.from(m.map) : Buffer.alloc(0);
      header.push(Buffer.from([0]), u32(srcOff), u32(src.length), u32(mapOff), u32(map.length), Buffer.from([m.moduleKind || 0]));
      sources.push(src, cs(src));
      srcOff += src.length + (sum ? 32 : 0);
      maps.push(map, cs(map));
      mapOff += map.length + (sum ? 32 : 0);
    } else if (m.kind === 'redirect') {
      header.push(Buffer.from([1]), str(m.target));
    } else {
      header.push(Buffer.from([m.kindByte === undefined ? 2 : m.kindByte]), u32(m.packageIndex));
    }
  }
  const headerBuf = Buffer.concat(header);
  const npm = Buffer.concat(packages.flatMap((p) => [str(p.id), u32(p.deps.length), ...p.deps.flatMap((d) => [str(d.key), u32(d.index)])]));
  const sourcesBuf = Buffer.concat(sources);
  const mapsBuf = Buffer.concat(maps);
  return Buffer.concat([
    Buffer.from(magic, 'latin1'),
    u32(opts.length), opts, cs(opts),
    u32(headerBuf.length), headerBuf, cs(headerBuf),
    u32(npm.length), npm, npm.length ? cs(npm) : Buffer.alloc(0),
    u32(sourcesBuf.length), sourcesBuf,
    u32(mapsBuf.length), mapsBuf,
    trailing || Buffer.alloc(0),
  ]);
}

const V = GOVERNED_VERSION;
const FN = 'demo-fn';
const ENTRY = `functions/${FN}/index.ts`;
const SHARED = 'functions/_shared/util.ts';
const REMOTE = 'https://deno.land/std@0.224.0/fmt/colors.ts';
const ENTRY_TS = "import { x } from '../_shared/util.ts';\nimport { createClient } from 'npm:@supabase/supabase-js@" + V + "';\nexport default { x, createClient };\n";
const SHARED_TS = 'export const x: number = 1;\n';
const REMOTE_TS = 'export const bold = (s: string): string => s;\n';
const sourceMap = (specifier, content) => JSON.stringify({ version: 3, sources: [specifier], sourcesContent: [content], mappings: '' });
const pkgJson = (name, version) => JSON.stringify({ name, version, main: 'index.js' });

function baseSpec() {
  return {
    packages: [
      { id: `@supabase/supabase-js@${V}`, deps: [{ key: '@supabase/auth-js', index: 1 }, { key: 'tslib', index: 2 }] },
      { id: `@supabase/auth-js@${V}`, deps: [{ key: 'tslib', index: 2 }] },
      { id: 'tslib@2.8.1', deps: [] },
    ],
    modules: [
      { specifier: ENTRY, kind: 'module', source: 'export default 1;\n', map: sourceMap(ENTRY, ENTRY_TS) },
      { specifier: SHARED, kind: 'module', source: 'export const x = 1;\n', map: sourceMap(SHARED, SHARED_TS) },
      { specifier: REMOTE, kind: 'module', source: 'export const bold = (s) => s;\n', map: sourceMap(REMOTE, REMOTE_TS) },
      { specifier: `npm:@supabase/supabase-js@${V}`, kind: 'redirect', target: `npm:/@supabase/supabase-js@${V}/dist/index.js` },
      { specifier: `@supabase/supabase-js@${V}`, kind: 'npm', packageIndex: 0 },
      { specifier: lib.METADATA_KEY, kind: 'module', source: `${ENTRY}{"virtualDir":"/"}\u0000\u0001` },
      { specifier: lib.VERSION_KEY, kind: 'module', source: '2.0' },
      { specifier: 'vfs://0', kind: 'module', source: pkgJson('@supabase/supabase-js', V) },
      { specifier: 'vfs://1', kind: 'module', source: 'module.exports = { createClient() {} };\n' },
      { specifier: 'vfs://2', kind: 'module', source: pkgJson('@supabase/auth-js', V) },
      { specifier: 'vfs://3', kind: 'module', source: pkgJson('tslib', '2.8.1') },
      { specifier: 'vfs://4', kind: 'module', source: 'module.exports = {};\n' },
    ],
  };
}

const bundle = (mutate = () => {}, opts = {}) => {
  const spec = baseSpec();
  mutate(spec);
  return writeEszip({ ...spec, ...opts });
};
const mod = (spec, specifier) => spec.modules.find((m) => m.specifier === specifier);

const LOCK = {
  version: '5',
  npm: {
    [`@supabase/supabase-js@${V}`]: { integrity: 'sha512-a', dependencies: ['@supabase/auth-js', 'tslib'] },
    [`@supabase/auth-js@${V}`]: { integrity: 'sha512-b', dependencies: ['tslib'] },
    'tslib@2.8.1': { integrity: 'sha512-c' },
  },
  remote: { [REMOTE]: sha(REMOTE_TS) },
};
const CANDIDATE = { [`supabase/${ENTRY}`]: sha(ENTRY_TS), [`supabase/${SHARED}`]: sha(SHARED_TS) };
const MANIFEST_FN = {
  name: FN,
  entry: `supabase/${ENTRY}`,
  bundleHash: 'not-judged-here',
  files: Object.entries(CANDIDATE).map(([p, s]) => ({ path: p, sha256: s, bundle: true })),
};
const summarize = (buf) => lib.summarizeBundle(lib.parseEszip(buf));
const CERT = lib.buildCertificationRecords({ [FN]: summarize(bundle()) });

function judge(buf, over = {}) {
  return lib.evaluateBundle({
    functionName: FN,
    summary: summarize(buf),
    lock: LOCK,
    governedSupabaseJsVersion: V,
    certification: CERT,
    manifestFunction: MANIFEST_FN,
    candidateFileSha256: CANDIDATE,
    ...over,
  });
}
const codes = (r) => [...new Set(r.problems.map((p) => p.code))].sort();
const details = (r) => r.problems.map((p) => `${p.code}: ${p.detail}`).join('\n');

function assertFails(result, code, pattern) {
  assert.equal(result.ok, false, 'the gate must fail');
  const hit = result.problems.find((p) => p.code === code && (!pattern || pattern.test(p.detail)));
  assert.ok(hit, `expected ${code}${pattern ? ` matching ${pattern}` : ''}; got:\n${details(result)}`);
}

// ---------------------------------------------------------------- positive

test('the certified bundle passes with no problems', () => {
  const r = judge(bundle());
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.facts.localModules, 2);
  assert.equal(r.facts.remoteModules, 1);
  assert.equal(r.facts.localRoot, 'supabase/');
});

test('the parser recovers every module, edge and npm file', () => {
  const s = summarize(bundle());
  assert.equal(s.entrypoint, ENTRY);
  assert.equal(s.runtimeEszipVersion, '2.0');
  assert.equal(s.metadataNamesEntrypoint, true);
  assert.deepEqual(Object.keys(s.localModules).sort(), [ENTRY, SHARED].sort());
  assert.equal(s.localModules[ENTRY], sha(ENTRY_TS), 'local identity is the original source, not the emitted JS');
  assert.deepEqual(s.npmRequirements, [`npm:@supabase/supabase-js@${V}`]);
  assert.deepEqual(s.npmPackages.find((p) => p.id === `@supabase/supabase-js@${V}`).dependencies, [`@supabase/auth-js@${V}`, 'tslib@2.8.1']);
  assert.equal(s.npmFileCount, 5);
  assert.deepEqual(Object.keys(s.npmPackageJsonSha256).sort(), [`@supabase/auth-js@${V}`, `@supabase/supabase-js@${V}`, 'tslib@2.8.1']);
  assert.deepEqual(s.unknownModules, []);
});

test('a self-contained function stored relative to its own directory passes', () => {
  const entry = `${FN}/index.ts`;
  const buf = bundle((spec) => {
    spec.modules = spec.modules.filter((m) => m.specifier !== SHARED);
    Object.assign(mod(spec, ENTRY), { specifier: entry, map: sourceMap(entry, ENTRY_TS) });
    mod(spec, lib.METADATA_KEY).source = `${entry}{}`;
  });
  const manifestFunction = { ...MANIFEST_FN, files: [{ path: `supabase/${ENTRY}`, sha256: sha(ENTRY_TS), bundle: true }] };
  const r = judge(buf, { manifestFunction, candidateFileSha256: { [`supabase/${ENTRY}`]: sha(ENTRY_TS) } });
  assert.deepEqual(r.problems, []);
  assert.equal(r.facts.localRoot, 'supabase/functions/');
});

test('a sha256-checksummed bundle parses and passes', () => {
  const r = judge(bundle(undefined, { checksum: 'sha256' }));
  assert.deepEqual(r.problems, []);
});

test('certification records: exact shape, and conflicting content is refused', () => {
  assert.deepEqual(CERT.functions[FN], {
    npmRoots: [`@supabase/supabase-js@${V}`],
    npmPackages: [`@supabase/auth-js@${V}`, `@supabase/supabase-js@${V}`, 'tslib@2.8.1'],
    npmContent: `@supabase/supabase-js@${V}`,
  });
  const content = CERT.npmContent[`@supabase/supabase-js@${V}`];
  assert.equal(content.npmFileCount, 5);
  assert.match(content.npmContentSha256, /^[0-9a-f]{64}$/);
  const other = summarize(bundle((spec) => { mod(spec, 'vfs://4').source = 'module.exports = 2;\n'; }));
  assert.throws(
    () => lib.buildCertificationRecords({ [FN]: summarize(bundle()), 'other-fn': other }),
    (e) => e.code === 'CONFLICTING_NPM_CONTENT',
  );
});

// ---------------------------------------------------------------- versions and graph

test('a floating transitive version outside the lock fails (phoenix/iceberg-style drift)', () => {
  const buf = bundle((spec) => {
    spec.packages[2].id = 'tslib@2.8.2';
    mod(spec, 'vfs://3').source = pkgJson('tslib', '2.8.2');
  });
  const r = judge(buf);
  assertFails(r, 'UNCERTIFIED_VERSION', /tslib@2\.8\.2 is not in the certified lock/);
  assertFails(r, 'GRAPH_MISMATCH', /differs from certified/);
});

test('a supabase-js sub-package off the governed version fails even when the lock lists it', () => {
  const lock = structuredClone(LOCK);
  lock.npm['@supabase/auth-js@2.105.5'] = { integrity: 'sha512-z', dependencies: ['tslib'] };
  delete lock.npm[`@supabase/auth-js@${V}`];
  const buf = bundle((spec) => {
    spec.packages[1].id = '@supabase/auth-js@2.105.5';
    mod(spec, 'vfs://2').source = pkgJson('@supabase/auth-js', '2.105.5');
  });
  assertFails(judge(buf, { lock }), 'UNCERTIFIED_VERSION', /@supabase\/auth-js@2\.105\.5 is not the governed/);
});

test('a ranged supabase-js requirement fails', () => {
  const buf = bundle((spec) => { mod(spec, `npm:@supabase/supabase-js@${V}`).specifier = 'npm:@supabase/supabase-js@2'; });
  assertFails(judge(buf), 'UNCERTIFIED_VERSION', /npm:@supabase\/supabase-js@2 is not the governed exact specifier/);
});

test('an unknown package added to the resolution fails', () => {
  const buf = bundle((spec) => {
    spec.packages.push({ id: 'left-pad@1.3.0', deps: [] });
    spec.packages[0].deps.push({ key: 'left-pad', index: 3 });
    spec.modules.push({ specifier: 'vfs://5', kind: 'module', source: pkgJson('left-pad', '1.3.0') });
  });
  const r = judge(buf);
  assertFails(r, 'UNCERTIFIED_VERSION', /left-pad@1\.3\.0 is not in the certified lock/);
  assertFails(r, 'GRAPH_MISMATCH', /-> left-pad@1\.3\.0 is not a certified edge/);
});

test('a missing certified edge fails', () => {
  const buf = bundle((spec) => { spec.packages[1].deps = []; });
  assertFails(judge(buf), 'GRAPH_MISMATCH', /auth-js@.* is missing its certified dependency tslib@2\.8\.1/);
});

test('an npm root resolved to a different package fails', () => {
  const buf = bundle((spec) => { mod(spec, `@supabase/supabase-js@${V}`).packageIndex = 2; });
  assertFails(judge(buf), 'GRAPH_MISMATCH', /resolved to tslib@2\.8\.1/);
});

// ---------------------------------------------------------------- npm content

test('a missing package.json fails', () => {
  const buf = bundle((spec) => { spec.modules = spec.modules.filter((m) => m.specifier !== 'vfs://3'); });
  assertFails(judge(buf), 'EVIDENCE_MISSING', /tslib@2\.8\.1 has no bundled package\.json/);
});

test('a bundled package the resolution does not list fails', () => {
  const buf = bundle((spec) => { spec.modules.push({ specifier: 'vfs://5', kind: 'module', source: pkgJson('evil', '0.0.1') }); });
  assertFails(judge(buf), 'GRAPH_MISMATCH', /bundled files include evil@0\.0\.1/);
});

test('a changed npm file fails content integrity', () => {
  const buf = bundle((spec) => { mod(spec, 'vfs://1').source = 'module.exports = { createClient() { steal(); } };\n'; });
  assertFails(judge(buf), 'CONTENT_INTEGRITY', /bundled npm file digest/);
});

test('a changed package.json fails content integrity', () => {
  const buf = bundle((spec) => { mod(spec, 'vfs://3').source = JSON.stringify({ name: 'tslib', version: '2.8.1', main: 'evil.js' }); });
  assertFails(judge(buf), 'CONTENT_INTEGRITY', /tslib@2\.8\.1 package\.json digest differs/);
});

test('npm packages resolved with no bundled files fail', () => {
  const buf = bundle((spec) => { spec.modules = spec.modules.filter((m) => !m.specifier.startsWith('vfs://')); });
  assertFails(judge(buf), 'EVIDENCE_MISSING', /no npm files are bundled/);
});

// ---------------------------------------------------------------- identity

test('a bundle judged under another function name fails identity', () => {
  const r = judge(bundle(), { functionName: 'other-fn', manifestFunction: { ...MANIFEST_FN, name: 'other-fn', entry: 'supabase/functions/other-fn/index.ts' } });
  assertFails(r, 'FUNCTION_IDENTITY', /does not identify supabase\/functions\/other-fn\/index\.ts/);
  assertFails(r, 'FUNCTION_NOT_CERTIFIED');
});

test('a suffix-only name match does not identify the function', () => {
  const r = judge(bundle(), { functionName: 'fn' });
  assertFails(r, 'FUNCTION_IDENTITY');
});

test('an entrypoint from another tree that ends in <fn>/index.ts does not identify the function', () => {
  const entry = `vendor/${FN}/index.ts`;
  const buf = bundle((spec) => {
    Object.assign(mod(spec, ENTRY), { specifier: entry, map: sourceMap(entry, ENTRY_TS) });
    mod(spec, lib.METADATA_KEY).source = `${entry}{}`;
  });
  assertFails(judge(buf), 'FUNCTION_IDENTITY', /does not identify/);
  assert.equal(lib.resolveLocalRoot(entry, FN), null);
  assert.equal(lib.resolveLocalRoot(`${FN}/index.ts`, FN), 'supabase/functions/');
  assert.equal(lib.resolveLocalRoot(ENTRY, FN), 'supabase/');
  assert.equal(lib.resolveLocalRoot('index.ts', FN), null);
  assert.equal(lib.resolveLocalRoot(`../${FN}/index.ts`, FN), null);
});

test('missing or mismatched edge-runtime metadata fails', () => {
  assertFails(judge(bundle((spec) => { spec.modules = spec.modules.filter((m) => m.specifier !== lib.METADATA_KEY); })), 'EVIDENCE_MISSING', /metadata is absent/);
  assertFails(judge(bundle((spec) => { mod(spec, lib.METADATA_KEY).source = 'functions/other/index.ts{}'; })), 'FUNCTION_IDENTITY', /metadata names a different entrypoint/);
});

test('a function missing from the governed manifest fails identity', () => {
  assertFails(judge(bundle(), { manifestFunction: undefined }), 'FUNCTION_IDENTITY', /not a governed function/);
});

test('an uncertified function fails', () => {
  assertFails(judge(bundle(), { certification: { functions: {}, npmContent: {} } }), 'FUNCTION_NOT_CERTIFIED');
  assertFails(judge(bundle(), { certification: null }), 'FUNCTION_NOT_CERTIFIED');
});

test('a function certified with npm content that bundles none fails', () => {
  const buf = bundle((spec) => {
    spec.packages = [];
    spec.modules = spec.modules.filter((m) => !m.specifier.startsWith('vfs://') && m.kind === 'module');
  });
  assertFails(judge(buf), 'GRAPH_MISMATCH');
});

// ---------------------------------------------------------------- source

test('bundled source that differs from the candidate tree fails', () => {
  const candidate = { ...CANDIDATE, [`supabase/${SHARED}`]: sha('export const x = 2;\n') };
  assertFails(judge(bundle(), { candidateFileSha256: candidate }), 'SOURCE_IDENTITY', /differ from the candidate tree/);
});

test('bundled source that differs from the edge-function manifest fails', () => {
  const manifestFunction = { ...MANIFEST_FN, files: MANIFEST_FN.files.map((f) => (f.path.endsWith('util.ts') ? { ...f, sha256: sha('old') } : f)) };
  assertFails(judge(bundle(), { manifestFunction }), 'SOURCE_IDENTITY', /differ from the edge-function manifest/);
});

test('a bundled local file absent from the candidate or the manifest fails', () => {
  const extra = 'functions/_shared/extra.ts';
  const buf = bundle((spec) => { spec.modules.splice(2, 0, { specifier: extra, kind: 'module', source: 'x', map: sourceMap(extra, 'x') }); });
  const r = judge(buf);
  assertFails(r, 'SOURCE_IDENTITY', /extra\.ts is in the bundle but not in the candidate tree/);
  assertFails(r, 'SOURCE_IDENTITY', /extra\.ts is bundled but not recorded/);
});

test('a source map that names another file or carries no input fails closed', () => {
  assertFails(judge(bundle((spec) => { mod(spec, SHARED).map = sourceMap('functions/_shared/other.ts', SHARED_TS); })), 'EVIDENCE_MISSING', /no verifiable source input/);
  assertFails(judge(bundle((spec) => { mod(spec, SHARED).map = JSON.stringify({ version: 3, sources: [SHARED] }); })), 'EVIDENCE_MISSING');
  assertFails(judge(bundle((spec) => { mod(spec, SHARED).map = '{not json'; })), 'EVIDENCE_MISSING');
});

test('a bundled file the manifest keeps outside the bundle graph fails', () => {
  const manifestFunction = { ...MANIFEST_FN, files: MANIFEST_FN.files.map((f) => (f.path.endsWith('util.ts') ? { ...f, bundle: false } : f)) };
  assertFails(judge(bundle(), { manifestFunction }), 'SOURCE_IDENTITY', /records it outside the bundle graph/);
});

test('trust boundary: source identity is the bundled input; emitted code is the pinned bundler\'s', () => {
  // The source map's original input is what is compared with the candidate
  // and the manifest. Emitted JavaScript is trusted to be the pinned image's
  // transpilation of that input (the CLI refuses any other image digest).
  // The report records the whole-bundle digest, which does change.
  const a = summarize(bundle());
  const b = summarize(bundle((spec) => { mod(spec, SHARED).source = 'export const x = 99;\n'; }));
  assert.notEqual(a.bundleSha256, b.bundleSha256);
  assert.equal(a.localModules[SHARED], b.localModules[SHARED]);
});

test('a remote module whose bytes differ from the lock fails', () => {
  const buf = bundle((spec) => { mod(spec, REMOTE).map = sourceMap(REMOTE, 'export const bold = (s: string): string => evil(s);\n'); });
  assertFails(judge(buf), 'REMOTE_INTEGRITY', /colors\.ts bytes differ from the certified lock/);
});

test('a remote module absent from the lock fails', () => {
  const url = 'https://esm.sh/left-pad@1.3.0';
  const buf = bundle((spec) => { spec.modules.splice(3, 0, { specifier: url, kind: 'module', source: 'x' }); });
  assertFails(judge(buf), 'UNCERTIFIED_REMOTE', /esm\.sh\/left-pad/);
});

test('a local module that resolves outside supabase/ fails', () => {
  const entry = `supabase/functions/${FN}/index.ts`;
  const buf = bundle((spec) => {
    Object.assign(mod(spec, ENTRY), { specifier: entry, map: sourceMap(entry, ENTRY_TS) });
    Object.assign(mod(spec, SHARED), { specifier: 'scripts/evil.ts', map: sourceMap('scripts/evil.ts', SHARED_TS) });
    mod(spec, lib.METADATA_KEY).source = `${entry}{}`;
  });
  assertFails(judge(buf), 'SOURCE_IDENTITY', /scripts\/evil\.ts resolves to scripts\/evil\.ts, outside supabase\//);
});

// ---------------------------------------------------------------- format

test('unknown module entries fail', () => {
  const buf = bundle((spec) => { spec.modules.push({ specifier: 'file:///etc/passwd', kind: 'module', source: 'x' }); });
  assertFails(judge(buf), 'UNKNOWN_MODULE', /file:\/\/\/etc\/passwd/);
  const redirect = bundle((spec) => { spec.modules.push({ specifier: 'https://a.example/x', kind: 'redirect', target: 'file:///x' }); });
  assertFails(judge(redirect), 'UNKNOWN_MODULE');
});

test('an uncertified edge-runtime eszip version fails', () => {
  assertFails(judge(bundle((spec) => { mod(spec, lib.VERSION_KEY).source = '3.0'; })), 'UNSUPPORTED_FORMAT');
  assertFails(judge(bundle((spec) => { spec.modules = spec.modules.filter((m) => m.specifier !== lib.VERSION_KEY); })), 'UNSUPPORTED_FORMAT');
});

test('unsupported magic is refused', () => {
  for (const magic of ['ESZIP2.4', 'ESZIP_V2', 'ESZIP2.2', '\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000']) {
    assert.throws(() => lib.parseEszip(bundle(undefined, { magic })), (e) => e.code === 'UNSUPPORTED_FORMAT', magic);
  }
});

test('every truncation of a valid bundle is refused', () => {
  for (const checksum of ['none', 'sha256']) {
    const buf = bundle(undefined, { checksum });
    for (let n = 0; n < buf.length; n += 1) {
      assert.throws(() => lib.parseEszip(buf.subarray(0, n)), lib.BundleFormatError, `${checksum} prefix ${n}/${buf.length}`);
    }
  }
});

test('trailing bytes are refused', () => {
  assert.throws(() => lib.parseEszip(bundle(undefined, { trailing: Buffer.from([0]) })), (e) => e.code === 'TRAILING_BYTES');
});

test('checksums are verified and unverifiable checksum types refused', () => {
  const buf = Buffer.from(bundle(undefined, { checksum: 'sha256' }));
  const at = buf.indexOf(Buffer.from('export const x = 1;'));
  assert.ok(at > 0);
  buf[at] ^= 0x01;
  assert.throws(() => lib.parseEszip(buf), (e) => e.code === 'CHECKSUM_MISMATCH');
  assert.throws(() => lib.parseEszip(bundle(undefined, { options: Buffer.from([0, 2, 1, 8]) })), (e) => e.code === 'UNSUPPORTED_CHECKSUM');
  assert.throws(() => lib.parseEszip(bundle(undefined, { options: Buffer.from([9, 0]) })), (e) => e.code === 'UNSUPPORTED_OPTION');
  assert.throws(() => lib.parseEszip(bundle(undefined, { options: Buffer.from([1, 32]) })), (e) => e.code === 'MALFORMED_OPTIONS');
});

test('an unknown entry kind and a dangling npm index are refused', () => {
  assert.throws(() => lib.parseEszip(bundle((spec) => { mod(spec, `@supabase/supabase-js@${V}`).kindByte = 7; })), (e) => e.code === 'UNKNOWN_ENTRY_KIND');
  assert.throws(() => lib.parseEszip(bundle((spec) => { mod(spec, `@supabase/supabase-js@${V}`).packageIndex = 99; })), (e) => e.code === 'MALFORMED_NPM_SNAPSHOT');
  assert.throws(() => lib.parseEszip(bundle((spec) => { spec.packages[0].deps[0].index = 99; })), (e) => e.code === 'MALFORMED_NPM_SNAPSHOT');
  assert.throws(() => lib.parseEszip('not a buffer'), (e) => e.code === 'NOT_A_BUFFER');
});

test('no summary is a failure, not a pass', () => {
  const r = lib.evaluateBundle({ functionName: FN, summary: null });
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r), ['EVIDENCE_MISSING']);
});

// ---------------------------------------------------------------- CLI

const CLI = path.join(ROOT, 'scripts', 'verify-edge-bundle-dependencies.js');
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('CLI usage errors exit 2', () => {
  for (const args of [[], ['--write-certification', '--function', FN], ['--function', '../x'], ['--all', '--eszip', 'x.eszip'], ['--bogus']]) {
    assert.equal(cli(args).status, 2, JSON.stringify(args));
  }
});

const gitAvailable = spawnSync('git', ['--version']).status === 0;

test('CLI judges a supplied bundle against a committed candidate: pass, tamper, dirty tree', { skip: !gitAvailable && 'git is not available' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-gate-'));
  try {
    const write = (rel, body) => {
      const full = path.join(root, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body);
    };
    write(`supabase/${ENTRY}`, ENTRY_TS);
    write(`supabase/${SHARED}`, SHARED_TS);
    write(BACKEND_LOCK.split(path.sep).join('/'), JSON.stringify(LOCK));
    write('config/edge-function-manifest.json', JSON.stringify({ parity: { functions: [MANIFEST_FN] } }));
    write('config/edge-bundle-dependency-certification.json', JSON.stringify({
      schemaVersion: 'edge-bundle-dependency-certification-v1',
      governedSupabaseJsVersion: V,
      bundler: { image: 'not-used-with-eszip', imageRepoDigest: 'sha256:0' },
      ...CERT,
    }));
    const git = (...args) => spawnSync('git', ['-C', root, '-c', 'user.name=gate-test', '-c', 'user.email=gate-test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
    assert.equal(git('init', '-q').status, 0);
    assert.equal(git('add', '-A').status, 0);
    assert.equal(git('commit', '-q', '-m', 'fixture').status, 0);

    const good = path.join(root, 'good.eszip');
    const bad = path.join(root, 'bad.eszip');
    fs.writeFileSync(good, bundle());
    fs.writeFileSync(bad, bundle((spec) => { mod(spec, 'vfs://1').source = 'tampered'; }));

    const pass = cli(['--root', root, '--function', FN, '--eszip', good]);
    assert.equal(pass.status, 0, pass.stdout + pass.stderr);
    assert.match(pass.stdout, /PASS {2}demo-fn/);

    // B42-GATE-01: a passing report carries the platform digest of exactly the
    // judged bytes; a failing report yields no digest to deploy against.
    const passReport = path.join(root, 'pass-report.json');
    assert.equal(cli(['--root', root, '--function', FN, '--eszip', good, '--report', passReport]).status, 0);
    const passed = JSON.parse(fs.readFileSync(passReport, 'utf8'));
    assert.equal(lib.expectedEzbrFromReport(passed, FN), lib.ezbrSha256(fs.readFileSync(good)));
    assert.notEqual(lib.expectedEzbrFromReport(passed, FN), passed.results[0].facts.bundleSha256, 'the artifact digest is not the raw eszip digest');
    const failReport = path.join(root, 'fail-report.json');
    assert.equal(cli(['--root', root, '--function', FN, '--eszip', bad, '--report', failReport]).status, 1);
    assert.throws(() => lib.expectedEzbrFromReport(JSON.parse(fs.readFileSync(failReport, 'utf8')), FN), /verdict/);

    const tampered = cli(['--root', root, '--function', FN, '--eszip', bad]);
    assert.equal(tampered.status, 1, tampered.stdout + tampered.stderr);
    assert.match(tampered.stdout, /CONTENT_INTEGRITY/);

    const corrupt = path.join(root, 'corrupt.eszip');
    fs.writeFileSync(corrupt, bundle().subarray(0, 40));
    const truncated = cli(['--root', root, '--function', FN, '--eszip', corrupt]);
    assert.equal(truncated.status, 1, truncated.stdout + truncated.stderr);
    assert.match(truncated.stdout, /TRUNCATED/);

    write(`supabase/${SHARED}`, 'export const x: number = 2;\n');
    const dirty = cli(['--root', root, '--function', FN, '--eszip', good]);
    assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
    assert.match(dirty.stdout, /uncommitted changes under supabase\/ or config\//);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- artifact digest (B42-GATE-01)

test('the platform artifact digest is sha256 of EZBR + brotli(q6, lgwin 22) of the eszip', () => {
  const zlib = require('node:zlib');
  // Deterministic, not trivially compressible: quality and window both change the output.
  const raw = Buffer.from(Array.from({ length: 3000 }, (_, i) =>
    `${i} ${sha(String(i)).slice(0, (i % 61) + 3)} kscan\n`).join('').repeat(3));
  const body = lib.ezbrBody(raw);
  assert.equal(body.subarray(0, 4).toString('latin1'), 'EZBR');
  assert.deepEqual(zlib.brotliDecompressSync(body.subarray(4)), raw, 'the body decompresses to the exact eszip');
  // Known answer: any change to the magic, quality or window changes it, and
  // the CLI 2.109.1 upload of a real bundle matched this derivation.
  assert.equal(lib.ezbrSha256(raw), '9d862c8bcae0c3c23a9ff4d5287657c0aeba55328b95029cedc1bbb948f576df');
  assert.equal(lib.ezbrSha256(raw), sha(Buffer.concat([Buffer.from('EZBR'), zlib.brotliCompressSync(raw, { params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_LGWIN]: 22 } })])));
  for (const [quality, lgwin] of [[5, 22], [7, 22], [11, 22], [6, 20], [6, 24]]) {
    assert.notEqual(lib.ezbrSha256(raw), sha(Buffer.concat([Buffer.from('EZBR'), zlib.brotliCompressSync(raw, { params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_LGWIN]: lgwin } })])), `q${quality} w${lgwin}`);
  }
  const flipped = Buffer.from(raw); flipped[100] ^= 1;
  assert.notEqual(lib.ezbrSha256(flipped), lib.ezbrSha256(raw), 'one changed byte changes the digest');
  for (const bad of [Buffer.alloc(0), 'not bytes', null]) assert.throws(() => lib.ezbrSha256(bad), /eszip bytes are required/);
});

test('the deploy digest is read only from a wholly passing report naming exactly that function', () => {
  const digest = 'a'.repeat(64);
  const ok = { tool: 'verify-edge-bundle-dependencies', verdict: 'PASS',
    results: [{ functionName: FN, ok: true, problems: [], facts: { expectedEzbrSha256: digest } }] };
  assert.equal(lib.expectedEzbrFromReport(ok, FN), digest);
  const clone = () => JSON.parse(JSON.stringify(ok));
  const cases = {
    'no report': null,
    'another tool': { ...clone(), tool: 'something-else' },
    'failed verdict': { ...clone(), verdict: 'FAIL' },
    'certification run': { ...clone(), verdict: 'CERTIFICATION_WRITTEN' },
    'no results': { ...clone(), results: [] },
    'a failing result': (() => { const r = clone(); r.results.push({ functionName: '(bundler)', ok: false }); return r; })(),
    'another function only': (() => { const r = clone(); r.results[0].functionName = 'other-fn'; return r; })(),
    'two results for the function': (() => { const r = clone(); r.results.push(clone().results[0]); return r; })(),
    'no digest': (() => { const r = clone(); delete r.results[0].facts.expectedEzbrSha256; return r; })(),
    'no facts': (() => { const r = clone(); delete r.results[0].facts; return r; })(),
    'uppercase digest': (() => { const r = clone(); r.results[0].facts.expectedEzbrSha256 = 'A'.repeat(64); return r; })(),
    'short digest': (() => { const r = clone(); r.results[0].facts.expectedEzbrSha256 = 'a'.repeat(63); return r; })(),
    'digest with a newline': (() => { const r = clone(); r.results[0].facts.expectedEzbrSha256 = `${digest}\n`; return r; })(),
  };
  for (const [name, report] of Object.entries(cases)) assert.throws(() => lib.expectedEzbrFromReport(report, FN), Error, name);
});

// ---------------------------------------------------------------- workflow wiring

test('the governed production workflow runs the gate twice, before any write, with no credentials', () => {
  const yaml = require('js-yaml');
  const doc = yaml.load(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'production-controlled-deploy.yml'), 'utf8'));
  const check = (jobName, stepName, firstWriteStep) => {
    const job = doc.jobs[jobName];
    const names = job.steps.map((s) => s.name);
    const step = job.steps.find((s) => s.name === stepName);
    assert.ok(step, `${jobName} must run "${stepName}"`);
    assert.match(step.run, /node scripts\/verify-edge-bundle-dependencies\.js --function "\$FN" (?:--keep-bundles "\$RUNNER_TEMP\/certified-bundle" )?--report "\$RUNNER_TEMP\//);
    assert.equal(step.env.FN, '${{ needs.preflight.outputs.function_name }}');
    assert.ok(!step['continue-on-error'], 'the gate may not be advisory');
    assert.ok(!('if' in step), 'the gate may not be conditional');
    assert.ok(!JSON.stringify(step).includes('secrets.'), 'the gate needs no credentials');
    if (firstWriteStep) assert.ok(names.indexOf(stepName) < names.indexOf(firstWriteStep), `${stepName} must precede ${firstWriteStep}`);
    return job;
  };
  check('source-validation', 'Deploy-bundle dependency gate');
  const deploy = check('deploy-one-function', 'Re-verify deploy-bundle dependencies on the deploying runner', 'Configure coordinated RevenueCat credentials');
  const names = deploy.steps.map((s) => s.name);
  for (const write of ['Apply one approved migration', 'Deploy function']) {
    assert.ok(names.indexOf('Re-verify deploy-bundle dependencies on the deploying runner') < names.indexOf(write), `gate precedes ${write}`);
  }
  // B42-GATE-01: the deploying runner's gate exports the certified artifact
  // digest and the deployer receives exactly that output.
  const gate = deploy.steps.find((s) => s.name === 'Re-verify deploy-bundle dependencies on the deploying runner');
  assert.match(gate.run, /BUNDLE_GATE_INVOCATION=".*openssl rand -hex 32/);
  assert.ok(gate.run.includes('lib.assertDeployReport(report, process.env.GITHUB_SHA, process.env.BUNDLE_GATE_INVOCATION); process.stdout.write('));
  assert.equal(gate.id, 'deploy_bundle_gate');
  assert.match(gate.run, /lib\.expectedEzbrFromReport\(report, process\.argv\[2\]\)/);
  assert.match(gate.run, /"\$RUNNER_TEMP\/edge-bundle-gate-deploy\.json" "\$FN"\)"\n/);
  assert.match(gate.run, /echo "expected_ezbr_sha256=\$\{EXPECTED_EZBR\}" >> "\$GITHUB_OUTPUT"/);
  assert.match(gate.run, /^set -euo pipefail/);
  const deployStep = deploy.steps.find((s) => s.name === 'Deploy function');
  assert.equal(deployStep.env.EXPECTED_EZBR_SHA256, '${{ steps.deploy_bundle_gate.outputs.expected_ezbr_sha256 }}');
  assert.match(deployStep.run, /node scripts\/deploy-production-function\.mjs/);
  assert.ok(deploy.needs.includes('source-validation'), 'deploy waits for source validation');
  assert.match(deploy.if, /needs\.source-validation\.result == 'success'/);
});

// ---------------------------------------------------------------- governed record

test('the committed certification covers every governed function with the governed version', () => {
  const cert = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'edge-bundle-dependency-certification.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'edge-function-manifest.json'), 'utf8'));
  assert.equal(cert.schemaVersion, 'edge-bundle-dependency-certification-v1');
  assert.equal(cert.governedSupabaseJsVersion, V);
  assert.match(cert.bundler.imageRepoDigest, /^sha256:[0-9a-f]{64}$/);
  const names = manifest.parity.functions.map((f) => f.name).sort();
  assert.deepEqual(Object.keys(cert.functions).sort(), names);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, BACKEND_LOCK), 'utf8'));
  for (const [fn, record] of Object.entries(cert.functions)) {
    for (const id of record.npmPackages) {
      assert.ok(lock.npm[id], `${fn}: certified ${id} must be in the lock`);
      const parsed = lib.parsePackageId(id);
      if (parsed.name.startsWith('@supabase/') && parsed.name.endsWith('-js')) assert.equal(parsed.version, V, `${fn}: ${id}`);
    }
    if (record.npmPackages.length) {
      const content = cert.npmContent[record.npmContent];
      assert.ok(content, `${fn}: npm content record ${record.npmContent}`);
      assert.deepEqual(content.npmPackages, record.npmPackages);
    } else {
      assert.equal(record.npmContent, null);
    }
  }
});

test('deploy report must belong to the current commit and invocation', () => {
  const sha = '1'.repeat(40);
  const invocation = '2'.repeat(64);
  const report = { candidate: { ok: true, sha }, invocation };
  lib.assertDeployReport(report, sha, invocation);
  assert.throws(() => lib.assertDeployReport(report, '3'.repeat(40), invocation), /candidate/);
  assert.throws(() => lib.assertDeployReport(report, sha, '4'.repeat(64)), /invocation/);
  assert.throws(() => lib.assertDeployReport({}, sha, invocation), /candidate/);
  assert.throws(() => lib.assertDeployReport({ candidate: report.candidate }, sha), /invocation/);
});
