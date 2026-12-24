'use strict';

// Inert verifier only: no RPC, wallet, signing, transaction building, server
// import or user input. The caller must provide an independently pinned
// current snapshot and canonical receipts from a trusted Testnet reader.
const {Address,Networks,StrKey,TransactionBuilder,hash,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {verifyNativeFunding}=require('./native-funding-proof.cjs');
const {accounting}=require('./round-accounting.cjs');
const {OrganizerGateError}=require('./organizer-gate-error.cjs');
const HASH=/^[a-f0-9]{64}$/;
const MAX_RECEIPTS=32; // At most 15 fixed, 15 redistributed, expiry and close.
const u32=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const bit=i=>1<<i;
const aKey=a=>new Address(a).toScVal().toXDR('base64');
const BODY_LIMIT=1_000_000;
class NativeSettlementEvidenceError extends OrganizerGateError {
 constructor(code,message){super(message);this.name='NativeSettlementEvidenceError';this.code=code;}
}
const stop=(code,message)=>{throw new NativeSettlementEvidenceError(code,message);};
const invalidRef=()=>stop('receipt-reference','A distinct, successful native settlement receipt at the exact retained Testnet ledger is required.');
const invalidOp=()=>stop('receipt-operation','The receipt does not contain the exact one-operation native settlement invocation.');
const invalidTransfer=()=>stop('receipt-transfer','The successful operation does not commit to the exact native transfer and return value.');
const mismatch=()=>stop('accounting-mismatch','The complete native settlement history does not reconcile to the pinned round state.');

function decode(Type,raw){
 const bytes=typeof raw==='string'?raw:raw?.toXDR?.('base64');
 if(typeof bytes!=='string'||!bytes.length||bytes.length>BODY_LIMIT)throw Error();
 const v=Type.fromXDR(bytes,'base64');
 if(v.toXDR('base64')!==bytes)throw Error();
 return v;
}

function reference(ref,maxLedger,expectLedger=ref?.meta?.ledger){
 const m=ref?.meta;
 if(typeof ref?.hash!=='string'||!HASH.test(ref.hash)||m?.txHash!==ref.hash||
    m.status!=='SUCCESS'||m.feeBump!==false||m.ledger!==expectLedger||
    ![m.ledger,m.oldestLedger,m.latestLedger,m.applicationOrder,maxLedger].every(u32)||
    m.oldestLedger>m.ledger||m.ledger>m.latestLedger||m.latestLedger>maxLedger)
  invalidRef();
 return {hash:ref.hash,ledger:m.ledger,order:m.applicationOrder,meta:m};
}
const order=(a,b)=>a.ledger-b.ledger||a.order-b.order;

function operation(ref,round){
 const {meta,hash:expectedHash}=ref;
 try{
  const env=decode(xdr.TransactionEnvelope,meta.envelopeXdr);
  if(env.type!=='envelopeTypeTx'||env.v1.tx.operations.length!==1)invalidOp();
  const t=TransactionBuilder.fromXDR(env.toXDR('base64'),Networks.TESTNET);
  const [operation]=env.v1.tx.operations, call=operation.body?.invokeHostFunctionOp;
  const invoke=call?.hostFunction?.invokeContract;
  if(!StrKey.isValidEd25519PublicKey(t.source)||Buffer.from(t.hash()).toString('hex')!==expectedHash||
     operation.sourceAccount!==null||operation.body?.type!=='invokeHostFunction'||
     call.hostFunction.type!=='hostFunctionTypeInvokeContract'||!invoke||call.auth.length!==0||
     invoke.contractAddress.type!=='scAddressTypeContract'||Address.fromScAddress(invoke.contractAddress).toString()!==round)invalidOp();
  const method=Buffer.from(invoke.functionName.bytes).toString('ascii'),[row]=invoke.args;
  if(method==='claim_base'||method==='claim_tranche'){
   if(invoke.args.length!==1||row?.type!=='scvU32')invalidOp();
   return {method,index:scValToNative(row)};
  }
  if((method==='expire_dispute'||method==='close')&&invoke.args.length===0)return {method,index:null};
  invalidOp();
 }catch(error){if(error instanceof NativeSettlementEvidenceError)throw error;invalidOp();}
}
function checkTransfer(ref,round,destination,amount){
 try{
  const result=decode(xdr.TransactionResult,ref.meta.resultXdr).result;
  const meta=decode(xdr.TransactionMeta,ref.meta.resultMetaXdr);
  const [op]=result.results??[], success=op?.tr?.invokeHostFunctionResult;
  const [operation]=meta.type==='v4'?meta.v4.operations:[];
  const returned=meta.v4?.sorobanMeta?.returnValue;
  if(result.type!=='txSuccess'||result.results.length!==1||
    op?.type!=='opInner'||op.tr?.type!=='invokeHostFunction'||success?.type!=='invokeHostFunctionSuccess'||
    !operation||meta.v4.operations.length!==1||!Array.isArray(operation.events)||
    operation.events.length!==(amount===0n?0:1)||returned?.type!=='scvU64'||scValToNative(returned)!==amount||
    (ref.meta.returnValue!==undefined&&decode(xdr.ScVal,ref.meta.returnValue).toXDR('base64')!==returned.toXDR('base64')))
   invalidTransfer();
  // Transaction-stage fee events and diagnostic/projection lists are not
  // operation events. The official result commits to the actual operation list.
  const commitment=new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events:operation.events});
  if(!Buffer.from(success.success.value).equals(Buffer.from(hash(commitment.toXDR()))))invalidTransfer();
  if(amount===0n)return;
  const [event]=operation.events,v=event.body?.v0;
  const [tag,from,to,name]=v?.topics??[];
  if(event.type?.name!=='contract'||!event.contractId||
     StrKey.encodeContract(event.contractId.value)!==NATIVE_TESTNET_XLM.sac||v?.topics.length!==4||
     tag?.type!=='scvSymbol'||scValToNative(tag)!=='transfer'||
     from?.type!=='scvAddress'||from.toXDR('base64')!==aKey(round)||
     to?.type!=='scvAddress'||to.toXDR('base64')!==aKey(destination)||
     name?.type!=='scvString'||scValToNative(name)!==NATIVE_TESTNET_XLM.eventAsset||
     v.data?.type!=='scvI128'||scValToNative(v.data)!==amount)invalidTransfer();
 }catch(error){if(error instanceof NativeSettlementEvidenceError)throw error;invalidTransfer();}
}

function verifyNativeSettlement({draft,saltHex,deploy,fund,snapshot,actions}={}){
 if(!Array.isArray(actions)||actions.length>MAX_RECEIPTS)invalidRef();
 let funding,a;
 try{
  funding=verifyNativeFunding({draft,saltHex,deploy,fund,snapshot});
  a=accounting(snapshot);
 }catch{stop('funding-unverified','The exact native deployment, funding and pinned current accounting did not verify.');}
 const d=reference(deploy,snapshot.ledger), f=reference(fund,snapshot.ledger);
 const {policy:p,state:s}=snapshot;
 if(order(d,f)>=0||typeof s.tranche_expired!=='boolean'||s.tranche_expired!==a.expired) mismatch();
 const hashes=new Set([d.hash,f.hash]), locations=new Set();
 const candidates=Array.from(actions,r=>{
  const ref=reference(r,snapshot.ledger,r?.ledger);
  const loc=String(ref.ledger)+':'+String(ref.order);
  if(!u32(r?.ledger)||hashes.has(ref.hash)||locations.has(loc)||order(f,ref)>=0)invalidRef();
  hashes.add(ref.hash);locations.add(loc);
  return ref;
 }).sort(order);
 let paid=0n,refunded=0n,baseMask=0,trancheMask=0,expiry=false,closed=false;
 const verified=[];
 for(const ref of candidates){
  if(closed)mismatch();
  const {method,index}=operation(ref,funding.round);
  let amount,destination;
  if(method==='claim_base'||method==='claim_tranche'){
   if(!Number.isInteger(index)||index<0||index>=a.base.length||ref.ledger>p.claim_end)mismatch();
   const isBase=method==='claim_base', mask=bit(index);
   destination=p.recipients[index];
   if(isBase){
    if(index===a.contested||(baseMask&mask))mismatch();
    amount=a.base[index];baseMask|=mask;
   }else{
    if((trancheMask&mask)||(!a.approved&&!a.rejected)||
       (a.approved?index!==a.contested:index===a.contested))mismatch();
    amount=a.approved?a.held:a.bonus[index];
    if(amount<=0n)mismatch();
    trancheMask|=mask;
   }
   paid+=amount;
  }else{
   destination=p.sponsor;
   if(method==='expire_dispute'){
    if(expiry||!a.expired||ref.ledger<=p.decision_end)mismatch();
    expiry=true;amount=a.held;
   }else{
    // Close is terminal: every final paid bit must already be explained.
    if(!s.closed||ref.ledger<=p.claim_end||paid!==a.paid||baseMask!==s.base_paid||trancheMask!==s.tranche_paid)mismatch();
    closed=true;amount=a.total-paid-refunded;
   }
   refunded+=amount;
  }
  if(amount<0n||paid+refunded>a.total)mismatch();
  checkTransfer(ref,funding.round,destination,amount);
  verified.push({hash:ref.hash,ledger:ref.ledger,applicationOrder:ref.order,method,index,destination,stroops:amount.toString()});
 }
 if(paid!==a.paid||refunded!==a.refunded||a.total-paid-refunded!==a.remaining||
    baseMask!==s.base_paid||trancheMask!==s.tranche_paid||closed!==s.closed||
    (!closed&&expiry!==a.expired))
  mismatch();
 return {kind:'native-settlement-read-only',round:funding.round,asset:funding.asset,deploymentReference:funding.deploy,fundingReference:funding.fund,
  currentLedger:snapshot.ledger,decision:a.status,closed,explicitExpiry:expiry,
  totals:{funded:a.total.toString(),paid:paid.toString(),refunded:refunded.toString(),remaining:a.remaining.toString()},receipts:verified};
}

// Reuse the existing canonical transfer/event commitment validation for an
// independently read, exact single wallet transaction. Not whole-round proof.
function verifyNativeActionTransfer({receipt,maxLedger,round,method,index,destination,amount}){
 const ref=reference(receipt,maxLedger),observed=operation(ref,round);
 if(observed.method!==method||observed.index!==index||typeof amount!=='bigint'||amount<0n)invalidOp();
 checkTransfer(ref,round,destination,amount);
 return {hash:ref.hash,ledger:ref.ledger,applicationOrder:ref.order};
}
module.exports={verifyNativeSettlement,verifyNativeActionTransfer,NativeSettlementEvidenceError};
