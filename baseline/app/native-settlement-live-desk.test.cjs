'use strict';

const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {Networks}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {NATIVE_LIVE_ROUTE:ROUTE}=require('./native-settlement-live-desk.cjs');
const {checkedSettlementView}=require('./native-settlement-display.cjs');
const {nativeSettlementBinding}=require('./native-round-read.cjs');
const {deskFixture}=require('./native-settlement-adapter-fixture.cjs');
const directFetch=globalThis.fetch;
const hide=html=>a.doesNotMatch(html,/id="summary-|id="held-summary"|id="settlement-receipts"|Live Testnet settlement reconciled|Recorded decision:/);
async function start(t,config){
 const app=createApp(config);app.listen(0,'127.0.0.1');await once(app,'listening');
 t.after(()=>new Promise(resolve=>app.close(resolve)));
 const base='http://127.0.0.1:'+app.address().port;
 const get=path=>directFetch(base+path);
 const post=async(packet,{origin=base,type='application/x-www-form-urlencoded',raw=false}={})=>{
  const r=await directFetch(base+ROUTE,{method:'POST',body:raw?packet:new URLSearchParams({savedSettlementPacket:packet}),
   headers:{...(origin===null?{}:{Origin:origin}),'Content-Type':type}});
  return {status:r.status,body:await r.text()};
 };
 return {get,post};
}
test('live receipt checking is explicit, read-only and linked from the integrated organizer only when enabled',async t=>{
 const restricted=async()=>a.fail('Opening the worksheet and read-only form must not call an external service.');
 t.mock.method(globalThis,'fetch',restricted);
 for(const config of [{localOnly:true,nativeSettlement:true},{nativeSettlement:false},{}]){
  const x=await start(t,config);a.equal((await x.get(ROUTE)).status,404);
  a.doesNotMatch(await (await x.get('/organizer')).text(),/native-live-settlement|Check live Testnet settlement receipts/);
 }
 const x=await start(t,{nativeSettlement:true});
 const page=await x.get('/organizer');
 a.equal(page.status,200);a.match(await page.text(),/href="\/organizer\/native-live-settlement">Check live Testnet settlement receipts/);
 const r=await x.get(ROUTE);a.equal(r.status,200);
 a.equal(r.headers.get('cache-control'),'no-store');a.match(r.headers.get('content-security-policy'),/form-action 'self'/);
 const html=await r.text();hide(html);
 a.match(html,/Stellar Testnet · read only/);a.match(html,/Return to the organizer worksheet/);
 a.doesNotMatch(html,/fixture receipt|Fixture settlement|Sign transaction|Close round/);
 for(const origin of [null,'https://not-roundclose.invalid','null']){
  const cross=await x.post('{}',{origin});a.equal(cross.status,403);hide(cross.body);
 }
 a.equal((await x.post('{}',{type:'application/json'})).status,415);
 for(const invalid of ['<script>do-not-echo</script>','savedSettlementPacket=1&savedSettlementPacket=2']){
  const m=await x.post(invalid,{raw:invalid.startsWith('saved')});
  a.equal(m.status,400);hide(m.body);a.doesNotMatch(m.body,/do-not-echo/);
 }
});

test('live reader fails closed on missing and pruned receipts, unavailable transport and wrong network',async t=>{
 const f=deskFixture('closed'),packet=f.input();
 const data=new Map([f.f.deploy,f.f.fund,...f.f.actions].map(r=>[r.hash,r.meta]));
 let mode='missing',calls=[];
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  a.equal(url,'https://soroban-testnet.stellar.org');a.equal(opts.method,'POST');
  const req=JSON.parse(opts.body);calls.push(req.method);
  if(mode==='timeout')throw new DOMException('raw detail must not reach HTML','TimeoutError');
  let result;
  if(req.method==='getNetwork')result={passphrase:mode==='wrong-network'?Networks.PUBLIC:Networks.TESTNET};
  else{
   a.equal(req.method,'getTransaction');a.equal(req.params.xdrFormat,'base64');
   a.ok(data.has(req.params.hash));
   result=structuredClone(data.get(req.params.hash));
   if(req.params.hash===f.f.actions[0].hash){
    result.status='NOT_FOUND';
    if(mode==='pruned')result.oldestLedger=f.f.actions[0].ledger+1;
   }
  }
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result})};
 });
 const x=await start(t,{nativeSettlement:true});
 for(const [v,status,message] of [['missing',422,'not found on Stellar Testnet'],['pruned',422,'outside the available Testnet history'],
  ['timeout',503,'Official Stellar Testnet evidence is unavailable'],['wrong-network',422,'did not verify on Stellar Testnet']]){
  mode=v;calls=[];
  const got=await x.post(packet);a.equal(got.status,status,v);a.ok(got.body.includes(message),v);
  a.match(got.body,/Settlement not verified/);a.match(got.body,/aria-invalid="true"/);hide(got.body);
  a.doesNotMatch(got.body,/raw detail|fixture evidence|NOT_FOUND/i);
  a.equal(calls[0],'getNetwork');a.ok(calls.every(m=>['getNetwork','getTransaction'].includes(m)));
 }
});

test('display rejects offline branding and tampered live receipt bindings or totals',async()=>{
 const f=deskFixture('closed'), bound=nativeSettlementBinding(f.input());
 const fixture=await f.reader.reconcile(f.input());
 a.throws(()=>checkedSettlementView(bound,fixture,'native-settlement-live-adapter'));
 const good={...fixture,kind:'native-settlement-live-adapter'};
 const check=partial=>checkedSettlementView(bound,{...good,settlement:{...good.settlement,...partial}},'native-settlement-live-adapter');
 a.equal(check({}).totals.paid,'8000000');
 a.throws(()=>check({deploymentReference:{...bound.deploy,hash:'a'.repeat(64)}}));
 a.throws(()=>check({receipts:good.settlement.receipts.slice(0,-1)}));
 a.throws(()=>check({totals:{...good.settlement.totals,paid:'0'}}));
 a.throws(()=>check({decision:'Pending'}));
});
