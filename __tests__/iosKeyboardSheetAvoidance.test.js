'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * iOS keyboard traps in bottom-anchored sheets.
 *
 * A React Native Modal is its own native window, so nothing outside it moves
 * its content when the keyboard appears. On iOS these sheets had no way out:
 *  - "Watch this listing" uses a decimal pad, which has no return key;
 *  - the Inspiration note and the Dressing Room / Look "Description" fields
 *    are multiline, so return inserts a newline instead of closing the keyboard.
 * The keyboard covered the field being typed into and the Save / Watch /
 * Upload / Cancel buttons.
 *
 * AM11: the repair was first iOS-only, on the assumption that Android resizes the
 * window. Edge-to-edge (edgeToEdgeEnabled=true) ended that: measured on an
 * Android 16 emulator, the keyboard covered the Ask My Room, TextScan, look-name
 * and stylist-note fields outright. The avoidance now runs on both platforms.
 *
 * B35-IOS-KB-01: the Private Dressing Room "Ask Elise" occasion sheet is not a
 * trap (its single-line field submits on Done) but it is shorter than the iOS
 * keyboard, so the WHOLE sheet -- the field being typed into, Ask Elise and
 * Cancel -- sat behind the keyboard while the user typed. Same repair.
 *
 * Structural contract over the sources; the sheets cannot be mounted without a
 * native renderer.
 */

const ROOT = path.resolve(__dirname, '..');
const BEHAVIOR = 'behavior="padding"';

// `anchor` identifies the sheet's own <Modal>; `input` is the JSX of the field
// that traps the keyboard (both occur once per file, outside comments).
const SHEETS = [
  { file: 'components/ProductShelf.tsx', anchor: 'testID="watch-intent-just-watching"', input: 'keyboardType="decimal-pad"', scrolls: true },
  { file: 'components/ProductShelf.tsx', anchor: 'testID="add-to-room-create"', input: 'placeholder="Vacation Capsule"', scrolls: true },
  { file: 'components/InspirationUploadModal.tsx', anchor: "'Add to Room Inspiration'", input: 'placeholder="Add a note (optional)"', scrolls: true },
  { file: 'app/dressing-rooms/[id].tsx', anchor: '>Edit Dressing Room<', input: 'label="Description" value={description} onChangeText={setDescription} multiline', scrolls: true },
  { file: 'app/dressing-rooms/[id].tsx', anchor: '>Create Look<', input: 'label="Description" value={description} onChangeText={setDescription} multiline', scrolls: true },
  { file: 'app/looks/[id].tsx', anchor: '>Edit Look<', input: 'label="Description" value={description} onChangeText={setDescription} multiline', scrolls: true },
  { file: 'app/stylist/dressing-room/index.tsx', anchor: 'testID="elise-occasion-sheet"', input: 'testID="elise-occasion-input"' },
];

/** The JSX of the one <Modal> that contains `anchor`. */
function modalContaining(source, anchor) {
  const at = source.indexOf(anchor);
  assert.notEqual(at, -1, `anchor ${anchor} not found`);
  const start = source.lastIndexOf('<Modal', at);
  const end = source.indexOf('</Modal>', at);
  assert.ok(start !== -1 && end !== -1, `no <Modal> around ${anchor}`);
  return source.slice(start, end);
}

/** An element's opening tag; these tags carry no `>` inside their props. */
function openingTag(jsx, at) {
  return jsx.slice(at, jsx.indexOf('>', at) + 1);
}

/** Problems with a sheet's keyboard handling; empty when the sheet is safe on iOS. */
function keyboardProblems(modal, sheet) {
  const problems = [];
  const avoiderAt = modal.indexOf('<KeyboardAvoidingView');
  const avoiderEnd = modal.indexOf('</KeyboardAvoidingView>');
  const inputAt = modal.indexOf(sheet.input);
  if (inputAt === -1) problems.push(`the sheet no longer has ${sheet.input}`);
  if (avoiderAt === -1 || avoiderEnd === -1) {
    problems.push('no KeyboardAvoidingView');
    return problems;
  }
  if (!openingTag(modal, avoiderAt).includes(BEHAVIOR)) {
    problems.push('avoidance is not padding on both platforms');
  }
  if (!(avoiderAt < inputAt && inputAt < avoiderEnd)) problems.push('the input is outside the avoider');
  if (sheet.scrolls) {
    const scrollAt = modal.indexOf('<ScrollView');
    if (scrollAt === -1 || !(avoiderAt < scrollAt && scrollAt < inputAt)) {
      problems.push('the tall sheet has no scroll container around its input');
    } else if (!openingTag(modal, scrollAt).includes('keyboardShouldPersistTaps="handled"')) {
      problems.push('the scroll container swallows the first tap on Upload while the keyboard is up');
    }
  }
  return problems;
}

for (const sheet of SHEETS) {
  test(`iOS keyboard: ${sheet.file} ${sheet.anchor} keeps its input and buttons above the keyboard`, () => {
    const source = fs.readFileSync(path.join(ROOT, sheet.file), 'utf8');
    assert.deepEqual(keyboardProblems(modalContaining(source, sheet.anchor), sheet), []);
  });
}

test('no KeyboardAvoidingView is switched off on Android, and the shared screen avoids by default', () => {
  const files = ['app', 'components'].flatMap((dir) =>
    fs.readdirSync(path.join(ROOT, dir), { recursive: true })
      .filter((name) => /\.(tsx|jsx|js)$/.test(name))
      .map((name) => path.join(dir, name)));
  const inert = files.filter((file) =>
    /behavior=\{Platform\.OS === 'ios' \? 'padding' : undefined\}/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
  assert.deepEqual(inert, []);
  assert.match(fs.readFileSync(path.join(ROOT, 'components/luxury/LuxuryScreen.tsx'), 'utf8'), /keyboardAvoiding = true,/);
});

test('every dialog with a text field handles the keyboard', () => {
  const files = ['app', 'components'].flatMap((dir) =>
    fs.readdirSync(path.join(ROOT, dir), { recursive: true })
      .filter((name) => /\.(tsx|jsx|js)$/.test(name))
      .map((name) => path.join(dir, name)));
  const unhandled = files.flatMap((file) =>
    [...fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/<Modal\b[\s\S]*?<\/Modal>/g)]
      .filter(([modal]) => /<(TextInput|TextField)\b/.test(modal) && !modal.includes('<KeyboardAvoidingView'))
      .map(() => file));
  assert.deepEqual(unhandled, []);
});

for (const name of ['ClosetItemEditModal', 'ClosetIntakeModal', 'ClosetCandidateManualClassifyModal']) {
  // iOS presents these as a page sheet, whose offset KeyboardAvoidingView cannot
  // see, so iOS uses the ScrollView's own keyboard insets instead.
  test(`${name}: the form scrolls clear of the keyboard on both platforms`, () => {
    const source = fs.readFileSync(path.join(ROOT, `components/closet/${name}.tsx`), 'utf8');
    assert.match(source, /<KeyboardAvoidingView\s+style=\{styles\.keyboardAvoider\}\s+behavior=\{Platform\.OS === 'android' \? 'padding' : undefined\}\s*>\s*<ScrollView\s+contentContainerStyle=\{styles\.content\}\s+automaticallyAdjustKeyboardInsets\s+keyboardShouldPersistTaps="handled"/);
    assert.match(source, /<\/ScrollView>\s*<\/KeyboardAvoidingView>/);
  });
}

// Shrinking these two squeezed the focused field out of view on a small screen, so
// the sheet scrolls as a whole: iOS insets the ScrollView and brings the field into
// view, Android pads the avoider and its ScrollView keeps the focused child visible.
for (const [file, scroll] of [
  ['components/looks/AskMyRoomModal.tsx', 'style={styles.sheetScroll}'],
  ['components/style-chat/StyleChatPhotoIntake.tsx', 'style={styles.reviewScroll}'],
]) {
  test(`${file}: the focused field scrolls into view on both platforms`, () => {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(openingTag(source, source.indexOf('<KeyboardAvoidingView')), /behavior=\{Platform\.OS === 'android' \? 'padding' : undefined\}/);
    const tag = openingTag(source, source.lastIndexOf('<ScrollView', source.indexOf(scroll)));
    assert.ok(tag.includes(scroll) && tag.includes('automaticallyAdjustKeyboardInsets') && tag.includes('keyboardShouldPersistTaps="handled"'), tag);
  });
}

test('negative control: a sheet without the avoider is reported', () => {
  const sheet = SHEETS[0];
  const modal = modalContaining(fs.readFileSync(path.join(ROOT, sheet.file), 'utf8'), sheet.anchor);
  const stripped = modal
    .replace(/<KeyboardAvoidingView[\s\S]*?>\n/, '')
    .replace('</KeyboardAvoidingView>', '');
  assert.deepEqual(keyboardProblems(stripped, sheet), ['no KeyboardAvoidingView']);
});

test('negative control: the tall Inspiration sheet without its scroll container is reported', () => {
  const sheet = SHEETS.find(({ file }) => file === 'components/InspirationUploadModal.tsx');
  const modal = modalContaining(fs.readFileSync(path.join(ROOT, sheet.file), 'utf8'), sheet.anchor);
  const stripped = modal.replace('<ScrollView', '<View');
  assert.deepEqual(keyboardProblems(stripped, sheet), ['the tall sheet has no scroll container around its input']);
});
