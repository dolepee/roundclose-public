'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Account,Address,Contract,Networks,StrKey,TransactionBuilder,hash,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {inspectDraft,plannerInput,sample}=require('./operator-model.cjs');
const {TESTED_WASM,deploymentOperation,normalizePolicy}=require('./organizer-testnet-plan.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {NativeAttachError,createNativeReceiptReader,saveNativeReceiptPacket}=require('./native-round-read.cjs');
const {OrganizerGateError,TestnetLedgerDrift}=require('./organizer-gate-error.cjs');
const {createOfficialReadRpc,readOfficialNativeInspection,readPinnedLedger,roundEvidenceKeys}=require('./organizer-testnet-evidence.cjs');

const {registry:r}=fixture('',{native:true}),draft=plannerInput(r.fields);
const {preview}=inspectDraft(r.fields),policy=normalizePolicy(preview.policy),pool=preview.total;
const address=id=>new Address(id).toScVal(),u64=n=>nativeToScVal(n,{type:'u64'}),ext=xdr.ExtensionPoint.v0;
const transfer=(amount=pool)=>new xdr.ContractEvent({
 ext:ext(),contractId:new xdr.ContractId(StrKey.decodeContract(r.asset)),type:xdr.ContractEventType.contract,
 body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({
  topics:[xdr.ScVal.scvSymbol('transfer'),address(r.sponsor),address(r.round),xdr.ScVal.scvString('native')],
  data:nativeToScVal(amount,{type:'i128'}),
 })),
});
function metadata(events,returned){
 const commitment=hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events}).toXDR());
 const operation=xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(
  xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(commitment)));
 const resultXdr=new xdr.TransactionResult({
  feeCharged:xdr.Int64.fromString('700000'),result:xdr.TransactionResultResult.txSuccess([operation]),ext:xdr.TransactionResultExt.v0(),
 }).toXDR('base64');
 const resultMetaXdr=xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
  ext:ext(),txChangesBefore:[],operations:[new xdr.OperationMetaV2({ext:ext(),changes:[],events})],txChangesAfter:[],
  sorobanMeta:new xdr.SorobanTransactionMetaV2({ext:xdr.SorobanTransactionMetaExt.v0(),returnValue:returned}),events:[],diagnosticEvents:[],
 })).toXDR('base64');
 return {resultXdr,resultMetaXdr};
}
function receipt(op,ledger,n,meta){
 const tx=new TransactionBuilder(new Account(r.sponsor,String(n)),{fee:'900000',networkPassphrase:Networks.TESTNET})
  .setTimebounds(0,1900000000).addOperation(op).build();
 assert.equal(tx.signatures.length,0);
 return {txHash:Buffer.from(tx.hash()).toString('hex'),ledger,applicationOrder:n,oldestLedger:103,latestLedger:115,
  feeBump:false,status:'SUCCESS',envelopeXdr:tx.toXDR('base64'),...meta};
}
const binding=()=>({
 deploy:receipt(deploymentOperation(policy,r.salt),112,2,metadata([],address(r.round))),
 fund:receipt(new Contract(r.round).call('fund'),114,3,metadata([transfer()],u64(pool))),
});
function makePacket(m=binding()){
 return {draft:structuredClone(draft),assetContract:r.asset,saltHex:r.salt,
  deploy:{hash:m.deploy.txHash,ledger:m.deploy.ledger},fund:{hash:m.fund.txHash,ledger:m.fund.ledger}};
}
const encode=p=>saveNativeReceiptPacket(p);
function stateOutput({funded=true,paid=false,wrongPool=false,expired=false,closed=false,paidOverride}={}){
 const encodedPolicy=deploymentOperation(policy,r.salt).body.invokeHostFunctionOp.hostFunction.createContractV2.constructorArgs[0];
 const state={approvals:xdr.ScVal.scvU32(0),base_paid:xdr.ScVal.scvU32(paid?1:0),closed:xdr.ScVal.scvBool(closed),
  decision:xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(expired?'Expired':'Pending')]),funded:xdr.ScVal.scvBool(funded),
  rejections:xdr.ScVal.scvU32(0),total_paid:u64(paidOverride??(paid?6000000n:0n)),total_refunded:u64(closed?9000000n:expired?3000000n:0n),tranche_expired:xdr.ScVal.scvBool(expired),tranche_paid:xdr.ScVal.scvU32(0)};
 return xdr.ScVal.scvVec([encodedPolicy,xdr.ScVal.scvMap(Object.entries(state).map(([k,val])=>
  new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol(k),val}))),xdr.ScVal.scvVec(preview.grants.map(g=>u64(g.bonus))),u64(wrongPool?pool+1n:pool)]);
}
function fake({receiptEdit,simEdit,proofEdit,beforeInspect,afterInspect,network=Networks.TESTNET,initialLedger=115,advanceOnWait=false}={}){
 const m=binding(), packet=makePacket(m), reads=[], waits=[], simulations=[];
 let inspections=0,ledger=initialLedger;
 const api={async simulateTransaction(tx,resources,auth){
  assert.equal(auth,'enforce');assert.equal(resources,undefined);
  assert.equal(tx.source,r.sponsor);assert.equal(tx.sequence,'124');assert.equal(tx.signatures.length,0);
  assert.equal(tx.operations.length,1);
  const call=tx.operations[0].func.invokeContract;
  assert.equal(Address.fromScAddress(call.contractAddress).toString(),r.round);
  assert.equal(Buffer.from(call.functionName.bytes).toString(),'inspect');assert.deepEqual(call.args,[]);
  simulations.push(ledger);
  const sim={latestLedger:ledger,transactionData:{},result:{auth:[],retval:stateOutput({paid:ledger>115})}};
  return simEdit?.(sim,inspections)??sim;
 }};
 const read=async(request,inspect)=>{
  assert.deepEqual(request,{round:r.round,assetContract:r.asset,sponsor:r.sponsor});
  ++inspections;
  await beforeInspect?.(inspections);
  const proof={network:Networks.TESTNET,round:r.round,asset:r.asset,assetKind:'stellar-asset-contract',codeHash:TESTED_WASM,ledger,
   roundObservation:'live-pinned-instance',observedAccounts:[{account:r.sponsor,active:true,sequence:'123'}]};
  proofEdit?.(proof);
  const snapshot=await inspect(proof);
  afterInspect?.(inspections);
  return snapshot;
 };
 const fetchImpl=async(url,opts)=>{
  assert.equal(url,'https://soroban-testnet.stellar.org');assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
  const req=JSON.parse(opts.body);
  reads.push(req);
  let result;
  if(req.method==='getNetwork')result={passphrase:network};
  else{
   assert.equal(req.method,'getTransaction');
   assert.equal(req.params.xdrFormat,'base64');
   const phase=req.params.hash===m.deploy.txHash?'deploy':'fund';
   assert.equal(req.params.hash,m[phase].txHash);
   result=structuredClone(m[phase]);
   receiptEdit?.(phase,result);
  }
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result})};
 };
 const reader=createNativeReceiptReader({api,read,fetchImpl,wait:async ms=>{waits.push(ms);if(advanceOnWait)ledger++;}});
 return {packet,reads,simulations,waits,metrics:()=>inspections,reopen:(p=packet)=>reader.reopen(typeof p==='string'?p:encode(p)),
  next:()=>{ledger++;}};
}
const code=(kind)=>e=>e instanceof NativeAttachError&&e.code===kind;
test('hidden reopen re-reads saved native public references and verifies synthetic SDK G-to-C funding, never a board',async()=>{
 const f=fake(),saved=encode(f.packet);
 const a=await f.reopen(saved);
 assert.deepEqual(Object.keys(a),['kind','funding']);
 assert.deepEqual(a.funding.asset,NATIVE_TESTNET_XLM);
 assert.equal(a.kind,'native-funding-read-only');assert.equal(a.funding.currentLedger,115);
 assert.equal(a.funding.fundedStroops,'9000000');assert.equal(a.funding.remainingCommittedStroops,'9000000');
 assert.deepEqual(a.funding.deploy,f.packet.deploy);assert.deepEqual(a.funding.fund,f.packet.fund);
 f.next();
 const b=await f.reopen(saved);
 assert.equal(b.funding.currentLedger,116);assert.equal(b.funding.remainingCommittedStroops,'3000000');
 assert.deepEqual(f.reads.map(x=>x.method),['getNetwork','getTransaction','getTransaction','getNetwork','getTransaction','getTransaction']);
 assert.deepEqual(f.simulations,[115,116]);assert.equal(f.metrics(),2);
});
test('invalid saved or fallback-like inputs never contact a reader',async()=>{
 const f=fake();
 for(const edit of [
  p=>delete p.assetContract,p=>{p.assetContract=fixture().registry.asset;},p=>{p.draft.fields.asset=fixture().registry.asset;},
  p=>{p.draft=plannerInput(sample);},p=>{p.draft.fields.title='S'+'A'.repeat(55);},p=>{p.saltHex='abcd';},
  p=>{p.deploy.hash=p.fund.hash;},p=>{p.deploy.ledger=p.fund.ledger+1;},p=>{p.fund.ledger='114';},
  p=>{p.deploy.ledger=0;},p=>{p.fund.ledger=4294967296;},p=>{p.schema='roundclose/organizer-handoff/v1';},
  p=>{p.issuer=r.sponsor;},p=>{p.fund.signedEnvelope='not persisted';},
 ]){
  const p=JSON.parse(encode(f.packet));edit(p);
  await assert.rejects(()=>f.reopen(JSON.stringify(p)),code('invalid-packet'));
 }
 for(const raw of [JSON.stringify(draft),'x'.repeat(35_000),'',null]){
  const reader=createNativeReceiptReader({fetchImpl:async()=>assert.fail('must not read')});
  await assert.rejects(()=>reader.reopen(raw),code('invalid-packet'));
 }
 assert.throws(()=>encode({...f.packet,issuer:r.sponsor}),code('invalid-packet'));
 assert.throws(()=>encode(null),code('invalid-packet'));
 assert.equal(f.reads.length,0);assert.deepEqual(f.simulations,[]);
});
test('exact receipt retention, failures and incomplete metadata are typed and never fall back or inspect',async()=>{
 for(const [edit,expected] of [
  [m=>{m.status='NOT_FOUND';m.oldestLedger=114;},'receipt-outside-retention'],
  [m=>{m.status='NOT_FOUND';},'receipt-not-found'],
  [m=>{m.status='FAILED';},'receipt-failed'],
  [m=>{m.status='SUCCESS';delete m.resultMetaXdr;},'receipt-incomplete'],
  [m=>{m.resultXdr='AAAA';},'receipt-incomplete'],
  [m=>{m.envelopeXdr='AAAA';},'receipt-incomplete'],
  [m=>{m.resultMetaXdr='AAAA';},'receipt-incomplete'],
  [m=>{m.txHash='99'.repeat(32);},'receipt-incomplete'],
  [m=>{m.ledger++;},'receipt-incomplete'],
  [m=>{m.feeBump=true;},'receipt-incomplete'],
  [m=>{m.latestLedger=0;},'receipt-incomplete'],
 ]){
  const f=fake({receiptEdit:(phase,m)=>{if(phase==='deploy')edit(m);}});
  await assert.rejects(()=>f.reopen(),code(expected));
  assert.deepEqual(f.reads.map(x=>x.method),['getNetwork','getTransaction']);assert.equal(f.metrics(),0);
 }
 const f=fake({network:Networks.PUBLIC});
 await assert.rejects(()=>f.reopen(),code('wrong-network'));assert.equal(f.reads.length,1);
});
test('unsigned read rejects weak or changing state, retries only proved forward ledger drift four times',async()=>{
 const f=fake({beforeInspect:n=>{if(n===1)throw new TestnetLedgerDrift('entries ahead');},
  simEdit:(sim,n)=>{if(n===2)sim.latestLedger++;return sim;},afterInspect:n=>{if(n===3)throw new TestnetLedgerDrift('final head ahead');}});
 assert.equal((await f.reopen()).funding.currentLedger,115);
 assert.deepEqual(f.waits,[173,246,319]);assert.deepEqual(f.simulations,[115,115,115]);assert.equal(f.reads.length,3);
 const exhausted=fake({simEdit:sim=>({...sim,latestLedger:sim.latestLedger+1})});
 await assert.rejects(()=>exhausted.reopen(),code('ledger-drift'));
 assert.equal(exhausted.metrics(),4);assert.equal(exhausted.waits.length,3);assert.equal(exhausted.reads.length,3);
 for(const [options,kind] of [
  [{proofEdit:p=>p.ledger--},'state-incomplete'],
  [{proofEdit:p=>p.asset=fixture().registry.asset},'state-incomplete'],
  [{proofEdit:p=>p.codeHash='ff'.repeat(32)},'state-incomplete'],
  [{proofEdit:p=>p.roundObservation='not-returned-by-live-ledger'},'state-incomplete'],
  [{proofEdit:p=>p.observedAccounts=[]},'state-incomplete'],
  [{proofEdit:p=>delete p.observedAccounts},'state-incomplete'],
  [{proofEdit:p=>delete p.observedAccounts[0].sequence},'state-incomplete'],
  [{simEdit:s=>({...s,latestLedger:114})},'state-incomplete'],
  ...[undefined,0,-1,116.5,'116',0x100000000].map(latestLedger=>[{simEdit:s=>({...s,latestLedger})},'state-incomplete']),
  [{simEdit:s=>({...s,restorePreamble:{}})},'state-incomplete'],
  [{simEdit:s=>({...s,stateChanges:[{}]})},'state-incomplete'],
  [{simEdit:s=>({...s,result:{...s.result,auth:[{}]}})},'state-incomplete'],
  [{simEdit:s=>({...s,result:{...s.result,retval:xdr.ScVal.scvVoid()}})},'state-incomplete'],
  [{simEdit:s=>({...s,latestLedger:116,result:{...s.result,retval:xdr.ScVal.scvVoid()}})},'state-incomplete'],
  [{simEdit:s=>({...s,result:{...s.result,retval:stateOutput({wrongPool:true})}})},'proof-mismatch'],
  [{simEdit:s=>({...s,result:{...s.result,retval:stateOutput({funded:false})}})},'proof-mismatch'],
  [{receiptEdit:(phase,m)=>{if(phase==='fund')Object.assign(m,metadata([transfer(pool-1n)],u64(pool)));}},'proof-mismatch'],
  [{receiptEdit:(phase,m)=>{if(phase==='fund')Object.assign(m,metadata([],u64(pool)));}},'proof-mismatch'],
 ]){
  const f=fake(options);
  await assert.rejects(()=>f.reopen(),code(kind));assert.equal(f.metrics(),1);assert.deepEqual(f.waits,[]);
 }
});
test('forward native inspection must be semantically complete before retry, with no stale successful second attempt',async()=>{
 const editMap=(value,index,transform)=>{
  const v=[...value.vec];
  v[index]=xdr.ScVal.scvMap(transform([...v[index].map]));
  return xdr.ScVal.scvVec(v);
 };
 const field=(k,val)=>new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol(k),val});
 const fieldName=entry=>Buffer.from(entry.key.sym.bytes).toString();
 function replace(value,index,key,val){
  return editMap(value,index,entries=>entries.map(e=>fieldName(e)===key?field(key,val):e));
 }
 for(const [convert,kind] of [
  [v=>editMap(editMap(v,0,()=>[]),1,()=>[]),'state-incomplete'],
  [v=>editMap(v,1,entries=>entries.filter(e=>fieldName(e)!=='tranche_expired')),'state-incomplete'],
  [v=>editMap(v,1,entries=>[...entries,entries[0]]),'state-incomplete'],
  [v=>replace(v,1,'total_paid',xdr.ScVal.scvU32(0)),'state-incomplete'],
  [v=>replace(v,1,'decision',xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Pending'),xdr.ScVal.scvSymbol('Pending')])),'state-incomplete'],
  [v=>replace(v,0,'decision_end',xdr.ScVal.scvU32(159)),'proof-mismatch'],
  [v=>replace(v,0,'baseline',xdr.ScVal.scvVec([u64(5999999n),u64(3000001n)])),'proof-mismatch'],
  [v=>replace(v,1,'tranche_expired',xdr.ScVal.scvBool(true)),'proof-mismatch'],
  [()=>stateOutput({paidOverride:1n}),'proof-mismatch'],
  [()=>stateOutput({expired:true}),'proof-mismatch'],
  [()=>stateOutput({funded:false}),'proof-mismatch'],
  [()=>stateOutput({wrongPool:true}),'proof-mismatch'],
  [v=>xdr.ScVal.scvVec([v.vec[0],v.vec[1],xdr.ScVal.scvVec([u64(2999999n),u64(0n)]),v.vec[3]]),'proof-mismatch'],
 ]){
  const f=fake({advanceOnWait:true,simEdit:(sim,attempt)=>attempt===1?
   {...sim,latestLedger:116,result:{...sim.result,retval:convert(sim.result.retval)}}:sim});
  await assert.rejects(()=>f.reopen(),code(kind));assert.equal(f.metrics(),1);assert.deepEqual(f.waits,[]);
 }
 // At ledger 158 expiry is not allowed yet. The forward observation at
 // 159 is valid at 159, but is returned only after a fresh read pinned to 159.
 const advancing=fake({initialLedger:158,advanceOnWait:true,simEdit:sim=>({
  ...sim,latestLedger:159,result:{...sim.result,retval:stateOutput({expired:true})},
 })});
 const verified=(await advancing.reopen()).funding;
 assert.equal(verified.currentLedger,159);assert.equal(verified.remainingCommittedStroops,'6000000');
 assert.deepEqual(advancing.simulations,[158,159]);assert.deepEqual(advancing.waits,[173]);
 const stalled=fake({afterInspect:()=>{throw new OrganizerGateError('Final ledger check failed.');}});
 await assert.rejects(()=>stalled.reopen(),code('state-incomplete'));
 assert.equal(stalled.metrics(),1);assert.deepEqual(stalled.waits,[]);
});
test('official evidence orchestrator brackets native inspector with ledger XDR, same account and final fresh head',async()=>{
 // Synthetic WASM bytes, not the production pin. Exercise the actual raw
 // evidence decoder and bracket independently of the high-level tested pin.
 const wasm=Buffer.from('synthetic native evidence bytes'),wasmHash=Buffer.from(hash(wasm)).toString('hex');
 const args={round:r.round,asset:r.asset,accounts:[r.sponsor],wasmHash};
 const [codeKey,assetKey,roundKey,sourceKey]=roundEvidenceKeys(args);
 const header={sequence:115,id:'fd'.repeat(32),closeTime:'2000',protocolVersion:30};
 function row(key,data){return {key,xdr:data.toXDR('base64'),lastModifiedLedgerSeq:110,liveUntilLedgerSeq:150};}
 const codeRow=row(codeKey,xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({
  ext:xdr.ContractCodeEntryExt.v0(),hash:Buffer.from(wasmHash,'hex'),code:wasm,
 })));
 function inst(key,id,executable){return row(key,xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
  ext:ext(),contract:new Address(id).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),
  durability:xdr.ContractDataDurability.persistent,val:xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({executable,storage:null})),
 })));}
 const sourceRow=row(sourceKey,xdr.LedgerEntryData.account(new xdr.AccountEntry({
  accountId:new Address(r.sponsor).toScAddress().accountId,balance:xdr.Int64.fromString('150000000'),seqNum:xdr.Int64.fromString('123'),
  numSubEntries:0,inflationDest:null,flags:0,homeDomain:Buffer.alloc(0),thresholds:Buffer.from([1,0,0,0]),signers:[],ext:xdr.AccountEntryExt.v0(),
 })));
 function harness({editBefore,editAfter,editFinal,editRows,entryHead=115,ageAfter=0}={}){
  const timeline=[];let headerReads=0,now=2005000;
  const rpc=createOfficialReadRpc(async (url,opts)=>{
   assert.equal(url,'https://soroban-testnet.stellar.org');assert.equal(opts.redirect,'error');
   const req=JSON.parse(opts.body);timeline.push(req.method);
   let result;
   if(req.method==='getNetwork')result={passphrase:Networks.TESTNET};
   else if(req.method==='getLedgerEntries'){
    assert.deepEqual(req.params,{keys:[codeKey,assetKey,roundKey,sourceKey],xdrFormat:'base64'});
    const entries=[codeRow,inst(assetKey,r.asset,xdr.ContractExecutable.contractExecutableStellarAsset()),
     inst(roundKey,r.round,xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHash,'hex'))),sourceRow].map(x=>({...x}));
    editRows?.(entries);result={latestLedger:entryHead,entries};
   }else{
    assert.equal(req.method,'getLatestLedger');
    result={...header};
    const edit=[editBefore,editAfter,editFinal][headerReads++];
    if(edit)result=edit(result)??result;
   }
   return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result})};
  });
  return {timeline,run:()=>readPinnedLedger({rpc,params:args,clock:()=>now,
   inspectNative:async p=>{
    timeline.push('unsigned inspect');now+=ageAfter;
    assert.equal(p.asset,r.asset);assert.equal(p.roundObservation,'live-pinned-instance');
    assert.deepEqual(p.observedAccounts,[{account:r.sponsor,active:true,sequence:'123'}]);
    return {standIn:true};
   }})};
 }
 const f=harness();
 assert.deepEqual(await f.run(),{standIn:true});
 assert.deepEqual(f.timeline,['getNetwork','getLatestLedger','getLedgerEntries','getLatestLedger','unsigned inspect','getLatestLedger']);
 const forward=h=>({...h,sequence:116,id:'fe'.repeat(32),closeTime:'2005'});
 for(const options of [
  {entryHead:116,editAfter:forward,editRows:entries=>{entries[3].lastModifiedLedgerSeq=116;}},
  {editAfter:forward},{editFinal:forward},
 ]){
  await assert.rejects(harness(options).run,TestnetLedgerDrift);
 }
 const malformedForward=[
  ()=>({sequence:116}),h=>({...forward(h),id:''}),h=>({...forward(h),id:[h.id]}),
  h=>({...forward(h),protocolVersion:undefined}),h=>({...forward(h),protocolVersion:0x100000000}),
  h=>({...forward(h),closeTime:2005}),h=>({...forward(h),closeTime:'2e3'}),
  h=>({...forward(h),closeTime:'1940'}),h=>({...forward(h),closeTime:'2011'}),
  h=>({...forward(h),sequence:0x100000000}),h=>({...forward(h),sequence:116.5}),
 ];
 const ordinaryMalformed=e=>!(e instanceof TestnetLedgerDrift)&&/one fresh ledger/.test(e.message);
 for(const edit of malformedForward){
  await assert.rejects(harness({editBefore:edit}).run,ordinaryMalformed);
  await assert.rejects(harness({editAfter:edit}).run,ordinaryMalformed);
  await assert.rejects(harness({editFinal:edit}).run,ordinaryMalformed);
 }
 for(const entryHead of [null,0,-1,116.5,'116',0x100000000])
  await assert.rejects(harness({entryHead}).run,ordinaryMalformed);
 await assert.rejects(harness({entryHead:116,editAfter:()=>({sequence:116})}).run,ordinaryMalformed);
 // Ordinary malformed or incomplete data must stop even when one or
 // more ledger numbers advanced; a later valid response must not mask it.
 const backward=h=>({...h,sequence:114,id:'fc'.repeat(32),closeTime:'1999'});
 const brokenProgress=[
  {entryHead:116},
  {entryHead:116,editAfter:backward},
  {entryHead:117,editAfter:forward},
  {entryHead:114,editAfter:forward},
  {editAfter:h=>({...forward(h),closeTime:'1999'})},
  {editAfter:h=>({...forward(h),protocolVersion:29})},
  {editFinal:h=>({...forward(h),id:h.id})},
 ];
 for(const options of brokenProgress)await assert.rejects(harness(options).run,ordinaryMalformed);
 const brokenBatch=[
  {editRows:rows=>{rows[2].xdr='AAAA';}},
  {editRows:rows=>{rows[2].xdr+='=';}},
  {editRows:rows=>rows.pop()},
  {editRows:rows=>rows.splice(2,1)},
  {editRows:rows=>{rows[2].key=rows[1].key;}},
  {editRows:rows=>{rows[2].key='AAAA';}},
  {editRows:rows=>{rows[2].xdr=rows[1].xdr;}},
  {editRows:rows=>{rows[3].xdr=rows[2].xdr;}},
  {editRows:rows=>{rows[1].liveUntilLedgerSeq=115;}},
  {editRows:rows=>{rows[0].liveUntilLedgerSeq=0x100000000;}},
  {editRows:rows=>{rows[0].lastModifiedLedgerSeq=117;}},
 ].map(options=>({...options,entryHead:116,editAfter:forward}));
 for(const options of brokenBatch){
  const trial=harness(options);
  await assert.rejects(trial.run,e=>(e instanceof OrganizerGateError)&&!(e instanceof TestnetLedgerDrift));
  assert.ok(!trial.timeline.includes('unsigned inspect'));
 }
 // In the actual retry loop, attempt two would pass if it were run.
 for(const options of [
  {editAfter:()=>({sequence:116})},{editFinal:()=>({sequence:116})},{entryHead:0x100000000},...brokenProgress,...brokenBatch,
 ]){
  const f=fake({beforeInspect:attempt=>attempt===1?harness(options).run():undefined});
  await assert.rejects(()=>f.reopen(),code('state-incomplete'));assert.equal(f.metrics(),1);assert.deepEqual(f.waits,[]);
  assert.deepEqual(f.simulations,[]);
 }
 const goodRetry=fake({beforeInspect:attempt=>attempt===1?harness({entryHead:116,editAfter:forward}).run():undefined});
 assert.equal((await goodRetry.reopen()).funding.currentLedger,115);
 assert.equal(goodRetry.metrics(),2);assert.deepEqual(goodRetry.waits,[173]);
 for(const options of [
  {editFinal:h=>{h.sequence--;}},{editFinal:h=>{h.id='ef'.repeat(32);}},{editFinal:h=>{h.protocolVersion++;}},
  {editFinal:h=>{h.closeTime='1999';}},{ageAfter:31000},
 ]){
  await assert.rejects(harness(options).run,e=>!(e instanceof TestnetLedgerDrift)&&/one fresh ledger/.test(e.message));
 }
 const stale=harness({editRows:entries=>{entries[2].liveUntilLedgerSeq=114;}});
 await assert.rejects(stale.run,/instance is absent or expired/);assert.ok(!stale.timeline.includes('unsigned inspect'));
 const window=harness({editRows:entries=>{entries[3].lastModifiedLedgerSeq=116;}});
 await assert.rejects(window.run,/future ledger record/);assert.ok(!window.timeline.includes('unsigned inspect'));
 await assert.rejects(createOfficialReadRpc(async()=>assert.fail('no forbidden sends'))('sendTransaction',{}),/only pinned/);
 assert.throws(()=>readOfficialNativeInspection({round:r.round,sponsor:r.sponsor},()=>assert.fail()),/canonical Testnet XLM/);
});

test('only an explicitly enabled standalone loopback organizer can reopen native receipts; no defaults, contexts or side effects',async t=>{
 const {createOperatorServer}=require('./operator-server.cjs');
 const {createApp}=require('./server.cjs');
 const start=app=>new Promise(resolve=>app.listen(0,'127.0.0.1',()=>{
  t.after(()=>new Promise(done=>app.close(done)));
  resolve('http://127.0.0.1:'+app.address().port);
 }));
 const disabled=await start(createOperatorServer());
 const integrated=await start(createApp({localOnly:true}));
 for(const server of [disabled,integrated]){
  const worksheet=await fetch(server+'/organizer');
  assert.doesNotMatch(await worksheet.text(),/Check saved native Testnet XLM receipts/);
  assert.equal((await fetch(server+'/organizer/native-reopen')).status,404);
  const response=await fetch(server+'/organizer/native-reopen',{method:'POST',headers:{origin:server},
   body:new URLSearchParams({savedNativeReceipts:encode(makePacket())})});
  assert.ok([404,405].includes(response.status));
 }
 let mode='ok',calls=0;
 const f=fake({receiptEdit:(phase,m)=>{
  if(mode==='missing'&&phase==='fund')m.status='NOT_FOUND';
  if(mode==='expired-receipt'&&phase==='fund'){m.status='NOT_FOUND';m.oldestLedger=115;}
 },simEdit:s=>mode==='stale'?{...s,latestLedger:114}:s});
 const s=await start(createOperatorServer({readNativeReceipts:raw=>{calls++;return f.reopen(raw);}}));
 const route=s+'/organizer/native-reopen',saved=encode(f.packet);
 const landing=await fetch(s+'/organizer'),landingBody=await landing.text();
 assert.match(landingBody,/Check saved native Testnet XLM receipts/);
 const form=await fetch(route),formBody=await form.text();
 assert.equal(form.status,200);assert.equal(form.headers.get('cache-control'),'no-store');
 assert.match(form.headers.get('content-security-policy'),/form-action 'self'/);
 assert.doesNotMatch(formBody,/id="native-remaining"|Native funding verified/);
 const post=(fields,origin=s)=>fetch(route,{method:'POST',headers:{origin},
  body:fields instanceof URLSearchParams?fields:new URLSearchParams(fields)});
 assert.equal((await post({savedNativeReceipts:saved},'https://example.test')).status,403);
 assert.equal((await fetch(route,{method:'POST',body:new URLSearchParams({savedNativeReceipts:saved})})).status,403);
 assert.equal((await fetch(route,{method:'POST',headers:{origin:s},body:'json-looking input'})).status,415);
 assert.equal((await fetch(route,{method:'PUT'})).status,405);
 assert.equal((await fetch(s+'/organizer/reopen',{method:'POST',headers:{origin:s},body:new URLSearchParams({savedDraft:saved})})).status,400);
 assert.equal((await post(new URLSearchParams([['savedNativeReceipts',saved],['savedNativeReceipts',saved]]))).status,400);
 assert.equal(calls,0);
 const submitted=await post({savedNativeReceipts:saved}),submittedBody=await submitted.text();
 assert.equal(submitted.status,200);
 assert.match(submittedBody,/Native funding verified/);
 assert.match(submittedBody,/id="native-remaining">0\.9 test XLM/);
 assert.match(submittedBody,/This is not a wallet or token contract balance/);
 assert.ok(submittedBody.includes(f.packet.deploy.hash)&&submittedBody.includes(f.packet.fund.hash));
 assert.doesNotMatch(submittedBody,/Synthetic organizer envelope QA|Cleared team|organizer-envelope-xdr|href="https|\/payouts\/round|\/review\/round/);
 f.next();
 const refreshed=await post({savedNativeReceipts:saved});
 assert.match(await refreshed.text(),/id="native-remaining">0\.3 test XLM/);
 for(const [kind,msg] of [
  ['missing',/saved receipt was not found/],['expired-receipt',/outside the available Testnet history/],
  ['stale',/could not be confirmed on one fresh ledger/],
 ]){
  mode=kind;
  const bad=await post({savedNativeReceipts:saved}),html=await bad.text();
  assert.equal(bad.status,422);assert.match(html,/Funding not verified/);assert.match(html,msg);
  assert.doesNotMatch(html,/id="native-remaining"|Native funding verified|0\.3 test XLM|id="native-funded"/);
  assert.ok(!html.includes(f.packet.deploy.hash)&&!html.includes(f.packet.fund.hash));
 }
 const sensitive='S'+'A'.repeat(55);
 const malformed=JSON.parse(saved);malformed.draft.fields.title=sensitive;
 const invalid=await post({savedNativeReceipts:JSON.stringify(malformed)}),invalidBody=await invalid.text();
 assert.equal(invalid.status,400);assert.match(invalidBody,/Funding not verified/);
 assert.ok(!invalidBody.includes(sensitive));assert.equal(calls,5);assert.equal(f.reads.length,15);
 assert.equal((await fetch(s+'/payouts/round/'+'1'.repeat(32))).status,404);
 assert.equal((await fetch(s+'/review/round/'+'1'.repeat(32))).status,404);
});

test('native receipt presentation binds the exact pasted identities and shows verified zero only as accounted remaining',async()=>{
 const {createNativeOrganizerReopen}=require('./native-organizer-reopen.cjs');
 const f=fake({initialLedger:195,simEdit:s=>({...s,result:{...s.result,retval:stateOutput({expired:true,closed:true})}})});
 const saved=encode(f.packet),proof=await f.reopen(saved);
 assert.equal(proof.funding.remainingCommittedStroops,'0');
 const view=await createNativeOrganizerReopen(async()=>proof).check(saved);
 assert.equal(view.status,200);assert.match(view.body,/id="native-remaining">0 test XLM/);
 assert.doesNotMatch(view.body,/claim was paid|close verified|transfer confirmed/);
 for(const edit of [
  p=>{p.deploy.hash='aa'.repeat(32);},p=>{p.fund.ledger++;},p=>{p.currentLedger=p.fund.ledger-1;},
  p=>{p.round=NATIVE_TESTNET_XLM.sac;},p=>{p.asset.issuer=r.sponsor;},p=>{p.fundedStroops='8000000';},
  p=>{p.remainingCommittedStroops='9000001';},
 ]){
  const candidate=structuredClone(proof);edit(candidate.funding);
  const refused=await createNativeOrganizerReopen(async()=>candidate).check(saved);
  assert.equal(refused.status,422);assert.doesNotMatch(refused.body,/id="native-remaining"|Native funding verified/);
 }
});
