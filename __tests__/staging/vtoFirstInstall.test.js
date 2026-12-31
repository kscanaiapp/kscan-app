const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const gate = import('../../scripts/lib/vto-first-install.mjs');
const target = 'wyyuqfdxucjksghsmhry';
const env = {
  GITHUB_ACTIONS:'true', GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REPOSITORY:'kscanaiapp/kscan-app',
  GITHUB_REF:'refs/heads/rebuild/backend-authority-v2', SUPABASE_PRODUCTION_PROJECT_REF:target,
  SUPABASE_PRODUCTION_URL:'https://' + target + '.supabase.co', FUNCTION_NAME:'vto-reconcile',
  EXPECTED_VERIFY_JWT:'false', SUPABASE_ACCESS_TOKEN:'fixture', EXPECTED_EZBR_SHA256:'a'.repeat(64),
  VTO_RECONCILE_SECRET:'A'.repeat(64),
};
test('refuse wrong job, scope, JWT, migration or missing credential before any request', async () => {
  const {prepare} = await gate;
  for(const field of [...Object.keys(env),'APPROVED_MIGRATION_VERSION']) {
    let calls = 0;
    await assert.rejects(prepare({...env,[field]:field==='APPROVED_MIGRATION_VERSION'?'1':''},()=>calls++));
    assert.equal(calls,0);
  }
});
for(const mode of ['closed','missing provider','conflict','new','existing']) {
  test('credential gate ' + mode, async () => {
    const {prepare,readiness} = await gate;
    let writes=0;
    const request=async(url,opts)=>{
      assert.equal(opts.redirect,'error');
      if(url.endsWith('/database/query')) {
        assert.deepEqual(JSON.parse(opts.body),{query:readiness,read_only:true});
        return Response.json([{ready:mode!=='closed'}]);
      }
      assert.equal(url,'https://api.supabase.com/v1/projects/'+target+'/secrets');
      if(opts.method==='POST'){
        assert.deepEqual(JSON.parse(opts.body),[{name:'VTO_RECONCILE_SECRET',value:env.VTO_RECONCILE_SECRET}]);
        writes++;return Response.json({});
      }
      const rows=mode==='missing provider'?[]:[{name:'RAPIDAPI_KEY'}];
      if(writes || ['existing','conflict'].includes(mode)) rows.push({name:'VTO_RECONCILE_SECRET',
        value:mode==='conflict'?'other':createHash('sha256').update(env.VTO_RECONCILE_SECRET).digest('hex')});
      return Response.json(rows);
    };
    if(['new','existing'].includes(mode)) await prepare(env,request);
    else await assert.rejects(prepare(env,request));
    assert.equal(writes,mode==='new'?1:0);
  });
}
test('verify missing, incorrect and dedicated authentication without polling',async()=>{
  const {verifyDisabled}=await gate;
  let n=0;
  await verifyDisabled(env,async(url,opts)=>{
    assert.equal(url,env.SUPABASE_PRODUCTION_URL+'/functions/v1/vto-reconcile');
    assert.equal(opts.redirect,'error');
    const secret=opts.headers['x-vto-reconcile-secret'];
    assert.equal(secret,[undefined,'invalid',env.VTO_RECONCILE_SECRET][n++]);
    return secret===env.VTO_RECONCILE_SECRET ? Response.json({status:'disabled',polled:0})
      :Response.json({error:'unauthorized'},{status:401});
  });
  assert.equal(n,3);
  await assert.rejects(verifyDisabled(env,async()=>Response.json({status:'completed'})));
});
test('only remove a first revision proved by its creation receipt and digest',async()=>{
  const {ownsInstall}=await gate;
  const row={id:'test',version:1,slug:'vto-reconcile',verify_jwt:false,ezbr_sha256:env.EXPECTED_EZBR_SHA256};
  const m={created_function_id:row.id,expected_bundle_hash:row.ezbr_sha256};
  assert.ok(ownsInstall(row,m));
  for(const k of Object.keys(row)) assert.equal(ownsInstall({...row,[k]:null},m),false);
  assert.equal(ownsInstall(row,{}),false);
});
