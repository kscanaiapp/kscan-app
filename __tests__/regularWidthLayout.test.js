// Regular-width (tablet-class) layout: tiles pair up inside the centered content
// column instead of stretching, and phone widths keep their certified layout.
const test = require('node:test');
const assert = require('node:assert/strict');
const layout = require('../services/responsiveLayout');
const {
  createReactNativeStub, createRenderer, readSource, runModule, byTestId, findAll,
} = require('./helpers/componentRenderer');

const PHONES = [320, 375, 390, 412, 430, 440, 507, 678];
const TABLETS = [744, 768, 820, 834, 1024, 1133, 1180, 1194, 1366];
const theme = runModule('constants/theme.ts', { 'react-native': createReactNativeStub() });
const { SPACING, LUXURY } = theme;

const flat = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const hookAt = (width) => ({
  isRegular: layout.getWidthClass(width) === 'regular',
  gridCellWidth: (options) => layout.getResponsiveGridCellWidth(width, options),
});

const GRIDS = [
  ['room and look items', { horizontalPadding: SPACING.xl, gap: SPACING.md, chromePadding: SPACING.lg, columns: 2 }],
  ['look builder', { horizontalPadding: SPACING.xl, gap: SPACING.md, chromePadding: SPACING.lg, columns: 4 }],
  ['watchlist', { horizontalPadding: SPACING.lg, gap: SPACING.sm, chromePadding: SPACING.lg, columns: 2 }],
];

for (const [name, options] of GRIDS) {
  test(`${name}: a full row fits the content column at every tablet width`, () => {
    for (const width of TABLETS) {
      const cell = layout.getResponsiveGridCellWidth(width, options);
      const available = Math.min(width, layout.CONTENT_MAX_WIDTH) - 2 * (options.chromePadding + options.horizontalPadding);
      const row = cell * options.columns + options.gap * (options.columns - 1);
      assert.ok(row <= available, `${width}: ${row} must fit ${available}`);
      assert.ok(available - row < options.columns, `${width}: the row fills the column`);
    }
  });
}

const ROWS = ['w1', 'w2'].map((id) => ({
  id, displayTitle: id, source: 'manual', currentPriceAmount: 1, currency: 'USD',
  status: 'active', lastStatus: 'ok', lastCheckedAt: null, watchIntent: 'price_drop',
}));

function renderWatchlist(width) {
  const renderer = createRenderer();
  const names = (list) => Object.fromEntries(list.map((x) => [x, x]));
  const { default: Screen } = runModule('app/watchlist/index.tsx', {
    ...renderer.runtimeModules,
    'react-native': createReactNativeStub(),
    'expo-router': { router: {} },
    'expo-status-bar': { StatusBar: 'StatusBar' },
    '../../constants/theme': theme,
    '../../hooks/useResponsiveLayout': { useResponsiveLayout: () => hookAt(width) },
    '../../hooks/useWatchlist': { useWatchlist: () => ({ watches: ROWS, loading: false, error: null, refreshing: false }) },
    '../../components/luxury': names(['LuxuryScreen', 'KScanHeader', 'StatusPill', 'EmptyStateCard', 'InlineNotice']),
    '../../components/icons/kscan': { KScanIcon: 'KScanIcon' },
    '../../services/navigationExit': { goBackOrHome() {} },
    '../../services/watchlist/watchlistAvailability': { resolveWatchlistAvailable: () => true },
    '../../services/dressingRoomCommerce': { formatCommercePrice: () => '$1.00' },
  });
  return renderer.render(renderer.jsx(Screen, {}));
}

test('Watchlist rows stay full width on phones and pair up on tablets', () => {
  for (const width of PHONES) {
    const tree = renderWatchlist(width);
    assert.equal(flat(byTestId(tree, 'watchlist-row-w1')[0].props.style).width, undefined, `${width}`);
    assert.equal(flat(byTestId(tree, 'watchlist-list')[0].props.contentContainerStyle).flexWrap, undefined, `${width}`);
  }
  for (const width of TABLETS) {
    const tree = renderWatchlist(width);
    assert.ok(flat(byTestId(tree, 'watchlist-row-w1')[0].props.style).width >= 300, `${width}`);
    assert.equal(flat(byTestId(tree, 'watchlist-list')[0].props.contentContainerStyle).flexWrap, 'wrap', `${width}`);
  }
});

function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

test('Watchlist text meets WCAG AA contrast on its card', () => {
  const [row] = byTestId(renderWatchlist(390), 'watchlist-row-w1');
  const texts = findAll(row, (node) => node.type === 'Text');
  assert.ok(texts.length >= 4);
  for (const node of texts) {
    assert.ok(contrast(flat(node.props.style).color, LUXURY.colors.pearl) >= 4.5, JSON.stringify(node.props.children));
  }
  // The detail screen shares the same caption role; the pale mist tint is a
  // surface colour and must not come back as text.
  assert.doesNotMatch(readSource('app/watchlist/[watchId].tsx'), /[^d]color: LUXURY\.colors\.plumMuted/);
});

test('Watch detail keeps Refresh, Pause/Resume and Delete on screen at phone widths', () => {
  const source = readSource('app/watchlist/[watchId].tsx');
  const min = Number(source.match(/actionCompact:\s*\{[^}]*minWidth: (\d+)/)[1]);
  // One row from 375pt up; at 320pt two fit and flexWrap moves the third down.
  assert.ok(3 * min + 2 * SPACING.sm <= 375 - 2 * SPACING.lg);
  assert.ok(2 * min + SPACING.sm <= 320 - 2 * SPACING.lg);
  assert.match(source, /const actionStyle = isRegular \? undefined : styles\.actionCompact;/);
  assert.equal((source.match(/style=\{actionStyle\}/g) ?? []).length, 4, 'refresh, resume, pause and delete');
  assert.match(source, /actionsRow:\s*\{[^}]*flexWrap: 'wrap'/);
});

test('tablet-only styles are applied only behind the width class', () => {
  for (const [file, names] of [
    ['app/dressing-rooms/[id].tsx', ['actionGroupRegular', 'itemsRegular']],
    ['app/looks/[id].tsx', ['actionsRegular', 'itemsRegular']],
    ['app/watchlist/[watchId].tsx', ['heroRegular', 'heroImageRegular', 'heroBodyRegular', 'actionsRowRegular']],
    ['components/text-scan/TextScanFeatureRow.tsx', ['blockRegular']],
  ]) {
    const source = readSource(file);
    for (const name of names) {
      const uses = source.match(new RegExp(`styles\\.${name}\\b`, 'g')) ?? [];
      const gated = source.match(new RegExp(`isRegular && styles\\.${name}\\b`, 'g')) ?? [];
      assert.ok(uses.length > 0 && uses.length === gated.length, `${file} ${name}`);
    }
  }
});

test('TextScan input: the footer wraps, so Voice Scan stays on screen with large text', () => {
  const renderer = createRenderer();
  const { TextScanInput } = runModule('components/text-scan/TextScanInput.tsx', {
    ...renderer.runtimeModules,
    'react-native': createReactNativeStub(),
    '../../constants/theme': theme,
  });
  const tree = renderer.render(renderer.jsx(TextScanInput, { value: '', onChangeText() {}, rightAccessory: 'mic' }));
  const footer = findAll(tree, (node) => flat(node.props?.style).justifyContent === 'space-between')[0];
  assert.equal(flat(footer.props.style).flexWrap, 'wrap');
});
