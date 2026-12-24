'use strict';
const {once}=require('node:events');
const {test}=require('node:test');
const a=require('node:assert/strict');
const {Address,Asset,Networks,TransactionBuilder,scValToNative}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {NATIVE_TESTNET_SAC,exactTestnetAsset}=require('./organizer-asset.cjs');
const {readOfficialEvidence,roundEvidenceKeys}=require('./organizer-testnet-evidence.cjs');
const {TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const native=mode=>fixture(mode,{native:true});
const testnetHash=t=>Buffer.from(t.hash()).toString('hex');

test('native organizer derives only the canonical Testnet SAC without issuer and plans exact unsigned deployment and funding',async()=>{
 const f=native(),r=f.registry;
 a.equal(r.asset,'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC');
 a.equal(r.asset,NATIVE_TESTNET_SAC);
 a.equal(exactTestnetAsset(r.asset,undefined).isNative(),true);
 a.equal(exactTestnetAsset(Asset.native().contractId(Networks.PUBLIC),''),null);
 a.equal(exactTestnetAsset(r.asset,r.sponsor),null);
 for(const [phase,fee] of [['deploy','32857938'],['fund','766713']]){
  const before=Math.floor(Date.now()/1000);
  const e=(await f.run(phase)).unsignedEnvelope,t=TransactionBuilder.fromXDR(e.xdr,Networks.TESTNET);
  a.equal(e.issuer,'');a.equal(e.poolBaseUnits,'9000000');a.equal(e.asset,r.asset);a.equal(e.source,r.sponsor);
  a.equal(t.signatures.length,0);a.equal(t.operations.length,1);a.equal(t.fee,fee);a.equal(t.source,r.sponsor);
  a.deepEqual(t.ledgerBounds,{minLedger:112,maxLedger:122});
  a.equal(t.timeBounds.minTime,'0');a.ok(Number(t.timeBounds.maxTime)>=before+89);
  a.equal(e.expires,new Date(Number(t.timeBounds.maxTime)*1000).toISOString());
  a.equal(e.expiresBeforeLedger,122);a.equal(testnetHash(t),e.hash);
  a.notEqual(testnetHash(TransactionBuilder.fromXDR(e.xdr,Networks.PUBLIC)),e.hash);
  if(phase==='deploy'){
   const constructor=t.operations[0].func.createContractV2.constructorArgs[0];
   a.equal(scValToNative(constructor).asset,r.asset);
  }else{
   const op=t.operations[0];
   a.equal(Address.fromScAddress(op.func.invokeContract.contractAddress).toString(),r.round);
   a.equal(Buffer.from(op.func.invokeContract.functionName.bytes).toString(),'fund');
   const transfer=op.auth[0].rootInvocation.subInvocations[0].function.contractFn;
   a.equal(Address.fromScAddress(transfer.contractAddress).toString(),r.asset);
   a.deepEqual(transfer.args.map(scValToNative),[r.sponsor,r.round,9000000n]);
  }
 }
 a.deepEqual(f.metrics(),{chainReads:2,simulations:2,attempts:2});
});

test('native pool and network fees share the post-reserve budget; injected negative controls cannot export',async()=>{
 for(const [phase,mode,message] of [
  ['deploy','native-deploy-fund-reserve',/later funding fee cap/],
  ['fund','insufficient-native-pool',/full pool.*projected fee/],
  ['fund','native-selling-liability',/full pool.*projected fee/],
  ['fund','no-native-headroom',/authorization\/headroom/],
  ['fund','wrong-asset',/exact unsigned/],
  ['fund','wrong-amount',/exact unsigned/],
  ['fund','wrong-destination',/exact unsigned/],
  ['fund','extra-child',/exact unsigned/],
  ['fund','over-cap',/above.*fund cap/],
  ['fund','unexpected-assembled-fee',/exact unsigned/],
  ['fund','stale',/simulation did not pass/],
  ['fund','restore',/restoration/],
 ])await a.rejects(()=>native(mode).run(phase),message,mode);
 const f=native();
 await a.rejects(()=>f.run('deploy',{assetIssuer:f.registry.sponsor}),/with no issuer/);
 await a.rejects(()=>f.run('attach',{deployHash:f.registry.deployHash,fundHash:'99'.repeat(32)}),/No funded board can attach/);
 a.deepEqual(f.metrics(),{chainReads:0,simulations:0,attempts:0});
});

test('official evidence transport asks for the exact canonical native SAC and refuses invalid native selector before reading',async()=>{
 const f=native(),{round,asset,sponsor}=f.registry;
 const expected=roundEvidenceKeys({round,asset,accounts:[sponsor],wasmHash:TESTED_WASM});
 const methods=[];
 const run=(assetContract,assetIssuer)=>readOfficialEvidence({round,assetContract,assetIssuer,accounts:[sponsor]},{
  clock:()=>2_005_000,fetchImpl:async(url,options)=>{
   a.equal(url,'https://soroban-testnet.stellar.org');
   a.equal(options.credentials,'omit');a.equal(options.redirect,'error');
   const {method,id,params}=JSON.parse(options.body);methods.push(method);
   if(method==='getLedgerEntries')a.deepEqual(params.keys,expected);
   return {ok:true,json:async()=>({jsonrpc:'2.0',id,result:method==='getNetwork'?{passphrase:Networks.TESTNET}:
    method==='getLatestLedger'?{sequence:101,id:'fe'.repeat(32),closeTime:'2000',protocolVersion:30}:{latestLedger:101,entries:[]}})};
  }
 });
 await a.rejects(()=>run(Asset.native().contractId(Networks.PUBLIC),''),/canonical Testnet XLM/);
 await a.rejects(()=>run(asset,sponsor),/canonical Testnet XLM/);
 a.deepEqual(methods,[]);
 // Valid selector reaches only the exact Testnet reads, then fails closed for absent live WASM.
 await a.rejects(()=>run(asset,undefined),/Pinned WASM/);
 a.deepEqual(methods,['getNetwork','getLatestLedger','getLedgerEntries','getLatestLedger']);
});

test('real organizer HTTP entry offers unsigned native steps only, never a native funded board',async()=>{
 const f=native(),{app,registry:r}=f;
 const classic=fixture();
 app.listen(0,'127.0.0.1');await once(app,'listening');
 classic.app.listen(0,'127.0.0.1');await once(classic.app,'listening');
 const address='http://127.0.0.1:'+app.address().port;
 const rcAddress='http://127.0.0.1:'+classic.app.address().port;
 const post=(path,values)=>fetch(address+path,{method:'POST',body:new URLSearchParams(values)});
 const envelope=body=>body.match(/<section id="organizer-unsigned-envelope"[\s\S]*?<\/section>/)?.[0]??'';
 try{
  const draft=await post('/organizer/preview',r.fields);
  a.equal(draft.status,200);
  const html=await draft.text();
  a.match(html,/Use it for inspection and cancellation only/);a.doesNotMatch(html,/name="assetIssuer"|value="attach"/);
  const savedDraft=JSON.stringify(require('./operator-model.cjs').plannerInput(r.fields));
  const q={savedDraft,saltHex:r.salt};
  for(const phase of ['deploy','fund']){
   const res=await post('/organizer/chain',{...q,phase,...(phase==='fund'?{deployHash:r.deployHash}:{})});
   a.equal(res.status,200);const body=await res.text();
   a.match(body,/Full unsigned Stellar Testnet transaction/);a.match(body,/test XLM\./);
   a.match(body,/before ledger 122/);a.match(body,/Prepared transaction hash/);
   a.match(body,/Native XLM has no issuer/);a.doesNotMatch(body,/Independently checked funding receipt/);
   const box=envelope(body);
   a.match(box,/The preview did not charge a fee/);
   a.match(box,/network charge up to the quoted fee/);
   a.match(box,/choose Reject or Cancel.*Do not sign or submit.*Copy this full unsigned envelope/);
   a.doesNotMatch(box,/Fund this exact round with|This deployment moves no XLM|a submitted hash is unclear/);
   a.match(box,phase==='deploy'?/does not transfer pool funds or pay grants/:/Funding preview only: simulated transfer of 0\.9 test XLM/);
   const rc=classic.registry,classicDraft=JSON.stringify(require('./operator-model.cjs').plannerInput(rc.fields));
   const rcRes=await fetch(rcAddress+'/organizer/chain',{method:'POST',body:new URLSearchParams({
    savedDraft:classicDraft,assetIssuer:rc.issuer,saltHex:rc.salt,phase,...(phase==='fund'?{deployHash:rc.deployHash}:{})})});
   a.equal(rcRes.status,200);const rcBody=await rcRes.text(),rcBox=envelope(rcBody);
   a.match(rcBox,/a submitted hash is unclear/);
   a.doesNotMatch(rcBox,/choose Reject or Cancel/);
   a.match(rcBox,phase==='deploy'?/This deployment moves no RCUSD/:/Fund this exact round with 0\.9 test RCUSD/);
   if(phase==='fund')a.match(rcBody,/After a separate confirmed funding transaction, paste its hash and select step 3 to verify both receipts/);
  }
  const rejected=await post('/organizer/chain',{...q,phase:'attach',deployHash:r.deployHash,fundHash:'99'.repeat(32)});
  a.equal(rejected.status,422);
  a.match(await rejected.text(),/No funded board can attach/);
  const guide=await fetch(address+'/organizer/guide');
  a.equal(guide.status,200);const docs=await guide.text();
  const nativeGuide=docs.split('## Optional native Testnet XLM preparation')[1].split('## RCUSD: work through the three phases')[0];
  a.match(nativeGuide,/preview charges nothing/);
  a.match(nativeGuide,/Reject or Cancel\. Do not sign or\nsubmit/);
  a.match(nativeGuide,/There is no native step 3/);
  a.doesNotMatch(nativeGuide,/separate funding transaction|add that transaction hash|check both receipts and attach/i);
  a.match(docs,/3\. \*\*RCUSD only: check both receipts and attach\.\*\*/);
 }finally{await Promise.all([new Promise(ok=>app.close(ok)),new Promise(ok=>classic.app.close(ok))]);}
});
