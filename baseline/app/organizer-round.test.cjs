'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {inspectDraft,sample}=require('./operator-model.cjs');
const {createOperatorServer}=require('./operator-server.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const sponsor=g(31),issuer=g(32),reviewers=[g(33),g(34),g(35)],recipients=[g(36),g(37),g(38)],saltHex='19'.repeat(32);
const asset=new Asset('RCUSD',issuer).contractId(Networks.TESTNET);
const csv='name,address,amount,lane\n"Fictional, river group",'+recipients[0]+',2.5000001,clear\nPark repair,'+recipients[1]+',1.2500002,hold\nTest library,'+recipients[2]+',3.1250003,clear';
const fields={title:'Custom three civic grants',asset,sponsor,cap:'8',now:'100',decision:'158',claim:'194',reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],csv};
const policy=inspectDraft(fields).preview.policy;
const pool='68750006',zero={funded:false,closed:false,pending:true,approvals:0,rejections:0,basePaid:0,tranchePaid:0,totalPaid:'0',totalRefunded:'0'};
const snapshots=(params,extras={})=>({network:Networks.TESTNET,ledger:112,maxTtl:130000,
 asset:{contract:asset,issuer,decimals:7,canonical:true},code:{hash:TESTED_WASM,available:true},
 accounts:Object.fromEntries([sponsor,...reviewers,...recipients].map(a=>[a,{active:true,assetAuthorized:true,feeReady:true,assetBalance:'90000000',receiveHeadroom:'90000000'}])),
 deploymentSlot:{salt:saltHex,source:sponsor,contract:params.round,available:true},...extras});
function envelope(op,{source=sponsor,network=Networks.TESTNET,sequence='10',batch=false,ledger=110,status='SUCCESS'}={}){
 const builder=new TransactionBuilder(new Account(source,sequence),{fee:'100',networkPassphrase:network}).setTimeout(60).addOperation(op);
 if(batch)builder.addOperation(op);
 const tx=builder.build();
 // Intentionally no private keys or signatures. Simulated RPC SUCCESS values are not live receipts.
 return {hash:Buffer.from(tx.hash()).toString('hex'),envelopeXdr:tx.toXDR(),ledger,status};
}
const op=packet=>xdr.Operation.fromXDR(packet.operationXdr,'base64');
async function worksheet(t){
 const s=createOperatorServer();
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 t.after(()=>s.close());
 const url='http://127.0.0.1:'+s.address().port+'/organizer/preview';
 const r=await fetch(url,{method:'POST',body:new URLSearchParams(fields)});
 assert.equal(r.status,200);
 const html=await r.text();
 assert.match(html,/No payment evidence in a draft/);
 const extract=html.match(/<textarea id="planner-input"[^>]*>([^]*?)<\/textarea>/)[1];
 const input=JSON.parse(extract.replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'));
 assert.equal(input.fields.csv,fields.csv);
 assert.equal(input.provenance,'entered-draft');
 return input;
}
test('custom worksheet enters exact CSV, plans unsigned deploy and fund, then attaches only the reconciled funded round',async t=>{
 const input=await worksheet(t), options={input,assetIssuer:issuer,saltHex};
 const deploy=await organizerRound({...options,phase:'deploy'},{readSnapshot:async p=>snapshots(p)});
 assert.equal(deploy.poolBaseUnits,pool);
 const create=op(deploy).body.invokeHostFunctionOp.hostFunction.createContractV2;
 const exact=scValToNative(create.constructorArgs[0]);
 assert.deepEqual(exact.recipients,recipients);
 assert.deepEqual(exact.baseline,[25000001n,12500002n,31250003n]);
 assert.equal(exact.dispute,1);
 const receipt1=envelope(op(deploy));
 const snapshot=p=>snapshots(p,{round:{id:deploy.round,wasmHash:TESTED_WASM,
   deployReceipt:{status:'SUCCESS',hash:receipt1.hash,ledger:receipt1.ledger,contract:deploy.round,source:sponsor},
   policy,pool,state:zero}});
 let reader=async h=>h===receipt1.hash?receipt1:undefined;
 const ready={...options,phase:'fund',deployHash:receipt1.hash};
 const fund=await organizerRound(ready,{readSnapshot:async p=>snapshot(p),readReceipt:reader});
 assert.equal(deploy.policyDigest,fund.policyDigest);
 const invoke=op(fund).body.invokeHostFunctionOp.hostFunction.invokeContract;
 assert.equal(Address.fromScAddress(invoke.contractAddress).toString(),deploy.round);
 assert.equal(Buffer.from(invoke.functionName.bytes).toString(),'fund');
 assert.deepEqual(invoke.args,[]);
 const receipt2=envelope(op(fund),{sequence:'11',ledger:111});
 reader=async h=>h===receipt1.hash?receipt1:h===receipt2.hash?receipt2:undefined;
 const evidence={id:deploy.round,network:Networks.TESTNET,ledger:112,wasmHash:TESTED_WASM,policy,pool,
  state:{...zero,funded:true},asset:{sac:asset,issuer,code:'RCUSD'},
  bonuses:inspectDraft(fields).preview.grants.map(x=>x.bonus)};
 const submit={...options,phase:'attach',deployHash:receipt1.hash,fundHash:receipt2.hash};
 const attached=await organizerRound(submit,{readReceipt:reader,readFundedRound:async()=>structuredClone(evidence)});
 assert.equal(attached.id,deploy.round);
 assert.deepEqual(attached.receipts.map(x=>[x.label,x.hash]),[['deploy Custom',receipt1.hash],['fund Custom',receipt2.hash]]);
 // No arbitrary incoming proof URLs or paid labels are copied.
 assert.equal(JSON.stringify(attached,(_,v)=>typeof v==='bigint'?String(v):v).includes('Fictional, river group'),false);
 for(const [forged,pattern] of [
  [envelope(new Contract(deploy.round).call('inspect'),{ledger:111}),/exact action/],
  [envelope(op(fund),{source:g(88),ledger:111}),/exact action/],
  [envelope(op(fund),{network:Networks.PUBLIC,ledger:111}),/exact action/],
  [envelope(op(fund),{batch:true,ledger:111}),/one-operation/],
  [{...receipt2,status:'NOT_FOUND'},/not confirmed/],
 ]){
  await assert.rejects(()=>organizerRound({...submit,fundHash:forged.hash},{readReceipt:async h=>h===receipt1.hash?receipt1:forged,
   readFundedRound:async()=>evidence}),pattern);
 }
 for(const corrupt of [v=>v.ledger=110,v=>v.state.funded=false,v=>v.bonuses[0]='0',v=>v.wasmHash='ff'.repeat(32),v=>v.policy.recipients=[...v.policy.recipients].reverse(),v=>v.pool='68750005']){
  const wrong=structuredClone(evidence);corrupt(wrong);
  await assert.rejects(()=>organizerRound(submit,{readReceipt:reader,readFundedRound:async()=>wrong}),/No funded board attached/);
 }
 // Exact deploy receipt remains independently required for the fund plan.
 await assert.rejects(()=>organizerRound({...ready,saltHex:'ab'.repeat(32)},{readSnapshot:async p=>snapshot(p),readReceipt:reader}),/exact action/);
 await assert.rejects(()=>organizerRound(ready,{readSnapshot:async p=>snapshot(p),readReceipt:async()=>({...receipt1,ledger:109})}),/disagree/);
 await assert.rejects(()=>organizerRound({...ready,input:{...input,fields:{...fields,sponsor:sample.sponsor}}},{readSnapshot:async p=>snapshot(p),readReceipt:reader}),/invalid or fictional/);
});
test('integrated organizer keeps handoff opt-in and refuses a draft-only or unverified funded board',async t=>{
 const {createApp}=require('./server.cjs');
 const start=async s=>{
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));t.after(()=>s.close());
  return 'http://127.0.0.1:'+s.address().port;
 };
 const post=(url,body)=>fetch(url,{method:'POST',body:new URLSearchParams(body)});
 const off=await start(createApp({localOnly:true}));
 assert.equal((await post(off+'/organizer/chain',{})).status,403);
 let calls=0;
 const on=await start(createApp({localOnly:true,organizerChain:async o=>{
  calls++;
  if(o.phase==='deploy')return organizerRound(o,{readSnapshot:async p=>snapshots(p,{feePolicy:{estimateStroops:'32857938',capStroops:'40000000',estimateXlm:'3.2857938',capXlm:'4'}})});
  throw new Error('Test fixture has no live receipt');
 }}));
 const r=await post(on+'/organizer/preview',fields);
 assert.equal(r.status,200);
 const html=await r.text();
 assert.match(html,/Testnet organizer handoff/);
 const input=JSON.parse(html.match(/<textarea id="planner-input"[^>]*>([^]*?)<\/textarea>/)[1]
  .replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'));
 const body={savedDraft:JSON.stringify(input),assetIssuer:issuer,saltHex,phase:'deploy'};
 const d=await post(on+'/organizer/chain',body);
 assert.equal(d.status,200);const draftPage=await d.text();assert.match(draftPage,/Unsigned deploy operation checked/);
 assert.match(draftPage,/Projected network fee: 3\.2857938 test XLM.*caps the estimate at 4 test XLM.*not payment approval/);
 assert.equal((await post(on+'/organizer/chain',{...body,deployFeeCap:'5'})).status,400);
 const a=await post(on+'/organizer/chain',{...body,phase:'attach',deployHash:'88'.repeat(32),fundHash:'99'.repeat(32)});
 assert.equal(a.status,422);
 const fail=await a.text();
 assert.match(fail,/exact Testnet evidence could not be verified/);
 assert.doesNotMatch(fail,/Verified funding receipt|was paid/);
 assert.equal(calls,2);
});


test('normal organizer flow preserves public inputs, distinguishes checked receipts, and returns from the custom board without another read',async t=>{
 const {createApp}=require('./server.cjs'),{plannerInput}=require('./operator-model.cjs');
 const input=plannerInput(fields);
 const opts={input,assetIssuer:issuer,saltHex};
 const amountFee={estimateStroops:'766713',capStroops:'1000000',estimateXlm:'0.0766713',capXlm:'0.1'};
 const built=await organizerRound({...opts,phase:'deploy'},{readSnapshot:async p=>snapshots(p)});
 const deployReceipt=envelope(op(built)),fundReceipt=envelope(new Contract(built.round).call('fund'),{sequence:'11',ledger:111});
 const fundPreview={id:built.round,wasmHash:TESTED_WASM,policy,pool,state:zero,
  deployReceipt:{...deployReceipt,contract:built.round,source:sponsor}};
 const round={
  id:built.round,network:Networks.TESTNET,ledger:112,wasmHash:TESTED_WASM,policy,pool,
  state:{funded:true,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n},
  asset:{sac:asset,issuer,code:'RCUSD'},bonuses:inspectDraft(fields).preview.grants.map(x=>x.bonus),
 };
 let chainCalls=0, external=0;
 const app=createApp({localOnly:true,readModel:()=>{external++;throw Error('unexpected real read');},
  prepare:()=>{external++;throw Error('unexpected wallet');},receipt:()=>{external++;throw Error('unexpected real receipt');},
  organizerChain:o=>{
   chainCalls++;
   return organizerRound(o,{
    readSnapshot:async p=>snapshots(p,{round:fundPreview,feePolicy:amountFee}),
    readReceipt:async h=>h===deployReceipt.hash?deployReceipt:h===fundReceipt.hash?fundReceipt:undefined,
    readFundedRound:async()=>round,
   });
  }});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 t.after(()=>app.close());
 const base='http://127.0.0.1:'+app.address().port;
 const get=path=>fetch(base+path);
 const post=(path,data,headers)=>fetch(base+path,{method:'POST',headers,body:new URLSearchParams(data)});
 const decode=s=>s.replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
 const box=(html,id)=>decode(html.match(new RegExp('<textarea id="'+id+'"[^>]*>([^]*?)</textarea>'))[1]);
 const form=(phase,extras={})=>({savedDraft:JSON.stringify(input),phase,assetIssuer:issuer,saltHex,...extras});
 const home=await get('/');assert.match(await home.text(),/href="\/organizer">Organizer worksheet/);
 const entry=await get('/organizer');
 const entryHtml=await entry.text();assert.match(entryHtml,/Optional Testnet checks: prerequisites and how to stop/);
 assert.match(entryHtml,/href="\/organizer\/guide"/);
 const guide=await get('/organizer/guide');assert.equal(guide.status,200);
 assert.match(guide.headers.get('content-type'),/^text\/plain/);
 const details=await guide.text();assert.match(details,/preissued/);assert.match(details,/does not integrate or certify an organizer wallet/);
 const draft=await post('/organizer/preview',fields);
 assert.equal(draft.status,200);assert.match(await draft.text(),/No payment evidence in a draft/);
 assert.equal(chainCalls,0);

 const first=await post('/organizer/chain',form('deploy'));assert.equal(first.status,200);
 const firstPage=await first.text(), firstCopy=JSON.parse(box(firstPage,'organizer-handoff'));
 assert.match(firstPage,/Exact deploy salt:/);assert.match(firstPage,new RegExp('value="'+saltHex+'"'));
 assert.match(firstPage,/<option value="deploy" selected>/);assert.match(firstPage,/paste its transaction hash and select step 2/);
 assert.deepEqual(firstCopy.handoff,{phase:'deploy',assetIssuer:issuer,saltHex,deployHash:'',fundHash:''});
 assert.equal(firstCopy.draft.fields.csv,fields.csv);
 assert.equal(chainCalls,1);

 const unknown='ab'.repeat(32);
 const refusal=await post('/organizer/chain',form('fund',{deployHash:unknown}));
 assert.equal(refusal.status,422);const refusalHtml=await refusal.text();
 assert.match(refusalHtml,/<option value="fund" selected>/);
 assert.match(refusalHtml,new RegExp('value="'+unknown+'"'));
 assert.doesNotMatch(refusalHtml,/Checked deployment receipt:|Funding has only been simulated/);

 const second=await post('/organizer/chain',form('fund',{deployHash:deployReceipt.hash}));
 assert.equal(second.status,200);const fundPage=await second.text();
 assert.match(fundPage,/<option value="fund" selected>/);
 assert.match(fundPage,/Checked deployment receipt:/);
 assert.match(fundPage,new RegExp('transactions/'+deployReceipt.hash));
 assert.match(fundPage,/Funding has only been simulated/);
 assert.doesNotMatch(fundPage,/Independently checked funding receipt/);
 const saved=box(fundPage,'organizer-handoff');
 const resumed=await post('/organizer/reopen',{savedDraft:saved});
 assert.equal(resumed.status,200);const resumedPage=await resumed.text();
 assert.match(resumedPage,/Prior checks were not restored and nothing was sent to Testnet/);
 assert.match(resumedPage,/<option value="fund" selected>/);
 assert.doesNotMatch(resumedPage,/Checked deployment receipt:|Unsigned fund operation checked/);
 assert.equal(chainCalls,3,'reopening does not check or broadcast anything');

 const third=await post('/organizer/chain',form('attach',{deployHash:deployReceipt.hash,fundHash:fundReceipt.hash}));
 assert.equal(third.status,200);const board=await third.text();
 assert.match(board,/>Default payout board<\/a>/);
 assert.match(board,/one-time checked snapshot/);
 assert.match(board,/Independently checked deployment receipt/);
 assert.match(board,/Independently checked funding receipt/);
 assert.match(board,new RegExp('transactions/'+deployReceipt.hash));
 assert.match(board,new RegExp('transactions/'+fundReceipt.hash));
 assert.match(board,/0 RCUSD paid/);
 assert.match(board,/Return to this organizer handoff/);
 const attachedCopy=box(board,'attached-handoff');
 assert.deepEqual(JSON.parse(attachedCopy).handoff,{phase:'attach',assetIssuer:issuer,saltHex,deployHash:deployReceipt.hash,fundHash:fundReceipt.hash});
 const reopenBoard=await post('/organizer/reopen',{savedDraft:attachedCopy});
 assert.equal(reopenBoard.status,200);
 const boardReopened=await reopenBoard.text();
 assert.match(boardReopened,/<option value="attach" selected>/);
 assert.doesNotMatch(boardReopened,/Independently checked funding receipt|Checked deployment receipt:/);
 const defaultBoard=await get('/');assert.match(await defaultBoard.text(),/Fictional practice board/);
 assert.equal(chainCalls,4);
 assert.equal(external,0);
});
test('organizer handoff never reflects secret-shaped inputs, trusts saved receipts or activates the default-off mode',async t=>{
 const {createApp}=require('./server.cjs'),{plannerInput}=require('./operator-model.cjs');
 const {saveHandoff}=require('./organizer-resume.cjs');
 const input=plannerInput(fields);
 const secret='S'+'A'.repeat(55);
 const publicState={phase:'fund',assetIssuer:issuer,saltHex,deployHash:'ab'.repeat(32),fundHash:''};
 const saved=saveHandoff(input,publicState);
 assert.ok(saved);assert.equal(saveHandoff(plannerInput({...fields,title:secret}),publicState),null);
 let calls=0;
 const off=createApp({localOnly:true});
 const on=createApp({localOnly:true,organizerChain:o=>{
  calls++;
  // The raw bad field still reaches the unchanged validator and is refused,
  // but it is never reflected by the rendered form or resume packet.
  return organizerRound(o,{readReceipt:async()=>undefined});
 }});
 const start=async s=>{
  await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>s.close());
  return 'http://127.0.0.1:'+s.address().port;
 };
 const [a,b]=await Promise.all([start(off),start(on)]);
 const post=(base,path,data)=>fetch(base+path,{method:'POST',body:new URLSearchParams(data)});
 const pause=await post(a,'/organizer/reopen',{savedDraft:saved});
 assert.equal(pause.status,200);const pausePage=await pause.text();
 assert.match(pausePage,/Organizer handoff reopened/);
 assert.doesNotMatch(pausePage,/id="handoffPhase"/);
 assert.match(pausePage,/id="organizer-handoff"/);
 assert.equal((await post(a,'/organizer/chain',{savedDraft:JSON.stringify(input),...publicState})).status,403);
 const bad=await post(b,'/organizer/chain',{savedDraft:JSON.stringify(input),...publicState,saltHex:secret});
 assert.equal(bad.status,422);const badPage=await bad.text();
 assert.doesNotMatch(badPage,new RegExp(secret));
 assert.match(badPage,/<option value="fund" selected>/);
 assert.doesNotMatch(badPage,/Checked deployment receipt:/);
 for(const edit of [o=>{o.handoff.saltHex=secret;},o=>{o.handoff.signedEnvelope=secret;},o=>{o.draft.fields.csv=sample.csv;}]){
  const malformed=JSON.parse(saved);edit(malformed);
  const r=await post(b,'/organizer/reopen',{savedDraft:JSON.stringify(malformed)});
  assert.equal(r.status,400);assert.doesNotMatch(await r.text(),new RegExp(secret));
 }
 const encoded=JSON.parse(saved);encoded.draft.fields.title='SECRET_MARKER';
 const escaped=JSON.stringify(encoded).replace('SECRET_MARKER','\\u0053'+'A'.repeat(55));
 assert.equal(JSON.parse(escaped).draft.fields.title,secret);
 const encodedRefused=await post(b,'/organizer/reopen',{savedDraft:escaped});
 assert.equal(encodedRefused.status,400);assert.doesNotMatch(await encodedRefused.text(),new RegExp(secret));
 assert.equal(calls,1,'malformed saved state never reaches the chain executor');
});


test('public draft validation on preview, legacy reopening, and phase submission never renders credential-shaped draft fields',async t=>{
 const {createApp}=require('./server.cjs'),{plannerInput}=require('./operator-model.cjs');
 const marker='S'+'B'.repeat(55);
 let chainCalls=0;
 const app=createApp({localOnly:true,organizerChain:async()=>{chainCalls++;throw Error('not needed');}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 t.after(()=>app.close());
 const post=(path,data)=>fetch('http://127.0.0.1:'+app.address().port+path,{method:'POST',body:new URLSearchParams(data)});
 for(const edited of [{...fields,title:marker},{...fields,csv:fields.csv.replace('Park repair',marker)}]){
  const original=plannerInput(fields);
  assert.equal(plannerInput(edited),null);
  assert.equal(inspectDraft(edited).preview,null);
  const preview=await post('/organizer/preview',edited);
  assert.equal(preview.status,422);
  const previewHtml=await preview.text();
  assert.match(previewHtml,/A possible credential was not kept/);
  assert.doesNotMatch(previewHtml,new RegExp(marker));

  original.fields=edited;
  const savedDraft=JSON.stringify(original);
  const legacy=await post('/organizer/reopen',{savedDraft});
  assert.equal(legacy.status,422);
  const legacyHtml=await legacy.text();
  assert.match(legacyHtml,/A possible credential was not kept/);
  assert.doesNotMatch(legacyHtml,new RegExp(marker));

  const chain=await post('/organizer/chain',{savedDraft,phase:'fund',assetIssuer:issuer,saltHex,deployHash:'ab'.repeat(32)});
  assert.equal(chain.status,400);
  assert.doesNotMatch(await chain.text(),new RegExp(marker));
 }
 assert.equal(chainCalls,0);
});
