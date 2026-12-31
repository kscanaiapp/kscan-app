const test = require('node:test');
const assert = require('node:assert/strict');
const { readSource, runModule } = require('./helpers/componentRenderer');

function install(os, startedWith = 1) {
  const reloads = [];
  const listeners = [];
  runModule('services/androidTextSizeReload.ts', {
    'expo-modules-core': { reloadAppAsync: async (reason) => { reloads.push(reason); } },
    'react-native': {
      Platform: { OS: os },
      PixelRatio: { getFontScale: () => startedWith },
      Dimensions: { addEventListener: (_, fn) => { listeners.push(fn); } },
    },
  }).installAndroidTextSizeReload();
  return { reloads, change: (fontScale) => listeners.forEach((fn) => fn({ window: { fontScale } })) };
}

test('a new Android text size restarts the app once', () => {
  const app = install('android');
  app.change(1.5);
  app.change(1.5);
  assert.equal(app.reloads.length, 1);
});

test('rotation, folding and split screen never restart the app', () => {
  const app = install('android', 1.3);
  app.change(1.3);
  assert.equal(app.reloads.length, 0);
});

test('iPhone and iPad are left alone', () => {
  const app = install('ios');
  app.change(1.5);
  assert.equal(app.reloads.length, 0);
});

test('the root layout installs it', () => {
  assert.match(readSource('app/_layout.tsx'), /^installAndroidTextSizeReload\(\);$/m);
});
