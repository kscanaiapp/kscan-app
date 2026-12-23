'use strict';

/**
 * react-native-svg asks for css-select ^5.1.0, whose domutils 3.x has no patched
 * release for GHSA-42h4-gpjh-8xhf and GHSA-67qx-9g9r-35qr (fixed in 4.1.0).
 * package.json overrides css-select to 7.0.0, which is built for domutils 4.
 * This checks that the override holds and that css-select still works the way
 * react-native-svg/css calls it: default export, custom adapter, no DOM classes.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const lock = require('../package-lock.json');

test('every locked domutils is at or above the patched 4.1.0', () => {
  const versions = Object.entries(lock.packages)
    .filter(([location]) => location.endsWith('node_modules/domutils'))
    .map(([, entry]) => entry.version);
  for (const version of versions) {
    const [major, minor] = version.split('.').map(Number);
    assert.ok(major > 4 || (major === 4 && minor >= 1), `domutils ${version} is vulnerable`);
  }
});

test('css-select matches through a react-native-svg style adapter', async () => {
  const { default: cssSelect } = await import('css-select');

  const node = (tag, props = {}, children = []) => {
    const self = { tag, props, children, parent: null };
    for (const child of children) child.parent = self;
    return self;
  };
  const isTag = (n) => typeof n === 'object';
  const walk = (predicate, nodes) =>
    nodes.filter(isTag).flatMap((n) => [...(predicate(n) ? [n] : []), ...walk(predicate, n.children)]);
  const adapter = {
    isTag,
    getParent: (n) => n.parent || null,
    getChildren: (n) => n.children || [],
    getName: (n) => n.tag,
    getText: () => '',
    getAttributeValue: (n, name) => n.props[name] || null,
    hasAttrib: (n, name) => Object.prototype.hasOwnProperty.call(n.props, name),
    getSiblings: (n) => (n.parent ? n.parent.children : []),
    removeSubsets: (nodes) => nodes,
    existsOne: (predicate, nodes) => walk(predicate, nodes).length > 0,
    findOne: (predicate, nodes) => walk(predicate, nodes)[0] || null,
    findAll: walk,
  };

  const first = node('rect', { class: 'r' });
  const second = node('rect', { class: 'r s', fill: 'red' });
  const path = node('path', { class: 'p' });
  const root = node('svg', {}, [node('style'), node('g', { id: 'a' }, [first, second, node('g', {}, [path])])]);
  const select = (selector) => cssSelect(selector, root, { xmlMode: true, adapter });

  assert.deepEqual(select('.r'), [first, second]);
  assert.deepEqual(select('*[color], *[fill]'), [second]);
  assert.deepEqual(select('rect + rect'), [second]);
  assert.deepEqual(select('#a > g > .p'), [path]);
  assert.deepEqual(select('rect:not(.s)'), [first]);
  assert.deepEqual(select('.absent'), []);
});
