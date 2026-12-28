import { pathToFileURL } from 'node:url';
import auth from '../../security/scripts/synthetic-auth.js';
import { assertVtoStagingTarget, STAGING_URL } from './lib/staging-target.mjs';

// No images, generation identifiers, receipts or user input. Each handler must
// reject this well before any reservation. No provider is called or retried.
export async function readGates(env, transport = fetch, mask = () => {}) {
  assertVtoStagingTarget(env);
  const key = env.SUPABASE_STAGING_PUBLISHABLE_KEY;
  const email = env.STAGING_SYNTHETIC_ACTIVE_EMAIL;
  const password = env.STAGING_SYNTHETIC_ACTIVE_PASSWORD;
  if (!key || !email || !password) throw new Error('Missing synthetic account configuration');
  const send = (url, init) => transport(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  const user = await auth.signInSyntheticUser(STAGING_URL, key, email, password, send);
  if (!user.ok) throw new Error('Synthetic sign-in failed');
  mask(user.accessToken);
  const results = {};
  for (const [slug, expected] of [
    ['vto-generate', ['403:feature_disabled', '403:entitlement_required', '422:invalid_person_input']],
    ['purchase-import-extract', ['503:feature_disabled', '403:AI_PROCESSING_CONSENT_REQUIRED', '400:invalid_file']],
  ]) {
    const r = await send(STAGING_URL + '/functions/v1/' + slug, {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + user.accessToken, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await r.json();
    const status = r.status + ':' + (data.error?.code ?? data.errorClass ?? data.errorCode);
    if (!expected.includes(status)) throw new Error(slug + ' unexpected response ' + r.status);
    results[slug] = status;
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await readGates(process.env, fetch, token => console.error(auth.maskLine(token)))));
  } catch (error) {
    console.error('Readiness check failed', /^(vto-generate|purchase-import-extract) unexpected response \d+$/.test(error.message) ? error.message : 'before a verified result');
    process.exitCode = 1;
  }
}
