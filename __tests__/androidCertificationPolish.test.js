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
  ['app/auth/index.tsx', 'accessibilityLabel="Forgot password"', 27],
  ['app/auth/index.tsx', "'Create an account' : 'Sign in to existing account'", 32],
  ['app/auth/index.tsx', 'accessibilityLabel="Open Privacy Policy"', 18],
  ['app/auth/index.tsx', 'accessibilityLabel="Open Terms of Service"', 18],
  ['app/auth/index.tsx', 'accessibilityLabel="Open Support"', 18],
  ['components/home/HomeStylistCard.tsx', 'accessibilityLabel={`Personalize ${displayName}`}', 28],
  ['components/home/HomeStylistCard.tsx', 'accessibilityLabel={`Example prompt: ${prompt}`}', 42],
  ['app/style-chat/[sessionId].tsx', 'testID="style-me-for-this"', 26],
  ['components/StyleObjectCards.tsx', 'accessibilityLabel={`View detail for ${accessibleItemName}`}', 24],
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

test('the Scanner camera and photo switches are at least 48dp', () => {
  assert.match(readSource('components/settings/ScannerMediaChoicesSection.tsx'), /<Switch[\s\S]{0,120}minHeight: 48, minWidth: 48/);
});

// Measured with real touches on the emulator: with 8dp between rows the lower row took
// taps meant for the upper one, and a parent that ends at the chip cuts its tap area.
for (const file of ['app/looks/create.tsx', 'app/stylist/index.tsx', 'components/looks/AskMyRoomModal.tsx']) {
  test(`${file}: wrapped chip rows do not take each other's taps`, () => {
    const source = readSource(file);
    const [, top, bottom] = /hitSlop=\{\{ top: (\d+), bottom: (\d+) \}\}/.exec(source);
    assert.match(source, new RegExp(`chipWrap: \\{[^}]*rowGap: ${Number(top) + Number(bottom)},`));
  });
}

test('the Elise suggestion chips keep their whole tap area inside their row', () => {
  const source = readSource('app/style-chat/[sessionId].tsx');
  assert.match(source, /styleMeWrap: \{[^}]*paddingVertical: 11,/);
  assert.equal(source.match(/testID="(?:style-me-for-this|complete-the-look-chip)"\s*hitSlop=\{\{ top: 11, bottom: 11 \}\}/g)?.length, 2);
});

test('the Signature Style bar casts no Android shadow through its translucent background', () => {
  assert.match(readSource('components/style-chat/StyleChatSignatureStyleCard.tsx'), /\.\.\.SHADOWS\.editorialSmall,\s*(?:\/\/[^\n]*\n\s*)*elevation: 0,/);
});
