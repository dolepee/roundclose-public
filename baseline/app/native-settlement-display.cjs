'use strict';

const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const HASH=/^[a-f0-9]{64}$/;
const u32=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const max=(1n<<63n)-1n;
const units=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x)&&BigInt(x)<=max;
const decisions=new Set(['Pending','Approved','Rejected','Expired']);
const methods=new Set(['claim_base','claim_tranche','expire_dispute','close']);

function checkedSettlementView(bound,result,expected){
 const p=result?.settlement,d=result?.decisionEvidence,t=p?.totals;
 if(!['native-settlement-fixture-adapter','native-settlement-live-adapter'].includes(expected)||
    result?.kind!==expected||p?.kind!=='native-settlement-read-only'||
    (expected==='native-settlement-live-adapter'&&(p.deploymentReference?.hash!==bound.deploy.hash||p.deploymentReference.ledger!==bound.deploy.ledger))||
    p.round!==bound.round||p.fundingReference?.hash!==bound.fund.hash||p.fundingReference.ledger!==bound.fund.ledger||
    !Object.entries(NATIVE_TESTNET_XLM).every(([key,value])=>p.asset?.[key]===value)||
    !u32(p.currentLedger)||p.currentLedger<bound.fund.ledger||!decisions.has(p.decision)||
    d?.basis!=='pinned-contract-state'||d.state!==p.decision||
    d.individualVoteReceiptsVerified!==false||d.voteOrderVerified!==false||
    typeof p.closed!=='boolean'||typeof p.explicitExpiry!=='boolean'||
    !t||t.funded!==bound.pool||!['funded','paid','refunded','remaining'].every(k=>units(t[k]))||
    BigInt(t.paid)+BigInt(t.refunded)+BigInt(t.remaining)!==BigInt(t.funded)||
    !Array.isArray(p.receipts)||p.receipts.length!==bound.refs.length)
  throw Error('View did not receive a fully bound settlement proof.');
 const refs=new Map(bound.refs.map(r=>[r.hash,r.ledger]));
 let previous,paid=0n,refunded=0n,closed=false,expiry=false;
 const receipts=p.receipts.map(r=>{
  if(!r||!HASH.test(r.hash??'')||refs.get(r.hash)!==r.ledger||r.ledger>p.currentLedger||
     !u32(r.applicationOrder)||!u32(r.ledger)||!units(r.stroops)||!methods.has(r.method)||
     (previous&&(r.ledger<previous.ledger||r.ledger===previous.ledger&&r.applicationOrder<=previous.applicationOrder))||closed)
   throw Error('Settlement receipts do not bind to one complete verified history.');
  refs.delete(r.hash);previous=r;
  const n=BigInt(r.stroops), payout=r.method==='claim_base'||r.method==='claim_tranche';
  if(payout){
   if(!Number.isSafeInteger(r.index)||r.index<0||r.index>=bound.recipients.length||
      r.destination!==bound.recipients[r.index]||n===0n)throw Error('Settlement payout labels did not bind.');
   paid+=n;
  }else{
   if(r.index!==null||r.destination!==bound.source||r.method==='expire_dispute'&&(expiry||n===0n))
    throw Error('Settlement refund labels did not bind.');
   if(r.method==='close')closed=true;
   else expiry=true;
   refunded+=n;
  }
  return {hash:r.hash,ledger:r.ledger,order:r.applicationOrder,method:r.method,index:r.index,destination:r.destination,stroops:r.stroops};
 });
 const pending=p.decision==='Pending';
 if(refs.size||paid!==BigInt(t.paid)||refunded!==BigInt(t.refunded)||closed!==p.closed||expiry!==p.explicitExpiry||
    closed&&(t.remaining!=='0'||pending)||pending&&(!units(bound.held)||BigInt(bound.held)>BigInt(t.remaining)))
  throw Error('Settlement history and state did not reconcile for display.');
 return {round:p.round,ledger:p.currentLedger,closed,decision:p.decision,held:pending?bound.held:null,
  totals:{funded:t.funded,paid:t.paid,refunded:t.refunded,remaining:t.remaining},receipts};
}

module.exports={checkedSettlementView};
