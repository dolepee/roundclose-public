'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {Keypair}=require('@stellar/stellar-sdk');
const {currentRoundFixture}=require('./native-current-round-fixture.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE,bindNativePhasePair}=require('./native-current-round-desk.cjs');
const {NATIVE_RECOVERY_ROUTE,createOfficialOrganizerRecoveryOptions}=require('./native-organizer-recovery-desk.cjs');
const {createApp}=require('./server.cjs');
const {inspectDraft}=require('./operator-model.cjs');
const {policyDigest}=require('./organizer-testnet-plan.cjs');
async function start(app){app.listen(0,'127.0.0.1');await once(app,'listening');return 'http://127.0.0.1:'+app.address().port;}
const close=app=>new Promise(resolve=>app.close(resolve));
const post=(base,path,params,origin=base)=>fetch(base+path,{method:'POST',headers:{origin},body:new URLSearchParams(params)});
const dec=x=>x.replace(/&(?:amp|lt|gt|quot|#39);/g,k=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[k]));
async function readPhase(base,checkpoint){
 const response=await post(base,NATIVE_RECOVERY_ROUTE,{checkpoint});a.equal(response.status,200);
 const html=await response.text();
 const raw=html.match(/id="current-round-reference"[^>]*>(.+?)<\/textarea>/)?.[1];
 return {raw:raw?dec(raw):'',html};
}
const verify=(base,deployReference,fundReference)=>post(base,NATIVE_CURRENT_ROUND_ROUTE,{deployReference,fundReference});
test('both exact recovery references survive restart and need fresh current policy and native accounting for every funding display',async()=>{
 const f=await currentRoundFixture(),old=f.app(),reopened=f.app();
 const aBase=await start(old),bBase=await start(reopened);
 try{
  a.equal((await fetch(aBase+NATIVE_CURRENT_ROUND_ROUTE)).status,200);
  a.deepEqual(f.calls,[]);
  const d=await readPhase(aBase,f.checkpoints.deploy),p=await readPhase(aBase,f.checkpoints.fund);
  a.ok(d.raw&&p.raw);
  for(const {raw,html} of [d,p]){
   const ref=JSON.parse(raw);
   a.equal(ref.provenance,'synthetic-fixture');
   a.equal(ref.round,f.r.round);
   a.equal(ref.source,f.r.sponsor);
   a.doesNotMatch(raw,/xdr|signature/);
   a.doesNotMatch(html,/native-funded|native-remaining/);
  }
  a.deepEqual(f.calls,[['single','network'],['single',f.expected.deploy],['single','network'],['single',f.expected.fund]]);
  a.deepEqual(f.sims,[]);
  const first=await verify(bBase,d.raw,p.raw),html=await first.text();
  a.equal(first.status,200);
  a.match(html,/Synthetic funding verified/);
  a.match(html,/Keep them private because they include your draft and recipient names/);
  a.doesNotMatch(html,/saved public references|Testnet ledger <strong>/);
  a.match(html,/id="native-funded">0.9 fixture XLM/);
  a.match(html,/id="native-remaining">0.9 fixture XLM/);
  a.match(html,/Fixture ledger <strong>121<\/strong>/);
  a.doesNotMatch(html,/\/payouts\/|\/review\/round\/|wallet-.*\.js/);
  a.deepEqual(f.calls.slice(-3),[['pair','network'],['pair',f.expected.deploy],['pair',f.expected.fund]]);
  a.deepEqual(f.sims,[121]);
  f.mode('advanced');
  const newer=await verify(bBase,d.raw,p.raw);
  a.equal(newer.status,200);
  a.match(await newer.text(),/id="native-remaining">0.3 fixture XLM/);
  a.deepEqual(f.sims,[121,122]);
 }finally{await Promise.all([close(old),close(reopened)]);}
});
test('malformed, mixed, reordered, wrong-mode and cross-origin references cannot read current evidence',async()=>{
 const f=await currentRoundFixture(),app=f.app(),base=await start(app);
 try{
  const d=(await readPhase(base,f.checkpoints.deploy)).raw,q=(await readPhase(base,f.checkpoints.fund)).raw;
  const aRef=JSON.parse(d),p=JSON.parse(q);f.calls.splice(0);
  for(const [aRaw,bRaw] of [
   [q,d],[d,d],[d,''],[d,JSON.stringify({...p,receipt:aRef.receipt})],
   [d,JSON.stringify({...p,saltHex:'ef'.repeat(32)})],[d,JSON.stringify({...p,source:Keypair.random().publicKey()})],
   [d,JSON.stringify({...p,provenance:'stellar-testnet-receipt'})],
   [d,JSON.stringify({...p,private:'never-reflect-this-data'})],
  ]){
   const r=await verify(base,aRaw,bRaw);
   a.equal(r.status,400);a.doesNotMatch(await r.text(),/never-reflect-this-data|id="native-funded"/);
  }
  a.throws(()=>bindNativePhasePair(d,q,false));
  const wrongOrigin=await post(base,NATIVE_CURRENT_ROUND_ROUTE,{deployReference:d,fundReference:q},'http://localhost');
  a.equal(wrongOrigin.status,403);
  a.deepEqual(f.calls,[]);a.deepEqual(f.sims,[]);
 }finally{await close(app);}
});
test('a historical receipt, missing or pruned history, past policy and inconsistent fresh state never show amounts',async()=>{
 const f=await currentRoundFixture(),app=f.app(),base=await start(app);
 try{
  const d=(await readPhase(base,f.checkpoints.deploy)).raw,q=(await readPhase(base,f.checkpoints.fund)).raw;
  for(const [mode,error] of [
   ['missing',/not found/],['pruned',/outside the available/],['failed',/transactions failed/],
   ['stale',/could not be confirmed on one fresh ledger/],
   ['unfunded',/state did not match/],['policy',/state did not match/],['accounting',/state did not match/],
  ]){
   f.mode(mode);
   const r=await verify(base,d,q),html=await r.text();
   a.equal(r.status,422,mode);
   a.match(html,error,mode);
   a.doesNotMatch(html,/id="native-funded"|id="native-remaining"|Synthetic funding verified/,mode);
  }
  f.mode('exact');
  const forged=raw=>{
   const x=JSON.parse(raw);x.draft.fields.claim=String(Number(x.draft.fields.claim)+1);
   x.policyDigest=policyDigest(inspectDraft(x.draft.fields).preview.policy);return JSON.stringify(x);
  };
  const r=await verify(base,forged(d),forged(q));
  a.equal(r.status,422);
  a.doesNotMatch(await r.text(),/id="native-funded"|Synthetic funding verified/);
 }finally{await close(app);}
});
test('a recovery-only or default local launch does not show or mount the current funded-state route',async()=>{
 const f=await currentRoundFixture(),{readCurrentRound,...without}=f.config;
 a.throws(()=>createOfficialOrganizerRecoveryOptions(f.config.deployFeeCap,{currentRound:true,fetchImpl:()=>a.fail('no RPC')}),/complete offline current-round fixture/);
 for(const app of [createApp({localOnly:true}),createApp({localOnly:true,organizerChain:()=>a.fail('No planning'),nativeOrganizerRecovery:without})]){
  const base=await start(app);
  try{
   a.equal((await fetch(base+NATIVE_CURRENT_ROUND_ROUTE)).status,404);
   a.doesNotMatch(await (await fetch(base+'/organizer')).text(),/Verify the current funded round/);
  }finally{await close(app);}
 }
 const app=createApp({localOnly:true,organizerChain:()=>a.fail('No planning'),nativeOrganizerRecovery:without});
 const base=await start(app);
 try{
  const {raw,html}=await readPhase(base,f.checkpoints.fund);
  a.equal(raw,'');
  a.match(html,/Exact synthetic transaction confirmed/);
 }finally{await close(app);}
});
