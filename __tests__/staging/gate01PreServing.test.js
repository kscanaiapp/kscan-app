const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const { jobs } = yaml.load(fs.readFileSync('.github/workflows/production-controlled-deploy.yml', 'utf8'));

function check(graph) {
  const source = graph['source-validation'];
  const deploy = graph['deploy-one-function'];
  const hold = source.steps.at(-1);
  assert.match(hold.name, /^GATE-01 /);
  assert.deepEqual(Object.keys(hold).sort(), ['name', 'run']);
  assert.equal(hold.run.trim().split('\n').at(-1).trim(), 'exit 1');
  assert.ok(!source.environment && !source['continue-on-error']);
  assert.ok(deploy.needs.includes('source-validation'));
  assert.ok(deploy.if.split('&&').map(s => s.trim()).includes("needs.source-validation.result == 'success'"));
  assert.ok(!deploy.if.includes('||'));
  assert.equal(deploy.environment, 'production');
  assert.ok(!graph['approved-single-migration'].needs.includes('source-validation'));
  assert.match(graph['approved-single-migration'].if, /migration_only == 'true'/);
}

test('GATE-01 blocks the write job before credentials, linked migrations and replacement', () => check(jobs));
for (const [name, change] of [
  ['skipped hold', g => g['source-validation'].steps.at(-1).if = 'false'],
  ['ignored hold', g => g['source-validation']['continue-on-error'] = true],
  ['successful exit', g => g['source-validation'].steps.at(-1).run = 'exit 0'],
  ['override input', g => g['deploy-one-function'].if += ' || inputs.override'],
  ['missing dependency', g => g['deploy-one-function'].needs = []],
]) {
  test('reject ' + name, () => {
    const copy = structuredClone(jobs);
    change(copy);
    assert.throws(() => check(copy), assert.AssertionError);
  });
}
