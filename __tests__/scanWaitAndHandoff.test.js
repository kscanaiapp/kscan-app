'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Runs the real component with a one-component hook runtime and a hand-driven clock. */
function mountAnalyzingScan(props) {
  const timers = [];
  const state = [];
  const effects = [];
  let cursor;
  const hooks = {
    ...React,
    useState: (initial) => {
      const i = cursor++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (next) => { state[i] = next; }];
    },
    useRef: (initial) => {
      const i = cursor++;
      if (!(i in state)) state[i] = { current: initial };
      return state[i];
    },
    useEffect: (run, deps) => {
      const i = cursor++;
      const old = effects[i];
      if (old && deps.every((d, n) => Object.is(d, old.deps[n]))) return;
      old?.cleanup?.();
      effects[i] = { deps, cleanup: run() };
    },
  };
  const rn = {
    View: 'View', Text: 'Text', Image: 'Image', Pressable: 'Pressable', ActivityIndicator: 'ActivityIndicator',
    StyleSheet: { create: (s) => s }, useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
  const theme = new Proxy({}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : theme) });
  const mod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read('components/scan-room/AnalyzingScan.tsx'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, {
    module: mod, exports: mod.exports, Date, Math,
    setTimeout: (fn, ms) => timers.push({ fn, ms, live: true }),
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].live = false; },
    require: (id) => (id === 'react' ? hooks
      : id === 'react-native' ? rn
        : id.endsWith('theme') ? { LUXURY: theme, RADIUS: theme, SHADOWS: theme, SPACING: theme }
          : { ScanRoomHeader: 'ScanRoomHeader', EmptyStateCard: 'EmptyStateCard', getCenteredHorizontalInset: () => 0 }),
  });
  const text = (node) => (Array.isArray(node) ? node.map(text).join(' ')
    : node?.props ? text(node.props.children) : typeof node === 'string' ? node : '');
  const render = (next = props) => { cursor = 0; return text(mod.exports.AnalyzingScan(next)); };
  return { render, timers };
}

test('a long scan tells the customer it is still running, and never claims a stage or a percentage', () => {
  const { render, timers } = mountAnalyzingScan({ isComplete: false, hasError: false });
  const shown = [render()];
  assert.match(shown[0], /Analyzing your look…/);
  assert.match(shown[0], /10 to 20 seconds/);
  assert.deepEqual(timers.map((t) => t.ms), [10_000, 25_000]);
  for (const timer of timers) { timer.fn(); shown.push(render()); }
  assert.match(shown[1], /Still working/);
  assert.match(shown[2], /longer than usual/);
  for (const line of shown) assert.doesNotMatch(line, /%|step|matching|searching|almost/i);
});

test('the wait messages stop as soon as the result or an error arrives', () => {
  for (const done of [{ isComplete: true, hasError: false }, { isComplete: false, hasError: true }]) {
    const { render, timers } = mountAnalyzingScan({ isComplete: false, hasError: false });
    render();
    render(done);
    assert.deepEqual(timers.slice(0, 2).map((t) => t.live), [false, false]);
  }
});

test('Ask Elise carries the garment the Scanner named, and falls back to its broad group', () => {
  const source = read('app.js');
  const start = source.indexOf('onAskStyleChat={styleChatEnabled');
  const handoff = source.slice(start, source.indexOf("router.push('/style-chat')", start));
  const expression = /category: (.+),\r?\n/.exec(handoff)?.[1];
  const category = (meta) => vm.runInNewContext(expression, { meta });
  assert.equal(category({ category: 'dress', itemType: 'denim skirt' }), 'denim skirt');
  assert.equal(category({ category: 'footwear' }), 'footwear');
  assert.equal(category({}), null);
});

const loadOutfitGenerator = () => {
  const mod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(read('services/free-tier/outfitGenerator.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { module: mod, exports: mod.exports, require: () => ({}) });
  return mod.exports;
};

test('local outfits and dressing rooms sort a garment by the item it names', () => {
  const { bucketForCategory } = loadOutfitGenerator();
  const cases = {
    'low-top sneakers': 'footwear', 'high tops': 'footwear', 'dress shoes': 'footwear', 'cap toe boots': 'footwear',
    'dress shirt': 'top', turtleneck: 'top', 't-shirt': 'top', 'printed tunic': 'top', 'short-sleeve polo shirt': 'top', 'tank top': 'top',
    'dress pants': 'bottom', 'denim skirt': 'bottom', capris: 'bottom', jeans: 'bottom', shorts: 'bottom',
    'shirt dress': 'dress', 'dress with belt': 'dress', jumpsuit: 'dress', 'denim jacket': 'outerwear', blazer: 'outerwear',
    'laptop bag': 'bag', 'top handle bag': 'bag', scarves: 'accessory', 'cuffed beanie': 'accessory', eyewear: 'accessory',
    unknown: 'other', 'swim trunks': 'other',
  };
  for (const [label, bucket] of Object.entries(cases)) assert.equal(bucketForCategory(label), bucket, label);
});

// The app and the backend are tested on the same labels, so a garment cannot fill one
// slot in Closet and another in Elise. Unclear labels stay unsorted, never guessed.
test('misleading, layered, accessory and ambiguous labels (shared with the backend test)', () => {
  const { bucketForCategory } = loadOutfitGenerator();
  const cases = {
    "sock boots": "footwear", "dress boots": "footwear", "slip-on mules": "footwear", "ballet flats": "footwear",
    "espadrilles": "footwear", "slippers": "footwear", "stilettos": "footwear", "pleated midi skirt": "bottom",
    "skort": "bottom", "boot cut jeans": "bottom", "flat-front pants": "bottom", "tank dress": "dress",
    "blazer dress": "dress", "button-down dress": "dress", "jersey dress": "dress", "playsuit": "dress",
    "overalls": "dress", "shirt jacket": "outerwear", "shacket": "outerwear", "half-zip jacket": "outerwear",
    "windbreaker": "outerwear", "poncho": "outerwear", "cape": "outerwear", "puffer vest": "outerwear",
    "waistcoat": "outerwear", "fleece pullover": "top", "quarter-zip": "top", "button-down": "top",
    "tie-dye shirt": "top", "tie-front blouse": "top", "corset": "top", "satchel": "bag",
    "belt bag": "bag", "tie": "accessory", "bow tie": "accessory", "boot socks": "accessory",
    "signet ring": "accessory", "hoop earrings": "accessory", "necklace": "accessory", "eyeglasses": "accessory",
    "wallet": "accessory", "beret": "accessory", "tie-dye": "other", "drawstring": "other",
    "clogs": "other", "suit": "other",
  };
  for (const [label, bucket] of Object.entries(cases)) assert.equal(bucketForCategory(label), bucket, label);
});
