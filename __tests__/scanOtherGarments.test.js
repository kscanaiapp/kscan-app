'use strict';

/** B42-REF-03 CX-04: continuing from, and returning to, where the customer was. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { byTestId, createReactNativeStub, createRenderer, readSource, runModule, textContent } = require('./helpers/componentRenderer');

const theme = { LUXURY: { typography: {}, colors: {} }, SPACING: {}, RADIUS: {} };

function mountNavigator(props) {
  const renderer = createRenderer();
  const { MultiItemResultNavigator } = runModule('components/scan-results/MultiItemResultNavigator.tsx', {
    ...renderer.runtimeModules, 'react-native': createReactNativeStub(), '../../constants/theme': theme,
  });
  return renderer.render(renderer.jsx(MultiItemResultNavigator, {
    mode: 'results', imageCount: 1, selectedItemId: 'a',
    items: [{ id: 'a', label: 'Trench coat', sourceImageIndex: 0, detailStatus: 'complete' }],
    ...props,
  }));
}

test('garments that were found but not chosen can still be opened from the first result', () => {
  const explored = [];
  const tree = mountNavigator({
    otherCandidates: [{ id: 'b', label: 'Ankle boots', sourceImageIndex: 0 }],
    onExploreCandidate: (id) => explored.push(id),
  });
  const [boots] = byTestId(tree, 'multi-item-explore-0');
  assert.match(textContent(boots), /Ankle boots/);
  assert.equal(boots.props.accessibilityRole, 'button');
  assert.deepEqual(explored, [], 'showing them starts no analysis');
  boots.props.onPress();
  assert.deepEqual(explored, ['b']);
});

test('they wait while a garment is being analyzed, and a single garment shows nothing extra', () => {
  const tree = mountNavigator({ otherCandidates: [{ id: 'b', label: 'Ankle boots', sourceImageIndex: 0 }] });
  assert.equal(byTestId(tree, 'multi-item-explore-0')[0].props.disabled, true);
  assert.equal(byTestId(mountNavigator({}), 'multi-item-result-navigator').length, 0);
});

test('choosing another garment analyzes that one only, and is refused while one is running', () => {
  const source = readSource('app.js');
  const body = /const exploreBatchCandidate = useCallback\(\(candidateId\) => \{([\s\S]*?)\n  \}, \[/.exec(source)?.[1];
  assert.ok(body, 'exploreBatchCandidate was not found');
  const run = (scope) => {
    const calls = { selected: ['a'], ran: [] };
    const full = {
      eligibleBatchSession: true, batchQueueActive: false, batchQueueLockRef: { current: false },
      batchCandidateDescriptors: [{ id: 'a' }, { id: 'b' }], batchSelectedCandidateIds: ['a'],
      setBatchSelectedCandidateIds: (next) => { calls.selected = next(calls.selected); },
      runBatchQueue: (ids) => { calls.ran.push(ids); }, ...scope,
    };
    // eslint-disable-next-line no-new-func
    new Function('candidateId', ...Object.keys(full), body)(scope.id ?? 'b', ...Object.values(full));
    return calls;
  };
  assert.deepEqual(run({}), { selected: ['a', 'b'], ran: [['b']] });
  assert.deepEqual(run({ batchQueueLockRef: { current: true } }), { selected: ['a'], ran: [] });
  assert.deepEqual(run({ id: 'a' }).ran, [], 'an identified garment is never analyzed again');
  assert.deepEqual(run({ id: 'unknown' }).ran, []);
  assert.match(source, /otherCandidates: batchCandidateDescriptors\.filter\(\(candidate\) => !batchSelectedCandidateIds\.includes\(candidate\.id\)\)/);
});
