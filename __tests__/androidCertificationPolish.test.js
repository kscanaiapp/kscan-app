// Defects found on the Android certification build.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readSource } = require('./helpers/componentRenderer');

const TARGETS = [
  ['app/looks/create.tsx', 'accessibilityLabel={`${label}: ${option.label}`}', 34],
  ['app/stylist/index.tsx', 'accessibilityLabel={`${label}: ${option.label}`}', 34],
  ['components/text-scan/TextScanSuggestionChip.tsx', 'accessibilityLabel={accessibilityLabel ?? `Use suggestion: ${label}`}', 42],
  ['components/luxury/SectionHeader.tsx', 'accessibilityLabel={actionAccessibilityLabel ?? actionLabel}', 34],
  ['app/auth/index.tsx', 'testID="auth-mode-signin"', 38],
  ['app/auth/index.tsx', 'testID="auth-mode-create-account"', 38],
];

for (const [file, marker, visibleHeight] of TARGETS) {
  test(`${file} (${marker.slice(0, 40)}): the tap area reaches 48dp`, () => {
    const source = readSource(file);
    const at = source.indexOf(marker);
    assert.ok(at > 0);
    const start = Math.max(source.lastIndexOf('<Pressable', at), source.lastIndexOf('<TouchableOpacity', at));
    const slop = /hitSlop=\{\{ top: (\d+), bottom: (\d+) \}\}/.exec(source.slice(start, source.indexOf('<Text', at)));
    assert.ok(slop, 'has a vertical hit area');
    assert.ok(visibleHeight + Number(slop[1]) + Number(slop[2]) >= 48);
  });
}

test('notices do not cast an Android shadow through their translucent background', () => {
  assert.match(readSource('components/luxury/InlineNotice.tsx'), /\.\.\.SHADOWS\.editorialSmall,\s*(?:\/\/[^\n]*\n\s*)*elevation: 0,/);
});

test('a Watchlist that failed to load is not described as empty', () => {
  assert.match(readSource('app/watchlist/index.tsx'), /watches\.length === 0 \? \(\s*error \? null : \(/);
});
