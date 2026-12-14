'use strict';

const { resolveEasBuildProfile } = require('./resolve-eas-build-profiles');
const stagingUrl = 'https://yzqjvdfgefveprobvvyw.supabase.co';

// Run before installing dependencies on either EAS platform. Never log keys.
function checkStagingTarget(eas, env) {
  const name = env.EAS_BUILD_PROFILE;
  if (name !== 'staging' && name !== 'staging-certification') return;
  const profile = resolveEasBuildProfile(eas, name);
  const declared = { ...profile?.env, ...profile?.[env.EAS_BUILD_PLATFORM]?.env };
  const key = declared.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (declared.EXPO_PUBLIC_ENVIRONMENT !== 'staging' ||
      env.EXPO_PUBLIC_ENVIRONMENT !== 'staging' ||
      declared.EXPO_PUBLIC_SUPABASE_URL !== stagingUrl ||
      env.EXPO_PUBLIC_SUPABASE_URL !== stagingUrl ||
      !key || env.EXPO_PUBLIC_SUPABASE_ANON_KEY !== key) {
    throw new Error('Staging certification requires the approved Staging environment, URL and public key.');
  }
  // Detect a copied Production key even if it is present in both places.
  // This checks configuration consistency only, not JWT authenticity.
  let claims;
  try {
    claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
  } catch {
    throw new Error('Invalid Staging public key configuration.');
  }
  if (claims?.role !== 'anon' || claims.ref !== 'yzqjvdfgefveprobvvyw') {
    throw new Error('Staging public key project or role mismatch.');
  }
}
module.exports = { checkStagingTarget };
