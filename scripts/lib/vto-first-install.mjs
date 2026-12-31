import { createHash } from 'node:crypto';
import { PRODUCTION_PROJECT_REF as ref } from './production-helpers.mjs';

const name = 'vto-reconcile';
const key = 'VTO_RECONCILE_SECRET';
const origin = 'https://' + ref + '.supabase.co';
const api = 'https://api.supabase.com/v1/projects/' + ref;

export const readiness = `select
  exists(select from supabase_migrations.schema_migrations where version='20261229180000'
    and name='vto_reconciliation_interrupted_last_claim')
  and exists(select from pg_proc where oid='public.claim_vto_reconciliation_v2(integer)'::regprocedure
    and md5(prosrc)='49854ddf22e3a4df7fe0f026bb0b1188' and prosecdef
    and proconfig=array['search_path=public'] and pg_get_userbyid(proowner)='postgres'
    and proacl::text='{postgres=X/postgres,service_role=X/postgres}')
  and exists(select from public.app_config where key='vto_generation'
    and value->'enabled'='false'::jsonb and value->>'provider'='ailabtools_tryon_clothes_pro')
  and exists(select from public.app_config where key='vto_reconciliation'
    and value->'enabled'='false'::jsonb and value->'max_polls_per_pass'='5'::jsonb)
  and not exists(select from public.vto_generation_requests where status='in_flight') as ready`;

export function validateScope(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_REPOSITORY !== 'kscanaiapp/kscan-app' ||
      env.GITHUB_REF !== 'refs/heads/rebuild/backend-authority-v2' ||
      env.SUPABASE_PRODUCTION_PROJECT_REF !== ref || env.SUPABASE_PRODUCTION_URL !== origin ||
      env.FUNCTION_NAME !== name || env.EXPECTED_VERIFY_JWT !== 'false' ||
      env.APPROVED_MIGRATION_VERSION || !env.SUPABASE_ACCESS_TOKEN ||
      !/^[a-f0-9]{64}$/.test(env.EXPECTED_EZBR_SHA256 || '') ||
      !/^[A-F0-9]{64}$/.test(env[key] || '')) throw Error('Unverified VTO first-install scope');
}

// Only called by the protected deployer after its full preflight, isolation and
// private rollback preparation. No replacement, no caller activation and no DDL.
export async function prepare(env, request = fetch) {
  validateScope(env);
  const call = async (path, data) => {
    const response = await request(api + path, {
      method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + env.SUPABASE_ACCESS_TOKEN, 'Content-Type': 'application/json' },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    if (!response.ok) throw Error('VTO precondition HTTP ' + response.status);
    return response;
  };
  const result = await (await call('/database/query', { query: readiness, read_only: true })).json();
  if (!Array.isArray(result) || result.length !== 1 || result[0].ready !== true) throw Error('VTO database gate closed');
  const inventory = async () => {
    const rows = await (await call('/secrets')).json();
    if (!Array.isArray(rows) || !rows.some(r => r.name === 'RAPIDAPI_KEY')) throw Error('Provider configuration absent');
    return rows.find(r => r.name === key);
  };
  const digest = createHash('sha256').update(env[key]).digest('hex');
  if (!await inventory()) await call('/secrets', [{ name: key, value: env[key] }]);
  if ((await inventory())?.value !== digest) throw Error('Dedicated authentication unverified');
}

export async function verifyDisabled(env, request = fetch) {
  validateScope(env);
  for (const secret of ['', 'invalid', env[key]]) {
    const res = await request(origin + '/functions/v1/' + name, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: secret ? { 'x-vto-reconcile-secret': secret } : {},
    });
    const body = await res.json();
    if (secret === env[key] ? res.status !== 200 || body.status !== 'disabled' || body.polled !== 0
      : res.status !== 401 || body.error !== 'unauthorized') throw Error('VTO authentication probe failed');
  }
}

export function ownsInstall(row, manifest) {
  return Boolean(row && row.slug === name && row.id && row.id === manifest.created_function_id &&
    row.version === 1 && row.verify_jwt === false && row.ezbr_sha256 === manifest.expected_bundle_hash &&
    /^[a-f0-9]{64}$/.test(manifest.expected_bundle_hash || ''));
}
