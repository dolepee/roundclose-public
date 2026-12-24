'use strict';
const {Address,Asset,Contract,Networks,StrKey,TransactionBuilder,scValToNative}=require('@stellar/stellar-sdk');
const {accounting}=require('./round-accounting.cjs');
const {prepareSettlement}=require('./payout-proof.cjs');
const HASH=/^[a-f0-9]{64}$/;
const fail=s=>{throw Error(s);};
function verifyRound(m){
 const a=accounting(m);
 if(!m.state.funded||!StrKey.isValidContract(m.id)||
    !StrKey.isValidEd25519PublicKey(m.policy.sponsor)||!StrKey.isValidEd25519PublicKey(m.asset?.issuer)||
    m.asset.code!=='RCUSD'||m.asset.sac!==m.policy.asset||m.asset.sac!==new Asset('RCUSD',m.asset.issuer).contractId(Networks.TESTNET))
  fail('Use a verified, exactly funded custom Testnet round');
 return a;
}
function planClose(m){
 const a=verifyRound(m);
 if(m.state.closed)fail('Already closed');
 if(m.ledger<=m.policy.claim_end)fail('Wait until strictly after the claim cutoff');
 return {status:'unsigned-operation-only',method:'close',destination:m.policy.sponsor,expectedRefund:a.remaining,
  paid:a.paid,previouslyRefunded:a.refunded,ledger:m.ledger,operationXdr:new Contract(m.id).call('close').toXDR('base64')};
}
function transaction(m,{hash,meta},method){
 const funding=m.receipts?.find(x=>x.label==='fund Custom'&&x.status==='SUCCESS');
 if(!HASH.test(hash??'')||!funding||hash===funding.hash||meta?.status!=='SUCCESS'||
    !Number.isSafeInteger(meta.ledger)||meta.ledger<funding.ledger||meta.ledger>m.ledger||!meta.envelopeXdr||
    meta.returnValue?.type!=='scvU64'||meta.txHash!=null&&meta.txHash!==hash)
  fail('Exact confirmed receipt is required');
 const envelope=typeof meta.envelopeXdr==='string'?meta.envelopeXdr:meta.envelopeXdr.toXDR('base64');
 const tx=TransactionBuilder.fromXDR(envelope,Networks.TESTNET);
 const [op]=tx.operations,fun=op?.func?.invokeContract;
 if(tx.innerTransaction||tx.operations.length!==1||op.source||!fun||fun.args.length||
    Address.fromScAddress(fun.contractAddress).toString()!==m.id||
    Buffer.from(fun.functionName.bytes).toString('utf8')!==method||Buffer.from(tx.hash()).toString('hex')!==hash)
  fail('Exact custom round and action did not match the receipt');
 return scValToNative(meta.returnValue);
}
function transfers(m,meta,value){
 const events=meta.events?.contractEventsXdr;
 // No events at all is an expected SDK response for zero, but an unavailable
 // event representation must not be treated as proof of a positive payment.
 const contractEvents=Array.isArray(events)?events.flat():[];
 const debits=contractEvents.flatMap(e=>{
  if(e.type?.name!=='contract'||!e.contractId||StrKey.encodeContract(e.contractId.value)!==m.asset.sac||
     !e.body.v0)return [];
  const [tag,from,to,asset]=e.body.v0.topics.map(scValToNative);
  if(tag!=='transfer')return [];
  const d=scValToNative(e.body.v0.data);
  return [{from,to,asset,amount:typeof d==='bigint'?d:d?.amount}];
 });
 if(value===0n?debits.length!==0:
    debits.length!==1||debits[0].from!==m.id||debits[0].to!==m.policy.sponsor||
    debits[0].asset!=='RCUSD:'+m.asset.issuer||debits[0].amount!==value)
  fail('Receipt does not reconcile to the exact sponsor refund');
}
function verifyClose(m,receipt,{priorExpiry}={}){
 const a=verifyRound(m);
 if(!m.state.closed||a.remaining!==0n||receipt?.meta?.ledger<=m.policy.claim_end)
  fail('Closed contract accounting and a post-cutoff receipt are both required');
 const refund=transaction(m,receipt,'close');
 const earlier=a.refunded-refund;
 if(earlier<0n||earlier!==0n&&(!a.expired||earlier!==a.held))
  fail('Last transfer and prior refund do not reconcile to the committed pool');
 transfers(m,receipt.meta,refund);
 let verifiedEarlier=false;
 if(priorExpiry) {
  if(earlier===0n||priorExpiry.hash===receipt.hash||priorExpiry.meta?.ledger<=m.policy.decision_end)
   fail('This round does not reconcile to the supplied prior refund');
  const expiryLedger=priorExpiry.meta?.ledger,closeLedger=receipt.meta.ledger;
  const expiryOrder=priorExpiry.meta?.applicationOrder,closeOrder=receipt.meta.applicationOrder;
  if(!(expiryLedger<closeLedger||expiryLedger===closeLedger&&Number.isSafeInteger(expiryOrder)&&
       Number.isSafeInteger(closeOrder)&&expiryOrder>0&&expiryOrder<closeOrder))
   fail('Could not verify expiry preceded close');
  if(transaction(m,priorExpiry,'expire_dispute')!==earlier)fail('Prior refund amount does not reconcile');
  transfers(m,priorExpiry.meta,earlier);
  verifiedEarlier=true;
 }
 return {closed:true,closeHash:receipt.hash,closeRefund:refund,previouslyRefunded:earlier,
  priorExpiry:earlier===0n?'not-needed':verifiedEarlier?'verified-receipt':'state-implied-only',
  paid:a.paid,refunded:a.refunded,remaining:a.remaining,destination:m.policy.sponsor};
}
async function prepareClose(api,m,source){
 const plan=planClose(m);
 return prepareSettlement(api,m,{...plan,amount:plan.expectedRefund},source);
}
module.exports={planClose,prepareClose,verifyClose};
