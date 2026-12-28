'use strict';

// Local ACT-01 source exports only. Never call EAS, update, or publish.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveEasBuildProfile } = require('./resolve-eas-build-profiles');
const root = path.resolve(__dirname, '..');
const approved = require('../eas.json');

function stagingOutfitEnv(config) {
  const { env } = resolveEasBuildProfile(config, 'staging-certification');
  const target = approved.build.staging.env;
  if (env.EXPO_PUBLIC_ENVIRONMENT !== 'staging' ||
      !env.EXPO_PUBLIC_SUPABASE_URL ||
      env.EXPO_PUBLIC_SUPABASE_URL !== target.EXPO_PUBLIC_SUPABASE_URL ||
      env.EXPO_PUBLIC_SUPABASE_URL === approved.build.production.env.EXPO_PUBLIC_SUPABASE_URL ||
      !env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
      env.EXPO_PUBLIC_SUPABASE_ANON_KEY !== target.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
      env.EXPO_PUBLIC_VTO_UI_ENABLED !== 'true') {
    throw new Error('Expected the approved Staging backend and try-on UI');
  }
  return { ...env, EXPO_PUBLIC_VTO_OUTFIT_ENABLED: 'true' };
}

if (require.main === module) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(
    ([key]) => !/^(EXPO_PUBLIC_|KSCAN_|EAS_)/i.test(key)
  ));
  const result = spawnSync(process.execPath, [
    require.resolve('expo/bin/cli'), 'export', '--platform', 'android',
    '--platform', 'ios', '--platform', 'web', '--max-workers', '1',
    '--output-dir', 'dist/act01-staging',
  ], {
    cwd: root, stdio: 'inherit',
    env: { ...inherited, ...stagingOutfitEnv(approved), EXPO_NO_DOTENV: '1', EXPO_OFFLINE: '1', CI: '1' },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

module.exports = { stagingOutfitEnv };
