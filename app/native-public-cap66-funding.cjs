'use strict';

// Pure evidence validation only. This module is not wired to the organizer
// server. It accepts receipts and a pinned, freshly read model from a trusted
// Testnet reader, not from an end user or the form's saved draft.
const {Address,Contract,Networks,StrKey,hash,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {inspectDraft,draftProvenance}=require('./operator-model.cjs');
const {deploymentId,deploymentOperation,matchingPolicy,normalizePolicy,policyDigest,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const {checkReceipt}=require('./organizer-round.cjs');
const {accounting}=require('./round-accounting.cjs');
const {OrganizerGateError}=require('./organizer-gate-error.cjs');
const HASH=/^[a-f0-9]{64}$/;
const I64_MAX=(1n<<63n)-1n;
const own=(object,k)=>Object.hasOwn(object??{},k);
const stop=m=>{throw new OrganizerGateError(m);};

function decode(Type,raw){
 const encoded=typeof raw==='string'?raw:raw?.toXDR?.('base64');
 if(typeof encoded!=='string'||!encoded.length||encoded.length>1_000_000)throw Error();
 const decoded=Type.fromXDR(encoded,'base64');
 if(decoded.toXDR('base64')!==encoded)throw Error();
 return decoded;
}

function assetMatches(asset){
 return Object.entries(NATIVE_TESTNET_XLM).every(([k,v])=>own(asset,k)&&asset[k]===v);
}

// Host v25.0.1 SAC's transfer topic is [symbol, from, to, ScString("native")];
// a non-muxed transfer uses bare I128. CAP-67 puts network fee events in
// transaction-stage wrappers, not the invocation's operation event list.
function checkNativeFundingEvent(receipt,source,round,pool){
 const refusal='The funding receipt does not contain one exact native Testnet XLM pool transfer.';
 try{
  const result=decode(xdr.TransactionResult,receipt.resultXdr).result;
  const meta=decode(xdr.TransactionMeta,receipt.resultMetaXdr);
  const operations=meta.type==='v4'?meta.v4.operations:null;
  const operation=result.results?.[0],success=operation?.tr?.invokeHostFunctionResult;
  if(result.type!=='txSuccess'||result.results?.length!==1||
    operation?.type!=='opInner'||operation.tr?.type!=='invokeHostFunction'||
    success?.type!=='invokeHostFunctionSuccess'||
    !operations||operations.length!==1||operations[0].events?.length!==1)stop(refusal);
  const returned=meta.v4.sorobanMeta?.returnValue;
  const event=operations[0].events[0],v=event.body?.v0;
  const [tag,from,to,denomination]=v?.topics??[];
  if(returned?.type!=='scvU64'||scValToNative(returned)!==pool||
    (receipt.returnValue!==undefined&&decode(xdr.ScVal,receipt.returnValue).toXDR('base64')!==returned.toXDR('base64'))||
    event.type?.name!=='contract'||!event.contractId||
    StrKey.encodeContract(event.contractId.value)!==NATIVE_TESTNET_XLM.sac||
    v?.topics?.length!==4||tag?.type!=='scvSymbol'||scValToNative(tag)!=='transfer'||
    from?.type!=='scvAddress'||from.address?.type!=='scAddressTypeAccount'||
    to?.type!=='scvAddress'||to.address?.type!=='scAddressTypeContract'||
    Address.fromScAddress(from.address).toString()!==source||Address.fromScAddress(to.address).toString()!==round||
    denomination?.type!=='scvString'||scValToNative(denomination)!==NATIVE_TESTNET_XLM.eventAsset||
    v.data?.type!=='scvI128'||scValToNative(v.data)!==pool)stop(refusal);
  // Stellar Core's successful invoke result commits to the host return
  // value and its operation events, not the transaction-level fee wrappers.
  const committed=new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events:operations[0].events});
  if(!Buffer.from(success.success.value).equals(Buffer.from(hash(committed.toXDR()))))stop(refusal);
 }catch(error){if(error instanceof OrganizerGateError)throw error;stop(refusal);}
}

function verifyNativeFundingInternal({draft,saltHex,deploy,fund,snapshot}={},cap66){
 if(draft?.schema!=='roundclose/organizer-draft/v1'||draft.provenance!=='entered-draft'||
    !draft.fields||typeof saltHex!=='string'||!HASH.test(saltHex))
  stop('Use an entered native draft and its original deployment salt.');
 const {preview}=inspectDraft(draft.fields);
 if(!preview||draftProvenance(preview.policy)!=='entered-draft'||preview.policy.asset!==NATIVE_TESTNET_XLM.sac||
    preview.total<=0n||preview.total>I64_MAX)
  stop('Use the exact canonical native Testnet XLM draft and positive pool.');
 const policy=normalizePolicy(preview.policy),source=policy.sponsor,round=deploymentId(source,saltHex);
 if((!cap66&&!deploy)||!fund||deploy?.hash===fund.hash)stop('Use distinct confirmed native deployment and funding receipts.');
 let d;
 if(cap66){
  const {readPublicCap66Deployment:readCap66Deployment}=require('./native-cap66-public-deployment.cjs');
  try{d=readCap66Deployment(cap66,{source,round,saltHex,policyDigest:policyDigest(policy),poolBaseUnits:String(preview.total),
   fundHash:fund.hash,fundLedger:fund.meta?.ledger,expectedWasm:TESTED_WASM});}
  catch{stop('The independently verified original fee-bump deployment proof was not accepted.');}
  if(fund.meta?.feeBump!==false||fund.hash===d.hash||fund.hash===d.innerHash||!Number.isSafeInteger(fund.meta?.applicationOrder)||
     fund.meta.applicationOrder<1||fund.meta.applicationOrder>0x7fffffff||
     !Number.isSafeInteger(fund.meta.oldestLedger)||fund.meta.oldestLedger<1||fund.meta.oldestLedger>fund.meta.ledger||
     !Number.isSafeInteger(fund.meta.latestLedger)||fund.meta.latestLedger<fund.meta.ledger||fund.meta.latestLedger>0xffffffff)
   stop('The exact subsequent ordinary funding receipt was not verified.');
 }else d=checkReceipt(deploy.meta,deploy.hash,source,deploymentOperation(policy,saltHex));
 const f=checkReceipt(fund.meta,fund.hash,source,new Contract(round).call('fund'));
 const ordered=d.ledger<f.ledger||d.ledger===f.ledger&&
  Number.isSafeInteger(cap66?d.applicationOrder:deploy.meta.applicationOrder)&&(cap66?d.applicationOrder:deploy.meta.applicationOrder)>0&&
  Number.isSafeInteger(fund.meta.applicationOrder)&&fund.meta.applicationOrder>(cap66?d.applicationOrder:deploy.meta.applicationOrder);
 if(!ordered||d.ledger>=policy.decision_end||f.ledger>policy.decision_end)
  stop('The exact native deployment must precede funding within the round cutoffs.');
 checkNativeFundingEvent(fund.meta,source,round,preview.total);

 const mismatch='The native funding receipt does not match the current pinned round policy and accounting.';
 if(snapshot?.network!==Networks.TESTNET||snapshot.id!==round||snapshot.wasmHash!==TESTED_WASM||
    !assetMatches(snapshot.asset)||!Number.isSafeInteger(snapshot.ledger)||snapshot.ledger<(cap66?Math.max(f.ledger,d.latestLedger,fund.meta.latestLedger):f.ledger)||
    snapshot.state?.funded!==true||!matchingPolicy(snapshot.policy,policy)||
    String(snapshot.pool)!==String(preview.total)||
    !Array.isArray(snapshot.bonuses)||JSON.stringify(snapshot.bonuses.map(String))!==JSON.stringify(preview.grants.map(g=>String(g.bonus))))
  stop(mismatch);
 let totals;
 try{totals=accounting(snapshot);}catch{stop(mismatch);}
 return {asset:NATIVE_TESTNET_XLM,round,source,deploy:d,fund:f,currentLedger:snapshot.ledger,
  fundedStroops:totals.total.toString(),remainingCommittedStroops:totals.remaining.toString()};
}

function verifyNativeFundingAfterPublicCap66(input,{brand}={}){
 if(!brand)stop('An independently verified public fee-bump deployment must be verified first.');
 return verifyNativeFundingInternal(input,brand);
}
module.exports={verifyNativeFundingAfterPublicCap66};
