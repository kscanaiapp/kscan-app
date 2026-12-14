'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const eas = require('../eas.json');
const { resolveEasBuildProfile } = require('../scripts/resolve-eas-build-profiles');
const { checkStagingTarget } = require('../scripts/check-staging-target.cjs');

for (const name of ['staging', 'staging-certification']) {
  for (const platform of ['ios', 'android']) {
    test(name + ' rejects missing or substituted build targets on ' + platform, () => {
      const env = { ...resolveEasBuildProfile(eas, name).env, EAS_BUILD_PROFILE: name, EAS_BUILD_PLATFORM: platform };
      checkStagingTarget(eas, env);
      for (const field of ['EXPO_PUBLIC_ENVIRONMENT', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY']) {
        assert.throws(() => checkStagingTarget(eas, { ...env, [field]: undefined }), /Staging/);
        const value = eas.build.production.env[field] || 'production';
        assert.throws(() => checkStagingTarget(eas, { ...env, [field]: value }), /Staging/);
        const changed = structuredClone(eas);
        changed.build.staging.env[field] = value;
        assert.throws(() => checkStagingTarget(changed, { ...env, [field]: value }), /Staging/);
      }
      const hook = require('../package.json').scripts['eas-build-pre-install'].split(' ')[1];
      const bad = spawnSync(process.execPath, [hook], { env: { ...env, EXPO_PUBLIC_SUPABASE_URL: 'https://invalid.example' }, encoding: 'utf8' });
      assert.equal(bad.status, 1);
      assert.match(bad.stderr, /Staging certification requires/);
    });
  }
}
