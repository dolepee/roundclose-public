'use strict';
const fs=require('node:fs'),path=require('node:path');
const {StrKey}=require('@stellar/stellar-sdk');
const H=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x), U=x=>Number.isSafeInteger(x)&&x>0&&x<=4294967295;
const amount=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
const format=n=>{const x=BigInt(n),frac=String(x%10000000n).padStart(7,'0').replace(/0+$/,'');return String(x/10000000n)+(frac?'.'+frac:'')};
const receiptUrl=h=>{if(!H(h))throw Error('Receipt does not validate');return 'https://horizon-testnet.stellar.org/transactions/'+h;};
function requireThat(ok){if(!ok)throw Error('Recorded evidence projection does not validate.');}
const validReceipt=x=>x&&H(x.hash)&&U(x.ledger)&&U(x.applicationOrder);
const later=(a,b)=>a.ledger>b.ledger||a.ledger===b.ledger&&a.applicationOrder>b.applicationOrder;
const earlier=(a,b)=>later(b,a);
function validateLegacy(x){
 requireThat(x?.schema==='roundclose/recorded-historical-timeout-evidence/v1'&&x.network==='Stellar Testnet'&&x.round==='CBDZTTTNPIRMOZMV3SQ4YTCXMCPVC5QKBPMUYIM4LTQL3VAMBVCPITOT'&&StrKey.isValidContract(x.round)&&x.freshVerificationPerformed===false&&x.writesEnabled===false&&x.heldApprovalOrPayoutProved===false);
 const s=x.verifiedStateAsOfRecordedLedger,t=s?.totalsStroops,r=x.recordedReceipts;
 requireThat(s?.closed===true&&s.decision==='Expired'&&s.approvalCount===0&&s.rejectionCount===0&&U(s.ledger)&&U(s.claimEnd)&&U(s.decisionEnd)&&s.decisionEnd<s.claimEnd&&s.claimEnd<s.ledger&&Array.isArray(r)&&r.length===4&&r.every(validReceipt)&&r.map(v=>v.kind).join(',')==='deployment,funding,clear-grant,sponsor-refund'&&new Set(r.map(v=>v.hash)).size===4);
 requireThat(r.slice(1).every((v,i)=>later(v,r[i]))&&r[2].ledger<=s.claimEnd&&r[3].ledger>s.claimEnd&&r[3].ledger<=s.ledger&&['funded','paid','refunded','remaining'].every(k=>amount(t?.[k]))&&t.remaining==='0'&&BigInt(t.funded)===BigInt(t.paid)+BigInt(t.refunded)&&r[1].amountStroops===t.funded&&r[2].amountStroops===t.paid&&r[3].amountStroops===t.refunded&&r.every(v=>v.publicReceiptUrl===receiptUrl(v.hash)));
 return x;
}
function validateOrdinary(x){
 requireThat(x?.schema==='roundclose/public-safe-recorded-funded-ordinary-evidence/v1'&&x.network==='Stellar Testnet'&&x.round==='CAHY6X2GIWMQW5MCMFLRZJWR2S2DOX4HNDTN5KWJ5CHSBHEBLPS46SHT'&&x.deploy?.hash==='c355c3847e578257cd49ff8fbd3fcefce8014a1cd7af3264dc0cb84797b322ea'&&x.fund?.hash==='e5a205970ac1a267419cf6f33a6df6bd706b75006f6a5d510c1d383a9e61be9e'&&x.fundedStroops==='9000000'&&x.decisionEnd===6409298&&x.claimEnd===6413618&&StrKey.isValidContract(x.round)&&x.freshLiveCheckByThisExhibit===false&&x.verifiedFunded===true&&amount(x.fundedStroops)&&BigInt(x.fundedStroops)>0n&&validReceipt(x.deploy)&&validReceipt(x.fund)&&later(x.fund,x.deploy)&&U(x.verificationLedger)&&x.verificationLedger>=x.fund.ledger&&U(x.decisionEnd)&&U(x.claimEnd)&&x.decisionEnd<x.claimEnd&&x.fund.ledger<=x.decisionEnd&&amount(x.deploy.feeStroops)&&amount(x.fund.feeStroops));
 // Optional independently verified public projections only; not fetched or certified here.
 // Full receipt fields must be produced by the live independent verifier, never by a browser.
 const votes=x.verifiedVotes??[],claim=x.verifiedHeldClaim??null;
 const hashset=new Set([x.deploy.hash,x.fund.hash]);
 requireThat(hashset.size===2&&Array.isArray(votes)&&votes.length<=2&&
   votes.every((v,i)=>validReceipt(v)&&v.round===x.round&&v.role===['Reviewer A','Reviewer B'][i]&&v.action==='approve'&&StrKey.isValidEd25519PublicKey(v.publicActor)&&v.independentlyVerified===true&&later(v,i?votes[i-1]:x.fund)&&v.ledger<=x.decisionEnd&&v.ledger<=x.verificationLedger&&!hashset.has(v.hash)&&!!hashset.add(v.hash))&&new Set(votes.map(v=>v.publicActor)).size===votes.length);
 requireThat(x.reviewerVoteReceiptsVerified===(votes.length===2)&&x.heldPayoutReceiptVerified===Boolean(claim)&&x.settlementNotYetVerified===true);
 if(claim){
  requireThat(votes.length===2&&validReceipt(claim)&&claim.round===x.round&&claim.action==='claim_tranche'&&claim.independentlyVerified===true&&StrKey.isValidEd25519PublicKey(claim.publicRecipient)&&!votes.some(v=>v.publicActor===claim.publicRecipient)&&amount(claim.amountStroops)&&claim.amountStroops==='2000000'&&BigInt(claim.amountStroops)<BigInt(x.fundedStroops)&&later(claim,votes[1])&&claim.ledger<=x.claimEnd&&claim.ledger<=x.verificationLedger&&!hashset.has(claim.hash));
 }
 return {...x,verifiedVotes:votes,verifiedHeldClaim:claim};
}
// This held release displays exactly these two already verified records.
// Generic future-shaped proof validation is NOT an evidence authority. A new
// vote or payout must arrive as separately independently verified, pinned proof.
const RECORDED_PINS=Object.freeze({"timeout.json":"15a83c0008fa8a5a165fe5eb238835e1b75df144fc628b20f96612cece433091","ordinary.json":"941b15669348b3ba8194cdbc5468dfbe2e26796812e5f3281279aaa6285ccc0a","unsigned-simulation-note.json":"d3cf89631de9cb2e73805f13f71738b467f408baec37871b24963af44d0a92e8"});
function readEvidence(base=path.join(__dirname,'..','evidence')){
 const readPinned=name=>{
  const bytes=fs.readFileSync(path.join(base,name));
  requireThat(require('node:crypto').createHash('sha256').update(bytes).digest('hex')===RECORDED_PINS[name]);
  return JSON.parse(bytes.toString('utf8'));
 };
 const old=validateLegacy(readPinned('timeout.json'));
 const recent=validateOrdinary(readPinned('ordinary.json'));
 const history=require('./ordinary-xdr-evidence.cjs').verifyHistoricalEvidence(base);
 requireThat(history.round===recent.round&&history.deploy.hash===recent.deploy.hash&&history.fund.hash===recent.fund.hash&&history.deploy.ledger===recent.deploy.ledger&&history.fund.ledger===recent.fund.ledger&&history.deploy.applicationOrder===recent.deploy.applicationOrder&&history.fund.applicationOrder===recent.fund.applicationOrder&&String(history.deploy.feeStroops)===recent.deploy.feeStroops&&String(history.fund.feeStroops)===recent.fund.feeStroops&&history.poolStroops===recent.fundedStroops&&history.publicObservation.decisionEnd===recent.decisionEnd&&history.publicObservation.claimEnd===recent.claimEnd&&history.historicalLedger===recent.fund.ledger&&recent.verificationLedger===6404767&&history.historicalLedger<=recent.verificationLedger&&history.checks.length===11&&recent.verifiedVotes.length===0&&recent.verifiedHeldClaim===null&&recent.reviewerVoteReceiptsVerified===false&&recent.heldPayoutReceiptVerified===false&&recent.settlementNotYetVerified===true);
 // A separate pinned team observation, not a receipt or current-state proof.
 const unsignedSimulation=readPinned('unsigned-simulation-note.json');
 const u=unsignedSimulation;
 requireThat(u.schema==='roundclose/retrospective-unsigned-simulation-note/v1'&&u.network==='Stellar Testnet'&&u.date==='2026-12-24'&&U(u.simulationLedger)&&StrKey.isValidContract(u.prospectiveRound)&&u.prospectiveRound!==old.round&&u.prospectiveRound!==recent.round&&H(u.unsignedEnvelopeHash)&&H(u.responseTextDigest)&&H(u.assembledXdrDigest)&&amount(u.estimatedFeeStroops)&&BigInt(u.estimatedFeeStroops)>0n&&u.signatureCount===0&&Date.parse(u.observedAt)<Date.parse(u.expiredAt)&&u.visibleLabSuccessReported===true&&u.offlineSdkReassemblyReported===true&&u.retired===true&&['currentPublicStateVerified','transportCertified','exactClickTimingVerified','transactionReceiptVerified','feePaid','deployed','funded','heldPayoutVerified','signAuthority'].every(k=>u[k]===false));
 return {old,recent,history,unsignedSimulation:Object.freeze(u),sbr7q:require('./sbr7q-recorded-evidence.cjs').readSbr7q(base)};
}
module.exports={readEvidence,validateLegacy,validateOrdinary,receiptUrl,format};
