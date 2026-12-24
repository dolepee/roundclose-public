'use strict';

const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const {reopenDraft,plannerInput,DRAFT_LIMIT}=require('./operator-model.cjs');
const {deploymentId,policyDigest}=require('./organizer-testnet-plan.cjs');
const {saveNativeReceiptPacket}=require('./native-round-read.cjs');
const {createNativeOrganizerReopen}=require('./native-organizer-reopen.cjs');
const NATIVE_CURRENT_ROUND_ROUTE='/organizer/native-current-round';
const NATIVE_PHASE_REFERENCE_LIMIT=DRAFT_LIMIT+1024;
const SCHEMA='roundclose/native-organizer-phase-reference/v1';
const HEX=/^[a-f0-9]{64}$/;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const validHash=v=>typeof v==='string'&&HEX.test(v);
const validLedger=v=>Number.isSafeInteger(v)&&v>0&&v<=0xffffffff;
const kind=fixture=>fixture?'synthetic-fixture':'stellar-testnet-receipt';

function parsePhaseReference(raw,phase,fixture){
 if(typeof raw!=='string'||!raw.length||Buffer.byteLength(raw,'utf8')>NATIVE_PHASE_REFERENCE_LIMIT)throw Error();
 const p=JSON.parse(raw);
 if(!exact(p,['schema','provenance','phase','draft','assetContract','saltHex','source','round','policyDigest','receipt'])||
    p.schema!==SCHEMA||p.provenance!==kind(fixture)||p.phase!==phase||!['deploy','fund'].includes(phase)||
    p.assetContract!==NATIVE_TESTNET_SAC||!validHash(p.saltHex)||
    !exact(p.receipt,['hash','ledger'])||!validHash(p.receipt.hash)||!validLedger(p.receipt.ledger))throw Error();
 const d=reopenDraft(JSON.stringify(p.draft)),policy=d.preview?.policy;
 if(!policy||p.draft.provenance!=='entered-draft'||policy.asset!==NATIVE_TESTNET_SAC||p.source!==policy.sponsor||
    p.round!==deploymentId(p.source,p.saltHex)||p.policyDigest!==policyDigest(policy)||p.receipt.ledger>=policy.decision_end)
  throw Error();
 return {...p,draft:plannerInput(d.data)};
}

// Recovery creates this reference only after checking the exact original
// receipt. It is still untrusted when pasted back in; current verification
// independently re-reads both receipts and the round's immutable state.
function saveNativePhaseReference({checkpoint,result,fixture}={}){
 if(result?.status!=='receipt-confirmed'||result.hash!==checkpoint?.expectedHash||result.phase!==checkpoint?.envelope?.phase||
    result.round!==checkpoint.envelope.round||result.organizer!==checkpoint.envelope.source||
    result.network!=='Stellar Testnet'||!validLedger(result.ledger))return '';
 try{
  const raw=JSON.stringify({schema:SCHEMA,provenance:kind(fixture),phase:result.phase,draft:checkpoint.draft,
   assetContract:checkpoint.envelope.asset,saltHex:checkpoint.saltHex,source:result.organizer,round:result.round,
   policyDigest:checkpoint.envelope.policyDigest,receipt:{hash:result.hash,ledger:result.ledger}});
  return JSON.stringify(parsePhaseReference(raw,result.phase,fixture));
 }catch{return '';}
}
function bindNativePhasePair(deployRaw,fundRaw,fixture=false){
 const d=parsePhaseReference(deployRaw,'deploy',fixture), f=parsePhaseReference(fundRaw,'fund',fixture);
 if(d.round!==f.round||d.source!==f.source||d.assetContract!==f.assetContract||d.saltHex!==f.saltHex||
    d.policyDigest!==f.policyDigest||d.receipt.hash===f.receipt.hash||d.receipt.ledger>f.receipt.ledger)
  throw Error();
 return saveNativeReceiptPacket({draft:f.draft,assetContract:f.assetContract,saltHex:f.saltHex,deploy:d.receipt,fund:f.receipt});
}
function createNativeCurrentRoundDesk({read,fixture=false,participantShareOrigin,participantPublicOrigin}={}){
 if(typeof read!=='function')throw new TypeError('A read-only native funding verifier is required.');
 const paired={action:NATIVE_CURRENT_ROUND_ROUTE,limit:NATIVE_PHASE_REFERENCE_LIMIT};
 const desk=createNativeOrganizerReopen(read,{fixture,paired,participantShareOrigin,participantPublicOrigin});
 return {form:desk.form,invalid:desk.invalid,checkReferences:(deploy,fund)=>{
  let packet;
  try{packet=bindNativePhasePair(deploy,fund,fixture);}catch{return desk.invalid();}
  return desk.check(packet);
 }};
}
module.exports={NATIVE_CURRENT_ROUND_ROUTE,NATIVE_PHASE_REFERENCE_LIMIT,saveNativePhaseReference,bindNativePhasePair,createNativeCurrentRoundDesk};
