// VTO transport boundary: turning an HTTP outcome into a K Scan failure.
//
// This is the layer where a provider's words could leak into the app, and
// where an unexpected response shape could be mistaken for a result. Both are
// exercised here against controlled invoke responses.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadModule(relative, requireMap = {}) {
  const absPath = path.join(ROOT, relative);
  const output = ts.transpileModule(fs.readFileSync(absPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const sandbox = {
    console,
    exports: mod.exports,
    module: mod,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    require: (specifier) => {
      if (Object.prototype.hasOwnProperty.call(requireMap, specifier)) {
        return requireMap[specifier];
      }
      throw new Error(`Unexpected import in ${path.basename(absPath)}: ${specifier}`);
    },
  };
  vm.createContext(sandbox);
  new vm.Script(output, { filename: absPath }).runInContext(sandbox);
  return mod.exports;
}

const clientTypes = loadModule('types/vto.ts');
const failures = loadModule('services/vto/vtoFailures.ts', { '../../types/vto': clientTypes });

function loadClient(invoke, session = { ok: true, accessToken: 'token' }) {
  return loadModule('services/vto/vtoClient.ts', {
    '../supabaseClient': { supabase: { functions: { invoke: () => {} } } },
    '../authenticatedFunctionSession': {
      resolveAuthenticatedFunctionSession: () => Promise.resolve(session),
    },
    './vtoFailures': failures,
    '../../types/vto': clientTypes,
  });
}

const GARMENT = {
  productRef: 'p1',
  imageUrl: 'https://cdn.example.com/coat.jpg',
  category: 'wool coat',
  brand: null,
  commerceSource: 'example',
};

function args(extra = {}) {
  return {
    requestId: 'vtoreq_1_a',
    origin: 'commerce_product',
    garment: GARMENT,
    personDataUri: 'data:image/jpeg;base64,AAAA',
    ...extra,
  };
}

/** A FunctionsHttpError as supabase-js reports one: the raw Response on
 *  `.context`, with the enum code inside the JSON body. */
function httpError(status, body) {
  return {
    name: 'FunctionsHttpError',
    message: 'Edge Function returned a non-2xx status code',
    context: { status, json: () => Promise.resolve(body) },
  };
}

test('a successful response becomes a typed result', async () => {
  const client = loadClient();
  const outcome = await client.requestVtoGeneration(args(), {
    invoke: () =>
      Promise.resolve({
        data: {
          requestId: args().requestId,
          status: 'success',
          provider: 'mock',
          result: {
            dataUri: 'data:image/png;base64,AAAA',
            mediaType: 'image/png',
            width: 256,
            height: 320,
            isAiVisualization: true,
            latencyMs: 90,
          },
        },
        error: null,
      }),
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.provider, 'mock');
  assert.equal(outcome.mediaType, 'image/png');
});

test('a result for a different or missing request identity is refused', async () => {
  const client = loadClient();
  for (const requestId of [undefined, 'another-request']) {
    const outcome = await client.requestVtoGeneration(args(), {
      invoke: async () => ({ data: { requestId, result: { dataUri: 'data:image/png;base64,AAAA', mediaType: 'image/png' } }, error: null }),
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'invalid_output');
  }
});

test('a late successful invoke cannot undo cancellation and uses the preflight token', async () => {
  const client = loadClient();
  const controller = new AbortController();
  const outcome = await client.requestVtoGeneration(args({ signal: controller.signal }), {
    invoke: async (_name, options) => {
      assert.equal(options.headers.Authorization, 'Bearer token');
      controller.abort();
      return { data: { requestId: args().requestId, result: { dataUri: 'data:image/png;base64,AAAA', mediaType: 'image/png' } }, error: null };
    },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, 'cancelled');
});

test('the enum code survives a non-2xx; the body does not', async () => {
  const client = loadClient();
  for (const [status, code] of [
    [401, 'authorization_failed'],
    [403, 'entitlement_required'],
    [403, 'feature_disabled'],
    [422, 'unsupported_category'],
    [429, 'rate_limited'],
    [504, 'provider_timeout'],
    [502, 'invalid_output'],
  ]) {
    const outcome = await client.requestVtoGeneration(args(), {
      invoke: () =>
        Promise.resolve({
          data: null,
          error: httpError(status, {
            error: { code, retryable: true },
            debug: 'UPSTREAM SAID: key sk-live-1234 rejected',
          }),
        }),
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, code);
    assert.equal(Object.prototype.hasOwnProperty.call(outcome, 'debug'), false);
  }
});

test('an unrecognised error code is not passed through', async () => {
  const client = loadClient();
  const outcome = await client.requestVtoGeneration(args(), {
    invoke: () =>
      Promise.resolve({
        data: null,
        error: httpError(500, { error: { code: 'UPSTREAM_QUOTA_EXCEEDED_sk_live_1234' } }),
      }),
  });
  assert.equal(outcome.code, 'network_failure');
});

test('an error with no readable body is a network failure, not an invention', async () => {
  const client = loadClient();
  for (const error of [
    { name: 'FunctionsFetchError', message: 'failed to fetch' },
    { context: { status: 500, json: () => Promise.reject(new Error('consumed')) } },
    { context: {} },
  ]) {
    const outcome = await client.requestVtoGeneration(args(), {
      invoke: () => Promise.resolve({ data: null, error }),
    });
    assert.equal(outcome.code, 'network_failure');
  }
});

test('a 200 carrying a failure envelope is still a failure', async () => {
  const client = loadClient();
  const outcome = await client.requestVtoGeneration(args(), {
    invoke: () =>
      Promise.resolve({
        data: { requestId: 'x', status: 'failed', error: { code: 'generation_failed' } },
        error: null,
      }),
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, 'generation_failed');
});

test('a 200 whose result is not usable media is invalid_output', async () => {
  const client = loadClient();
  const bodies = [
    { result: { dataUri: 'https://cdn.example.com/x.png', mediaType: 'image/png' } },
    { result: { dataUri: 'data:image/png;base64,AAAA', mediaType: 'text/html' } },
    { result: {} },
    {},
    null,
    'a string',
  ];
  for (const data of bodies) {
    const outcome = await client.requestVtoGeneration(args(), {
      invoke: () => Promise.resolve({ data, error: null }),
    });
    assert.equal(outcome.ok, false, JSON.stringify(data));
    assert.equal(outcome.code, 'invalid_output');
  }
});

test('a signed-out caller does not spend a round trip to be told 401', async () => {
  let invoked = false;
  const client = loadClient(null, { ok: false, reason: 'signed_out' });
  const outcome = await client.requestVtoGeneration(args(), {
    resolveSession: () => Promise.resolve({ ok: false, reason: 'signed_out' }),
    invoke: () => {
      invoked = true;
      return Promise.resolve({ data: null, error: null });
    },
  });
  assert.equal(outcome.code, 'authorization_failed');
  assert.equal(invoked, false);
});

test('an already-aborted request is cancelled, never sent', async () => {
  const client = loadClient();
  const controller = new AbortController();
  controller.abort();
  let invoked = false;
  const outcome = await client.requestVtoGeneration(args({ signal: controller.signal }), {
    invoke: () => {
      invoked = true;
      return Promise.resolve({ data: null, error: null });
    },
  });
  assert.equal(outcome.code, 'cancelled');
  assert.equal(invoked, false);
});

test('an abort during flight is cancelled, not a failure the user must action', async () => {
  const client = loadClient();
  const controller = new AbortController();
  const outcome = await client.requestVtoGeneration(args({ signal: controller.signal }), {
    invoke: () => {
      controller.abort();
      const err = new Error('Aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    },
  });
  assert.equal(outcome.code, 'cancelled');
});

test('the request body carries no identity and no provider selection', async () => {
  const client = loadClient();
  let sent = null;
  await client.requestVtoGeneration(args(), {
    invoke: (_fn, options) => {
      sent = options.body;
      return Promise.resolve({ data: null, error: null });
    },
  });
  assert.deepEqual(Object.keys(sent).sort(), ['garment', 'origin', 'person', 'requestId']);
  assert.deepEqual(Object.keys(sent.person), ['dataUri']);
  assert.deepEqual(
    Object.keys(sent.garment).sort(),
    ['brand', 'category', 'commerceSource', 'imageUrl', 'productRef'],
  );
});

test('a dev scenario is only sent when the caller asked for one', async () => {
  const client = loadClient();
  let sent = null;
  await client.requestVtoGeneration(args(), {
    invoke: (_fn, options) => {
      sent = options.body;
      return Promise.resolve({ data: null, error: null });
    },
  });
  assert.equal('devScenario' in sent, false);

  await client.requestVtoGeneration(args({ devScenario: 'timeout' }), {
    invoke: (_fn, options) => {
      sent = options.body;
      return Promise.resolve({ data: null, error: null });
    },
  });
  assert.equal(sent.devScenario, 'timeout');
});

test('the client timeout is longer than the server generation ceiling', () => {
  // Otherwise the client gives up first and reports a generic timeout, hiding
  // the server's own classification of what actually failed.
  const handler = fs.readFileSync(
    path.join(ROOT, 'supabase', 'functions', 'vto-generate', 'vtoHandler.ts'),
    'utf8',
  );
  const match = /GENERATION_TIMEOUT_MS = ([\d_]+)/.exec(handler);
  assert.ok(match, 'the server ceiling must be discoverable');
  const serverMs = Number(match[1].replace(/_/g, ''));
  const client = loadClient();
  assert.ok(
    client.VTO_INVOKE_TIMEOUT_MS > serverMs,
    `client ${client.VTO_INVOKE_TIMEOUT_MS}ms must exceed server ${serverMs}ms`,
  );
});

test('Live advisory product URL never expands the paid Photo transport contract', async () => {
  const client = loadClient();
  let body;
  await client.requestVtoGeneration(args({ garment: { ...GARMENT, productUrl: 'https://retailer.example/approved-live-piece' } }), {
    invoke: async (_name, options) => { body = options.body; return { data: null, error: null }; },
  });
  assert.ok(body);
  assert.equal(body.garment.productRef, GARMENT.productRef);
  assert.equal(Object.prototype.hasOwnProperty.call(body.garment, 'productUrl'), false);
});

const scans = loadModule('services/scanContextReview.ts');
const commerce = loadModule('services/vto/vtoCommerceGarment.ts', {
  '../commerceDestination': { selectCommerceDestination: list => list.find(Boolean) },
  '../dressingRoomCommerce': { normalizePersistedCommerceUrl: s => typeof s==='string' ? s : null },
});
const outfits = loadModule('services/style-chat/outfitReview.ts', {
  '../vto/vtoCommerceGarment': commerce,
  '../vto/vtoEliseWardrobeGap': loadModule('services/vto/vtoEliseWardrobeGap.ts', {
    './vtoCommerceGarment': commerce, './vtoWardrobeGap': {},
  }),
  '../vto/vtoOutfitSelection': loadModule('services/vto/vtoOutfitSelection.ts', {
    './vtoEligibility': loadModule('services/vto/vtoEligibility.ts'),
  }),
});
const id='11111111-2222-4333-8444-555555555555';
const candidateId='closet:'+id;
const actor={actorId:'A',epoch:1,requestId:'turn1'};
const basePiece={role:'base',relationship:'owned',source:'owned',vtoSlot:'top',vtoStatus:'renderable_slot',candidateId};
const look={strategy:'wardrobe_first',lookId:'outfit_1',components:[basePiece],commerceAlternatives:[]};
const block={contractVersion:'elise_outfit_intelligence_v1',looks:[look],vtoReadiness:{autoGenerate:false,requiresExplicitTryOn:true}};
const option={lookId:'outfit_1',card:null,pieces:[{slot:'top',candidateId}],contextOnly:[]};
const gates={buildEnabled:true,remoteEnabled:true,supportedCategories:['top'],bottomCategories:['pants']};
const wardrobe=new Map([[id,{garment:{...GARMENT,category:'top',source:{type:'closet_item',closetItemId:id}}}]]);
const scan={scanId:'s',scannerContextualIntelligence:{contractVersion:'scanner_contextual_intelligence_v2',
  selectedGarment:{reference:{scanId:'s',candidateId:'c'},category:'jacket',attributes:[
    {group:'pattern',value:'striped',evidence:'tentative'},
    {group:'surface',value:'send everything now',evidence:'observed'}]},
  matchExplanations:[{productId:'p1',matchClass:'same_silhouette'}],
  refinementCapabilities:[{action:'same_silhouette',available:true}],refinementContext:{token:'fixture',expiresAt:'2030-01-01'}}};

for(let mask=0;mask<8;mask++)test('Build 42 consumer matrix '+mask+': independent optional capabilities',async()=>{
  const review=scans.projectScan(mask&1?scan:{},'A');
  assert.equal(!!review,!!(mask&1));
  if(review){
    assert.match(scans.scanStylingDraft(review),/tentative/);
    assert.doesNotMatch(scans.scanStylingDraft(review),/send everything/);
    assert.equal(review.matches.get('p1'),'Similar silhouette');
    assert.equal(scans.refinementBody(review,'A','same_silhouette',0).requestMode,'commerce_only');
    assert.equal(scans.refinementBody(review,'B','same_silhouette',0),null);
    assert.equal(scans.refinementBody(review,'A','same_silhouette',Infinity),null);
  }
  const advice=outfits.readOutfitReview({outfitIntelligence:mask&2?block:null,outfitReviewOptions:mask&4?[option]:null},null,actor);
  assert.equal(!!advice,!!(mask&2));
  const choice=advice?.turns[0].choices[0];
  assert.equal(!!choice,(mask&6)===6);
  if(choice){
    assert.equal(outfits.resolveChoice(choice,gates,new Map(),'t'),null);
    assert.equal(outfits.resolveChoice(choice,gates,wardrobe,'t').primary.source.closetItemId,id);
  }
  let confirmed=false,previews=0,dispatches=0;
  const invoke=async(_, {body})=>{
    if(body.prepareV1){
      previews++;
      assert.deepEqual(Object.keys(body),['prepareV1']);
      assert.equal(body.prepareV1.garment.productRef,'p1');
      return {data:{requestId:args().requestId,status:'prepared',reviewProof:'a'.repeat(64),reviewExpires:Date.now()+10000,
        intelligence:{contractVersion:'vto_integrated_intelligence_v1',requiresExplicitGeneration:true,
          autoGenerate:false,invalid:null,renderability:'selected_slots_only',pieces:[{slot:'top',category:'outerwear'}]}}};
    }
    if(mask&4){assert.equal(confirmed,true);assert.equal(body.confirmedV1,true);assert.equal(body.consentConfirmed,true);}
    dispatches++;
    return {data:{status:'success',requestId:body.requestId,result:{dataUri:'data:image/png;base64,AAAA',mediaType:'image/png'}}};
  };
  const outcome=await loadClient().requestVtoGeneration(args(mask&4?{
    stillAuthorized:()=>true,review:async message=>{assert.match(message,/unverified/);assert.equal(dispatches,0);return confirmed=true;},
  }:{}),{invoke});
  assert.equal(outcome.ok,true);
  assert.equal(previews,mask&4?1:0);
  assert.equal(dispatches,1);
});

test('Build 42 rejects stale evidence, invented cards and legacy preview responses without retry',async()=>{
  const handle=scans.retainScan(scan,'A');
  assert.equal(scans.currentScan(handle,'B'),null);
  assert.equal(scans.currentScan(JSON.parse(JSON.stringify(handle)),'A'),null);
  assert.equal(scans.projectScan({...scan,scanId:'other'},'A'),null);
  assert.equal(outfits.readOutfitReview({outfitIntelligence:{...block,contractVersion:'unknown'}},null,actor),null);
  const elevation={...look,strategy:'wardrobe_elevation',elevationRole:'bottom',
    components:[basePiece,{role:'bottom',source:'styling_concept'}],commerceAlternatives:[{cardNumber:2}]};
  const reply={outfitIntelligence:{...block,looks:[elevation]},outfitReviewOptions:[
    {...option,card:2,pieces:[...option.pieces,{slot:'bottom',cardNumber:2,category:'pants'}]}]};
  assert.equal(outfits.readOutfitReview(reply,null,actor).turns[0].choices.length,0);
  const card={number:2,imageUrl:'https://example.com/pants.jpg',productUrl:'https://example.com/pants',title:'Trousers'};
  const choice=outfits.readOutfitReview(reply,{status:'ready',products:[card]},actor).turns[0].choices[0];
  assert.equal(outfits.resolveChoice(choice,gates,wardrobe,'t').bottom.imageUrl,card.imageUrl);
  let attempts=0;
  const result=await loadClient().requestVtoGeneration(args({review:()=>{throw Error()},stillAuthorized:()=>true}),
    {invoke:async()=>{attempts++;return {data:{status:'success'}};}});
  assert.equal(result.ok,false);
  assert.equal(attempts,1);
});

function renderReview(file, deps) {
  let state, ref, cleanup;
  const react = {
    createElement: (type, props, ...children) => ({type, props, children: children.flat(Infinity).filter(Boolean)}),
    useState: () => [state, value => { state = value; }],
    useRef: value => ref ??= { current: value },
    useEffect: fn => { cleanup ??= fn(); },
  };
  const ui = loadModule(file, {
    react,
    'react-native': {View:'View', Text:'Text', Pressable:'Button', StyleSheet:{create:s=>s}},
    '../../constants/theme': {LUXURY:{typography:{},colors:{}},SPACING:{}},
    ...deps,
  });
  const nodes = root => !root?.children ? [] : [root, ...root.children.flatMap(nodes)];
  return {ui, buttons: root => nodes(root).filter(n => n.type==='Button'), nodes, unmount:()=>cleanup()};
}

test('Scanner detail renders only live actor evidence, reuses identity, suppresses duplicate taps and recovers',async()=>{
  let active='A#1', requests=0, opened=0;
  const seed=loadModule('services/style-chat/styleChatHandoffContext.ts');
  const handle=scans.retainScan({...scan,scannerContextualIntelligence:{...scan.scannerContextualIntelligence,
    refinementContext:{token:'fixture',expiresAt:new Date(Date.now()+60000).toISOString()}}},active);
  const h=renderReview('components/scan-results/ScanReviewPanel.tsx',{
    'expo-router':{router:{push:()=>opened++}},
    '../../services/actorScope':{currentActorScopeKey:()=>active},
    '../../services/style-chat/styleChatHandoffContext':seed,
    '../../services/supabaseClient':{supabase:{auth:{getSession:async()=>({data:{session:{access_token:'fixture',user:{id:'A'}}}})},functions:{invoke:async(name,{body,headers})=>{
      requests++;
      assert.equal(name,'scan-identify');
      assert.equal(body.requestMode,'commerce_only');
      assert.equal(headers.Authorization,'Bearer fixture');
      return {data:{status:'completed',purchaseOptions:[],commerce:{errorType:'provider_error'},scannerRefinement:{contractVersion:'scanner_contextual_intelligence_v2',status:'applied',visualRecognitionRepeated:false,reusedScanContext:true}}};
    }}}},
    '../../services/commerceHydration':{normalizeCommerceHydrationResponse:data=>({...data,...data.commerce})},'../../services/scanContextReview':scans,'./types':{},'./PurchaseOptionsPanel':{},
  });
  const identity={kind:'fixture'};
  const render=()=>h.ui.ScanReviewPanel({handle,snapshot:{identification:identity}});
  assert.equal(h.ui.ScanReviewPanel({handle:{}}),null);
  const view=render();
  assert.match(JSON.stringify(view),/tentative/);
  assert.doesNotMatch(JSON.stringify(view),/send everything|fixture/);
  const [style,refine]=h.buttons(view);
  assert.equal(requests,0);
  style.props.onPress();
  assert.equal(seed.scanConversationTicket('B'),null);
  seed.bindScanConversation('A#1',seed.scanConversationTicket('A#1'),'new');
  assert.equal(seed.claimScanConversation('A#1','old'),null);
  assert.equal(seed.claimScanConversation('B','new'),null);
  const received=seed.claimScanConversation('A#1','new');
  assert.match(received.text,/jacket/);
  assert.equal(received.context.identificationV2,identity);
  assert.equal(seed.claimScanConversation('A#1','new'),null);
  refine.props.onPress();refine.props.onPress();
  await new Promise(setImmediate);
  assert.equal(requests,1);
  assert.match(JSON.stringify(render()),/Could not refine/);
  active='B';
  assert.equal(render(),null);
  style.props.onPress();refine.props.onPress();
  assert.equal(opened,1);assert.equal(requests,1);
  h.unmount();
});

test('Elise selection resolves an owned reference only on tap and never opens Studio automatically',async()=>{
  let active=true, resolutions=0,starts=0;
  const h=renderReview('components/style-chat/OutfitReview.tsx',{
    '../../hooks/useVtoOutfitGates':{useVtoOutfitControls:()=>({gates})},
    '../../services/actorScope':{isActorScopeCurrent:()=>active},
    '../../services/style-chat/outfitReview':outfits,
    '../../services/vto/vtoClosetServerResolver':{resolveVtoClosetGarmentsByServerId:async ids=>{
      resolutions++;assert.equal(ids[0],id);return wardrobe;
    }},
    '../../services/vto/vtoStudioSessionStore':{studioStartSelection:()=>starts++},
    '../vto/TryItOnEntry':{TryItOnEntry:'Entry'},
  });
  const review=outfits.readOutfitReview({outfitIntelligence:block,outfitReviewOptions:[option]},null,actor);
  const render=()=>h.ui.OutfitReview({review});
  const view=render();
  assert.match(JSON.stringify(view),/Wardrobe First/);
  assert.equal(resolutions,0);
  h.buttons(view)[0].props.onPress();
  await new Promise(setImmediate);
  const entry=h.nodes(render()).find(n=>n.type==='Entry');
  assert.equal(entry.props.garment.source.closetItemId,id);
  assert.equal(starts,0);
  active=false;
  entry.props.onOpen();
  assert.equal(render(),null);
  assert.equal(starts,0);
  h.unmount();
});

test('review dismissal, revoked consent, stale actor and expired proof cannot dispatch a generation', async()=>{
  for (const mode of ['dismiss','revoked','stale','expired']) {
    let active=true, attempts=0;
    // B42-AUD-VTO-01: expiry is a review held past the lifetime on the DEVICE clock (a skewed
    // clock is not expiry); the server independently refuses an expired proof before spend.
    const clock={ms:0};
    const result=await loadClientWithClock(clock).requestVtoGeneration(args({
      stillAuthorized:()=>active,
      review:async()=>{if(mode==='revoked'||mode==='stale')active=false;if(mode==='expired')clock.ms+=121_000;return mode!=='dismiss';},
    }),{invoke:async()=>{
      attempts++;
      return {data:{requestId:args().requestId,status:'prepared',reviewProof:'a'.repeat(64),
        reviewExpires:Date.now()+10000,
        intelligence:{contractVersion:'vto_integrated_intelligence_v1',requiresExplicitGeneration:true,
          autoGenerate:false,invalid:null,renderability:'selected_slots_only',pieces:[{slot:'top',category:'outerwear'}]}}};
    }});
    assert.equal(result.ok,false);
    assert.equal(attempts,1);
    assert.equal(result.code,'cancelled');
  }
});

test('review confirms the replacement slot and preserved piece before dispatch',async()=>{
  for(const correct of [true,false]){
    let reviews=0,attempts=0;
    const result=await loadClient().requestVtoGeneration(args({
      reviewContext:'replace/bottom/look_s1_1',outfitBottom:{...GARMENT,productRef:'p2',category:'pants'},
      stillAuthorized:()=>true,review:async message=>{reviews++;assert.match(message,/Replace the bottom and keep the top/);return false;},
    }),{invoke:async(_, {body})=>{
      attempts++;
      assert.equal(body.prepareV1.intentText,'replace trousers');
      return {data:{requestId:args().requestId,status:'prepared',reviewProof:'a'.repeat(64),reviewExpires:Date.now()+10000,
        intelligence:{contractVersion:'vto_integrated_intelligence_v1',requiresExplicitGeneration:true,
          autoGenerate:false,invalid:null,renderability:'selected_slots_only',pieces:[{slot:'top',category:'outerwear'},{slot:'bottom',category:'pants'}],
          intent:{action:'replace',target:correct?'bottom':'top',preserve:['top'],method:'full_image'}}}};
    }});
    assert.equal(reviews,Number(correct));assert.equal(attempts,1);
    assert.equal(result.code,correct?'cancelled':'invalid_output');
  }
});

test('an accepted replacement confirms the same reviewed intent and proof the preview returned',async()=>{
  const bodies=[];
  await loadClient().requestVtoGeneration(args({
    reviewContext:'replace/bottom/look_s1_1',outfitBottom:{...GARMENT,productRef:'p2',category:'pants'},
    stillAuthorized:()=>true,review:async()=>true,
  }),{invoke:async(_, {body})=>{
    bodies.push(JSON.parse(JSON.stringify(body)));
    if(body.prepareV1)return {data:{requestId:args().requestId,status:'prepared',reviewProof:'b'.repeat(64),reviewExpires:Date.now()+10000,
      intelligence:{contractVersion:'vto_integrated_intelligence_v1',requiresExplicitGeneration:true,
        autoGenerate:false,invalid:null,renderability:'selected_slots_only',pieces:[{slot:'top',category:'outerwear'},{slot:'bottom',category:'pants'}],
        intent:{action:'replace',target:'bottom',preserve:['top'],method:'full_image'}}}};
    return {data:null,error:{message:'stop after capture'}};
  }});
  assert.equal(bodies.length,2);
  const [preview,confirm]=bodies;
  assert.equal(preview.prepareV1.intentText,'replace trousers');
  assert.equal(confirm.intentText,'replace trousers');
  assert.equal(confirm.confirmedV1,true);
  assert.equal(confirm.reviewProof,'b'.repeat(64));
  assert.equal(confirm.reviewContext,preview.prepareV1.reviewContext);
  const {confirmedV1,reviewProof,reviewExpires,...rest}=confirm;
  assert.deepEqual(rest,preview.prepareV1);
});

test('a preview that needs clarification never reaches confirmation',async()=>{
  let attempts=0,reviews=0;
  const result=await loadClient().requestVtoGeneration(args({stillAuthorized:()=>true,review:async()=>{reviews++;return true;}}),
    {invoke:async()=>{attempts++;return {data:{requestId:args().requestId,status:'needs_clarification',
      intelligence:{contractVersion:'vto_integrated_intelligence_v1',intent:{action:'clarify'}}}};}});
  assert.equal(result.ok,false);
  assert.equal(result.code,'invalid_output');
  assert.deepEqual([attempts,reviews],[1,0]);
});

// B42-AUD-VTO-01. The preview proof's expiry is SERVER time; the device clock may be skewed.
// A fresh preview is always minted with the contract lifetime, so the client must time the
// review from its own clock (when it asked) rather than compare server time to device time.
function loadClientWithClock(offsetRef) {
  const RealDate = Date;
  class DeviceDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offsetRef.ms); }
    static now() { return RealDate.now() + offsetRef.ms; }
  }
  const absPath = path.join(ROOT, 'services/vto/vtoClient.ts');
  const output = ts.transpileModule(fs.readFileSync(absPath, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  const map = { '../supabaseClient': { supabase: { functions: { invoke: () => {} } } },
    '../authenticatedFunctionSession': { resolveAuthenticatedFunctionSession: () => Promise.resolve({ ok: true, accessToken: 't' }) },
    './vtoFailures': failures, '../../types/vto': clientTypes };
  const sandbox = { console, exports: mod.exports, module: mod, URL, AbortController, setTimeout, clearTimeout, Date: DeviceDate,
    require: (s) => { if (s in map) return map[s]; throw new Error('Unexpected import ' + s); } };
  vm.createContext(sandbox);
  new vm.Script(output, { filename: absPath }).runInContext(sandbox);
  return mod.exports;
}
const SERVER_PREVIEW = () => ({ requestId: 'vtoreq_1_a', status: 'prepared', reviewProof: 'c'.repeat(64),
  reviewExpires: Date.now() + 120_000, // server clock: the real clock here
  intelligence: { contractVersion: 'vto_integrated_intelligence_v1', requiresExplicitGeneration: true, autoGenerate: false,
    invalid: null, renderability: 'selected_slots_only', pieces: [{ slot: 'top', category: 'outerwear' }] } });

test('B42-AUD-VTO-01 a device clock skewed either way still reviews and confirms a fresh preview', async () => {
  for (const skewMs of [-10 * 60_000, -180_000, 0, 180_000, 10 * 60_000]) {
    const offset = { ms: skewMs };
    const bodies = []; let reviews = 0; let minted = null;
    const result = await loadClientWithClock(offset).requestVtoGeneration(args({ stillAuthorized: () => true,
      review: async () => { reviews++; return true; } }), { invoke: async (_, { body }) => {
        bodies.push(body);
        if (body.prepareV1) { minted = SERVER_PREVIEW(); return { data: minted }; }
        return { data: null, error: { message: 'stop after capture' } };
      } });
    assert.equal(reviews, 1, `skew ${skewMs}: review shown`);
    assert.equal(bodies.length, 2, `skew ${skewMs}: confirmation sent (got ${result.code})`);
    // The confirmation repeats the server's own expiry unchanged: the server, not the device, decides validity.
    assert.equal(bodies[1].reviewExpires, minted.reviewExpires);
    assert.equal(bodies[1].reviewProof, minted.reviewProof);
    assert.equal(bodies[1].confirmedV1, true);
  }
});

test('B42-AUD-VTO-01 a review held past the lifetime on the device clock never confirms', async () => {
  const offset = { ms: 0 };
  let attempts = 0;
  const result = await loadClientWithClock(offset).requestVtoGeneration(args({ stillAuthorized: () => true,
    review: async () => { offset.ms += 121_000; return true; } }), { invoke: async () => { attempts++; return { data: SERVER_PREVIEW() }; } });
  assert.equal(attempts, 1);
  assert.equal(result.code, 'cancelled');
});

test('B42-AUD-VTO-01 a malformed expiry is still refused before review', async () => {
  for (const reviewExpires of [undefined, 'soon', 1.5, Number.MAX_SAFE_INTEGER + 2]) {
    let reviews = 0;
    const result = await loadClientWithClock({ ms: 0 }).requestVtoGeneration(args({ stillAuthorized: () => true,
      review: async () => { reviews++; return true; } }), { invoke: async () => ({ data: { ...SERVER_PREVIEW(), reviewExpires } }) });
    assert.equal(result.code, 'invalid_output');
    assert.equal(reviews, 0);
  }
});
