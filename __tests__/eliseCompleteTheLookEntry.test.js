// Build 42 — Elise Complete the Look entry chip (shared Android/iOS).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function loadEntry() {
  const output = ts.transpileModule(read('services/style-chat/eliseCompleteTheLookEntry.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', output)((specifier) => {
    throw new Error(`Unexpected eliseCompleteTheLookEntry import: ${specifier}`);
  }, mod, mod.exports);
  return mod.exports;
}

const { COMPLETE_THE_LOOK_PROMPT, shouldOfferCompleteTheLook } = loadEntry();
const base = { enabled: true, handoffSource: 'camera', hasUserMessage: false, composerText: '' };

test('offered only for a fresh conversation opened from a Scanner camera or upload result', () => {
  assert.equal(shouldOfferCompleteTheLook(base), true);
  assert.equal(shouldOfferCompleteTheLook({ ...base, handoffSource: 'upload' }), true);
  for (const source of ['text-scan', null, undefined, '', 'closet']) {
    assert.equal(shouldOfferCompleteTheLook({ ...base, handoffSource: source }), false, String(source));
  }
});

test('flag OFF never offers the chip', () => {
  assert.equal(shouldOfferCompleteTheLook({ ...base, enabled: false }), false);
});

test('gets out of the way once the customer has asked or is typing', () => {
  assert.equal(shouldOfferCompleteTheLook({ ...base, hasUserMessage: true }), false);
  assert.equal(shouldOfferCompleteTheLook({ ...base, composerText: 'what shoes' }), false);
  assert.equal(shouldOfferCompleteTheLook({ ...base, composerText: '   ' }), true);
});

test('the pre-filled request is one the server recognises as Complete the Look', () => {
  // Pinned copy of supabase/functions/stylechat-generate/eliseCompleteTheLook.ts
  // COMPLETE_THE_LOOK_REQUEST (backend authority line). If either side changes,
  // this pin must change with it.
  const SERVER_REQUEST = /\b(complete|finish)\s+(?:(?:the|this|my)\s+)?(look|outfit)\b/i;
  assert.equal(COMPLETE_THE_LOOK_PROMPT, 'Complete the look');
  assert.match(COMPLETE_THE_LOOK_PROMPT, SERVER_REQUEST);
});

test('flag defaults OFF and no EAS profile enables it', () => {
  const flags = read('constants/featureFlags.ts');
  assert.match(
    flags,
    /export const ELISE_COMPLETE_THE_LOOK_V1 =\n {2}process\.env\.EXPO_PUBLIC_ELISE_COMPLETE_THE_LOOK_V1 === 'true';/,
  );
  const eas = JSON.parse(read('eas.json'));
  for (const [name, profile] of Object.entries(eas.build ?? {})) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(profile.env ?? {}, 'EXPO_PUBLIC_ELISE_COMPLETE_THE_LOOK_V1'),
      false,
      `EAS profile ${name} must not set the Complete the Look flag`,
    );
  }
});

test('screen: the chip pre-fills the composer and never sends, stores or calls anything itself', () => {
  const screen = read('app/style-chat/[sessionId].tsx');
  const start = screen.indexOf('const showCompleteTheLook = shouldOfferCompleteTheLook({');
  assert.ok(start > 0, 'chip gate missing');
  const block = screen.slice(start, screen.indexOf(') : null;', start));
  assert.match(block, /enabled: ELISE_COMPLETE_THE_LOOK_V1,/);
  assert.match(block, /handoffSource: handoffContext\?\.source \?\? null,/);
  assert.match(block, /onPress=\{\(\) => setComposerText\(COMPLETE_THE_LOOK_PROMPT\)\}/);
  assert.doesNotMatch(block, /sendMessage|router\.|fetch\(|supabase|AsyncStorage|persist/);
  assert.match(block, /accessibilityRole="button"/);
  assert.match(block, /accessibilityHint=\{ELISE_COMPLETE_THE_LOOK_COPY\.accessibilityHint\}/);
  assert.equal((screen.match(/\{CompleteTheLookChip\}/g) ?? []).length, 1);
});

test('copy is honest about what a tap does', () => {
  const copy = read('constants/elise.ts');
  assert.match(copy, /Nothing is sent until you tap send\./);
});
