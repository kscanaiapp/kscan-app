'use strict';

/** B42-REF-03 CX-06: continuing from, and returning to, where the customer was. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { readSource } = require('./helpers/componentRenderer');

test('Back from Saved Looks returns to the screen that opened it', () => {
  for (const [file, fallbacks] of [
    ['app/stylist/saved-looks/index.tsx', ["'/stylist'"]],
    ['app/stylist/saved-looks/[id].tsx', ["'/stylist'", "'/stylist/saved-looks'"]],
  ]) {
    const source = readSource(file);
    assert.doesNotMatch(source, /onBack=\{\(\) => router\.replace/, file);
    for (const fallback of fallbacks) {
      assert.ok(source.includes(`onBack={() => goBackOrReplace(router, ${fallback})}`), `${file} ${fallback}`);
    }
  }
});
