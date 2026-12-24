'use strict';

const {test}=require('node:test'),a=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,hash,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {TESTED_WASM,deploymentId,deploymentOperation,normalizePolicy}=require('./organizer-testnet-plan.cjs');
const {verifyNativeSettlement,NativeSettlementEvidenceError}=require('./native-settlement-proof.cjs');
const host=require('./native-settlement-host-events.json');

const g=i=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,i)), c=i=>StrKey.encodeContract(Buffer.alloc(32,i));
const sponsor=g(1), relay=g(40), saltHex='07'.repeat(32), round=deploymentId(sponsor,saltHex);
const tokenId=new xdr.ContractId(StrKey.decodeContract(NATIVE_TESTNET_XLM.sac));
const addr=x=>new Address(x).toScVal(), u64=x=>nativeToScVal(x,{type:'u64'});
const outer=xdr.ExtensionPoint.v0, earliest=1000;
const fields={
 title:'Local native settlement trace',asset:NATIVE_TESTNET_XLM.sac,sponsor,cap:'1',
 now:'1000',decision:'1020',claim:'1080',reviewer1:g(20),reviewer2:g(21),reviewer3:g(22),
 csv:'name,address,amount,lane\nClear,'+g(10)+',0.6,clear\nHeld,'+g(11)+',0.2,hold\nLater,'+g(12)+',0.1,clear',
};
const {preview}=inspectDraft(fields), policy=normalizePolicy(preview.policy), pool=preview.total;

function txEvent(event){
 return new xdr.TransactionEvent({stage:xdr.TransactionEventStage.transactionEventStageAfterTx,event});
}
function serializedFee(){
 return txEvent(new xdr.ContractEvent({ext:outer(),contractId:tokenId,type:xdr.ContractEventType.contract,
  body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({
   topics:[xdr.ScVal.scvSymbol('fee'),addr(relay)],data:nativeToScVal(700n,{type:'i128'}),
  })),
 }));
}
function metadata(events,returned,{txEvents=[serializedFee()],commitMismatch=false,numOps=1}={}){
 const proof=new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events});
 const commitment=commitMismatch?Buffer.alloc(32):hash(proof.toXDR());
 const operation=xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(
  xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(commitment)));
 const resultXdr=new xdr.TransactionResult({
  feeCharged:xdr.Int64.fromString('700'),result:xdr.TransactionResultResult.txSuccess([operation]),ext:xdr.TransactionResultExt.v0(),
 }).toXDR('base64');
 const resultMetaXdr=xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
  ext:outer(),txChangesBefore:[],operations:Array.from({length:numOps},()=>new xdr.OperationMetaV2({ext:outer(),changes:[],events})),
  txChangesAfter:[],sorobanMeta:new xdr.SorobanTransactionMetaV2({ext:xdr.SorobanTransactionMetaExt.v0(),returnValue:returned}),
  events:txEvents,diagnosticEvents:[],
 })).toXDR('base64');
 return {resultXdr,resultMetaXdr};
}

function makeReceipt(operations,{ledger,n,source=relay,latest=1082,network=Networks.TESTNET,meta}){
 const t=new TransactionBuilder(new Account(source,String(ledger*100+n)),{fee:'700',networkPassphrase:network}).setTimebounds(0,1900000000);
 for(const op of operations)t.addOperation(op);
 const tx=t.build();
 a.equal(tx.signatures.length,0,'The host event is real local WASM output; transaction metadata is unsigned synthetic data');
 const txHash=Buffer.from(tx.hash()).toString('hex');
 return {hash:txHash,ledger,meta:{txHash,envelopeXdr:tx.toXDR('base64'),oldestLedger:earliest,latestLedger:latest,
  ledger,applicationOrder:n,feeBump:false,status:'SUCCESS',...meta}};
}
const action=(method,index,contract=round)=>new Contract(contract).call(method,...(index===null?[]:[xdr.ScVal.scvU32(index)]));
function fromTrace(caseName){
 const steps=host.cases[caseName];
 const defs=caseName==='approval'?
  [['claim_base',0,6000000n],['claim_tranche',1,2000000n],['close',null,1000000n]]:
  [['claim_base',0,6000000n],['expire_dispute',null,2000000n],['claim_base',2,1000000n],['close',null,0n]];
 a.equal(steps.length,defs.length+1);
 const event=row=>row.eventXdr?[xdr.ContractEvent.fromXDR(row.eventXdr,'base64')]:[];
 const deployed=makeReceipt([deploymentOperation(policy,saltHex)],{
  ledger:earliest,n:1,source:sponsor,meta:metadata([],addr(round)),
 });
 const fund=makeReceipt([action('fund',null)],{
  ledger:steps[0].ledger,n:2,source:sponsor,meta:metadata(event(steps[0]),u64(pool)),
 });
 const actions=defs.map(([method,index,amount],i)=>makeReceipt([action(method,index)],{
  ledger:steps[i+1].ledger,n:3+i,meta:metadata(event(steps[i+1]),u64(amount)),
 }));
 const s=caseName==='approval'?
  {decision:['Approved'],approvals:3,base_paid:1,tranche_paid:2,total_paid:8000000n,total_refunded:1000000n,tranche_expired:false}:
  {decision:['Expired'],approvals:4,base_paid:5,tranche_paid:0,total_paid:7000000n,total_refunded:2000000n,tranche_expired:true};
 const snapshot={id:round,ledger:1082,network:Networks.TESTNET,wasmHash:TESTED_WASM,asset:{...NATIVE_TESTNET_XLM},
  policy,pool,bonuses:preview.grants.map(x=>x.bonus),state:{funded:true,closed:true,rejections:0,...s}};
 return {draft:plannerInput(fields),saltHex,deploy:deployed,fund,snapshot,actions};
}
const code=k=>e=>e instanceof NativeSettlementEvidenceError&&e.code===k;
const mutate=(edit,k,name)=>{
 const f=fromTrace('approval');edit(f);a.throws(()=>verifyNativeSettlement(f),code(k),name);
};
function nativeEvent(ref){
 return xdr.TransactionMeta.fromXDR(ref.meta.resultMetaXdr,'base64').v4.operations[0].events[0];
}

test('local host native XLM event bytes verify clear before review, held award and exact final refund',()=>{
 a.equal(host.provenance,'isolated-soroban-host-event-xdr-only');
 a.equal(host.round,round);
 a.equal(host.nativeAsset,Asset.native().contractId(Networks.TESTNET));
 const checked=verifyNativeSettlement(fromTrace('approval'));
 a.equal(checked.kind,'native-settlement-read-only');a.equal(checked.decision,'Approved');a.equal(checked.closed,true);
 a.equal(checked.explicitExpiry,false);
 a.deepEqual(checked.totals,{funded:'9000000',paid:'8000000',refunded:'1000000',remaining:'0'});
 a.deepEqual(checked.receipts.map(({method,index,destination,stroops})=>[method,index,destination,stroops]),
  [['claim_base',0,g(10),'6000000'],['claim_tranche',1,g(11),'2000000'],['close',null,sponsor,'1000000']]);
 a.ok(checked.receipts.every(r=>!r.envelopeXdr&&!r.signature));
 const unsorted=fromTrace('approval');unsorted.actions.reverse();
 a.deepEqual(verifyNativeSettlement(unsorted),checked);
});

test('local host expiry covers only the disputed slice and zero close has no transfer',()=>{
 const f=fromTrace('expiry'), result=verifyNativeSettlement(f), zero=f.actions[3];
 a.equal(host.cases.expiry[4].eventXdr,null);
 a.equal(result.explicitExpiry,true);a.equal(result.closed,true);
 a.deepEqual(result.totals,{funded:'9000000',paid:'7000000',refunded:'2000000',remaining:'0'});
 a.deepEqual(result.receipts.map(x=>[x.method,x.stroops]),[
  ['claim_base','6000000'],['expire_dispute','2000000'],['claim_base','1000000'],['close','0'],
 ]);
 const t=nativeEvent(f.actions[1]);Object.assign(zero.meta,metadata([t],u64(0n)));
 a.throws(()=>verifyNativeSettlement(f),code('receipt-transfer'),'event in a zero close is not valid');
 const missing=fromTrace('expiry');missing.actions.splice(1,1);
 a.throws(()=>verifyNativeSettlement(missing),code('receipt-transfer'),'the explicit expiry cannot be silently inferred from final state');
 const early=fromTrace('expiry');early.actions[1].meta.ledger=early.actions[1].ledger=early.snapshot.policy.decision_end;
 a.throws(()=>verifyNativeSettlement(early),code('accounting-mismatch'),'expire is not allowed at the decision cutoff');

});

test('open funded state after one vote supports only the actually paid clear row',()=>{
 const f=fromTrace('approval');
 f.snapshot.state={...f.snapshot.state,decision:['Pending'],closed:false,approvals:1,
  base_paid:1,tranche_paid:0,total_paid:6000000n,total_refunded:0n};
 f.actions=f.actions.slice(0,1);
 const checked=verifyNativeSettlement(f);
 a.equal(checked.decision,'Pending');
 a.equal(checked.closed,false);
 a.deepEqual(checked.totals,{funded:'9000000',paid:'6000000',refunded:'0',remaining:'3000000'});
 f.actions=[];
 a.throws(()=>verifyNativeSettlement(f),code('accounting-mismatch'),'a missing clear action cannot become a partial success');
});
test('distinct retained settlement metadata must refer to the exact funded round and recorded ordering',()=>{
 for(const [edit,expected,name] of [
  [f=>f.actions.pop(),'accounting-mismatch','missing final close'],
  [f=>f.actions.splice(1,1),'accounting-mismatch','missing held payout'],
  [f=>f.actions.push(f.actions[0]),'receipt-reference','duplicate receipt hash'],
  [f=>f.actions[1].meta.applicationOrder=f.actions[0].meta.applicationOrder,'receipt-reference','duplicate ledger order'],
  [f=>f.actions[0].meta.applicationOrder=f.fund.meta.applicationOrder,'receipt-reference','action before / at funding'],
  [f=>delete f.actions[0].ledger,'receipt-reference','absent exact recorded ledger'],
  [f=>f.actions[0].meta.oldestLedger=f.actions[0].ledger+1,'receipt-reference','settlement receipt outside retention'],
  [f=>f.actions[0].meta.latestLedger=f.snapshot.ledger+1,'receipt-reference','receipt reader ahead of pinned model'],
  [f=>f.actions[0].meta.feeBump=true,'receipt-reference','unavailable fee-bump proof'],
  [f=>f.actions[0].meta.status='FAILED','receipt-reference','failed receipt'],
  [f=>f.actions[0].meta.txHash='aa'.repeat(32),'receipt-reference','response is for another hash'],
  [f=>f.actions[2].ledger=f.actions[2].meta.ledger=f.snapshot.policy.claim_end,'accounting-mismatch','close at cutoff'],
  [f=>f.actions[0].ledger=f.actions[0].meta.ledger=f.snapshot.policy.claim_end+1,'accounting-mismatch','claim after cutoff'],
  [f=>f.actions=new Array(33).fill(f.actions[0]),'receipt-reference','bounded count'],
  [f=>f.snapshot.state.tranche_expired=true,'accounting-mismatch','self-contradictory expiry state'],
  [f=>f.snapshot.wasmHash='66'.repeat(32),'funding-unverified','wrong pinned WASM'],
  [f=>f.snapshot.asset.issuer=g(100),'funding-unverified','accidental issued-token substitution'],
  [f=>f.actions[0]=makeReceipt([action('claim_base',0,c(99))],{ledger:1000,n:3,meta:f.actions[0].meta}), 'receipt-reference','mismatched envelope response hash'],
 ])mutate(edit,expected,name);
});

test('only exact unsigned-fixture operation semantics and v4 committed operation events qualify',()=>{
 for(const [edit,expected,name] of [
  [f=>{const x=f.actions[0];x.meta.envelopeXdr=makeReceipt([action('claim_base',0,c(99))],{ledger:1000,n:3}).meta.envelopeXdr;},'receipt-operation','wrong contract'],
  [f=>{const x=makeReceipt([action('inspect',null)],{ledger:1000,n:3});Object.assign(x.meta,metadata([nativeEvent(f.actions[0])],u64(6000000n)));f.actions[0]=x;},'receipt-operation','non-settlement opcode'],
  [f=>{const x=makeReceipt([action('claim_base',0),action('claim_base',2)],{ledger:1000,n:3});Object.assign(x.meta,metadata([nativeEvent(f.actions[0])],u64(6000000n)));f.actions[0]=x;},'receipt-operation','additional operation'],
  [f=>{const x=makeReceipt([action('claim_base',0)],{ledger:1000,n:3,network:Networks.PUBLIC});Object.assign(x.meta,metadata([nativeEvent(f.actions[0])],u64(6000000n)));f.actions[0]=x;},'receipt-operation','wrong network fingerprint'],
  [f=>{const x=makeReceipt([action('claim_base',2)],{ledger:1000,n:3});Object.assign(x.meta,metadata([nativeEvent(f.actions[0])],u64(6000000n)));f.actions[0]=x;},'receipt-transfer','input row conflicts with event destination and amount'],
  [f=>{const x=f.actions[0];x.meta.events={contractEventsXdr:[[nativeEvent(x)]]};Object.assign(x.meta,metadata([],u64(6000000n)));},'receipt-transfer','projected event cannot replace canonical event'],
  [f=>{const x=f.actions[0];Object.assign(x.meta,metadata([],u64(6000000n),{txEvents:[txEvent(nativeEvent(x))]}));},'receipt-transfer','transaction-level event cannot replace operation event'],
  [f=>{const x=f.actions[0],e=nativeEvent(x);Object.assign(x.meta,metadata([e,e],u64(6000000n)));},'receipt-transfer','two outgoing events even if duplicated exactly'],
  [f=>{const x=f.actions[0];Object.assign(x.meta,metadata([nativeEvent(x)],u64(6000000n),{numOps:2}));},'receipt-transfer','two metadata operation frames'],
  [f=>{const x=f.actions[0];Object.assign(x.meta,metadata([nativeEvent(x)],u64(5999999n)));},'receipt-transfer','different return amount'],
  [f=>{const x=f.actions[0];Object.assign(x.meta,metadata([nativeEvent(x)],u64(6000000n),{commitMismatch:true}));},'receipt-transfer','wrong operation commitment'],
  [f=>{f.actions[0].meta.resultMetaXdr+='\n';},'receipt-transfer','noncanonical raw result metadata'],
  [f=>{const x=f.actions[0],e=nativeEvent(x);e.body.v0.topics[3]=xdr.ScVal.scvSymbol('native');Object.assign(x.meta,metadata([e],u64(6000000n)));},'receipt-transfer','event denomination must be a string'],
  [f=>{const x=f.actions[0],e=nativeEvent(x);e.body.v0.data=u64(6000000n);Object.assign(x.meta,metadata([e],u64(6000000n)));},'receipt-transfer','event amount must be protocol I128'],
 ])mutate(edit,expected,name);
});
