// B42-RECOVERY-02 -- the Production orphan-media invoker is opt-in and dry-run only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../scripts/invoke-orphan-media-reconciler.mjs');
const reply = (body) => async () => ({ status: 200, json: async () => body });
const DRY = { mode: 'dry_run', dryRun: true, killSwitchEnabled: false, candidateCount: 12, distinctOwners: 9, totalBytes: 5, hasMore: false };

test('production needs an explicit opt-in, and unknown projects are always refused', async () => {
  const mod = await load();
  assert.throws(() => mod.targetUrl(mod.PRODUCTION_REF), /production/);
  assert.throws(() => mod.targetUrl(mod.PRODUCTION_REF, { allowProduction: 'true' }), /production/);
  assert.throws(() => mod.targetUrl('someotherproject', { allowProduction: true }), /Unrecognised/);
  assert.match(mod.targetUrl(mod.PRODUCTION_REF, { allowProduction: true }), /^https:\/\/wyyuqfdxucjksghsmhry\./);
});

test('a production dry run reports counts only', async () => {
  const mod = await load();
  const out = await mod.invokeReconciler({ secret: 's', ref: mod.PRODUCTION_REF, allowProduction: true, fetchImpl: reply(DRY) });
  assert.equal(out.candidateCount, 12);
  assert.equal(out.objectsDeleted, 0);
});

test('an armed or live production response fails the run', async () => {
  const mod = await load();
  for (const change of [{ mode: 'live', removed: 3 }, { killSwitchEnabled: true }, { dryRun: false }]) {
    await assert.rejects(
      mod.invokeReconciler({ secret: 's', ref: mod.PRODUCTION_REF, allowProduction: true, fetchImpl: reply({ ...DRY, ...change }) }),
      (error) => error.exitCode === mod.EXIT.INVARIANT,
    );
  }
});

test('the workflow is manual, reviewer-protected and has no live path', () => {
  const yml = fs.readFileSync(path.resolve(__dirname, '..', '.github', 'workflows', 'production-orphan-media-reconciler.yml'), 'utf8');
  assert.doesNotMatch(yml, /^\s*schedule:/m);
  assert.match(yml, /environment: production\n/);
  assert.match(yml, /--production-dry-run/);
  assert.doesNotMatch(yml, /mode:/);
});
