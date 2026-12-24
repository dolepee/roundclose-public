'use strict';

const a=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,hash,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {TESTED_WASM,deploymentId,deploymentOperation,normalizePolicy}=require('./organizer-testnet-plan.cjs');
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
const {
 createNativeSettlementFixtureReader,saveNativeReceiptPacket,saveNativeSettlementReferences,
}=require('./native-round-read.cjs');

function inspectionXdr(snapshot){
 const encodedPolicy=deploymentOperation(snapshot.policy,saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2.constructorArgs[0];
 const state=Object.entries(snapshot.state).map(([k,v])=>new xdr.ScMapEntry({
  key:xdr.ScVal.scvSymbol(k),
  val:typeof v==='boolean'?xdr.ScVal.scvBool(v):typeof v==='bigint'?u64(v):
   Array.isArray(v)?xdr.ScVal.scvVec(v.map(xdr.ScVal.scvSymbol)):xdr.ScVal.scvU32(v),
 }));
 return xdr.ScVal.scvVec([encodedPolicy,xdr.ScVal.scvMap(state),xdr.ScVal.scvVec(snapshot.bonuses.map(u64)),u64(snapshot.pool)]);
}

function fixture({kind='approval',edit,editReceipt,editProof,after,readerBehavior,network=Networks.TESTNET}={}){
 const f=fromTrace(kind),requests=[],observations=[],simulations=[],waits=[];
 edit?.(f);
 const all=()=>[f.deploy,f.fund,...f.actions];
 const nativeReceiptPacket=saveNativeReceiptPacket({draft:f.draft,assetContract:f.snapshot.asset.sac,
  saltHex:f.saltHex,deploy:{hash:f.deploy.hash,ledger:f.deploy.ledger},fund:{hash:f.fund.hash,ledger:f.fund.ledger},
 });
 const input=()=>{
  const settlements=f.actions.map(({hash,ledger})=>({hash,ledger}));
  return saveNativeSettlementReferences({nativeReceiptPacket,settlements});
 };
 let ledger=f.snapshot.ledger;
 const api={async simulateTransaction(tx,resources,authMode){
  a.equal(resources,undefined);a.equal(authMode,'enforce');a.equal(tx.signatures.length,0);
  a.equal(tx.source,sponsor);a.equal(tx.operations.length,1);
  const invoke=tx.operations[0].func.invokeContract;
  a.equal(Address.fromScAddress(invoke.contractAddress).toString(),round);
  a.equal(Buffer.from(invoke.functionName.bytes).toString(),'inspect');a.deepEqual(invoke.args,[]);
  simulations.push(ledger);
  return {latestLedger:ledger,transactionData:{},result:{auth:[],retval:inspectionXdr(f.snapshot)}};
 }};
 const read=async({round:wantedRound,sponsor:wantedSponsor,assetContract},inspect)=>{
  a.deepEqual([wantedRound,wantedSponsor,assetContract],[round,sponsor,NATIVE_TESTNET_XLM.sac]);
  observations.push(ledger);
  const proof={network:Networks.TESTNET,round,asset:NATIVE_TESTNET_XLM.sac,assetKind:'stellar-asset-contract',
   codeHash:TESTED_WASM,roundObservation:'live-pinned-instance',ledger,
   observedAccounts:[{account:sponsor,active:true,sequence:'123'}]};
  editProof?.(proof);
  if(readerBehavior==='uninspected')return f.snapshot;
  const readback=await inspect(proof);
  after?.(observations.length);
  if(readerBehavior==='substituted')return {...readback};
  if(readerBehavior==='repeated')await inspect(proof);
  return readback;
 };
 const fetchImpl=async(url,init)=>{
  a.equal(url,'https://soroban-testnet.stellar.org');
  a.equal(init.method,'POST');a.equal(init.redirect,'error');a.equal(init.credentials,'omit');
  const req=JSON.parse(init.body);
  requests.push(req);
  let result;
  if(req.method==='getNetwork')result={passphrase:network};
  else{
   a.equal(req.method,'getTransaction');
   a.deepEqual(Object.keys(req.params).sort(),['hash','xdrFormat']);
   a.equal(req.params.xdrFormat,'base64');
   const ref=all().find(r=>r.hash===req.params.hash);
   a.ok(ref,'only current exact saved public references are queried');
   result=structuredClone(ref.meta);
   editReceipt?.(ref,result);
  }
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result})};
 };
 const reader=createNativeSettlementFixtureReader({api,fetchImpl,read,wait:async ms=>{waits.push(ms);ledger++;}});
 return {f,input,reader,requests,observations,simulations,waits};
}

module.exports={fixture,c};
function deskFixture(mode='closed'){
 if(mode==='closed')return fixture();
 if(mode==='zero-close')return fixture({kind:'expiry'});
 if(mode==='held')return fixture({edit:f=>{
  f.actions=f.actions.slice(0,1);
  f.snapshot.ledger=1000;
  [f.deploy,f.fund,...f.actions].forEach(r=>{r.meta.latestLedger=1000;});
  f.snapshot.state={...f.snapshot.state,decision:['Pending'],closed:false,approvals:1,base_paid:1,tranche_paid:0,
   total_paid:6000000n,total_refunded:0n,tranche_expired:false};
 }});
 if(mode==='stale')return fixture({edit:f=>{f.actions[0].meta.latestLedger++;}});
 if(mode==='missing'||mode==='pruned'){
  const out=fixture({editReceipt:(r,m)=>{
   if(r.hash===out.f.actions[0].hash){
    m.status='NOT_FOUND';if(mode==='pruned')m.oldestLedger=r.ledger+1;
   }
  }});
  return out;
 }
 throw new Error('Unknown local fixture mode.');
}
module.exports.deskFixture=deskFixture;
