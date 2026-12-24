'use strict';

// Public synthetic Testnet receipt data for guarded offline tests only.
const {Address,Networks,StrKey,TransactionBuilder,hash,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const outer=xdr.ExtensionPoint.v0;
const address=v=>new Address(v).toScVal();
function metadata(e,{failed=false,fee='700',wrongEffect=false}={}){
 const returned=e.phase==='deploy'?address(wrongEffect?NATIVE_TESTNET_SAC:e.round):nativeToScVal(BigInt(e.poolBaseUnits),{type:'u64'});
 const events=e.phase==='deploy'?[]:[new xdr.ContractEvent({ext:outer(),
  contractId:new xdr.ContractId(StrKey.decodeContract(NATIVE_TESTNET_SAC)),type:xdr.ContractEventType.contract,
  body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({
   topics:[xdr.ScVal.scvSymbol('transfer'),address(e.source),address(e.round),xdr.ScVal.scvString('native')],
   data:nativeToScVal(BigInt(e.poolBaseUnits)-(wrongEffect?1n:0n),{type:'i128'}),
  })),
 })];
 const op=xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(failed?
  xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped():xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(
   hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events}).toXDR()))));
 return {
  resultXdr:new xdr.TransactionResult({feeCharged:xdr.Int64.fromString(fee),ext:xdr.TransactionResultExt.v0(),
   result:failed?xdr.TransactionResultResult.txFailed([op]):xdr.TransactionResultResult.txSuccess([op]),
  }).toXDR('base64'),
  resultMetaXdr:xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
   ext:outer(),txChangesBefore:[],txChangesAfter:[],events:[],diagnosticEvents:[],
   operations:[new xdr.OperationMetaV2({ext:outer(),changes:[],events})],
   sorobanMeta:new xdr.SorobanTransactionMetaV2({ext:xdr.SorobanTransactionMetaExt.v0(),returnValue:returned}),
  })).toXDR('base64'),
 };
}

function syntheticOrganizerReceipt(envelope,key,patch={}){
 const tx=TransactionBuilder.fromXDR(envelope.xdr,Networks.TESTNET);tx.sign(key);
 return {txHash:envelope.hash,status:'SUCCESS',feeBump:false,oldestLedger:envelope.ledger-5,latestLedger:envelope.ledger+4,
  ledger:envelope.ledger+1,applicationOrder:1,createdAt:String(Date.parse(envelope.expires)/1000-2),
  oldestLedgerCloseTime:String(Date.parse(envelope.expires)/1000-30),
  latestLedgerCloseTime:String(Date.parse(envelope.expires)/1000+15),envelopeXdr:tx.toXDR(),...metadata(envelope),...patch};
}
module.exports={metadata,syntheticOrganizerReceipt};
