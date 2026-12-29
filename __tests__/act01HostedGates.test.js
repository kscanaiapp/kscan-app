const test = require('node:test');
const assert = require('node:assert/strict');
const subject = import('../scripts/vto-e2e/read-gates.mjs');
const target = import('../scripts/vto-e2e/lib/staging-target.mjs');
async function setup() {
  const { STAGING_URL, STAGING_PROJECT_REF } = await target;
  return { SUPABASE_STAGING_PROJECT_REF: STAGING_PROJECT_REF, SUPABASE_STAGING_URL: STAGING_URL,
    SUPABASE_STAGING_PUBLISHABLE_KEY: 'sb_publishable_testfixtureonly123456789',
    STAGING_SYNTHETIC_ACTIVE_EMAIL: 'fixture@example.invalid', STAGING_SYNTHETIC_ACTIVE_PASSWORD: 'synthetic' };
}
test('refuses another project before authentication', async () => {
  let calls = 0;
  await assert.rejects((await subject).readGates({ ...await setup(), SUPABASE_STAGING_URL: 'https://example.invalid' }, () => calls++));
  assert.equal(calls, 0);
});
test('readiness probes are fixed, empty, masked and never follow redirects', async () => {
  const urls = [];
  let masked = false;
  const result = await (await subject).readGates(await setup(), async (url, init) => {
    assert.equal(init.redirect, 'error');
    urls.push(new URL(url).pathname);
    if (urls.length === 1) return Response.json({ access_token: 'fake' });
    assert.ok(masked);
    assert.equal(init.body, '{}');
    return urls.length === 2 ? Response.json({ error: { code: 'feature_disabled' } }, { status: 403 })
      : Response.json({ errorClass: 'feature_disabled' }, { status: 503 });
  }, () => { masked = true; });
  assert.deepEqual(urls, ['/auth/v1/token','/functions/v1/vto-generate','/functions/v1/purchase-import-extract']);
  assert.equal(result['purchase-import-extract'], '503:feature_disabled');
});
test('unexpected success or denial stops without retrying', async () => {
  for (const status of [200,401,429,500]) {
    let calls = 0;
    await assert.rejects((await subject).readGates(await setup(), async () => ++calls === 1
      ? Response.json({access_token:'fake'}) : Response.json({}, {status})), /unexpected response/);
    assert.equal(calls,2);
  }
});
