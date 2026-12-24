'use strict';
const {OrganizerGateError}=require('./organizer-gate-error.cjs');
const {checkedEnvelope}=require('./organizer-envelope.cjs');
const {createHash}=require('node:crypto');
const {Address,Contract,Networks,Operation,StrKey,xdr}=require('@stellar/stellar-sdk');
const {exactTestnetAsset}=require('./organizer-asset.cjs');
const {inspectDraft,draftProvenance}=require('./operator-model.cjs');
const BUFFER=120_960;
const {TESTED_WASM,deploymentId}=require('./organizer-testnet-identity.cjs');
const HASH=/^[a-f0-9]{64}$/;
const stop=message=>{throw new OrganizerGateError(message);};
const integer=value=>typeof value==='bigint'||typeof value==='string'&&/^(0|[1-9]\d{0,19})$/.test(value)?BigInt(value):null;
const u64=value=>xdr.ScVal.scvU64(xdr.Uint64.fromString(value));
const u32=value=>xdr.ScVal.scvU32(value);
const address=value=>new Address(value).toScVal();
const vector=items=>xdr.ScVal.scvVec(items);
const orderedPolicy=p=>({
 asset:p.asset,baseline:p.baseline.map(String),claim_end:p.claim_end,decision_end:p.decision_end,
 dispute:p.dispute,recipient_cap:String(p.recipient_cap),recipients:p.recipients,reviewers:p.reviewers,sponsor:p.sponsor,
});
const encodePolicy=p=>xdr.ScVal.scvMap(Object.entries({
 asset:address(p.asset),baseline:vector(p.baseline.map(u64)),claim_end:u32(p.claim_end),decision_end:u32(p.decision_end),
 dispute:u32(p.dispute),recipient_cap:u64(p.recipient_cap),recipients:vector(p.recipients.map(address)),
 reviewers:vector(p.reviewers.map(address)),sponsor:address(p.sponsor),
}).map(([key,val])=>new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol(key),val})));
const policyDigest=policy=>createHash('sha256').update(encodePolicy(orderedPolicy(policy)).toXDR()).digest('hex');
const samePolicy=(left,right)=>{
 try{return JSON.stringify(orderedPolicy(left))===JSON.stringify(orderedPolicy(right));}catch{return false;}
};
const packet=(phase,pool,source,ledger,operation,context)=>({
 phase,network:'Stellar Testnet',source,ledger,poolBaseUnits:String(pool),
 operationXdr:operation.toXDR('base64'),...context,
 limitation:context.unsignedEnvelope?'Full unsigned Testnet envelope for separate wallet review. No approval, signatures, or submission. Recheck the current draft before preparing again.':'Unsigned operation plan only. No transaction envelope, sequence assignment, final fee or approval. Any fee shown is an estimate. Revalidate and simulate immediately before separate wallet review; no signing or submission here.',
});

// Trusted read-only adapter boundary. No loader/fixture can be selected via an HTTP form.
const deploymentOperation=(policy,salt)=>Operation.createCustomContract({
 address:new Address(policy.sponsor),wasmHash:Buffer.from(TESTED_WASM,'hex'),
 salt:Buffer.from(salt,'hex'),constructorArgs:[encodePolicy(policy)],
});
async function planOrganizerTestnet({input,phase,assetIssuer,wasmHash,saltHex,round,deployHash,readSnapshot,genericNativeLease=false}={}){
 if(phase!=='deploy'&&phase!=='fund')stop('Select exactly one sequential Testnet phase.');
 if(typeof readSnapshot!=='function')stop('No verified Testnet reader configured.');
 if(input?.schema!=='roundclose/organizer-draft/v1'||!input.fields||input.provenance!=='entered-draft')
  stop('Use the canonical user-entered worksheet input; fictional examples are refused.');
 const {preview}=inspectDraft(input.fields);
 if(!preview)stop('Correct the organizer draft before preflight.');
 const p=orderedPolicy(preview.policy);
 if(draftProvenance(p)!=='entered-draft')stop('Fictional example addresses cannot be used.');
 if(wasmHash!==TESTED_WASM)stop('Only the pinned, independently verified RoundClose Testnet WASM is supported.');
 const exactAsset=exactTestnetAsset(p.asset,assetIssuer);
 if(!exactAsset)stop('Use a canonical Testnet RCUSD asset and exact issuer, or canonical Testnet XLM with no issuer.');
 if(genericNativeLease!==false&&(genericNativeLease!==true||!exactAsset.isNative()))stop('Long review lease is native Testnet only.');
 if(exactAsset.isNative())assetIssuer='';
 if(phase==='deploy'&&(typeof saltHex!=='string'||!HASH.test(saltHex)||round!==undefined||deployHash!==undefined))stop('Deployment needs a unique pinned 32-byte salt and no existing round argument.');
 if(phase==='fund'&&(!StrKey.isValidContract(round)||saltHex!==undefined||typeof deployHash!=='string'||!HASH.test(deployHash)))stop('Funding requires the exact deployment transaction hash and round contract, not a deploy salt.');

 const expectedContract=phase==='deploy'?deploymentId(p.sponsor,saltHex):round;
 const digest=policyDigest(p);
 const s=await readSnapshot({phase,round:expectedContract,saltHex,deployHash,asset:p.asset,issuer:assetIssuer,wasmHash,
   sponsor:p.sponsor,recipients:[...p.recipients],reviewers:[...p.reviewers],
   envelopeTerms:{decisionEnd:p.decision_end,poolBaseUnits:String(preview.total),policyDigest:digest,...(genericNativeLease?{genericNativeLease:true}:{})}});
 if(s?.network!==Networks.TESTNET)stop('The reader did not verify Stellar Testnet.');
 if(!Number.isInteger(s.ledger)||s.ledger<1||s.ledger+2>=p.decision_end||!Number.isInteger(s.maxTtl)||
    p.claim_end-s.ledger+BUFFER>s.maxTtl)stop('Planning requires time before the decision cutoff, even though the chain permits funding at the cutoff ledger; also verify storage horizon.');
 if(s.asset?.contract!==p.asset||s.asset?.issuer!==assetIssuer||s.asset?.decimals!==7||s.asset?.canonical!==true)
  stop('Asset identity or decimals could not be verified.');
 if(s.code?.hash!==wasmHash||s.code?.available!==true)stop('RoundClose code is missing; upload/verification must complete before planning.');
 const balances=s.accounts;
 if(!balances||[p.sponsor,...p.reviewers,...p.recipients].some(a=>!Object.hasOwn(balances,a)||balances[a]?.active!==true))
  stop('Every configured account must be active on Testnet.');
 if(p.reviewers.some(a=>balances[a].feeReady!==true))stop('Reviewer transaction fees are not ready on Testnet.');
 if(balances[p.sponsor].feeReady!==true||balances[p.sponsor].assetAuthorized!==true||
    integer(balances[p.sponsor].assetBalance)===null||integer(balances[p.sponsor].assetBalance)<preview.total||
    p.recipients.some(a=>balances[a].assetAuthorized!==true||integer(balances[a].receiveHeadroom)===null||
       integer(balances[a].receiveHeadroom)<preview.grants[p.recipients.indexOf(a)].amount+preview.grants[p.recipients.indexOf(a)].bonus))
  stop('Check sponsor funding and recipient authorization/headroom for the worst-case award.');

 const fees=s.feePolicy?{feePolicy:s.feePolicy}:{};
 const envelopeFor=operation=>{
  const full=checkedEnvelope(s.envelope,{p,s,phase,operation,round:expectedContract,assetIssuer,total:preview.total,digest,genericNativeLease});
  if(exactAsset.isNative()&&!full)stop('Native Testnet XLM requires a full exact unsigned envelope. Nothing was sent.');
  return full?{unsignedEnvelope:full}:{};
 };
 if(phase==='deploy'){
  if(s.deploymentSlot?.salt!==saltHex||s.deploymentSlot?.source!==p.sponsor||s.deploymentSlot?.contract!==expectedContract||s.deploymentSlot?.available!==true)
   stop('The exact deployment slot was not verified by current simulation.');
  const operation=deploymentOperation(p,saltHex);
  return packet(phase,preview.total,p.sponsor,s.ledger,operation,{round:expectedContract,policyDigest:digest,...fees,...envelopeFor(operation),next:'After a confirmed deploy receipt, independently read the exact immutable policy. Funding is a separate phase.'});
 }
 const r=s.round;
 if(r?.id!==round||r.wasmHash!==wasmHash||r.deployReceipt?.status!=='SUCCESS'||r.deployReceipt?.hash!==deployHash||r.deployReceipt?.source!==p.sponsor||
    !Number.isInteger(r.deployReceipt.ledger)||r.deployReceipt.ledger<1||r.deployReceipt.ledger>s.ledger||
    r.deployReceipt.contract!==round||!samePolicy(r.policy,p)||integer(r.pool)!==preview.total||
    r.state?.funded!==false||r.state?.closed!==false||r.state?.pending!==true||
    r.state?.approvals!==0||r.state?.rejections!==0||r.state?.basePaid!==0||r.state?.tranchePaid!==0||
    integer(r.state?.totalPaid)!==0n||integer(r.state?.totalRefunded)!==0n)
  stop('Funding requires confirmed deployment, the exact immutable policy and untouched unfunded state.');
 const operation=new Contract(round).call('fund');
 return packet(phase,preview.total,p.sponsor,s.ledger,operation,{round,deployHash,policyDigest:digest,...fees,...envelopeFor(operation),next:'Verify the funding receipt and inspect the same contract before displaying paid or funded state.'});
}
module.exports={planOrganizerTestnet,deploymentId,deploymentOperation,normalizePolicy:orderedPolicy,matchingPolicy:samePolicy,policyDigest,TESTED_WASM};
