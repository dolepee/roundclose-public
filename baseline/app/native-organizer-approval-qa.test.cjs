'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {Networks}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {createApprovalQa}=require('./native-organizer-approval-qa.cjs');
const {createNativeOrganizerReadiness}=require('./native-wallet-freshness.cjs');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
async function start(app){
 app.listen(0,'127.0.0.1');await once(app,'listening');
 return 'http://127.0.0.1:'+app.address().port;
}
const close=app=>new Promise(resolve=>app.close(resolve));
const view=(e,head={})=>({network:Networks.TESTNET,source:e.source,sequence:String(BigInt(e.sequence)-1n),
 ledger:e.ledger,hash:'71'.repeat(32),closedAt:Date.parse(e.expires)-25000,...head});
const planned=async f=>{
 const out=await f.run('deploy');return {envelope:out.unsignedEnvelope,capStroops:out.feePolicy.capStroops,
  phase:'deploy',sponsor:f.registry.sponsor,saltHex:f.registry.salt,total:BigInt(f.registry.pool),
  readiness:{ledger:out.unsignedEnvelope.ledger},policy:inspectDraft(f.registry.fields).preview.policy};
};
test('QA session pins exact organizer, checked phase, salt, pool, fee, expiry and two same-request freshness reads',async()=>{
 const p=await planned(fixture('',{native:true}));
 const now=Date.parse(p.envelope.expires)-25000;
 let t=now,attempts=0;
 const qa=createApprovalQa({clock:()=>t,readFreshHead:({source,envelope,readIndex})=>{
  attempts++;a.equal(source,p.sponsor);a.equal(envelope.xdr,p.envelope.xdr);a.equal(readIndex,attempts);
  return view(envelope);
 }});
 for(const patch of [{phase:'fund'},{sponsor:fixture().registry.fields.reviewer1},{saltHex:'ab'.repeat(32)},
  {total:p.total+1n},{policy:{...p.policy,claim_end:p.policy.claim_end+1}},{capStroops:'1'},{readiness:{ledger:p.envelope.expiresBeforeLedger}}])
  a.throws(()=>qa.issue({...p,...patch}));
 const {session,envelope}=qa.issue({...p,envelope:{...p.envelope,signedResult:'does-not-belong-in-an-unsigned-preview'}});
 a.deepEqual(envelope,p.envelope);
 a.doesNotMatch(JSON.stringify(envelope),/signedResult/);
 await a.rejects(qa.observe('0'.repeat(48)));
 a.equal((await qa.observe(session)).sequence,String(BigInt(p.envelope.sequence)-1n));
 a.equal((await qa.observe(session)).ledger,p.envelope.ledger);
 await a.rejects(qa.observe(session));
 a.equal(attempts,2);
 const unused=qa.issue(p).session;t=Date.parse(p.envelope.expires);
 await a.rejects(qa.observe(unused));
 a.equal(attempts,2);
});
test('the normal, read-only, and non-local apps do not mount or serve the isolated signer assets or endpoint',async()=>{
 const synthetic=async()=>a.fail('normal app must not read QA fixture');
 const apps=[createApp({localOnly:true}),createApp({organizerChain:synthetic,nativeApprovalReadiness:synthetic,nativeApprovalQa:{readFreshHead:synthetic}}),
  fixture('',{native:true,nativeApprovalReadiness:synthetic}).app];
 for(const app of apps){
  try{
   const base=await start(app);
   const html=await (await fetch(base+'/organizer')).text();
   a.doesNotMatch(html,/Isolated QA|approval-session|native-qa-/);
   for(const path of ['native-qa-stellar.js','native-qa-approval.js','native-qa-read'])
    a.equal((await fetch(base+'/organizer/'+path)).status,404);
  }finally{await close(app);}
 }
});
test('isolated endpoint has no cross-origin read, signed-input route, or submit action',async()=>{
 const readFreshHead=async({envelope:e})=>view(e,{closedAt:Date.now()});
 const readiness=p=>createNativeOrganizerReadiness({readFreshHead:()=>readFreshHead(p)})(p);
 const {app}=fixture('',{native:true,nativeApprovalReadiness:readiness,nativeApprovalQa:{readFreshHead}});
 try{
  const base=await start(app), route=base+'/organizer/native-qa-read';
  const options=(origin,fields)=>({method:'POST',headers:{origin,'sec-fetch-site':'same-origin'},body:new URLSearchParams(fields)});
  a.equal((await fetch(route,options('http://localhost',{session:'0'.repeat(48)}))).status,403);
  a.equal((await fetch(route,options(base,{signedXdr:'unsupported'}))).status,422);
  a.ok([404,405].includes((await fetch(base+'/organizer/native-submit',options(base,{session:'0'.repeat(48)}))).status));
  a.equal((await fetch(base+'/organizer/native-qa-approval.js')).status,200);
 }finally{await close(app);}
});

// The backend must independently reject a valid but stale planner output even
// when the draft still has the identical organizer, contract and total.
test('actual worksheet suppresses deploy and fund approvals for an unrelated valid same-total policy',async()=>{
 const f=fixture('',{native:true});
 const amended={...f.registry.fields,claim:String(Number(f.registry.fields.claim)+1)};
 const amendedInput=plannerInput(amended);
 a.equal(String(inspectDraft(amended).preview.total),f.registry.pool);
 let reads=0;
 const readFreshHead=async({envelope:e})=>{reads++;return view(e,{closedAt:Date.now()});};
 const readiness=p=>createNativeOrganizerReadiness({readFreshHead:()=>readFreshHead(p)})(p);
 const app=createApp({localOnly:true,organizerChain:p=>f.run(p.phase),
  nativeApprovalReadiness:readiness,nativeApprovalQa:{readFreshHead}});
 try{
  const base=await start(app);
  for(const phase of ['deploy','fund']){
   const body=new URLSearchParams({savedDraft:JSON.stringify(amendedInput),phase,saltHex:f.registry.salt,
    ...(phase==='fund'?{deployHash:f.registry.deployHash}:{})});
   const response=await fetch(base+'/organizer/chain',{method:'POST',headers:{origin:base},body});
   const html=await response.text();
   a.equal(response.status,422);
   a.doesNotMatch(html,/data-approval-session|organizer-envelope-xdr|native-qa-approval.js/);
   a.match(html,/Organizer sequence not verified/);
  }
  a.equal(reads,2);
 }finally{await close(app);}
});
