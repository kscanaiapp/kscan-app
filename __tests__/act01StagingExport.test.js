const test = require('node:test');
const assert = require('node:assert/strict');
const { stagingOutfitEnv } = require('../scripts/export-act01-staging');
const { resolveEasBuildProfile } = require('../scripts/resolve-eas-build-profiles');
const eas = require('../eas.json');

test('local outfit candidate changes only one Staging switch and preserves EAS', () => {
  const before = structuredClone(eas);
  const expected = resolveEasBuildProfile(eas, 'staging-certification').env;
  assert.deepEqual(stagingOutfitEnv(eas), { ...expected, EXPO_PUBLIC_VTO_OUTFIT_ENABLED: 'true' });
  assert.deepEqual(eas, before);
});

test('local export refuses misdirected or incomplete Staging profiles', () => {
  for (const override of [
    { EXPO_PUBLIC_ENVIRONMENT: 'production' },
    { EXPO_PUBLIC_SUPABASE_URL: eas.build.production.env.EXPO_PUBLIC_SUPABASE_URL },
    { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'wrong' },
    { EXPO_PUBLIC_VTO_UI_ENABLED: 'false' },
  ]) {
    const config = structuredClone(eas);
    Object.assign(config.build['staging-certification'].env, override);
    assert.throws(() => stagingOutfitEnv(config), /approved Staging/);
  }
});
