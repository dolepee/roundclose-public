'use strict';
// The journal may promote only canonical finalized FAILED native Soroban
// receipts with no committed operation effects. CAP-67 defines transaction
// level fees separately from operation events, including fee refunds.
// https://github.com/stellar/stellar-protocol/blob/master/core/cap-0067.md
const {Address,StrKey,scValToNative,hash,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const fail=()=>{throw Error('Finalized failed transaction metadata did not verify. Keep original hash.');};
const canonical=(T,value)=>{
 if(typeof value!=='string'||!value||value.length>1_000_000)fail();
 const v=T.fromXDR(value,'base64');if(v.toXDR('base64')!==value)fail();return v;
};
function verifiedFailedMeta(receipt,source,fee){
 const m=canonical(xdr.TransactionMeta,receipt.resultMetaXdr);
 if(m.type!=='v4'||!StrKey.isValidEd25519PublicKey(source)||typeof fee!=='bigint'||fee<=0n)fail();
 const v=m.v4,ret=v.sorobanMeta?.returnValue;
 if(v.operations.length>1||v.operations.some(op=>op.changes.length!==0||op.events.length!==0)||ret&&ret.type!=='scvVoid')fail();
 if(receipt.returnValue!==undefined&&canonical(xdr.ScVal,receipt.returnValue).type!=='scvVoid')fail();
 if(v.sorobanMeta?.ext?.v1&&(v.sorobanMeta.ext.v1.totalRefundableResourceFeeCharged!==0n||v.sorobanMeta.ext.v1.rentFeeCharged!==0n))fail();
 // Account sequence/fee application may be recorded before or after failed
 // operations. No other account, contract storage, creation, removal or asset
 // movement is accepted as a supported failure shape.
 for(const c of [...v.txChangesBefore,...v.txChangesAfter]){
  const entry=c.type==='ledgerEntryUpdated'?c.updated:c.type==='ledgerEntryState'?c.state:null;
  if(entry?.data?.type!=='account'||Address.fromScAddress(xdr.ScAddress.scAddressTypeAccount(entry.data.account.accountId)).toString()!==source)fail();
 }
 let charge=0n,refund=0n,charged=false,refunded=false;
 for(const t of v.events){
  const e=t.event,body=e.body?.v0,topics=body?.topics;
  if(e.type.name!=='contract'||!e.contractId||StrKey.encodeContract(e.contractId.value??e.contractId)!==NATIVE_TESTNET_SAC||
     topics?.length!==2||topics[0].type!=='scvSymbol'||scValToNative(topics[0])!=='fee'||
     topics[1].type!=='scvAddress'||scValToNative(topics[1])!==source||body.data.type!=='scvI128')fail();
  const amount=scValToNative(body.data);
  if(t.stage.name==='transactionEventStageBeforeAllTxs'&&!charged&&!refunded&&amount>0n){charge=amount;charged=true;}
  else if(['transactionEventStageAfterTx','transactionEventStageAfterAllTxs'].includes(t.stage.name)&&charged&&!refunded&&amount<0n){refund=amount;refunded=true;}
  else fail();
 }
 if(v.events.length&&(!charged||charge+refund!==fee))fail();
 // Diagnostic events are not committed operation events and cannot prove a
 // payment or vote; keep their canonical digest, not content, in the journal.
 return Buffer.from(hash(m.toXDR())).toString('hex');
}
module.exports={verifiedFailedMeta};
