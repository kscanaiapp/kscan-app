const test=require('node:test');
const assert=require('node:assert/strict');
const subject=import('../scripts/production-vto-proof.mjs');
const ref='wyyuqfdxucjksghsmhry';
const env={GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:'kscanaiapp/kscan-app',
  GITHUB_REF:'refs/heads/rebuild/backend-authority-v2',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'42',
  VTO_PROOF_AUTHORIZATION:'42',SUPABASE_PRODUCTION_PROJECT_REF:ref,SUPABASE_PRODUCTION_URL:'https://'+ref+'.supabase.co',
  REVIEW_EMAIL:'review@example.invalid',REVIEW_PASSWORD:'fixture',SUPABASE_ACCESS_TOKEN:'fixture',
  GH_TOKEN:'fixture',SUPABASE_PRODUCTION_PUBLISHABLE_KEY:'fixture'};

for(const mode of ['unarmed','rerun','stale','disabled','prior','timeout','failed','double','success']){
  test('one-shot production proof '+mode,async t=>{
    const {prove}=await subject;
    let calls=0, paid=0;
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
      calls++;
      if(url.startsWith('https://api.github.com/')) return Response.json({workflow_runs:[1,2].map(()=>
        ({conclusion:'success',created_at:new Date(mode==='stale'?0:Date.now()).toISOString()}))});
      if(url.includes('/database/query')){
        const {query,read_only}=JSON.parse(opts.body);
        assert.equal(read_only,true);
        assert.match(query,/^select\s/);
        if(query.includes('as ready')) return Response.json([{ready:mode!=='disabled'}]);
        if(query.includes('bool_and')) return Response.json([{n:mode==='double'?2:1,ok:true}]);
        if(query.includes('idempotency_key')) return Response.json([{status:mode==='failed'?'in_flight':'succeeded'}]);
        return Response.json([{n:mode==='prior'?1:0}]);
      }
      if(opts.method==='HEAD') return new Response(null,{headers:{'content-type':'image/png'}});
      if(url.includes('/auth/v1/')) return Response.json({user:{id:'a'.repeat(36),email:env.REVIEW_EMAIL},access_token:'fixture'});
      assert.equal(url,env.SUPABASE_PRODUCTION_URL+'/functions/v1/vto-generate');
      paid++;
      if(mode==='timeout') throw Error('timeout');
      return Response.json({provider:'ailabtools_tryon_clothes_pro',status:'success',
        result:{dataUri:'data:image/png;base64,AA==',isAiVisualization:true}});
    });
    const attempt=prove({...env,...(mode==='rerun'?{GITHUB_RUN_ATTEMPT:'2'}:{}),
      ...(mode==='unarmed'?{VTO_PROOF_AUTHORIZATION:''}:{})});
    if(mode==='success') assert.equal((await attempt).settled,1);
    else await assert.rejects(attempt);
    if(['unarmed','rerun'].includes(mode)) assert.equal(calls,0);
    assert.equal(paid,['timeout','failed','double','success'].includes(mode)?1:0);
  });
}
