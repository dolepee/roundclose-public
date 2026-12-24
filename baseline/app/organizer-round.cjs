'use strict';
const {OrganizerGateError}=require('./organizer-gate-error.cjs');

const {Contract,Networks,TransactionBuilder,xdr}=require('@stellar/stellar-sdk');
const {exactTestnetAsset}=require('./organizer-asset.cjs');
const {inspectDraft,plannerInput,draftProvenance}=require('./operator-model.cjs');
const {planOrganizerTestnet,deploymentId,deploymentOperation,normalizePolicy,matchingPolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const HASH=/^[a-f0-9]{64}$/;
const stop=msg=>{throw new OrganizerGateError(msg);};
const hashOf=t=>Buffer.from(t.hash()).toString('hex');

function validate(input,issuer,salt){
 if(input?.schema!=='roundclose/organizer-draft/v1'||input.provenance!=='entered-draft'||!input.fields)
  stop('Use saved JSON from an entered organizer draft, not practice.');
 const canonical=plannerInput(input.fields), {preview}=inspectDraft(input.fields);
 if(!preview||!canonical||draftProvenance(preview.policy)!=='entered-draft')stop('The saved draft is invalid or fictional.');
 const asset=exactTestnetAsset(preview.policy.asset,issuer);
 if(!asset)stop('Use the exact Testnet RCUSD issuer, or the canonical Testnet XLM asset with no issuer.');
 if(typeof salt!=='string'||!HASH.test(salt))stop('Use the same exact 32-byte deploy salt throughout.');
 const policy=normalizePolicy(preview.policy);
 return {input:canonical,issuer:asset.isNative()?'':issuer,native:asset.isNative(),salt,policy,total:preview.total,round:deploymentId(policy.sponsor,salt),
  displayName:preview.title??canonical.fields.title};
}

function checkReceipt(meta,hash,source,operation){
 if(!HASH.test(hash??'')||meta?.status!=='SUCCESS'||!Number.isSafeInteger(meta.ledger)||meta.ledger<1||
    (meta.txHash!=null&&meta.txHash!==hash)||!meta.envelopeXdr)stop('The exact Testnet receipt is not confirmed.');
 let t,op;
 try{
  const bytes=typeof meta.envelopeXdr==='string'?meta.envelopeXdr:meta.envelopeXdr.toXDR('base64');
  const env=xdr.TransactionEnvelope.fromXDR(bytes,'base64');
  if(env.type!=='envelopeTypeTx')throw Error();
  t=TransactionBuilder.fromXDR(bytes,Networks.TESTNET);
  const ops=env.v1.tx.operations;
  if(ops.length!==1)throw Error();
  op=ops[0];
 }catch{stop('Use the exact one-operation transaction, not a fee bump, batch or another envelope.');}
 if(t.source!==source||hashOf(t)!==hash||op.sourceAccount!==null||
    op.body.type!=='invokeHostFunction'||
    op.body.invokeHostFunctionOp.hostFunction.toXDR('base64')!==
    operation.body.invokeHostFunctionOp.hostFunction.toXDR('base64'))
  stop('The receipt does not match this organizer, Testnet round, and exact action.');
 return {hash,ledger:meta.ledger};
}

async function organizerRound({phase,input,assetIssuer,saltHex,deployHash,fundHash,genericNativeLease=false},
 {readSnapshot,readReceipt,readFundedRound}={}){
 const d=validate(input,assetIssuer,saltHex);
 if(d.native&&phase==='attach')stop('Native Testnet XLM is unsigned preparation only. No funded board can attach.');
 if(genericNativeLease!==false&&(genericNativeLease!==true||!d.native))stop('Long review lease is native Testnet only.');
 const common={genericNativeLease,input:d.input,assetIssuer:d.issuer,wasmHash:TESTED_WASM,readSnapshot};
 const build=()=>deploymentOperation(d.policy,d.salt);
 if(phase==='deploy'){
  if(deployHash||fundHash)stop('Deployment phase accepts no receipts.');
  return planOrganizerTestnet({...common,phase,saltHex,
   readSnapshot:typeof readSnapshot!=='function'?undefined:request=>readSnapshot(request,{operation:build()})});
 }
 if(!['fund','attach'].includes(phase))stop('Choose deploy, fund, or attach.');
 if(typeof readReceipt!=='function'||!HASH.test(deployHash??''))stop('An exact deployment receipt is required.');
 const deploy=checkReceipt(await readReceipt(deployHash),deployHash,d.policy.sponsor,build());
 if(phase==='fund'){
  if(fundHash)stop('Funding phase accepts only the deployment receipt.');
  return planOrganizerTestnet({...common,phase,round:d.round,deployHash,
   readSnapshot:typeof readSnapshot!=='function'?undefined:async request=>{
    const s=await readSnapshot(request,{operation:new Contract(d.round).call('fund'),deploy});
    // The snapshot must independently agree with the exact receipt, not replace it.
    if(s?.round?.deployReceipt?.ledger!==deploy.ledger)stop('Deployment receipt and current snapshot disagree.');
    return s;
   }});
 }
 if(!HASH.test(fundHash??'')||fundHash===deployHash||typeof readFundedRound!=='function')stop('A distinct confirmed funding receipt is required.');
 const fund=checkReceipt(await readReceipt(fundHash),fundHash,d.policy.sponsor,new Contract(d.round).call('fund'));
 const evidence=await readFundedRound({round:d.round,sponsor:d.policy.sponsor});
 if(fund.ledger<deploy.ledger||evidence?.network!==Networks.TESTNET||evidence.id!==d.round||
    evidence.wasmHash!==TESTED_WASM||!Number.isSafeInteger(evidence.ledger)||evidence.ledger<fund.ledger||
    evidence.state?.funded!==true||!matchingPolicy(evidence.policy,d.policy)||String(evidence.pool)!==String(d.total)||
    evidence.asset?.sac!==d.policy.asset||evidence.asset?.issuer!==d.issuer||evidence.asset?.code!=='RCUSD')
  stop('No funded board attached: the receipts and current pinned Testnet state do not agree.');
 const expected=inspectDraft(d.input.fields).preview.grants.map(x=>String(x.bonus));
 if(!Array.isArray(evidence.bonuses)||JSON.stringify(evidence.bonuses.map(String))!==JSON.stringify(expected))
  stop('No funded board attached: the recorded allocation does not match the entered round.');
 // Outside evidence cannot add arbitrary receipt links or attach paid labels.
 return {id:d.round,roundName:'Custom',policy:evidence.policy,state:evidence.state,
  bonuses:evidence.bonuses,pool:evidence.pool,asset:evidence.asset,ledger:evidence.ledger,
  receipts:[{label:'deploy Custom',status:'SUCCESS',...deploy},{label:'fund Custom',status:'SUCCESS',...fund}]};
}
module.exports={organizerRound,checkReceipt};
