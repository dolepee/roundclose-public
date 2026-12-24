'use strict';
// Specific public evidence, not a general complete-settlement claim. No writes.
const {Address,Networks,TransactionBuilder,StrKey,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {checkedWalletResponse}=require('./native-public-receipt-signature.cjs');
const {checkNativeRoleTransfer}=require('./native-settlement-proof.cjs');
const {accounting}=require('./round-accounting.cjs');
const LIVE=Object.freeze({
 round:'CBDZTTTNPIRMOZMV3SQ4YTCXMCPVC5QKBPMUYIM4LTQL3VAMBVCPITOT',
 outerHash:'078ccfbedbaadb17ea4c3d6d660fb48d48d3deff8864901ae0625b67d752e19d',
 innerHash:'06b21c7f66bd2fe02ea9a6a7726bc196ca9645d7f3c881847c88cfdb5cbb4004',
 fundHash:'ed84c74765ff0974d2f5321dc7a852473a17aefb57b9200dae096cd1d9a5743e',
 deployLedger:6385686,fundLedger:6386079,fundOrder:26,claimEnd:6387084,
 clear:Object.freeze({hash:'39537c16a0bc2aeb56dccab89c52a18c186ea908ec3874440c36bd0b449ce430',ledger:6386883,order:15,fee:'8019',actor:'GBWHC3BIMK2TJ7EXYWTBGJXHQWOW3LE4YCE4KULW4LZR5PICOLQVDJBF',amount:'6000000'}),
 close:Object.freeze({hash:'16ece8bf4d961510192db7cfeb51011afa536cde9eee48c66c461f82acf1e62e',ledger:6387150,order:32,fee:'7993',feeMax:'13692',actor:'GAIUUISUBNQSHBBOKPV56CJQCUMGBCOJXUM5ZAO5FJWGHAIX2YPHNO2R',amount:'3000000'})
});
const match=(ref,p)=>ref.round===p.round&&ref.deploy.outerHash===p.outerHash&&ref.deploy.innerHash===p.innerHash&&ref.deploy.ledger===p.deployLedger&&ref.fund.hash===p.fundHash&&ref.fund.ledger===p.fundLedger;
const u32=n=>Number.isInteger(n)&&n>0&&n<=0xffffffff;
function checkReceipt(receipt,terms,{round,afterLedger,afterOrder,claimEnd,method='claim_base'}){
 const r=receipt.meta;
 if(!['claim_base','close'].includes(method)||receipt.hash!==terms.hash||r.txHash!==terms.hash||r.status!=='SUCCESS'||r.feeBump!==false||
 r.ledger!==terms.ledger||r.applicationOrder!==terms.order||
 ![r.ledger,r.oldestLedger,r.latestLedger,r.applicationOrder,afterLedger,afterOrder,claimEnd].every(u32)||
 r.oldestLedger>r.ledger||r.latestLedger<r.ledger||r.ledger<afterLedger||
 (r.ledger===afterLedger&&r.applicationOrder<=afterOrder)||
 (method==='claim_base'?r.ledger>claimEnd:r.ledger<=claimEnd))throw Error('Settlement position');
 const env=r.envelopeXdr,raw=typeof env==='string'?env:env.toXDR('base64'),e=xdr.TransactionEnvelope.fromXDR(raw,'base64');
 if(e.toXDR('base64')!==raw||e.type!=='envelopeTypeTx'||e.v1.tx.operations.length!==1)throw Error('Settlement envelope');
 const t=TransactionBuilder.fromXDR(raw,Networks.TESTNET),op=e.v1.tx.operations[0],call=op.body?.invokeHostFunctionOp,invoke=call?.hostFunction?.invokeContract;
 if(!StrKey.isValidEd25519PublicKey(terms.actor)||t.source!==terms.actor||op.sourceAccount!==null||op.body.type!=='invokeHostFunction'||call.hostFunction.type!=='hostFunctionTypeInvokeContract'||call.auth.length!==0||Address.fromScAddress(invoke.contractAddress).toString()!==round||Buffer.from(invoke.functionName.bytes).toString('ascii')!==method)throw Error('Settlement invocation');
 if(method==='claim_base'?(invoke.args.length!==1||invoke.args[0].type!=='scvU32'||scValToNative(invoke.args[0])!==0):invoke.args.length!==0)throw Error('Settlement args');
 checkedWalletResponse({signerAddress:terms.actor,signedTxXdr:raw},{source:terms.actor,hash:terms.hash,body:e.v1.tx.toXDR('base64')});
 const rr=xdr.TransactionResult.fromXDR(r.resultXdr,'base64');
 if(rr.toXDR('base64')!==r.resultXdr||String(rr.feeCharged)!==terms.fee||BigInt(terms.fee)>BigInt(t.fee)||(method==='close'&&(typeof terms.feeMax!=='string'||t.fee!==terms.feeMax))||BigInt(terms.amount)<=0n)throw Error('Settlement fee');
 checkNativeRoleTransfer(receipt,round,terms.actor,BigInt(terms.amount));
 return Object.freeze({hash:terms.hash,ledger:r.ledger,applicationOrder:r.applicationOrder,actor:terms.actor,amountStroops:terms.amount,feeChargedStroops:terms.fee,latestLedger:r.latestLedger});
}
function verifiedClear(candidate,snapshot,terms){
 const a=accounting(snapshot),s=snapshot.state,p=snapshot.policy;
 if(!candidate||snapshot.ledger<candidate.latestLedger||p.claim_end!==terms.claimEnd||p.recipients[0]!==candidate.actor||a.contested===0||a.base[0]!==BigInt(candidate.amountStroops)||!(s.base_paid&1)||a.paid<BigInt(candidate.amountStroops))return null;
 const {latestLedger,...evidence}=candidate;
 return Object.freeze({...evidence,verified:true});
}
function verifiedClose(candidate,snapshot,terms,clear){
 const a=accounting(snapshot),s=snapshot.state,p=snapshot.policy;
 if(!candidate||!clear?.verified||clear.hash!==terms.clear.hash||candidate.hash!==terms.close.hash||
 snapshot.ledger<candidate.latestLedger||candidate.ledger<=p.claim_end||p.claim_end!==terms.claimEnd||
 candidate.ledger<clear.ledger||(candidate.ledger===clear.ledger&&candidate.applicationOrder<=clear.applicationOrder)||
 p.sponsor!==candidate.actor||s.closed!==true||a.refunded!==BigInt(candidate.amountStroops)||a.remaining!==0n||
 a.paid!==BigInt(clear.amountStroops)||a.total!==BigInt(clear.amountStroops)+BigInt(candidate.amountStroops)||s.approvals!==0||s.rejections!==0)return null;
 const {latestLedger,...evidence}=candidate;
 return Object.freeze({...evidence,feeMaxStroops:terms.close.feeMax,verified:true});
}
module.exports={LIVE,match,checkReceipt,verifiedClear,verifiedClose};
