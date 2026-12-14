// VTO 2.1 Phase B -- pre-generation photo FRAME checks.
// Proves: (1) the rubric is about the picture, never the person; (2) a refused
// photo is refused BEFORE re-encode/upload/reservation (nothing is prepared);
// (3) the checks are default-OFF and gated by `photoQuality.enabled` while VTO
// is on; (4) the hook reads the switch and the sheet shows specific copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
function load(rel, map = {}) {
  const out = ts.transpileModule(read(rel), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out)(mod, mod.exports, (s) => {
    if (s in map) return map[s];
    throw new Error(`Unexpected import in ${rel}: ${s}`);
  });
  return mod.exports;
}

const quality = load('services/vto/vtoPhotoQuality.ts');

test('rubric: ordinary phone photos pass; tiny and panoramic frames are refused; unknown size is not judged', () => {
  const { assessVtoPersonPhotoFrame: a } = quality;
  assert.deepEqual(a({ width: 3024, height: 4032 }), { ok: true, assessed: true });
  assert.deepEqual(a({ width: 1080, height: 2340 }), { ok: true, assessed: true }, '9:19.5 screenshot passes');
  assert.deepEqual(a({ width: 480, height: 640 }), { ok: true, assessed: true }, 'boundary short edge passes');
  assert.deepEqual(a({ width: 479, height: 640 }), { ok: false, code: 'too_small' });
  assert.deepEqual(a({ width: 8000, height: 2000 }), { ok: false, code: 'extreme_aspect' });
  assert.deepEqual(a({ width: null, height: 1000 }), { ok: true, assessed: false });
  assert.deepEqual(a({ width: 0, height: 0 }), { ok: true, assessed: false });
  assert.deepEqual(a({ width: NaN, height: 1000 }), { ok: true, assessed: false });
});

test('rubric copy never mentions the body, fit, size or skin and never promises quality', () => {
  const all = Object.values(quality.VTO_PHOTO_QUALITY_COPY).map((c) => `${c.title} ${c.body}`).join(" ");
  assert.doesNotMatch(all, /\b(body|fit|skin|weight|shape of you|measure|guarantee|perfect|accurate)\b/i);
  assert.doesNotMatch(read('services/vto/vtoPhotoQuality.ts'), /^import /m, 'pure module: no decoding, no model, no network');
});

function personInput(prepareCalls) {
  return load('services/vto/vtoPersonInput.ts', {
    'expo-image-picker': {},
    './vtoPhotoQuality': quality,
    './vtoMediaCache': { adoptVtoMediaFile: (u) => Promise.resolve(u), forgetVtoMediaFile: () => {} },
    '../privacyImageUpload': {
      prepareImageForPrivacyUpload: (uri) => { prepareCalls.push(uri); return Promise.resolve({ sanitizedUri: 'file:///s.jpg', width: 800, height: 1000, policy: { metadataStripped: true, sanitizerVersion: 'v' } }); },
      cleanupSanitizedImage: () => Promise.resolve(),
      compressSanitizedImageForAnalysis: () => Promise.resolve({}),
      PrivacyPrepareError: class extends Error {},
    },
    '../../types/vto': {},
  });
}
const picker = (w, h) => ({ launchImageLibraryAsync: () => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///p.jpg', width: w, height: h }] }) });

test('a refused frame is refused before the photo is even re-encoded', async () => {
  const calls = [];
  const m = personInput(calls);
  const out = await m.pickVtoPersonInput({ picker: picker(300, 400), qualityChecks: true });
  assert.deepEqual(out, { ok: false, reason: 'invalid_person_input', quality: 'too_small' });
  assert.equal(calls.length, 0, 'no derivative was created');
});

test('checks are OFF unless asked: the same tiny photo proceeds exactly as before', async () => {
  const calls = [];
  const m = personInput(calls);
  const out = await m.pickVtoPersonInput({ picker: picker(300, 400) });
  assert.equal(out.ok, true);
  assert.equal(calls.length, 1);
});

test('remote switch: default OFF, honoured only while VTO itself is on', () => {
  const fc = load('services/vto/vtoFeatureControl.ts', new Proxy({}, { has: () => true, get: () => ({}) }));
  const n = fc.normalizeVtoRemoteConfig;
  assert.equal(n({ enabled: true }).photoQualityChecks, false);
  assert.equal(n({ enabled: true, photoQuality: { enabled: true } }).photoQualityChecks, true);
  assert.equal(n({ enabled: false, photoQuality: { enabled: true } }).photoQualityChecks, false);
  assert.equal(n({ enabled: true, photoQuality: { enabled: 'yes' } }).photoQualityChecks, false);
  assert.equal(n({ enabled: true, photoQuality: [true] }).photoQualityChecks, false);
});

test('wiring: hook passes the remote switch; sheet shows the specific refusal copy before reservation', () => {
  const hook = read('hooks/useVirtualTryOn.ts');
  assert.match(hook, /pickVtoPersonInput\(\{ qualityChecks: config\?\.photoQualityChecks === true \}\)/);
  const sheet = read('components/vto/VirtualTryOnSheet.tsx');
  assert.match(sheet, /VTO_PHOTO_QUALITY_COPY\[outcome\.quality\]/);
  // Photo selection precedes generation; a refused pick never reaches startVtoGeneration.
  assert.ok(hook.indexOf('const selectPerson') < hook.indexOf('startVtoGeneration({'));
});
