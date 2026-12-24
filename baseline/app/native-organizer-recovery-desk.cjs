'use strict';

const {reopenDraft,plannerInput,DRAFT_LIMIT,tokens}=require('./operator-model.cjs');
const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const {policyDigest,deploymentId}=require('./organizer-testnet-plan.cjs');
const {FUND_FEE_CAP}=require('./organizer-readiness.cjs');
const {exactIntent}=require('./native-wallet-approval.cjs');
const {recoverNativeOrganizerReceipt,NativeOrganizerReceiptError}=require('./native-organizer-receipt-recovery.cjs');
const {createOfficialReadRpc}=require('./organizer-testnet-evidence.cjs');
const {createNativeReceiptReader}=require('./native-round-read.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE,saveNativePhaseReference}=require('./native-current-round-desk.cjs');
const NATIVE_RECOVERY_ROUTE='/organizer/native-receipt-recovery';
const NATIVE_RECOVERY_LIMIT=DRAFT_LIMIT+26_048;
const SCHEMA='roundclose/native-organizer-receipt-checkpoint/v1';
const HEX=/^[a-f0-9]{64}$/;
const envelopeKeys=['status','network','source','phase','round','asset','issuer','poolBaseUnits','policyDigest','ledger',
 'expiresBeforeLedger','expires','sequence','feeStroops','hash','xdr'];
const exactKeys=(object,names)=>object&&typeof object==='object'&&!Array.isArray(object)&&
 Object.keys(object).length===names.length&&names.every(k=>Object.hasOwn(object,k));
const e=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);

function bindCheckpoint(raw,deployFeeCap){
 if(typeof raw!=='string'||!raw.length||Buffer.byteLength(raw,'utf8')>NATIVE_RECOVERY_LIMIT)throw Error();
 const x=JSON.parse(raw);
 if(!exactKeys(x,['schema','draft','saltHex','expectedHash','envelope'])||x.schema!==SCHEMA||
    typeof x.saltHex!=='string'||!HEX.test(x.saltHex)||typeof x.expectedHash!=='string'||!HEX.test(x.expectedHash)||
    !exactKeys(x.envelope,envelopeKeys))throw Error();
 const draft=reopenDraft(JSON.stringify(x.draft)),envelope=x.envelope;
 const policy=draft.preview?.policy;
 if(!policy||x.draft.provenance!=='entered-draft'||policy.asset!==NATIVE_TESTNET_SAC)throw Error();
 const cap=envelope.phase==='fund'?FUND_FEE_CAP:deployFeeCap;
 const checked=exactIntent(envelope,cap);
 if(checked.hash!==x.expectedHash||checked.source!==policy.sponsor||checked.round!==deploymentId(policy.sponsor,x.saltHex)||
    envelope.policyDigest!==policyDigest(policy)||envelope.poolBaseUnits!==String(draft.preview.total)||
    policy.decision_end<=checked.ledger+2||checked.expiresBeforeLedger!==Math.min(policy.decision_end,checked.ledger+10))
  throw Error();
 const canonical=JSON.stringify({schema:SCHEMA,draft:plannerInput(draft.data),saltHex:x.saltHex,expectedHash:checked.hash,
  envelope:Object.fromEntries(envelopeKeys.map(key=>[key,envelope[key]]))});
 return {envelope,cap,expectedHash:checked.hash,canonical,phase:checked.phase};
}

function checkpointFromPlan({draft,saltHex,phase,envelope},deployFeeCap){
 if(!envelope||envelope.phase!==phase)return '';
 try{
  return bindCheckpoint(JSON.stringify({schema:SCHEMA,draft,saltHex,expectedHash:envelope.hash,
   envelope:Object.fromEntries(envelopeKeys.map(key=>[key,envelope[key]]))}),deployFeeCap).canonical;
 }catch{return '';}
}

const texts=Object.freeze({
 'receipt-not-found':['No receipt found for this hash','That is not proof the transaction failed or was never submitted. Check this same hash again. Do not prepare a replacement just because no receipt was found.'],
 'receipt-retention-incomplete':['Available history is incomplete','Stellar Testnet does not retain the full window for this checkpoint. No success or failure can be confirmed from this read. Keep the same hash for verification against trusted historical records.'],
 'receipt-failed':['Exact transaction failed','A receipt for this exact transaction reported failure. This does not authorize a replacement.'],
 'receipt-confirmed':['Exact transaction confirmed','The original transaction’s receipt matches. This does not verify the round’s current funding, grant terms, payouts or balance.'],
});
function render({fixture=false,result,problem,checkpoint,phaseReference}={}){
 const resultText=result&&texts[result.status];
 const lookupMode=fixture?'Synthetic Testnet receipts':'Stellar Testnet receipt lookup';
 const actionName=result?.phase==='deploy'?'Deploy round':'Fund round';
 const form=checkpoint?'<form method="post" action="'+NATIVE_RECOVERY_ROUTE+'" class="op-form">'+
  '<input type="hidden" name="checkpoint" value="'+e(checkpoint)+'">'+
  '<button type="submit">Check this same hash again</button></form>':
  '<form method="post" action="'+NATIVE_RECOVERY_ROUTE+'" class="op-form">'+
  '<label for="checkpoint">Saved unsigned recovery checkpoint</label><p id="checkpoint-help">Paste the checkpoint you saved when you checked the exact deploy or fund phase. Do not paste keys, recovery words, or signed XDR. Only the original hash is looked up; the checkpoint is not stored.</p>'+
  '<textarea id="checkpoint" name="checkpoint" maxlength="'+NATIVE_RECOVERY_LIMIT+'" required rows="6" autocomplete="off" spellcheck="false" aria-describedby="checkpoint-help'+(problem?' recovery-problem':'')+'"></textarea>'+
  '<button type="submit">Check original transaction receipt</button></form>';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Recover organizer receipt | RoundClose</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/operator.css"></head>'+
  '<body class="operator"><a class="op-skip" href="#main">Skip to receipt recovery</a><header class="round-app-header">'+
  '<a class="brand" href="/organizer"><span class="mark" aria-hidden="true">R</span>RoundClose</a><span class="network">'+lookupMode+'</span></header>'+
  '<main id="main"><h1>Recover an organizer receipt</h1><p class="lead">Look up the original deploy or fund transaction from a saved checkpoint.</p>'+
  (fixture?'<p id="recovery-fixture">Isolated fixture. All receipts shown here are synthetic, never live Testnet results.</p>':'')+
  '<p>No wallet, signature, submission, or replacement is available here. Receipt verification is separate from the round’s current state.</p>'+
  (problem?'<section id="recovery-problem" class="op-errors" role="alert"><h2>'+e(problem[0])+'</h2><p>'+e(problem[1])+'</p></section>':'')+
  (resultText?'<section id="recovery-result" class="op-notice op-recovery" aria-labelledby="recovery-status" role="status" data-receipt-state="'+e(result.status)+'">'+
    '<h2 id="recovery-status">'+e(fixture&&result.status==='receipt-confirmed'?'Exact synthetic transaction confirmed':resultText[0])+'</h2>'+
    '<p>'+e(resultText[1])+'</p><dl class="native-receipt-details"><dt>Action</dt><dd>'+actionName+'</dd>'+
    '<dt>Original hash</dt><dd><code>'+e(result.hash)+'</code></dd><dt>Organizer</dt><dd><code>'+e(result.organizer)+'</code></dd>'+
    '<dt>Round</dt><dd><code>'+e(result.round)+'</code></dd>'+
    (result.ledger?'<dt>Receipt ledger</dt><dd>'+e(result.ledger)+'</dd>':'')+
    (result.feeChargedStroops?'<dt>Recorded network fee</dt><dd>'+e(tokens(BigInt(result.feeChargedStroops)))+' test XLM</dd>':'')+
    '</dl></section>':'')+
  (phaseReference?'<details class="op-notice"><summary>Save the verified '+(result.phase==='deploy'?'deploy':'funding')+' reference</summary><label for="current-round-reference">Keep this private alongside the other phase reference. A saved receipt is not proof of the current round.</label><textarea id="current-round-reference" readonly rows="6" spellcheck="false">'+e(phaseReference)+'</textarea><p><a href="'+NATIVE_CURRENT_ROUND_ROUTE+'">Verify the current funded round</a>.</p></details>':'')+
  form+'<p><a href="/organizer">Return to organizer worksheet</a>. Returning does not resubmit a transaction.</p></main></body></html>';
}
function createNativeOrganizerRecoveryDesk({reader,deployFeeCap,fixture=false,readCurrentRound}={}){
 if(typeof deployFeeCap!=='bigint'||deployFeeCap<=0n||typeof reader?.getNetwork!=='function'||typeof reader?.getTransaction!=='function')
  throw new TypeError('An explicit read-only Testnet receipt adapter and deploy cap are required.');
 const page=(status,model)=>({status,body:render({...model,fixture})});
 const invalid=()=>page(400,{problem:['Checkpoint not verified','Use the original saved native XLM checkpoint and the same configured deploy fee cap. No receipt was looked up.']});
 let checking=false;
 return {
  form:()=>page(200,{}),invalid,
  checkpoint:terms=>checkpointFromPlan(terms,deployFeeCap),
  async check(raw){
   let bound;
   try{bound=bindCheckpoint(raw,deployFeeCap);}catch{return invalid();}
   if(checking)return page(429,{problem:['Another receipt check is running','Wait, then check the same checkpoint again.'],checkpoint:bound.canonical});
   checking=true;
   try{
    const result=await recoverNativeOrganizerReceipt({envelope:bound.envelope,feeCapStroops:bound.cap,expectedHash:bound.expectedHash,reader});
    const phaseReference=typeof readCurrentRound==='function'&&result.status==='receipt-confirmed'?
     saveNativePhaseReference({checkpoint:JSON.parse(bound.canonical),result,fixture}):undefined;
    return page(200,{result,phaseReference,checkpoint:result.recheckSameHash===true?bound.canonical:undefined});
   }catch(error){
    if(error instanceof NativeOrganizerReceiptError&&error.code==='rpc-unavailable')
     return page(503,{problem:['Receipt source unavailable','No result was verified. Check this same hash again; do not prepare a replacement.'],checkpoint:bound.canonical});
    return page(422,{problem:['Exact receipt not verified','The response did not match the exact Testnet checkpoint. No deployment, funding or replacement is confirmed.']});
   }finally{checking=false;}
  },
 };
}
function createOfficialOrganizerRecoveryOptions(deployFeeCap,{fetchImpl,currentRound=false}={}){
 // A receipt-only transport double cannot substitute for the native
 // inspector's separate RPC adapter. The integrated fixture injects both.
 if(currentRound&&fetchImpl!==undefined)
  throw new TypeError('Use a complete offline current-round fixture, not a partial official transport override.');
 const read=createOfficialReadRpc(fetchImpl);
 return {deployFeeCap,reader:{getNetwork:()=>read('getNetwork',{}),
  getTransaction:hash=>read('getTransaction',{hash,xdrFormat:'base64'})},
  ...(currentRound?{readCurrentRound:createNativeReceiptReader().reopen}:{})};
}
module.exports={NATIVE_RECOVERY_ROUTE,NATIVE_RECOVERY_LIMIT,createNativeOrganizerRecoveryDesk,createOfficialOrganizerRecoveryOptions};
