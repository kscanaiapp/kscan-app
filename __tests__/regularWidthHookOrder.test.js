// Hooks must run in the same order on every render. A layout hook placed after a
// conditional return leaves its window-size subscription behind when that
// condition flips, and becomes a crash as soon as any other hook is added above
// the return. Screens that read the responsive layout call hooks first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const SCREENS = [
  'app/dressing-rooms/index.tsx',
  'app/dressing-rooms/[id].tsx',
  'app/looks/[id].tsx',
  'app/looks/create.tsx',
  'app/watchlist/index.tsx',
  'app/watchlist/[watchId].tsx',
  'components/text-scan/TextScanFeatureRow.tsx',
];

function hooksAfterReturn(source, name = 'sample.tsx') {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const walk = (node, visit) => {
    visit(node);
    ts.forEachChild(node, (child) => { if (!ts.isFunctionLike(child)) walk(child, visit); });
  };
  const checkBody = (body) => {
    let mayHaveReturned = false;
    for (const statement of body.statements) {
      if (ts.isFunctionLike(statement)) continue;
      walk(statement, (node) => {
        if (!mayHaveReturned || !ts.isCallExpression(node)) return;
        const hook = /(?:^|\.)(use[A-Z]\w*)$/.exec(node.expression.getText(file));
        if (hook) found.push(hook[1]);
      });
      walk(statement, (node) => { if (ts.isReturnStatement(node)) mayHaveReturned = true; });
    }
  };
  const visitFunctions = (node) => {
    if (ts.isFunctionLike(node) && node.body && ts.isBlock(node.body)) checkBody(node.body);
    ts.forEachChild(node, visitFunctions);
  };
  visitFunctions(file);
  return found;
}

test('the check detects a hook after a conditional return', () => {
  assert.deepEqual(hooksAfterReturn('function A(){ if (x) { return null; } const y = useThing(); return y; }'), ['useThing']);
  assert.deepEqual(hooksAfterReturn('function A(){ const y = useThing(); if (x) return null; return y; }'), []);
});

for (const screen of SCREENS) {
  test(`${screen}: no hook runs after a conditional return`, () => {
    assert.deepEqual(hooksAfterReturn(fs.readFileSync(path.join(ROOT, screen), 'utf8'), screen), []);
  });
}
