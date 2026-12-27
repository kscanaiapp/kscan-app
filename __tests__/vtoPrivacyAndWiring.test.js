// VTO privacy posture and integration wiring.
//
// Two kinds of assertion live here, and the difference matters:
//   - BEHAVIOURAL: the telemetry allowlist and the person-input path are
//     executed, because "it drops media" is a claim about what the code does.
//   - STRUCTURAL: config.toml, the deploy allowlist, the migration and the
//     actor-reset wiring are read as text, because they ARE text -- there is
//     no runtime in this suite that could execute a TOML file or a policy.
// A structural assertion is never used to stand in for a behavioural one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

/** Source with comments removed.
 *
 * Absence checks have to run against code, not prose: this project documents
 * what it deliberately does NOT do, so a naive text search finds the very
 * words the comment exists to disclaim and reports the discipline as a
 * violation of itself. */
function code(relative) {
  return read(relative)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Copies a value out of the vm realm so deepEqual compares structure rather
 *  than prototypes from two different contexts. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadModule(relative, requireMap = {}) {
  const absPath = path.join(ROOT, relative);
  const output = ts.transpileModule(fs.readFileSync(absPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const sandbox = {
    console,
    exports: mod.exports,
    module: mod,
    URL,
    Math,
    Number,
    require: (specifier) => {
      if (Object.prototype.hasOwnProperty.call(requireMap, specifier)) {
        return requireMap[specifier];
      }
      throw new Error(`Unexpected import in ${path.basename(absPath)}: ${specifier}`);
    },
  };
  vm.createContext(sandbox);
  new vm.Script(output, { filename: absPath }).runInContext(sandbox);
  return mod.exports;
}

// ── Telemetry: content-free by construction ──────────────────────────────────

function telemetryHarness() {
  const telemetry = loadModule('services/vto/vtoTelemetry.ts');
  const captured = [];
  telemetry.setVtoAnalyticsSink((event, payload) => captured.push({ event, payload }));
  return { telemetry, captured };
}

test('telemetry drops every media reference it is handed', () => {
  const { telemetry, captured } = telemetryHarness();
  telemetry.emitVtoEvent('vto_request_success', {
    origin: 'commerce_product',
    personUri: 'file:///cache/person-a.jpg',
    personDataUri: 'data:image/jpeg;base64,AAAA',
    signedUrl: 'https://storage.example.com/object?token=abc',
    resultDataUri: 'data:image/png;base64,BBBB',
    prompt: 'a photo of the user wearing a coat',
    rawProviderResponse: '{"image":"..."}',
  });
  assert.equal(captured.length, 1);
  assert.deepEqual(plain(captured[0].payload), { origin: 'commerce_product', entry_point: 'product_card' });
});

test('telemetry drops a free-form value even under an allowlisted key', () => {
  const { telemetry, captured } = telemetryHarness();
  telemetry.emitVtoEvent('vto_request_failure', {
    failureCode: 'provider_timeout',
    // An allowlisted KEY carrying content is the subtler leak: the value has
    // to be checked too, not just the name.
    category: 'file:///cache/person-a.jpg',
    provider: 'data:image/png;base64,AAAA',
  });
  assert.deepEqual(plain(captured[0].payload), { failureCode: 'provider_timeout' });
});

test('telemetry drops unknown events entirely', () => {
  const { telemetry, captured } = telemetryHarness();
  telemetry.emitVtoEvent('vto_person_image_uploaded', { origin: 'commerce_product' });
  assert.equal(captured.length, 0);
});

test('telemetry never carries a raw user identifier', () => {
  const { telemetry, captured } = telemetryHarness();
  telemetry.emitVtoEvent('vto_request_start', {
    origin: 'commerce_product',
    userId: '11111111-2222-4333-8444-555555555555',
    email: 'someone@example.com',
  });
  assert.deepEqual(plain(captured[0].payload), { origin: 'commerce_product', entry_point: 'product_card' });
});

test('dimension telemetry is bucketed, not exact', () => {
  const { telemetry } = telemetryHarness();
  // An exact pixel size is a weak fingerprint of one specific photo.
  assert.equal(telemetry.dimensionBucket(1024, 1280), 'le2048');
  assert.equal(telemetry.dimensionBucket(400, 300), 'le512');
  assert.equal(telemetry.dimensionBucket(null, null), 'unknown');
});

test('server telemetry has a closed field allowlist too', () => {
  const serverTelemetry = loadModule('supabase/functions/vto-generate/vtoTelemetry.ts', {
    '../_shared/deletion/common.ts': { logEvent: () => {} },
  });
  for (const forbidden of ['personDataUri', 'dataUri', 'userId', 'prompt', 'apiKey', 'body']) {
    assert.ok(
      !serverTelemetry.VTO_LOG_FIELDS.includes(forbidden),
      `${forbidden} must not be loggable`,
    );
  }
  assert.ok(serverTelemetry.VTO_LOG_FIELDS.includes('uid'), 'the short user id is the only id');
});

// ── Person image: the privacy boundary ───────────────────────────────────────

function personInputHarness(overrides = {}) {
  const cleaned = [];
  const adopted = [];
  const forgotten = [];
  const clientTypes = loadModule('types/vto.ts');
  const mod = loadModule('services/vto/vtoPersonInput.ts', {
    'expo-image-picker': {},
    './vtoPhotoQuality': loadModule('services/vto/vtoPhotoQuality.ts'),
    // RP-107. A pass-through adopter: these tests are about the privacy
    // boundary, and the namespace relocation is exercised on its own in
    // __tests__/vtoMediaLifecycle.test.js.
    './vtoMediaCache': {
      adoptVtoMediaFile: (uri) => {
        adopted.push(uri);
        return Promise.resolve(uri);
      },
      forgetVtoMediaFile: (uri) => {
        forgotten.push(uri);
      },
    },
    '../privacyImageUpload': {
      cleanupSanitizedImage: (uri) => {
        cleaned.push(uri);
        return Promise.resolve();
      },
      compressSanitizedImageForAnalysis: () =>
        Promise.resolve({ base64: 'data:image/jpeg;base64,AAAA', uri: 'file:///cache/c.jpg' }),
      prepareImageForPrivacyUpload: () =>
        Promise.resolve({
          sanitizedUri: 'file:///cache/sanitized.jpg',
          width: 1024,
          height: 1280,
          policy: { metadataStripped: true, sanitizerVersion: 'test-1.0.0' },
        }),
      PrivacyPrepareError: class PrivacyPrepareError extends Error {},
      ...overrides,
    },
    '../../types/vto': clientTypes,
  });
  return { mod, cleaned, adopted, forgotten };
}

// Deliberately exposes ONLY launchImageLibraryAsync. If the person-input path
// ever reintroduces a pre-picker permission gate, it will throw here instead of
// silently re-closing VTO on Android.
function picker(result) {
  return {
    launchImageLibraryAsync: () => Promise.resolve(result),
  };
}

test('a chosen photo is only accepted once the sanitizer reports it stripped metadata', async () => {
  const { mod } = personInputHarness();
  const outcome = await mod.pickVtoPersonInput({
    picker: picker({ canceled: false, assets: [{ uri: 'file:///photos/1.jpg' }] }),
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.person.metadataStripped, true);
  assert.equal(outcome.person.source, 'photo_library');
});

test('a sanitizer that admits it did not strip metadata blocks the upload', async () => {
  const { mod, cleaned } = personInputHarness();
  const outcome = await mod.pickVtoPersonInput({
    picker: picker({ canceled: false, assets: [{ uri: 'file:///photos/1.jpg' }] }),
    prepare: () =>
      Promise.resolve({
        sanitizedUri: 'file:///cache/unsanitized.jpg',
        width: 10,
        height: 10,
        policy: { metadataStripped: false, sanitizerVersion: 'x' },
      }),
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'invalid_person_input');
  assert.ok(cleaned.includes('file:///cache/unsanitized.jpg'), 'the rejected derivative is deleted');
});

test('cancelling the picker is a no-op, not an error state', async () => {
  const { mod } = personInputHarness();
  const outcome = await mod.pickVtoPersonInput({
    picker: picker({ canceled: true, assets: null }),
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'cancelled');
});

test('the picker opens with no pre-permission gate (VTO Android repair)', async () => {
  const { mod } = personInputHarness();
  let launched = false;
  let permissionAsked = false;
  const outcome = await mod.pickVtoPersonInput({
    picker: {
      // Present but forbidden: a gate here is exactly the defect. On Android
      // this app blocks READ/WRITE_EXTERNAL_STORAGE and declares no
      // READ_MEDIA_IMAGES, so this call can never resolve to 'granted' and
      // asking closed VTO permanently.
      requestMediaLibraryPermissionsAsync: () => {
        permissionAsked = true;
        return Promise.resolve({ status: 'denied' });
      },
      launchImageLibraryAsync: () => {
        launched = true;
        return Promise.resolve({ canceled: false, assets: [{ uri: 'file:///photos/1.jpg' }] });
      },
    },
  });
  assert.equal(permissionAsked, false, 'no media-library permission may be requested before the picker');
  assert.equal(launched, true, 'the system picker must open directly');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.person.source, 'photo_library');
});

test("'permission_denied' is no longer a reachable person-input outcome", async () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'services', 'vto', 'vtoPersonInput.ts'),
    'utf8',
  );
  // Strip block comments: the header explains the removed gate on purpose.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(
    /requestMediaLibraryPermissionsAsync/.test(code),
    false,
    'the person-input path must not request a media-library permission',
  );
  assert.equal(
    /permission_denied/.test(code),
    false,
    'the person-input path must not report a permission outcome it can never produce',
  );
});

test('the iOS photo-library purpose string discloses Virtual Try-On, and overclaims nothing', () => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'));
  const purpose = (app.expo || app).ios.infoPlist.NSPhotoLibraryUsageDescription;

  // VTO sends a recognizable photo of the user to a third-party generation
  // provider. Apple requires the purpose string to cover that use, and before
  // this repair it named only style inspiration / Closet / Dressing Rooms.
  assert.match(purpose, /Virtual Try-On/, 'VTO photo-library use must be disclosed');
  assert.match(purpose, /Style Closet/);
  assert.match(purpose, /Dressing Rooms/);
  assert.match(purpose, /style inspiration/i);

  // VTO earns none of these claims -- see docs/vto-foundation.md. A purpose
  // string is a promise to the user and to App Review; it must not make one
  // the pipeline does not keep.
  for (const forbidden of [
    /face[- ]mask/i,
    /zero[- ]knowledge/i,
    /on[- ]device only/i,
    /only on your device/i,
    /never leaves? your (device|phone)/i,
    /anonymi[sz]ed/i,
  ]) {
    assert.equal(forbidden.test(purpose), false, `purpose string must not claim: ${forbidden}`);
  }
});

test('VTO adds no media-library permission to the Android manifest', () => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'));
  const android = (app.expo || app).android || {};
  const granted = android.permissions || [];
  const blocked = android.blockedPermissions || [];

  for (const forbidden of [
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
  ]) {
    assert.equal(granted.includes(forbidden), false, `${forbidden} must not be requested`);
    assert.ok(blocked.includes(forbidden), `${forbidden} must stay blocked`);
  }
  assert.equal(
    granted.some((p) => String(p).includes('READ_MEDIA')),
    false,
    'the system photo picker needs no READ_MEDIA_* permission — do not add one for VTO',
  );
});

test('an oversized payload is refused before transport', async () => {
  const { mod } = personInputHarness();
  const outcome = await mod.buildVtoPersonPayload(
    { sanitizedUri: 'file:///cache/sanitized.jpg' },
    { compress: () => Promise.resolve({ base64: 'A'.repeat(3_000_000), uri: 'file:///cache/c.jpg' }) },
  );
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, 'invalid_person_input');
});

test('the intake never reads an avatar, Closet, or previously-saved photo', () => {
  const source = code('services/vto/vtoPersonInput.ts');
  for (const forbidden of ['avatar', 'closet', 'savedScan', 'profilePhoto', 'previousResult']) {
    assert.ok(
      !new RegExp(forbidden, 'i').test(source),
      `person input must not reference ${forbidden}`,
    );
  }
});

test('VTO does not route person media through the passthrough sanitizer', () => {
  // services/privacyImageSanitizer.js returns its input unchanged. Using it
  // would look like sanitation while performing none.
  for (const file of [
    'services/vto/vtoPersonInput.ts',
    'services/vto/vtoRequestStore.ts',
    'components/vto/VirtualTryOnSheet.tsx',
  ]) {
    assert.ok(!code(file).includes('privacyImageSanitizer'), `${file} must not import it`);
  }
  assert.ok(read('services/vto/vtoPersonInput.ts').includes('prepareImageForPrivacyUpload'));
});

test('the UI does not claim a privacy property the pipeline does not have', () => {
  const sheet = read('components/vto/VirtualTryOnSheet.tsx');
  // Read WITH comments here: an overclaim in a comment is still an overclaim
  // somebody will copy into product copy later.
  for (const overclaim of ['zero-knowledge', 'anonymous', 'face is blurred', 'never leaves']) {
    assert.ok(!sheet.toLowerCase().includes(overclaim), `must not claim: ${overclaim}`);
  }
  assert.ok(sheet.includes('metadata'), 'the honest claim is stated');
});

// ── No credentials on the client ─────────────────────────────────────────────

test('no VTO client module carries a provider credential or endpoint', () => {
  const clientFiles = [
    'types/vto.ts',
    'services/vto/vtoClient.ts',
    'services/vto/vtoEligibility.ts',
    'services/vto/vtoFailures.ts',
    'services/vto/vtoFeatureControl.ts',
    'services/vto/vtoPersonInput.ts',
    'services/vto/vtoRequestStore.ts',
    'services/vto/vtoTelemetry.ts',
    'hooks/useVirtualTryOn.ts',
    'hooks/useVtoAvailability.ts',
    'components/vto/TryItOnEntry.tsx',
    'components/vto/VirtualTryOnSheet.tsx',
  ];
  for (const file of clientFiles) {
    const source = code(file);
    for (const pattern of [/RAPIDAPI/i, /api[_-]?key/i, /x-rapidapi/i, /Bearer sk-/i, /\.p\.rapidapi\.com/i]) {
      assert.ok(!pattern.test(source), `${file} must not contain ${pattern}`);
    }
  }
});

// ── Structural wiring ────────────────────────────────────────────────────────

test('the actor boundary resets VTO state', () => {
  const context = read('contexts/AuthSessionContext.tsx');
  assert.ok(context.includes("import { resetVtoAtActorBoundary } from '../services/vto/vtoRequestStore'"));
  const resetFn = context.slice(
    context.indexOf('function resetActorScopedRuntimeState'),
    context.indexOf('export function AuthSessionProvider'),
  );
  assert.ok(resetFn.includes('resetVtoAtActorBoundary();'), 'must run inside the actor reset');
  const store = read('services/vto/vtoRequestStore.ts');
  const boundary = store.slice(store.indexOf('export function resetVtoAtActorBoundary'));
  assert.ok(boundary.slice(0, boundary.indexOf('\n}\n')).includes('resetVtoRequestState();'), 'the boundary reset must still do the full clear');
});

test('the Edge Function requires a verified JWT at the platform gate', () => {
  const config = read('supabase/config.toml');
  const section = config.slice(config.indexOf('[functions.vto-generate]'));
  assert.ok(section.startsWith('[functions.vto-generate]'), 'the function must be declared');
  // Split on /\r?\n/: core.autocrlf is true here, so the working tree is CRLF
  // even though the committed bytes are LF. A '\n'-only split leaves a
  // trailing '\r' and turns this into a Windows-only failure.
  assert.match(section.split(/\r?\n/)[1], /^verify_jwt = true$/);
});

test('vto-generate is governed by the edge manifest', () => {
  const manifest = JSON.parse(read('config/edge-function-manifest.json'));
  assert.ok(manifest.parity.expectedFunctions.includes('vto-generate'));
});

test('vto-generate is NOT cleared for automatic deployment', () => {
  // A first deployment is an explicit decision, not a side effect of source
  // landing on a branch.
  const {
    STAGING_DEPLOYMENT_ALLOWLIST,
  } = require('../security/scripts/staging-deployment-allowlist.js');
  assert.ok(!STAGING_DEPLOYMENT_ALLOWLIST.includes('vto-generate'));
});

test('the VTO migration adds no table, bucket, or per-user storage', () => {
  const migration = read('supabase/migrations/20260830174616_vto_feature_control.sql');
  for (const forbidden of ['create table', 'storage.buckets', 'storage.objects', 'vto_requests', 'vto_results']) {
    assert.ok(
      !migration.toLowerCase().includes(forbidden),
      `ephemeral-first: the migration must not contain "${forbidden}"`,
    );
  }
  assert.ok(migration.includes("'vto_generation'"), 'it only adds the control row');
  assert.ok(migration.includes('"enabled": false'), 'and it ships disabled');
});

test('the VTO control policy widens app_config reads by exactly one key', () => {
  const migration = read('supabase/migrations/20260830174616_vto_feature_control.sql');
  // A second, additive policy -- not a rewrite of the feature-freeze one,
  // which would be a way to silently change an unrelated grant.
  assert.ok(migration.includes('create policy "Allow public read for VTO feature control"'));
  assert.ok(migration.includes("using (key = 'vto_generation')"));
  // The existing feature-freeze grant must not be dropped, replaced, or
  // widened -- only named in the table comment.
  assert.ok(!/drop\s+policy[^;]*feature freeze/i.test(migration));
  assert.ok(!/using\s*\(\s*key\s*=\s*'mobile_feature_freeze'/i.test(migration));
});

test('the Commerce seam is additive: the existing card actions survive', () => {
  const shelf = read('components/ProductShelf.tsx');
  assert.ok(shelf.includes('<TryItOnEntry'), 'the seam exists');
  assert.ok(shelf.includes('add-to-dressing-room-button'), 'the existing action is untouched');
  assert.ok(shelf.includes('selectCommerceDestination'), 'destination selection is unchanged');
});

test('VTO never becomes retailer-ranking authority', () => {
  for (const file of [
    'components/vto/TryItOnEntry.tsx',
    'components/vto/VirtualTryOnSheet.tsx',
    'services/vto/vtoRequestStore.ts',
    'supabase/functions/vto-generate/vtoHandler.ts',
  ]) {
    const source = code(file);
    for (const forbidden of ['sort(', 'rank', 'bestMatch', 'matchScore', 'reorder']) {
      assert.ok(!source.includes(forbidden), `${file} must not influence ranking (${forbidden})`);
    }
  }
});

test('no VTO surface infers anything about the body', () => {
  const vtoFiles = [
    'types/vto.ts',
    'services/vto/vtoEligibility.ts',
    'services/vto/vtoPersonInput.ts',
    'services/vto/vtoRequestStore.ts',
    'components/vto/VirtualTryOnSheet.tsx',
    'supabase/functions/vto-generate/vtoHandler.ts',
    'supabase/functions/vto-generate/vtoContract.ts',
  ];
  const forbidden = [
    'bmi',
    'bodyFat',
    'body_fat',
    'bodyComposition',
    'measurement',
    'sizeRecommendation',
    'recommendedSize',
    'attractiveness',
    'idealProportions',
    'healthStatus',
  ];
  for (const file of vtoFiles) {
    const source = code(file).toLowerCase();
    for (const term of forbidden) {
      assert.ok(!source.includes(term.toLowerCase()), `${file} must not mention ${term}`);
    }
  }
});

test('a try-on writes no Closet, purchase, or style-preference record', () => {
  const persistenceImports = [
    'services/library',
    'savedScansCloud',
    'savedScanMedia',
    'styleMemoryEvents',
    'closetMedia',
    'styleObjects',
  ];
  for (const file of [
    'services/vto/vtoRequestStore.ts',
    'services/vto/vtoClient.ts',
    'components/vto/VirtualTryOnSheet.tsx',
    'components/vto/TryItOnEntry.tsx',
  ]) {
    const source = read(file);
    for (const dependency of persistenceImports) {
      assert.ok(!source.includes(dependency), `${file} must not import ${dependency}`);
    }
  }
});

/**
 * VTO-NC-010. The test above is a DENYLIST of six module-name substrings, and a
 * denylist over a repo with ~30 Closet modules names the ones somebody happened
 * to think of. `services/ownedClosetItems.ts` -- the one whose entire subject is
 * ownership -- was not among them, and neither were closetLibrary,
 * closetPromotion or privateSavedLookStore.
 *
 * The Build 34 VTO deep audit ran the ownership mutation the spec asks for
 * (write an owned Closet item on a successful generation) and the suite stayed
 * GREEN. So the invariant "a try-on is evidence, not ownership" was documented,
 * asserted, and unenforced.
 *
 * This is the enforcing version: an ALLOWLIST. Every module a VTO surface
 * imports is listed here, so ANY new dependency -- a Closet writer, a purchase
 * recorder, a style-signal emitter, or something nobody has written yet --
 * fails this test until a person deliberately adds it and says why.
 */
const VTO_ALLOWED_IMPORTS = {
  'services/vto/vtoRequestStore.ts': [
    '../../types/vto', '../actorContext', './vtoClient', './vtoEligibility',
    './vtoFailures', './vtoPersonInput', './vtoTelemetry',
  ],
  'services/vto/vtoClient.ts': [
    '../../types/vto', '../authenticatedFunctionSession', '../supabaseClient', './vtoFailures',
  ],
  // RP-107. `./vtoMediaCache` is a deliberate new dependency and it is the
  // NARROWEST one that closes the orphan: VTO's derivatives are moved into a
  // cache directory VTO alone writes to, so a startup sweep can delete what a
  // crashed process left behind WITHOUT being able to name a photo-library
  // original, Closet media, or another feature's manipulator output. It adds
  // no network client, no store, and no persistence -- a try-on is still
  // evidence, not ownership.
  'services/vto/vtoPersonInput.ts': [
    '../../types/vto', '../privacyImageUpload', './vtoMediaCache', 'expo-image-picker',
    // VTO 2.1 Phase B: pure FRAME checks (pixel size / aspect) on the picker's
    // own measurements; no pixel decoding, no model call, nothing about the body.
    './vtoPhotoQuality',
  ],
  'services/vto/vtoPhotoQuality.ts': [],
  // Enrolled in its own right rather than merely reachable: this is the module
  // that holds a filesystem capability, so it is exactly the one the allowlist
  // and the forbidden-call scan below must cover. `expo-file-system/legacy` is
  // named here on purpose (the same reason vtoResultExport.ts names it), and
  // `expo-crypto` supplies unguessable derivative names that carry no
  // information about the source image.
  'services/vto/vtoMediaCache.ts': [
    'expo-crypto', 'expo-file-system/legacy',
  ],
  // THIRD-PARTY AI CONSENT. The hook reads the customer's consent through
  // hasVtoConsent (a synchronous cache read) and hands the store a proof of it
  // in the same call that starts the generation. That module is enrolled below
  // and imports only the shared consent service. The hook itself still touches
  // no storage and no network client.
  'hooks/useVirtualTryOn.ts': [
    // Build35: canonical actor epoch rejects a late private photo picker.
    '../services/actorScope',
    '../services/vto/vtoConsent', '../services/vto/vtoPersonInput',
    '../services/vto/vtoRequestStore', '../types/vto', 'react',
    // VTO 2.1 Phase B: reads the default-OFF photoQuality switch (no write).
    '../services/vto/vtoFeatureControl',
  ],
  // Build35 owned input is read-only. These imports resolve existing Closet
  // identity/media; generation still reaches only the existing governed client.
  'services/vto/vtoOwnedGarment.ts': [
    '../supabaseClient', '../actorScope', '../closet/closetSyncStore',
    './vtoEligibility', '../../types/vto', '../closetItemProjection',
  ],
  'app/closet/try-on.tsx': [
    'react', 'react-native', 'expo-router', '../../components/luxury',
    '../../components/vto/TryItOnEntry', '../../contexts/AuthSessionContext',
    '../../hooks/useVtoAvailability',
    '../../services/actorScope', '../../services/closetLibrary',
    '../../services/closetItemProjection', '../../services/vto/vtoOwnedGarment',
    '../../services/navigationExit', '../../constants/theme', '../../types/vto',
  ],
  'components/vto/VirtualTryOnSheet.tsx': [
    '../../constants/theme', '../../hooks/useReducedMotion', '../../hooks/useVirtualTryOn',
    '../../services/haptics', '../../services/kplus/kplusTelemetry',
    // CONVERGENCE #276 + #277. The UX lane added staged progress copy, a
    // silhouette guide, an explicit Save-to-Dressing-Room affordance and a
    // retailer link-out. Each is listed deliberately:
    //   openExternalUrl      -- opens the retailer page the garment came from.
    //                           A link-out is not an acquisition.
    //   vtoProgressStages    -- pure copy/timing derivation over types/vto.
    //   VtoSaveToDressingRoom-- the ONLY durable path, and it is user-initiated
    //                           and Dressing-Room-scoped. A Dressing Room is not
    //                           the Closet: this is still evidence, not ownership.
    //   VtoSilhouetteGuide   -- presentational SVG overlay.
    '../../services/openExternalUrl',
    '../../services/responsiveLayout',
    // POST-KIMI DECISION LOOP. Pure result identity/action/retry policy; it
    // imports only types/vto and acquires no persistence or ownership power.
    '../../services/vto/vtoDecisionLoop',
    '../../services/vto/vtoProgressStages',
    // VTO 2.1 Phase B: frame-check refusal copy (pure strings).
    '../../services/vto/vtoPhotoQuality',
    '../../services/vto/vtoTelemetry',
    '../../types/vto', '../luxury',
    './VtoSaveToDressingRoom', './VtoSilhouetteGuide',
    // B42 VAL-02: reports a finished result through the existing content_reports
    // channel. Identifiers, a reason and a note only; it writes no ownership state,
    // starts no generation, and is enrolled below in its own right.
    './VtoReportResult',
    // P3-C LIVE VTO INTEGRATION. The sheet gains a second visualization MODE,
    // not a second entry point or a second generative path. Each of these is
    // read-only with respect to ownership: the capability router and the
    // garment eligibility check are pure decisions, the session hook speaks
    // only the high-level native contract, and the three components are
    // presentation. All of them are enrolled in this allowlist in their own
    // right below, so they are guarded rather than merely reachable.
    '../../hooks/useVtoLiveSession',
    '../../services/vto/vtoLiveCapability',
    '../../services/vto/vtoLiveGarment',
    './VtoLiveErrorBoundary', './VtoLivePanel', './VtoModeSelector',
    // THIRD-PARTY AI CONSENT. The photo leaves the device for an external AI
    // service, so the sheet asks first. VtoConsentStep is the presentational
    // disclosure, rendered INSIDE the sheet (never a second Modal), and
    // vtoConsent holds the single source of the wording plus the grant/check
    // wrappers. Neither writes ownership state, and the consent record itself
    // lives in the shared services/thirdPartyAiConsent -- deliberately NOT
    // enrolled here, because the forbidden-call scan below bans device storage
    // in every VTO file.
    '../../services/vto/vtoConsent', './VtoConsentStep',
    // VTO EVOLUTION 2.0 OUTFIT. The sheet gains an optional second (bottom)
    // garment in the SAME single governed request -- not a second sheet, not a
    // second generative path. useVtoOutfit is inert unless the build flag AND
    // the remote outfit row are both on; VtoOutfitTray is presentation. Both
    // are enrolled below in their own right.
    '../../hooks/useVtoOutfit', './VtoOutfitTray',
    'react', 'react-native',
    // B34-AND-UI-001 (Build 34 Android final hostile audit). Android draws the
    // sheet's Modal edge-to-edge, so its bottom action row needs the bottom
    // safe-area inset to clear the navigation bar. This is the app-wide inset
    // authority (one SafeAreaProvider in app/_layout.tsx); it reads layout
    // insets only and has no network, storage, or ownership capability.
    'react-native-safe-area-context',
  ],
  'components/vto/TryItOnEntry.tsx': [
    '../../constants/theme', '../../hooks/useVtoAvailability',
    // P3-C: the capability router is asked ONCE, here, and handed to the sheet.
    // The entry point itself is unchanged -- still one Try It On, still gated
    // by the same availability/K+ answer as before.
    '../../hooks/useVtoLiveCapability',
    '../../services/haptics',
    '../../types/vto', '../kplus/KPlusGate',
    // BUILD 35 ELISE CONTEXTUAL VTO. The sheet, its collapsed state and the
    // minimized pill moved to the shared launch host so a second entry point
    // could use the SAME lifecycle. The entry lost four imports
    // (useVtoSessionStatus, vtoTelemetry, VirtualTryOnSheet, VtoMinimizedPill)
    // and gained this one; it acquired no new capability.
    './VtoLaunchHost',
    // BUILD 35 CUSTOMER ACTIVATION. The entry renders what the pure discovery
    // model decides, records awareness history through vtoAwareness (which
    // holds no device storage itself), and may show the inline first-use cue.
    // None of the four can start a request, open a photo chooser, or write
    // ownership state; all four are enrolled in their own right below.
    '../../hooks/useVtoAwareness',
    '../../services/vto/vtoAwareness', '../../services/vto/vtoDiscovery',
    './VtoFirstUseCue',
    // BUILD 35 DESIGN POLISH. The control now carries the one canonical Try It
    // On glyph (the icon registry already enrolled with the icon test suite as
    // its authority). The registry renders SVG marks only: no network, no
    // storage, no ownership -- and the VTO-NC-010 forbidden-call scan below
    // applies to this surface unchanged.
    '../icons/kscan',
    'react', 'react-native',
  ],

  // ── BUILD 35 ELISE CONTEXTUAL VTO ────────────────────────────────────────
  // Enrolled for the reason every surface here is: a module this control does
  // not name is a module it does not guard, and enrolment subjects each of them
  // to the forbidden-call scan below.
  //   VtoLaunchHost         -- the lifecycle extracted from TryItOnEntry: sheet
  //                            visibility, collapse, the single sheet mount, the
  //                            pill. Exactly the imports that moved with it.
  //   EliseVtoOffer         -- the app-owned conversational offer. It resolves
  //                            an opaque device-local id, asks the SAME
  //                            availability hook and K+ gate as the product
  //                            control, and mounts the same host. It cannot
  //                            start a request or choose a photo.
  //   eliseVtoOffer         -- PURE. The block contract and the one-garment
  //                            selection policy. No imports at all.
  //   eliseVtoUploadSource  -- the bridge to the device-local candidate. It
  //                            READS the candidate store and the candidate's
  //                            own file, and writes neither: the forbidden-call
  //                            scan below is what keeps "a try-on is not an
  //                            acquisition" true of it.
  // NOT enrolled, deliberately: services/style-chat/eliseVtoOfferBindings.ts.
  // It is the one module that persists the opaque-id binding on the device, so
  // it holds device storage by design -- the same reason
  // services/featureAwareness and services/thirdPartyAiConsent are shared
  // services rather than VTO files.
  'components/vto/VtoLaunchHost.tsx': [
    '../../hooks/useVtoAwareness', '../../hooks/useVtoSessionStatus',
    '../../services/haptics', '../../services/vto/vtoAwareness',
    '../../services/vto/vtoLiveCapability', '../../services/vto/vtoTelemetry',
    '../../types/vto', './VirtualTryOnSheet', './VtoMinimizedPill', 'react',
  ],
  'components/style-chat/EliseVtoOffer.tsx': [
    '../../constants/theme', '../../contexts/AuthSessionContext',
    '../../hooks/useVtoAvailability', '../../hooks/useVtoAwareness',
    '../../services/haptics', '../../services/style-chat/eliseVtoOffer',
    '../../services/style-chat/eliseVtoUploadSource',
    '../../services/vto/vtoDiscovery', '../../services/vto/vtoTelemetry',
    '../../types/vto', '../icons/kscan', '../kplus/KPlusGate',
    '../vto/VtoLaunchHost', 'react', 'react-native',
  ],
  'services/style-chat/eliseVtoOffer.ts': [],
  'services/style-chat/eliseVtoUploadSource.ts': [
    '../../constants/featureFlags', '../../types/closetCandidate', '../../types/vto',
    '../actorContext', '../actorScope', '../closetCandidateLibrary',
    '../vto/vtoEligibility', '../vto/vtoFeatureControl',
    './eliseFashionContextV2', './eliseVtoOffer', './eliseVtoOfferBindings',
    'expo-crypto', 'expo-file-system/legacy',
  ],

  // ── BUILD 35 CUSTOMER ACTIVATION (awareness is presentation) ──────────────
  // Enrolled for the reason every surface here is: a module this control does
  // not name is a module it does not guard, and enrolment subjects each of them
  // to the forbidden-call scan below.
  //   vtoDiscovery     -- PURE. No imports at all: every awareness decision is a
  //                       function of inputs other authorities already resolved.
  //   vtoAwareness     -- history, session memory and modal blockers. The
  //                       persisted history lives in the shared
  //                       services/featureAwareness (not enrolled, for the same
  //                       reason services/thirdPartyAiConsent is not: device
  //                       storage is banned in every VTO file).
  //   useVtoAwareness  -- gathers the model's inputs from the existing
  //                       authorities. expo-router supplies screen focus only.
  //                       Nothing it imports can pick a photo, reach a camera,
  //                       or call the try-on client.
  //   VtoFirstUseCue   -- presentational inline cue.
  'services/vto/vtoDiscovery.ts': [],
  'services/vto/vtoAwareness.ts': [
    '../actorContext', '../featureAwareness', './vtoDiscovery', './vtoTelemetry',
  ],
  'hooks/useVtoAwareness.ts': [
    '../constants/featureFlags', '../contexts/AuthSessionContext',
    '../services/vto/vtoAwareness', '../services/vto/vtoDiscovery',
    '../services/vto/vtoFeatureControl', '../types/entitlements',
    './useKPlusCommerce', './useKPlusEntitlement', './useVtoSessionStatus',
    'expo-router', 'react', 'react-native',
  ],
  'components/vto/VtoFirstUseCue.tsx': [
    '../../constants/theme', '../../hooks/useVtoAwareness', '../../services/haptics',
    '../../services/vto/vtoDiscovery',
    // BUILD 35 DESIGN POLISH. The cue carries the same canonical Try It On
    // glyph as the control it points at (see the TryItOnEntry enrolment
    // above): presentation only, no new capability.
    '../icons/kscan',
    'react', 'react-native',
  ],

  // CONVERGENCE #276 + #277. The UX lane introduced six NEW VTO surfaces. They
  // are enrolled here rather than left outside the allowlist, because a module
  // this control does not name is a module it does not guard -- which is the
  // exact failure mode (a denylist that forgot a file) that VTO-NC-010 was
  // written to end. Enrolling them also subjects them to the forbidden-call
  // scan below.
  'components/vto/VtoSaveToDressingRoom.tsx': [
    '../../constants/theme', '../../services/haptics',
    '../../services/vto/vtoResultExport', '../../services/vto/vtoTelemetry',
    '../../types/vto', '../AddScanToDressingRoomModal', '../luxury',
    'react', 'react-native',
  ],
  'components/vto/VtoSilhouetteGuide.tsx': [
    '../../constants/theme', 'react', 'react-native', 'react-native-svg',
  ],
  'components/vto/VtoMinimizedPill.tsx': [
    '../../constants/theme', '../../services/vto/vtoProgressStages',
    'react', 'react-native',
  ],
  'services/vto/vtoProgressStages.ts': [
    '../../types/vto',
  ],
  // The one module allowed to touch the filesystem, and only to materialise a
  // cache file the user explicitly asked to save. It never exports the person
  // photo, and discardVtoResultExport removes the file if the save is
  // abandoned. `expo-file-system/legacy` is therefore named here on purpose.
  'services/vto/vtoResultExport.ts': [
    'expo-file-system/legacy',
  ],
  'hooks/useVtoSessionStatus.ts': [
    '../services/vto/vtoRequestStore', 'react',
  ],

  // THIRD-PARTY AI CONSENT. Enrolled in their own right, for the same reason as
  // every surface above: a module this control does not name is a module it does
  // not guard, and enrolling them subjects both to the forbidden-call scan below.
  //   vtoConsent      -- pure: the wording, the provider disclosures, and thin
  //                      wrappers over the shared consent service. Its ONLY
  //                      import is that service.
  //   VtoConsentStep  -- presentational disclosure. openExternalUrl opens the
  //                      Privacy Policy through the shared https-only guard.
  'services/vto/vtoConsent.ts': [
    '../thirdPartyAiConsent',
  ],
  'components/vto/VtoReportResult.tsx': [
    '../../constants/theme', '../../contexts/AiOutputReportingContext', 'react', 'react-native',
  ],
  'components/vto/VtoConsentStep.tsx': [
    '../../constants/theme', '../../services/openExternalUrl',
    '../../services/vto/vtoConsent', '../luxury', 'react', 'react-native',
  ],

  // ── P3-C LIVE VTO (feature-gated, default OFF) ────────────────────────────
  // Enrolled for the same reason the #276/#277 surfaces were: a module this
  // control does not name is a module it does not guard. Enrolling them also
  // subjects every one of them to the forbidden-call scan below, which is what
  // makes "Live writes no ownership state either" a checked claim rather than
  // an assurance.
  'types/vtoLive.ts': [],
  'services/vto/vtoLiveCapability.ts': [
    './liveVtoNativeModule',
  ],
  'services/vto/vtoLiveGarment.ts': [
    '../../types/vto', '../../types/vtoLive', './vtoEligibility',
    // resolveLiveGarment (the governed product->Live-asset resolver, added
    // to close docs/vto-live-bridge-contract.md §13.5) looks up the
    // governed asset registry -- data only (assetKey/assetId/assetVersion/
    // productRef/eligibility), no network, no storage, no ownership write.
    './vtoLiveGarmentRegistry',
  ],
  // The governed Live asset registry itself: hand-declared identity data
  // for the two real bundled Phase-4 fixtures, plus one pure lookup
  // function. Zero imports of its own (see the file header for why its
  // entries are re-declared rather than cross-imported from
  // vto-phase4-pipeline/), so this is an empty allowlist, not an omission.
  'services/vto/vtoLiveGarmentRegistry.ts': [],
  'services/vto/liveVtoNativeModule.ts': [
    '../../constants/featureFlags', '../../types/vtoLive', 'react-native',
  ],
  'services/vto/vtoLiveSession.ts': [
    '../../types/vtoLive', './liveVtoNativeModule',
  ],
  'services/vto/vtoLiveHarness.ts': [
    '../../constants/featureFlags', '../../types/vtoLive',
    './liveVtoNativeModule', './vtoLiveCapability',
  ],
  // The Live -> Photoreal bridge. It imports the SAME privacy sanitizer the
  // photo picker uses and nothing resembling a network client: the generation
  // itself runs through the existing store/client/Edge Function, untouched.
  'services/vto/vtoPhotorealHandoff.ts': [
    '../../types/vto', '../../types/vtoLive', '../privacyImageUpload',
    './vtoLiveHarness', './vtoPersonInput',
  ],
  'services/vto/vtoLiveCameraPermission.ts': [
    './vtoLiveCapability',
  ],
  'hooks/useVtoLiveCapability.ts': [
    '../constants/featureFlags', '../services/vto/liveVtoNativeModule',
    '../services/vto/vtoLiveCameraPermission', '../services/vto/vtoLiveCapability',
    '../services/vto/vtoLiveGarment', '../services/vto/vtoLiveHarness',
    '../types/vto', 'react', 'react-native',
  ],
  // `../services/cameraOwnership` is a deliberate new dependency: a pure
  // in-memory record of which surface (Scanner or Live) holds the device camera,
  // so Live never starts under a mounted Scanner camera and a Scanner camera
  // mounting ends Live. It opens no camera, stores nothing and reaches no network.
  'hooks/useVtoLiveSession.ts': [
    '../services/cameraOwnership', '../services/vto/liveVtoNativeModule', '../services/vto/vtoLiveCameraPermission',
    '../services/vto/vtoLiveHarness', '../services/vto/vtoLiveSession',
    '../services/vto/vtoPhotorealHandoff', '../types/vto', '../types/vtoLive',
    'react', 'react-native',
  ],
  'components/vto/VtoModeSelector.tsx': [
    '../../constants/theme', '../../services/haptics', '../../types/vtoLive',
    'react', 'react-native',
  ],
  'components/vto/VtoLivePanel.tsx': [
    '../../constants/theme', '../../services/vto/vtoLiveSession',
    '../../types/vtoLive', './VtoLiveNativeView', '../luxury', 'react', 'react-native',
  ],
  // Mounts the EXISTING Live native view and nothing else: no data props, no
  // per-frame callback, no network, storage or ownership. It resolves the view
  // lazily through expo-modules-core's own optional lookup, exactly as the
  // module adapter does for the module.
  'components/vto/VtoLiveNativeView.tsx': [
    '../../constants/featureFlags', 'react', 'react-native',
  ],
  // PURE bookkeeping, no imports at all. Enrolled so the forbidden-call scan covers it.
  'services/cameraOwnership.ts': [],
  'components/vto/VtoLiveErrorBoundary.tsx': [
    'react',
  ],
  // VTO EVOLUTION 2.0 -- outfit selection and the in-memory Studio session.
  // None of these may persist anything, reach a network client, or call the
  // transport: outfit generation is the SAME startVtoGeneration call with one
  // extra garment, and the Studio session lives in memory only (no person
  // photo is written anywhere; looks die with the session, the actor or the
  // TTL). The owned-bottom reader reuses the existing actor-scoped Closet
  // loader and owned launch resolver read-only, exactly like app/closet/try-on.
  'services/vto/vtoOutfitSelection.ts': ['../../types/vto', './vtoEligibility'],
  'services/vto/vtoStudioSession.ts': ['../../types/vto', './vtoOutfitSelection'],
  // VTO EVOLUTION 2.1 -- look composition (Outfit Transfer / Wardrobe Gap /
  // Replacement core). PURE: it validates and labels a selection, it never
  // starts a generation, reads storage or calls a model.
  'services/vto/vtoLookComposition.ts': ['../../types/vto', './vtoEligibility', './vtoOutfitSelection'],
  // Outfit Transfer candidates. Receives Scanner detection candidates only --
  // never the inspiration photo -- and offers Closet / verified commerce garments.
  'services/vto/vtoInspiration.ts': ['../../types/vto', './vtoEligibility', './vtoLookComposition', './vtoOutfitSelection'],
  // Garment Replacement: closed intent contract + before/after proposal. It
  // never generates; applying is setVtoStudioActiveSelection, restoring is
  // revertVtoStudioToOriginal. The inspiration import is type-only.
  'services/vto/vtoReplacement.ts': ['../../types/vto', './vtoInspiration', './vtoOutfitSelection'],
  // Wardrobe Gap: reads the server's Complete the Look structure and composes
  // at most three looks around the purchase. Generates nothing.
  'services/vto/vtoWardrobeGap.ts': ['../../types/vto', './vtoLookComposition', './vtoOutfitSelection'],
  // Elise result-aware styling: METADATA ONLY (never the generated image) and
  // the 2.1 entry readiness table. Both imports are type-only.
  'services/vto/vtoResultStyling.ts': ['./vtoFeatureControl', './vtoStudioSession'],
  'services/vto/vtoStudioSessionStore.ts': [
    '../../types/vto', '../actorScope', './vtoOutfitSelection', './vtoStudioSession',
  ],
  'hooks/useVtoOutfitGates.ts': [
    '../constants/featureFlags', '../services/vto/vtoEligibility',
    '../services/vto/vtoFeatureControl', '../services/vto/vtoOutfitSelection', 'react',
  ],
  'hooks/useVtoOutfit.ts': [
    '../services/actorScope', '../services/closetItemProjection', '../services/closetLibrary',
    '../services/vto/vtoOutfitSelection', '../services/vto/vtoOwnedGarment',
    // Read-only subscription to the same store useVirtualTryOn reads, to land
    // a finished look in the Studio session. It never starts a generation.
    '../services/vto/vtoRequestStore',
    '../services/vto/vtoStudioSession', '../services/vto/vtoStudioSessionStore',
    '../types/vto', './useVtoOutfitGates', 'react',
  ],
  'components/vto/VtoOutfitTray.tsx': [
    '../../constants/theme', '../../hooks/useVtoOutfit', '../../services/vto/vtoOutfitSelection',
    '../../types/vto', 'react', 'react-native',
  ],
  'components/vto/VtoLookCompare.tsx': [
    '../../constants/theme', '../../services/openExternalUrl', '../../services/vto/vtoOutfitSelection',
    '../../services/vto/vtoStudioSession', '../../services/vto/vtoStudioSessionStore',
    '../luxury', 'react', 'react-native',
  ],
  'components/vto/VtoStudioLooks.tsx': [
    '../../constants/theme', '../../hooks/useVtoOutfitGates', '../../services/vto/vtoOutfitSelection',
    './VtoLookCompare', 'react', 'react-native',
    // VTO 2.1 "Style with Elise": the metadata-only draft (vtoResultStyling), an
    // in-memory actor-bound composer seed (never sent, never a deep link), the
    // actor key that binds it, and navigation to the existing Elise route.
    '../../services/actorScope', '../../services/style-chat/eliseComposerSeed',
    '../../services/vto/vtoResultStyling', '../../services/vto/vtoStudioSession', 'expo-router',
    // Studio -> Dressing Room reuses the ONE quarantined explicit save component
    // (VtoLookCompare stays persistence-free; it only renders the slot).
    './VtoSaveToDressingRoom', '../../types/vto',
  ],
  // VTO 2.1 Outfit Transfer (Recreate this look). Closet reads go through the
  // same actor-scoped loader/resolver as the 2.0 tray; commerce is READ from the
  // Scanner's own cards via the result shelf's mapper and destination rule; the
  // try-on goes through the standard TryItOnEntry. No network or store writes
  // beyond the in-memory Studio session.
  // VTO 2.1 closeout repair B: `../services/vto/vtoClosetGrowth` is the
  // in-memory, success-only availability epoch (no I/O); a committed Closet add
  // made from a growth action re-runs the SAME read-only load once.
  'hooks/useVtoLookSources.ts': [
    '../services/actorScope', '../services/closetItemProjection', '../services/closetLibrary',
    '../services/vto/vtoClosetGrowth',
    '../services/vto/vtoOutfitSelection', '../services/vto/vtoOwnedGarment', '../types/vto', 'react',
  ],
  'components/vto/VtoOutfitTransferEntry.tsx': [
    '../../constants/featureFlags', '../../constants/theme', '../../hooks/useVtoOutfitGates',
    '../../services/multiItemCommerce', '../../services/outfitConfirmation/outfitDetectionBridge',
    '../../services/vto/vtoOutfitSelection', './VtoOutfitTransferPanel', 'react', 'react-native',
  ],
  'components/vto/VtoOutfitTransferPanel.tsx': [
    '../../constants/theme', '../../hooks/useVtoLookSources', '../../hooks/useVtoOutfitGates',
    '../../services/commerceDestination', '../../services/multiItemCommerce', '../../services/openExternalUrl',
    '../../services/outfitConfirmation/outfitDetectionBridge', '../../services/vto/vtoInspiration',
    '../../services/vto/vtoLookComposition', '../../services/vto/vtoOutfitSelection',
    '../../services/vto/vtoStudioSessionStore', '../../types/vto', '../luxury', '../scan-results/types',
    './TryItOnEntry', 'react', 'react-native',
  ],
  // Studio entries for mounted 2.1 journeys: navigation to existing routes only.
  // VTO 2.1 Closet growth: `./VtoStudioClosetGrowth` renders an optional
  // invitation to add owned clothing through the EXISTING Library intake.
  // It reads the Closet (owned options) and navigates; it writes nothing.
  'components/vto/VtoStudio21Entries.tsx': [
    '../../constants/theme', '../../hooks/useVtoOutfitGates', '../../services/vto/vtoOutfitSelection',
    '../../services/vto/vtoResultStyling', '../../services/vto/vtoStudioSessionStore', '../luxury',
    './VtoStudioClosetGrowth', 'expo-router', 'react', 'react-native',
  ],
  // ── VTO 2.1: Wardrobe Gap, Replacement and Closet growth through Elise ──
  // "Style with my wardrobe": records an actor- and conversation-bound product
  // handoff in memory and navigates to Elise. Sends nothing, writes nothing.
  'components/vto/StyleWithMyWardrobeEntry.tsx': [
    '../../constants/theme', '../../contexts/AuthSessionContext', '../../hooks/useVtoOutfitGates',
    '../../services/actorScope', '../../services/style-chat/eliseProductStylingHandoff',
    '../../services/vto/vtoOutfitSelection', '../../services/vto/vtoResultStyling', '../../types/vto',
    'expo-router', 'react', 'react-native',
  ],
  // Navigation to the existing Library intake only. `../../services/actorScope`
  // (repair B) records WHICH actor left, so only that actor's committed add
  // refreshes the originating screen.
  'components/vto/VtoClosetGrowthPrompt.tsx': [
    '../../constants/featureFlags', '../../constants/theme', '../../services/actorScope',
    '../../services/vto/vtoClosetGrowth',
    'expo-router', 'react', 'react-native',
  ],
  // Reads owned options (count only) through the existing read-only hook.
  'components/vto/VtoStudioClosetGrowth.tsx': [
    '../../hooks/useVtoLookSources', '../../hooks/useVtoOutfitGates', '../../services/vto/vtoOutfitSelection',
    '../../services/vto/vtoResultStyling', './VtoClosetGrowthPrompt', 'react',
  ],
  'services/vto/vtoClosetGrowth.ts': [],
  // READ-ONLY join of server Closet ids to this actor's Closet: the same three
  // readers useVtoLookSources/vtoOwnedGarment already use (closetLibrary load,
  // closetSyncStore list, owned-garment resolver). No writer is called.
  'services/vto/vtoClosetServerResolver.ts': [
    '../../types/vto', '../actorScope', '../closet/closetSyncStore', '../closetItemProjection',
    '../closetLibrary', './vtoOwnedGarment',
  ],
  'services/vto/vtoEliseReplacement.ts': ['./vtoReplacement', './vtoStudioSession'],
  'services/vto/vtoEliseWardrobeGap.ts': [
    '../../types/vto', './vtoCommerceGarment', './vtoLookComposition', './vtoWardrobeGap',
  ],
  'services/vto/vtoEliseConversation.ts': [
    '../style-chat/eliseProductStylingHandoff', '../style-chat/styleChatHandoffContext',
    './vtoEliseReplacement', './vtoEliseWardrobeGap', './vtoStudioSession',
  ],
};

/**
 * The two lazy requires the allowlist's `from '...'` scan cannot see.
 *
 * Both are deliberate and both are load-bearing: `requireOptionalNativeModule`
 * is what makes a MISSING Live native module a null rather than a throw, and
 * expo-camera is required inside a function so the AI-Photo-only path never
 * pulls the camera module into its bundle. Pinning them here means the set of
 * dynamically-required modules is guarded to exactly the same standard as the
 * static one, rather than being a hole in it.
 */
const VTO_ALLOWED_LAZY_REQUIRES = {
  'services/vto/liveVtoNativeModule.ts': ['expo-modules-core'],
  'services/vto/vtoLiveCameraPermission.ts': ['expo-camera'],
  // The Live native VIEW lookup, lazy for the same reason as the module lookup
  // above: importing the panel must not touch native code.
  'components/vto/VtoLiveNativeView.tsx': ['expo-modules-core'],
};

/**
 * VTO-HA-005. Both scans below used to accept ONLY single-quoted literals:
 * `/from\s+'([^']+)'/` and `/require\(\s*'([^']+)'/`. Five other ways of
 * acquiring a dependency were therefore invisible to the control -- a double
 * quote, a backtick, `import()`, and a computed specifier all passed a module
 * straight through an allowlist that reported it as unchanged. A guard that a
 * different quote character defeats is not a guard, and this one is what stands
 * between a VTO surface and a Closet writer.
 *
 * The specifier matchers below accept all three quotings for both `require()`
 * and dynamic `import()`, and a separate assertion refuses a NON-LITERAL
 * argument outright: a computed specifier cannot be checked against an
 * allowlist at all, so it is not allowed to exist in an enrolled module.
 */
const SPECIFIER = String.raw`\s*(?:'([^']+)'|"([^"]+)"|\`([^\`]+)\`)\s*`;
const STATIC_IMPORT_RE = new RegExp(String.raw`from${SPECIFIER}`, 'g');
const DYNAMIC_IMPORT_RE = new RegExp(String.raw`(?:require|import)\(${SPECIFIER}\)`, 'g');
/** `require(` / `import(` whose argument is not a plain string literal. */
const NON_LITERAL_IMPORT_RE = new RegExp(String.raw`(?:require|import)\(\s*(?!['"\`])[^)]`, 'g');

/** All specifiers a matcher found, from whichever quote group matched. */
function specifiers(source, regex) {
  return [
    ...new Set(
      [...source.matchAll(regex)].map((m) => m[1] ?? m[2] ?? m[3]).filter(Boolean),
    ),
  ].sort();
}

test('VTO-NC-010: no VTO surface may acquire a dependency nobody approved', () => {
  for (const [file, allowed] of Object.entries(VTO_ALLOWED_IMPORTS)) {
    // Comments are stripped first. They were not before, because the scan only
    // saw single quotes and prose rarely uses them; broadening to double quotes
    // and backticks made an ordinary sentence like `a different question from
    // "a new request started"` read as an import. A comment is not a dependency.
    const imported = specifiers(code(file), STATIC_IMPORT_RE);
    assert.deepEqual(
      imported,
      [...allowed].sort(),
      `${file} imports changed. A try-on is evidence, not ownership: if this is a `
        + 'deliberate new dependency, add it here and say why in the commit.',
    );
  }
});

test('VTO-NC-010: a lazily-required module is guarded exactly like a static import', () => {
  // Every VTO module in the allowlist is scanned, not just the two expected to
  // have requires -- so a NEW lazy require smuggled into any of them fails
  // here instead of slipping past the static-import scan above. Since
  // VTO-HA-005 this covers dynamic import() and every quoting style, not only
  // a single-quoted require().
  for (const file of Object.keys(VTO_ALLOWED_IMPORTS)) {
    const required = specifiers(code(file), DYNAMIC_IMPORT_RE);
    const allowed = [...(VTO_ALLOWED_LAZY_REQUIRES[file] ?? [])].sort();
    assert.deepEqual(
      required,
      allowed,
      `${file} changed which modules it requires lazily. A lazy require is still `
        + 'a dependency: add it to VTO_ALLOWED_LAZY_REQUIRES and say why.',
    );
  }
});

test('VTO-HA-005: an enrolled VTO module may not compute a module specifier', () => {
  // `require(name)` cannot be checked against an allowlist, so the allowlist
  // has to refuse it rather than silently report the module as clean.
  for (const file of Object.keys(VTO_ALLOWED_IMPORTS)) {
    const offenders = [...code(file).matchAll(NON_LITERAL_IMPORT_RE)].map((m) => m[0]);
    assert.deepEqual(
      offenders,
      [],
      `${file} builds a module specifier at runtime. A computed specifier is a `
        + 'dependency this control cannot see; use a string literal.',
    );
  }
});

test('VTO-HA-005 NEGATIVE CONTROL: every dependency-acquisition form is now seen', () => {
  // The guard is only as good as its matchers, so the matchers are themselves
  // exercised against the exact evasions that used to work.
  const evasions = {
    "single quote require": ["const m = require('sneaky');", 'sneaky'],
    'double quote require': ['const m = require("sneaky");', 'sneaky'],
    'backtick require': ['const m = require(`sneaky`);', 'sneaky'],
    'padded double quote': ['const m = require(  "sneaky"  );', 'sneaky'],
    'dynamic import': ["const m = await import('sneaky');", 'sneaky'],
  };
  for (const [label, [source, expected]] of Object.entries(evasions)) {
    assert.deepEqual(
      specifiers(source, DYNAMIC_IMPORT_RE),
      [expected],
      `${label} evades the lazy-dependency scan.`,
    );
  }
  for (const [label, source] of Object.entries({
    'double quote import': 'import x from "sneaky";',
    'backtick re-export': 'export * from `sneaky`;',
  })) {
    assert.deepEqual(specifiers(source, STATIC_IMPORT_RE), ['sneaky'], `${label} evades the static scan.`);
  }
  // And a computed specifier is caught by shape, since it cannot be resolved.
  assert.equal([...'const m = require(name);'.matchAll(NON_LITERAL_IMPORT_RE)].length, 1);
  assert.equal([..."const m = require('ok');".matchAll(NON_LITERAL_IMPORT_RE)].length, 0);
});

test('VTO-NC-010: a successful generation reaches no ownership or persistence call', () => {
  // The import allowlist above is the structural guard. This is the call-shape
  // one, so a write smuggled in through an already-allowed module (or through a
  // global) is caught too.
  const forbiddenCalls = [
    /addClosetItem/, /markOwned/, /setOwned/, /promoteToCloset/, /saveToCloset/,
    /recordPurchase/, /saveLook/, /createLook/, /upsertStyleObject/,
    /recordStyleMemory/, /AsyncStorage/, /\.from\(\s*['"]user_closet_items/,
    /\.from\(\s*['"]saved_scans/, /\.storage\s*\./,
  ];
  for (const file of Object.keys(VTO_ALLOWED_IMPORTS)) {
    const source = read(file);
    // Owned VTO requires a canonical Closet SELECT. Permit exactly that new
    // reader while explicitly rejecting writes; all other surfaces retain
    // the existing blanket Closet-table ban.
    const ownedReader = file === 'services/vto/vtoOwnedGarment.ts';
    if (ownedReader) {
      assert.ok(/\.from\('user_closet_items'\)\s*\.select\(/.test(source));
      assert.ok(!/\.(?:insert|upsert|update|delete|rpc)\s*\(/.test(source), 'owned VTO resolution must remain read-only');
    }
    for (const pattern of forbiddenCalls) {
      if (ownedReader && pattern.source.includes('user_closet_items')) continue;
      assert.ok(
        !pattern.test(source),
        `${file} must not call ${pattern} -- a try-on is not an acquisition`,
      );
    }
  }
});

test('the entry point renders through the shared K+ gate, not a VTO paywall', () => {
  const entry = code('components/vto/TryItOnEntry.tsx');
  assert.ok(entry.includes('KPlusGate'), 'the one shared K+ surface');
  for (const forbidden of ['vto_paid', 'premiumVto', 'isVtoSubscriber', 'vtoProduct']) {
    assert.ok(!entry.includes(forbidden), `must not invent ${forbidden}`);
  }
});

test('no VTO module invents a second entitlement key', () => {
  const files = [
    'services/vto/vtoEligibility.ts',
    'hooks/useVtoAvailability.ts',
    'supabase/functions/vto-generate/vtoEntitlement.ts',
  ];
  for (const file of files) {
    const source = code(file);
    for (const forbidden of ['vto_paid', 'premium_vto', 'isVtoSubscriber', 'vto_entitlement']) {
      assert.ok(!source.includes(forbidden), `${file} must not define ${forbidden}`);
    }
  }
  assert.ok(
    read('supabase/functions/vto-generate/vtoEntitlement.ts').includes("'k_plus'"),
    'the existing K+ key is the authority',
  );
});

test('VTO entitlement authorization cannot reintroduce the legacy direct-table fallback', () => {
  const source = read('supabase/functions/vto-generate/vtoEntitlement.ts');
  assert.doesNotMatch(
    source,
    /user_entitlements/,
    'VTO must ask only the canonical K+ authority, never the legacy entitlement table',
  );
  assert.doesNotMatch(
    source,
    /\brest\s*\(|\.from\(\s*['"]user_entitlements['"]\s*\)/,
    'VTO entitlement authorization must not add a direct table read under another call shape',
  );
  assert.match(source, /call\('kplus_has_active_entitlement'/);
});

// ── Commerce identity integrity (product-integration continuation) ──────────

test('Shop is driven only by the onShop prop, never reconstructed from a result or provider response', () => {
  const sheet = code('components/vto/VirtualTryOnSheet.tsx');
  // The Shop button's onPress must call the injected callback and nothing
  // that reads vto.result, vto.garment.imageUrl, or any provider field to
  // build a destination -- Commerce decided that before VTO ever saw the item.
  const shopBlockMatch = sheet.match(/title="Shop this piece"[\s\S]{0,300}/);
  assert.ok(shopBlockMatch, 'the Shop button must exist');
  const shopBlock = shopBlockMatch[0];
  assert.ok(shopBlock.includes('onShop?.()') || shopBlock.includes('onShop()'));
  for (const forbidden of ['vto.result', 'vto.garment', 'outcome.', 'provider']) {
    assert.ok(!shopBlock.includes(forbidden), `Shop handler must not reference ${forbidden}`);
  }
});

test('TryItOnEntry passes the SAME onShop through to the sheet unmodified', () => {
  const entry = code('components/vto/TryItOnEntry.tsx');
  assert.ok(entry.includes('onShop={onShop}'), 'the destination is Commerce\'s, passed straight through');
});

test('the garment identity (productRef) is what session-photo reattachment keys on, not title or image', () => {
  const hook = code('hooks/useVirtualTryOn.ts');
  assert.ok(hook.includes('garment?.productRef'));
});

// ── Paid-request safety (product-integration continuation) ──────────────────

test('no VTO module wraps generation in a retry/query library', () => {
  for (const file of [
    'services/vto/vtoClient.ts',
    'services/vto/vtoRequestStore.ts',
    'hooks/useVirtualTryOn.ts',
    'components/vto/VirtualTryOnSheet.tsx',
  ]) {
    const source = code(file);
    for (const forbidden of ['react-query', 'useMutation', 'useQuery', 'exponentialBackoff', 'axios-retry']) {
      assert.ok(!source.includes(forbidden), `${file} must not use ${forbidden}`);
    }
  }
});

test('startVtoGeneration and retryVtoGeneration are called only from explicit user callbacks, never a useEffect', () => {
  const hook = read('hooks/useVirtualTryOn.ts');
  // Split into blocks by top-level function boundaries is overkill for a
  // grep-level check; instead assert the two effects present don't call
  // either generation entry point, and that generate/retry ARE useCallback
  // bodies (i.e. invoked on demand, not on mount/update).
  const effectBlocks = hook.match(/use(?:Layout)?Effect\(\(\) => \{[\s\S]*?\n {2}\}, \[[^\]]*\]\);/g) || [];
  assert.ok(effectBlocks.length >= 2, 'expected the reattach and unmount effects');
  for (const block of effectBlocks) {
    assert.ok(!block.includes('startVtoGeneration('), 'an effect must never start a paid generation');
    assert.ok(!block.includes('retryVtoGeneration('), 'an effect must never retry a paid generation');
  }
  assert.ok(/const generate = useCallback\(/.test(hook));
  assert.ok(/const retry = useCallback\(/.test(hook));
});

test('a superseded (not-yet-billed) submission is aborted client-side, not silently resubmitted', () => {
  // startVtoGeneration's own supersede path aborts the PREVIOUS request via
  // the AbortController threaded into vtoClient -- it does not issue a
  // second independent submission behind the first's back.
  const store = code('services/vto/vtoRequestStore.ts');
  assert.ok(store.includes('controller.abort') === false || store.includes('AbortController'));
  assert.ok(store.includes('invalidate()'), 'a new start must invalidate (and abort) any prior one');
});
