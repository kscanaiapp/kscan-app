// One deterministic transport check under the existing production approval.
// No service key, customer imagery, provider submission API or automatic retry.
import { pathToFileURL } from 'node:url';
import { runVtoFullCertification, committedGarmentUrl } from './vto-e2e/lib/fullcert.mjs';
import { PRODUCTION_PROJECT_REF as ref, PRODUCTION_URL as base } from './lib/production-helpers.mjs';

const fixtureSha = 'a7fad57ab75a8a712af1cbbe8674cff8e1f0aa84';
const repo = 'kscanaiapp/kscan-app';

export async function prove(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/rebuild/backend-authority-v2' ||
    env.GITHUB_RUN_ATTEMPT !== '1' || !/^[0-9]+$/.test(env.GITHUB_RUN_ID || '') ||
    env.VTO_PROOF_AUTHORIZATION !== env.GITHUB_RUN_ID ||
    env.SUPABASE_PRODUCTION_PROJECT_REF !== ref || env.SUPABASE_PRODUCTION_URL !== base ||
    !env.REVIEW_EMAIL || !env.REVIEW_PASSWORD || !env.SUPABASE_ACCESS_TOKEN || !env.GH_TOKEN ||
    !env.SUPABASE_PRODUCTION_PUBLISHABLE_KEY) throw Error('Proof is not armed for this run');
  const get = async (url, options) => {
    const res = await fetch(url, {...options, redirect:'error', signal:AbortSignal.timeout(15000)});
    if(!res.ok) throw Error('Proof prerequisite failed');
    return res.json();
  };
  const runs = await get('https://api.github.com/repos/' + repo +
    '/actions/workflows/production-vto-reconciliation.yml/runs?event=schedule&branch=master&status=completed&per_page=2',
    { headers:{ Authorization:'Bearer '+env.GH_TOKEN } });
  if (runs.workflow_runs?.length !== 2 || runs.workflow_runs.some(r =>
    r.conclusion !== 'success' || !(Date.parse(r.created_at) > Date.now()-30*60*1000)))
    throw Error('Two recent successful scheduled passes required');
  const runSql = query => get('https://api.supabase.com/v1/projects/'+ref+'/database/query',{
    method:'POST', headers:{Authorization:'Bearer '+env.SUPABASE_ACCESS_TOKEN,'Content-Type':'application/json'},
    body:JSON.stringify({query, read_only:true}),
  });
  const [posture] = await runSql(`select
    exists(select from public.app_config where key='vto_generation' and value->'enabled'='true'::jsonb
      and value->>'provider'='ailabtools_tryon_clothes_pro')
    and exists(select from public.app_config where key='vto_reconciliation' and value->'enabled'='true'::jsonb
      and value->'max_polls_per_pass'='5'::jsonb)
    and exists(select from supabase_migrations.schema_migrations where version='20261229180000')
    and not exists(select from public.vto_generation_requests where status='in_flight') as ready`);
  if (posture?.ready !== true) throw Error('Controls or ledger unavailable');
  const asset = await fetch(committedGarmentUrl(fixtureSha), {method:'HEAD',redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!asset.ok || !asset.headers.get('content-type')?.startsWith('image/png')) throw Error('Fixture unavailable');
  const publishableKey=env.SUPABASE_PRODUCTION_PUBLISHABLE_KEY;
  const auth = await get(base+'/auth/v1/token?grant_type=password', {
    method:'POST', headers:{apikey:publishableKey,'Content-Type':'application/json'},
    body:JSON.stringify({email:env.REVIEW_EMAIL,password:env.REVIEW_PASSWORD}),
  });
  const userId = auth.user?.id;
  if (!auth.access_token || !/^[0-9a-f-]{36}$/.test(userId || '') ||
    auth.user.email?.toLowerCase() !== env.REVIEW_EMAIL.toLowerCase()) throw Error('Review actor unavailable');
  const [prior] = await runSql("select count(*)::int as n from public.vto_generation_requests where user_id='"+userId+"'");
  if(prior?.n !== 0) throw Error('Prior activity on proof actor, stop for review');
  const outcome = await runVtoFullCertification({base, publishableKey, accessToken:auth.access_token,
    userId, runSql, commitSha:fixtureSha, runTag:'build42-proof-one', timeoutMs:90000});
  if(outcome.requestsSent!==1 || outcome.finalResultValidation!=='PASS') throw Error('Stop and check settlement');
  const [settled] = await runSql("select count(*)::int as n, bool_and(status='succeeded' and attempts=1 and accepted_at is not null and provider_task_id is not null) as ok from public.vto_generation_requests where user_id='"+userId+"'");
  if(settled?.n!==1 || settled.ok!==true) throw Error('Check reservation and task before proceeding');
  return {synthetic:true, requests:1, media:true, settled:1, attempts:1};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await prove(process.env))); }
  catch { console.error('VTO proof stopped. Inspect counts and settlement before any further action. No automatic retry.'); process.exitCode=1; }
}
