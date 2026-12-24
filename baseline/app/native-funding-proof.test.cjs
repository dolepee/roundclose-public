'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,hash,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {TESTED_WASM,normalizePolicy,deploymentOperation}=require('./organizer-testnet-plan.cjs');
const {verifyNativeFunding}=require('./native-funding-proof.cjs');
const {registry:r}=fixture('',{native:true});
const {preview}=inspectDraft(r.fields),pool=preview.total,policy=normalizePolicy(preview.policy);
const g=i=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,i)),c=i=>StrKey.encodeContract(Buffer.alloc(32,i));
const val=(n,type)=>nativeToScVal(n,{type});
const assetToken=new xdr.ContractId(StrKey.decodeContract(NATIVE_TESTNET_XLM.sac));
const ext=xdr.ExtensionPoint.v0;
const addr=id=>new Address(id).toScVal();
function event(topics,data,{token=assetToken,kind=xdr.ContractEventType.contract}={}){
 return new xdr.ContractEvent({ext:ext(),contractId:token,type:kind,
  body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({topics,data}))});
}
function transfer({source=r.sponsor,round=r.round,token=assetToken,name=xdr.ScVal.scvString('native'),data=val(pool,'i128'),
 tag=xdr.ScVal.scvSymbol('transfer'),kind=xdr.ContractEventType.contract,extra=[]}={}){
 return event([tag,addr(source),addr(round),name,...extra],data,{token,kind});
}
function fee(stage,amount){
 return new xdr.TransactionEvent({stage,event:event([xdr.ScVal.scvSymbol('fee'),addr(r.sponsor)],val(amount,'i128'))});
}
const feeStages=[
 fee(xdr.TransactionEventStage.transactionEventStageBeforeAllTxs,900000n),
 fee(xdr.TransactionEventStage.transactionEventStageAfterAllTxs,-200000n),
];
function metadata({op=[transfer()],stages=feeStages,returned=val(pool,'u64'),diagnostics=[],commitMismatch=false,badStatus=false,
 numOps=1}={}){
 const resultHash=commitMismatch?new Uint8Array(32):hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events:op}).toXDR());
 const good=xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(resultHash)));
 const result=new xdr.TransactionResult({feeCharged:xdr.Int64.fromString('700000'),
  result:badStatus?xdr.TransactionResultResult.txFailed([xdr.OperationResult.opBadAuth()]):xdr.TransactionResultResult.txSuccess([good]),
  ext:xdr.TransactionResultExt.v0()});
 const ops=Array.from({length:numOps},()=>new xdr.OperationMetaV2({ext:ext(),changes:[],events:op}));
 const meta=xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({ext:ext(),txChangesBefore:[],operations:ops,txChangesAfter:[],
  sorobanMeta:new xdr.SorobanTransactionMetaV2({ext:xdr.SorobanTransactionMetaExt.v0(),returnValue:returned}),
  events:stages,diagnosticEvents:diagnostics}));
 // Feed the same SDK XDR shapes returned by getTransaction, with raw v4
 // bytes for validity tests; no network or signatures are used.
 return {resultXdr:result.toXDR('base64'),resultMetaXdr:meta.toXDR('base64'),returnValue:returned,
  events:{contractEventsXdr:[op],transactionEventsXdr:stages}};
}
function receipt(op,{source=r.sponsor,n=3,ledger=114,order=2,network=Networks.TESTNET}={}){
 const tx=new TransactionBuilder(new Account(source,String(n)),{fee:'900000',networkPassphrase:network})
  .setTimebounds(0,1900000000).addOperation(op).build();
 a.equal(tx.signatures.length,0);
 const txHash=Buffer.from(tx.hash()).toString('hex');
 return {hash:txHash,meta:{txHash,envelopeXdr:tx.toXDR('base64'),ledger,applicationOrder:order,status:'SUCCESS'}};
}
function evidence(proof=metadata()){
 const deploy=receipt(deploymentOperation(policy,r.salt),{n:2,ledger:112,order:1});
 const fund=receipt(new Contract(r.round).call('fund'));
 Object.assign(fund.meta,proof);
 return {draft:plannerInput(r.fields),saltHex:r.salt,deploy,fund,
  snapshot:{id:r.round,ledger:115,network:Networks.TESTNET,wasmHash:TESTED_WASM,asset:{...NATIVE_TESTNET_XLM},
   policy:{...policy},pool,bonuses:preview.grants.map(g=>g.bonus),
   state:{funded:true,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,
    tranche_paid:0,total_paid:0n,total_refunded:0n}}};
}
test('exact native evidence uses the pinned SAC, v4 operation event and result commitment, never fee wrappers',()=>{
 const x=evidence(),v=verifyNativeFunding(x);
 a.deepEqual(v.asset,{kind:'native',network:Networks.TESTNET,code:'XLM',sac:Asset.native().contractId(Networks.TESTNET),
  issuer:null,eventAsset:'native',decimals:7});
 a.equal(v.round,r.round);a.equal(v.source,r.sponsor);a.equal(v.fundedStroops,'9000000');
 a.equal(v.remainingCommittedStroops,'9000000');a.equal(v.fund.hash,x.fund.hash);
 a.ok(Object.isFrozen(v.asset));
 // The installed SDK decodes the same shapes when supplying objects instead
 // of raw base64. Projected event lists are not authoritative.
 x.fund.meta.resultMetaXdr=xdr.TransactionMeta.fromXDR(x.fund.meta.resultMetaXdr,'base64');
 x.fund.meta.resultXdr=xdr.TransactionResult.fromXDR(x.fund.meta.resultXdr,'base64');
 delete x.fund.meta.events;
 const settled=evidence();settled.snapshot.state.base_paid=1;settled.snapshot.state.total_paid=6000000n;
 a.equal(verifyNativeFunding(x).fundedStroops,'9000000');
 a.equal(verifyNativeFunding(settled).remainingCommittedStroops,'3000000');
});
test('noncanonical transfer encodings and unrelated fee/diagnostic/projection data cannot prove a native deposit',()=>{
 const expected=transfer(), wrapped=new xdr.TransactionEvent({stage:xdr.TransactionEventStage.transactionEventStageAfterTx,event:expected});
 const diagnostic=new xdr.DiagnosticEvent({inSuccessfulContractCall:true,event:expected});
 const map=xdr.ScVal.scvMap([new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol('amount'),val:val(pool,'i128')})]);
 const fakeToken=new xdr.ContractId(StrKey.decodeContract(c(71)));
 for(const [name,m] of [
  ['fee wrappers only',metadata({op:[]})],
  ['matching transfer in transaction wrapper',metadata({op:[],stages:[wrapped]})],
  ['matching diagnostic',metadata({op:[],diagnostics:[diagnostic]})],
  ['higher-level event projection only',{...metadata({op:[]}),events:{contractEventsXdr:[[expected]]}}],
  ['two transfer events',metadata({op:[expected,expected]})],
  ['two operation frames',metadata({numOps:2})],
  ['wrong SAC',metadata({op:[transfer({token:fakeToken})]})],
  ['wrong sender',metadata({op:[transfer({source:g(72)})]})],
  ['wrong round',metadata({op:[transfer({round:c(72)})]})],
  ['wrong amount',metadata({op:[transfer({data:val(pool-1n,'i128')})]})],
  ['map, not non-muxed bare I128',metadata({op:[transfer({data:map})]})],
  ['unsigned integer instead of I128',metadata({op:[transfer({data:val(pool,'u64')})]})],
  ['XLM display symbol instead of native string',metadata({op:[transfer({name:xdr.ScVal.scvString('XLM')})]})],
  ['symbol literal instead of typed string',metadata({op:[transfer({name:xdr.ScVal.scvSymbol('native')})]})],
  ['non-symbol verb',metadata({op:[transfer({tag:xdr.ScVal.scvString('transfer')})]})],
  ['extra transfer topic',metadata({op:[transfer({extra:[val(1n,'u64')]})]})],
  ['not a contract event',metadata({op:[transfer({kind:xdr.ContractEventType.system})]})],
  ['failed protocol result',metadata({badStatus:true})],
  ['wrong counter return',metadata({returned:val(pool-1n,'u64')})],
  ['wrong committed operation result',metadata({commitMismatch:true})],
  ['noncanonical result metadata', {...metadata(),resultMetaXdr:'---'}],
 ])a.throws(()=>verifyNativeFunding(evidence(m)),/one exact native Testnet XLM pool transfer/,name);
});
test('native fund evidence fails closed for wrong receipt bindings, cutoffs, or current pinned state',()=>{
 for(const [name,edit,pattern] of [
  ['non-native draft',x=>{x.draft.fields.asset=fixture().registry.asset;},/canonical native/],
  ['wrong salt',x=>{x.saltHex='99'.repeat(32);},/receipt does not match/],
  ['duplicate hash',x=>{x.fund.hash=x.deploy.hash;},/distinct/],
  ['failed receipt',x=>{x.fund.meta.status='FAILED';},/not confirmed/],
  ['different sponsor',x=>{const y=receipt(new Contract(r.round).call('fund'),{source:g(74)});x.fund={hash:y.hash,meta:{...x.fund.meta,...y.meta}};},/receipt does not match/],
  ['mainnet-bound receipt',x=>{const y=receipt(new Contract(r.round).call('fund'),{network:Networks.PUBLIC});x.fund={hash:y.hash,meta:{...x.fund.meta,...y.meta}};},/receipt does not match/],
  ['wrong invoked contract',x=>{const y=receipt(new Contract(c(74)).call('fund'));x.fund={hash:y.hash,meta:{...x.fund.meta,...y.meta}};},/receipt does not match/],
  ['wrong action',x=>{const y=receipt(new Contract(r.round).call('inspect'));x.fund={hash:y.hash,meta:{...x.fund.meta,...y.meta}};},/receipt does not match/],
  ['cutoff crossed',x=>{x.fund.meta.ledger=policy.decision_end+1;},/within the round cutoffs/],
  ['same ledger wrong order',x=>{x.fund.meta.ledger=x.deploy.meta.ledger;x.fund.meta.applicationOrder=1;},/must precede/],
  ['older snapshot',x=>{x.snapshot.ledger=x.fund.meta.ledger-1;},/current pinned/],
  ['wrong snapshot network',x=>{x.snapshot.network=Networks.PUBLIC;},/current pinned/],
  ['wrong contract code',x=>{x.snapshot.wasmHash='11'.repeat(32);},/current pinned/],
  ['implicit asset descriptor',x=>{delete x.snapshot.asset.kind;},/current pinned/],
  ['fixture issuer on native snapshot',x=>{x.snapshot.asset.issuer=g(88);},/current pinned/],
  ['unfunded snapshot',x=>{x.snapshot.state.funded=false;},/current pinned/],
  ['policy changed',x=>{x.snapshot.policy.decision_end++;},/current pinned/],
  ['pool changed',x=>{x.snapshot.pool++;},/current pinned/],
  ['bonus changed',x=>{x.snapshot.bonuses.reverse();},/current pinned/],
  ['bad paid tally',x=>{x.snapshot.state.total_paid=6000000n;},/current pinned/],
 ]){
  const x=evidence();edit(x);a.throws(()=>verifyNativeFunding(x),pattern,name);
 }
 const same=evidence();same.fund.meta.ledger=same.deploy.meta.ledger;
 a.equal(verifyNativeFunding(same).fund.ledger,same.deploy.meta.ledger);
});
