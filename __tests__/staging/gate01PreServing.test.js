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
  assert.deepEqual(Object.keys(hold).sort(), ['env', 'name', 'run']);
  assert.deepEqual(hold.env, { FN: '${{ needs.preflight.outputs.function_name }}',
    JWT: '${{ needs.preflight.outputs.verify_jwt }}', MIGRATION: '${{ needs.preflight.outputs.migration_version }}',
    APPROVAL: '${{ inputs.approve_migration }}' });
  assert.deepEqual(hold.run.trim().split('\n'), [
    'set -euo pipefail', 'test "$FN" = vto-reconcile', 'test "$JWT" = false',
    'test -z "$MIGRATION"', 'test "$APPROVAL" = NO',
    'node --test __tests__/staging/gate01PreServing.test.js __tests__/staging/vtoFirstInstall.test.js',
    'node scripts/verify-candidate-isolation.mjs "$RUNNER_TEMP/edge-bundle-gate-source-validation.json" "$RUNNER_TEMP/certified-bundle" vto-reconcile',
  ]);
  const script = fs.readFileSync('scripts/deploy-production-function.mjs','utf8');
  assert.ok(script.includes("if (prior) fail('GATE-01: existing recovery function cannot be replaced')"));
  assert.ok(script.indexOf('await proveInIsolation(') < script.indexOf('await prepare(process.env)'));
  assert.ok(script.indexOf('await prepare(process.env)') < script.indexOf('const receipt = await upload('));
  assert.ok(!source.environment && !source['continue-on-error']);
  assert.ok(deploy.needs.includes('source-validation'));
  assert.ok(deploy.if.split('&&').map(s => s.trim()).includes("needs.source-validation.result == 'success'"));
  assert.ok(!deploy.if.includes('||'));
  assert.equal(deploy.environment, 'production');
  assert.ok(!graph['approved-single-migration'].needs.includes('source-validation'));
  assert.match(graph['approved-single-migration'].if, /migration_only == 'true'/);
}

test('GATE-01 requires isolated first installation and holds replacements and linked migrations', () => check(jobs));
for (const [name, change] of [
  ['different target', g => g['source-validation'].steps.at(-1).env.FN = 'another'],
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
