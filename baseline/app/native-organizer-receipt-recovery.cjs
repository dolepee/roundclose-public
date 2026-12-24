'use strict';

// Inert receipt recovery. A trusted exact prepared envelope and its fixed fee
// cap must come from organizer readiness, not arbitrary form fields. This
// reads one known hash via raw getTransaction (base64 XDR). It does not submit,
// replace, retry, or attach a round.
const {Address,Networks,hash,xdr}=require('@stellar/stellar-sdk');
const {exactIntent,checkedWalletResponse}=require('./native-wallet-approval.cjs');
const {checkNativeFundingEvent}=require('./native-funding-proof.cjs');
const {OrganizerGateError}=require('./organizer-gate-error.cjs');
const u32=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const absentOr=(record,key,value)=>!Object.hasOwn(record,key)||record[key]===value;
// The raw RPC wire uses decimal strings. A parsed SDK result has different
// XDR types too and is deliberately not accepted here.
function wireTimestamp(raw){
 if(typeof raw!=='string'||!/^[1-9][0-9]{0,15}$/.test(raw))return;
 const seconds=Number(raw);
 if(Number.isSafeInteger(seconds))return seconds;
}
class NativeOrganizerReceiptError extends OrganizerGateError{
 constructor(code,message){super(message);this.name='NativeOrganizerReceiptError';this.code=code;}
}
const stop=(message,code='mismatch')=>{throw new NativeOrganizerReceiptError(code,message);};
const mismatch=()=>stop('No exact native organizer result was verified. Check the original hash and do not start a replacement.');
function canonical(Type,encoded){
 if(typeof encoded!=='string'||!encoded||encoded.length>1_000_000)throw Error();
 const value=Type.fromXDR(encoded,'base64');
 if(value.toXDR('base64')!==encoded)throw Error();
 return value;
}
function checkDeployResult(result,meta,round){
 const m=canonical(xdr.TransactionMeta,meta.resultMetaXdr);
 const operations=m.type==='v4'?m.v4.operations:null;
 const value=m.v4?.sorobanMeta?.returnValue;
 const success=result.results[0].tr.invokeHostFunctionResult;
 if(operations?.length!==1||!Array.isArray(operations[0].events)||value?.type!=='scvAddress'||
    value.address?.type!=='scAddressTypeContract'||Address.fromScAddress(value.address).toString()!==round)
  throw Error();
 const committed=new xdr.InvokeHostFunctionSuccessPreImage({returnValue:value,events:operations[0].events});
 if(!Buffer.from(success.success.value).equals(Buffer.from(hash(committed.toXDR()))))throw Error();
}
async function recoverNativeOrganizerReceipt({envelope,feeCapStroops,expectedHash,reader,genericNativeLease=false}={}){
 const p=exactIntent(envelope,feeCapStroops,{genericNativeLease});
 if(expectedHash!==p.hash||typeof reader?.getNetwork!=='function'||typeof reader?.getTransaction!=='function')
  mismatch();
 let network,receipt;
 try{network=await reader.getNetwork();}catch{stop('The Stellar Testnet receipt source is unavailable. Check the same hash again.','rpc-unavailable');}
 if(network?.passphrase!==Networks.TESTNET)stop('This receipt lookup did not verify Stellar Testnet. Do not replace the original transaction.');
 try{receipt=await reader.getTransaction(expectedHash);}catch{
  stop('The Stellar Testnet receipt read was unavailable. Check the same hash again.','rpc-unavailable');
 }
 const identity={hash:p.hash,phase:p.phase,round:p.round,organizer:p.source,network:'Stellar Testnet'};
 if(receipt?.txHash!==p.hash||!u32(receipt.oldestLedger)||!u32(receipt.latestLedger)||
    receipt.oldestLedger>receipt.latestLedger||receipt.latestLedger<p.ledger)mismatch();
 if(receipt.status==='NOT_FOUND'){
  // Reference docs permit optional zero/false sentinels, while the
  // sample omits them. Neither shape may include a receipt or effects.
  if(!absentOr(receipt,'ledger',0)||!absentOr(receipt,'createdAt','0')||
     !absentOr(receipt,'applicationOrder',0)||!absentOr(receipt,'feeBump',false)||
     ['envelopeXdr','resultXdr','resultMetaXdr','returnValue'].some(key=>Object.hasOwn(receipt,key)))mismatch();
  const retained=receipt.oldestLedger<=p.ledger;
  return Object.freeze({...identity,status:retained?'receipt-not-found':'receipt-retention-incomplete',
   recheckSameHash:retained,replacementAllowed:false});
 }
 const created=wireTimestamp(receipt.createdAt);
 if(!['SUCCESS','FAILED'].includes(receipt.status)||receipt.feeBump!==false||!u32(receipt.ledger)||
    !u32(receipt.applicationOrder)||!Number.isSafeInteger(created)||created<1||created>p.expiresAt/1000||
    receipt.ledger<Math.max(receipt.oldestLedger,p.ledger)||receipt.ledger>receipt.latestLedger||
    receipt.ledger>=p.expiresBeforeLedger)mismatch();
 let fee;
 try{
  checkedWalletResponse({signedTxXdr:receipt.envelopeXdr,signerAddress:p.source},p);
  const result=canonical(xdr.TransactionResult,receipt.resultXdr);
  fee=String(result.feeCharged);
  if(!/^[1-9][0-9]{0,18}$/.test(fee)||BigInt(fee)>BigInt(p.feeStroops))throw Error();
  const r=result.result, invocation=r.results?.[0]?.tr;
  if(r.results?.length!==1||r.results[0].type!=='opInner'||invocation?.type!=='invokeHostFunction')throw Error();
  const success=invocation.invokeHostFunctionResult?.type==='invokeHostFunctionSuccess';
  if(receipt.status==='FAILED'){
   if(r.type!=='txFailed'||success||!invocation.invokeHostFunctionResult)throw Error();
   return Object.freeze({...identity,status:'receipt-failed',ledger:receipt.ledger,applicationOrder:receipt.applicationOrder,feeChargedStroops:fee,resultDigest:Buffer.from(hash(result.toXDR())).toString('hex'),...(genericNativeLease?{metaDigest:require('./native-generic-failed-meta.cjs').verifiedFailedMeta(receipt,p.source,BigInt(fee))}:{}),
    recheckSameHash:false,replacementAllowed:false});
  }
  if(r.type!=='txSuccess'||!success)throw Error();
  if(p.phase==='deploy')checkDeployResult(r,receipt,p.round);
  else checkNativeFundingEvent(receipt,p.source,p.round,BigInt(envelope.poolBaseUnits));
 }catch{mismatch();}
 return Object.freeze({...identity,status:'receipt-confirmed',ledger:receipt.ledger,feeChargedStroops:fee,
  recheckSameHash:false,replacementAllowed:false,currentRoundVerified:false});
}
module.exports={recoverNativeOrganizerReceipt,NativeOrganizerReceiptError};
