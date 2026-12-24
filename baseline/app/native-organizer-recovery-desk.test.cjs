'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {Keypair,Networks}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {plannerInput}=require('./operator-model.cjs');
const {metadata,syntheticOrganizerReceipt}=require('./native-organizer-recovery-fixture.cjs');
const {NATIVE_RECOVERY_ROUTE,createNativeOrganizerRecoveryDesk,createOfficialOrganizerRecoveryOptions}=require('./native-organizer-recovery-desk.cjs');
const CAP=40_000_000n;
async function start(app){
 app.listen(0,'127.0.0.1');await once(app,'listening');return 'http://127.0.0.1:'+app.address().port;
}
const close=app=>new Promise(r=>app.close(r));
const post=(base,route,params,origin=base)=>fetch(base+route,{method:'POST',headers:{origin},body:new URLSearchParams(params)});
const htmlDecode=x=>x.replace(/&(?:amp|lt|gt|quot|#39);/g,k=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[k]));
async function plan(base,phase,r){
 const packet={savedDraft:JSON.stringify(plannerInput(r.fields)),phase,saltHex:r.salt,...(phase==='fund'?{deployHash:r.deployHash}:{})};
 const response=await post(base,'/organizer/chain',packet);a.equal(response.status,200);
 const html=await response.text();
 const raw=html.match(/id="native-recovery-checkpoint"[^>]*>(.+?)<\/textarea>/)?.[1];
 a.ok(raw,'actual organizer exports checked checkpoint');
 return htmlDecode(raw);
}
test('receipt desk is absent without the explicit mode; wrong origin and wrong form never hit the synthetic reader',async()=>{
 const never=async()=>a.fail('no reads');
 const config={fixture:true,deployFeeCap:CAP,reader:{getNetwork:never,getTransaction:never}};
 for(const app of [createApp({localOnly:true}),fixture('',{native:true}).app,
  createApp({localOnly:false,organizerChain:never,nativeOrganizerRecovery:config})]){
  try{
   const base=await start(app);
   a.equal((await fetch(base+NATIVE_RECOVERY_ROUTE)).status,404);
   a.doesNotMatch(await (await fetch(base+'/organizer')).text(),/Recover an original organizer receipt/);
  }finally{await close(app);}
 }
 const {app}=fixture('',{native:true,nativeOrganizerRecovery:config});
 try{
  const base=await start(app);
  a.equal((await post(base,NATIVE_RECOVERY_ROUTE,{checkpoint:'x'},'http://localhost')).status,403);
  a.equal((await post(base,NATIVE_RECOVERY_ROUTE,{signedXdr:'x'})).status,400);
  a.equal((await fetch(base+NATIVE_RECOVERY_ROUTE,{method:'PUT'})).status,405);
 }finally{await close(app);}
});
test('after server restart the original native checkpoint can only look up its exact hash using official wire-shaped reads',async()=>{
 const key=Keypair.random(),calls=[];
 let receipt;
 const reader={getNetwork:async()=>{calls.push('network');return {passphrase:Networks.TESTNET};},
  getTransaction:async h=>{calls.push(h);return receipt;},sendTransaction:()=>a.fail('no send')};
 const config={fixture:true,deployFeeCap:CAP,reader};
 const starter=fixture('',{native:true,sponsor:key.publicKey(),nativeOrganizerRecovery:config});
 const restarted=fixture('',{native:true,sponsor:key.publicKey(),nativeOrganizerRecovery:config});
 const aBase=await start(starter.app), bBase=await start(restarted.app);
 try{
  const saved=await plan(aBase,'fund',starter.registry),x=JSON.parse(saved),e=x.envelope;
  a.equal((await fetch(bBase+NATIVE_RECOVERY_ROUTE)).status,200);
  a.deepEqual(calls,[]);
  const mutation=structuredClone(x);mutation.draft.fields.reviewer1=Keypair.random().publicKey();
  const invalid=[{...x,expectedHash:'7a'.repeat(32)},{...x,unexpected:'signed or secret data'},{...mutation},
   {...x,envelope:{...e,feeStroops:'1000001'}},{...x,envelope:{...e,asset:x.draft.fields.reviewer1}},
   {...x,envelope:{...e,xdr:syntheticOrganizerReceipt(e,key).envelopeXdr}}];
  for(const checkpoint of invalid){
   const r=await post(bBase,NATIVE_RECOVERY_ROUTE,{checkpoint:JSON.stringify(checkpoint)});
   a.equal(r.status,400);
   a.doesNotMatch(await r.text(),/signed or secret data|data-receipt-state/);
  }
  a.deepEqual(calls,[]);
  receipt=syntheticOrganizerReceipt(e,key);
  const r=await post(bBase,NATIVE_RECOVERY_ROUTE,{checkpoint:saved});
  a.equal(r.status,200);
  const text=await r.text();
  a.match(text,/Exact synthetic transaction confirmed/);
  a.match(text,/does not verify the round/);
  a.doesNotMatch(text,/Round funded|Paid grants|Submit transaction/);
  a.equal(text.includes(receipt.envelopeXdr),false);
  a.deepEqual(calls,['network',x.expectedHash]);
 }finally{await Promise.all([close(starter.app),close(restarted.app)]);}
});
test('configured normal mode sends exactly network then original hash, with no checkpoint or write, over the allowlisted RPC',async()=>{
 const key=Keypair.random(),f=fixture('',{native:true,sponsor:key.publicKey()}),terms=await f.run('deploy'),e=terms.unsignedEnvelope;
 const seen=[];
 const cfg=createOfficialOrganizerRecoveryOptions(CAP,{fetchImpl:async(url,init)=>{
  const call=JSON.parse(init.body);seen.push([url,call.method,call.params,init.credentials,init.redirect]);
  return new Response(JSON.stringify({jsonrpc:'2.0',id:call.id,result:call.method==='getNetwork'?{passphrase:Networks.TESTNET}:syntheticOrganizerReceipt(e,key)}));
 }});
 const desk=createNativeOrganizerRecoveryDesk(cfg);
 const checkpoint=desk.checkpoint({draft:plannerInput(f.registry.fields),saltHex:f.registry.salt,phase:'deploy',envelope:e});
 a.ok(checkpoint);
 a.equal(desk.form().status,200);
 a.equal(seen.length,0);
 a.match((await desk.check(checkpoint)).body,/Exact transaction confirmed/);
 a.deepEqual(seen,[
  ['https://soroban-testnet.stellar.org','getNetwork',{},'omit','error'],
  ['https://soroban-testnet.stellar.org','getTransaction',{hash:e.hash,xdrFormat:'base64'},'omit','error'],
 ]);
});
test('declined receipt, absent history, and offline transport have distinct messages with no automatic lookup or replacement',async()=>{
 const key=Keypair.random(),f=fixture('',{native:true,sponsor:key.publicKey()}),p=await f.run('deploy'),e=p.unsignedEnvelope;
 let receipt,reads=0;
 const desk=createNativeOrganizerRecoveryDesk({fixture:true,deployFeeCap:CAP,reader:{getNetwork:async()=>({passphrase:Networks.TESTNET}),
  getTransaction:async()=>{reads++;if(receipt===undefined)throw Error('secret-shaped transport diagnostics');return receipt;}}});
 const checkpoint=desk.checkpoint({draft:plannerInput(f.registry.fields),saltHex:f.registry.salt,phase:'deploy',envelope:e});
 a.ok(checkpoint);a.equal(reads,0);
 const disconnected=await desk.check(checkpoint);
 a.equal(disconnected.status,503);
 a.match(disconnected.body,/Receipt source unavailable/);
 a.doesNotMatch(disconnected.body,/secret-shaped/);
 a.match(disconnected.body,/Check this same hash again/);
 const miss={txHash:e.hash,status:'NOT_FOUND',oldestLedger:e.ledger-1,latestLedger:e.ledger+1};
 receipt=miss;
 const pending=await desk.check(checkpoint);
 a.match(pending.body,/No receipt found for this hash/);
 a.match(pending.body,/Check this same hash again/);
 a.equal(reads,2);
 receipt={...miss,oldestLedger:e.ledger+1};
 const old=await desk.check(checkpoint);
 a.match(old.body,/Available history is incomplete/);
 a.doesNotMatch(old.body,/Check this same hash again/);
 receipt=syntheticOrganizerReceipt(e,key,{status:'FAILED',...metadata(e,{failed:true})});
 const failed=await desk.check(checkpoint);
 a.match(failed.body,/Exact transaction failed/);
 a.doesNotMatch(failed.body,/Check this same hash again/);
 a.equal(reads,4);
});
