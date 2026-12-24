'use strict';
const {createJournal}=require('./native-generic-journal.cjs');
const {createNativeActionEngine}=require('./native-generic-action.cjs');
const fail=m=>{throw Error(m);};
function createGenericActionService({fixture,dir,adapters,clock=Date.now}={}){
 if(typeof fixture!=='boolean'||typeof adapters?.submit!=='function')throw TypeError('Explicit action service adapter required.');
 const engine=createNativeActionEngine({...adapters,fixture,clock}),j=createJournal(dir);
 const load=id=>{const raw=j.get(id);if(raw.fixture!==fixture)fail('Fixture and official journal cannot mix.');engine.payload(raw);return raw;};
 const unsent=raw=>{
  const last=j.sent(raw),prior=raw.predecessor??null;
  if(last?last.hash!==prior||!j.failure(j.get(last.hash)):prior!==null)fail('An original action was dispatched or its outcome may be unknown. Recover that same hash; no replacement.');
 };
 const sameIntent=(a,b)=>['round','source','method','role','index','destination','amountStroops','policyDigest','semantic','asset'].every(k=>a.terms[k]===b.terms[k]);
 async function quote(request){return request?.phase?engine.quoteOrganizer(request):engine.quoteRole(request);}
 function freezeQuote(raw){
  try{j.quote(raw);return raw;}catch(e){try{const existing=j.get(raw.hash);if(JSON.stringify(existing)===JSON.stringify(raw))return existing;}catch{}throw e;}
 }
 return Object.freeze({
  async prepare(request){
   const raw=await quote(request);unsent(raw);return freezeQuote(raw);
  },
  async prepareSuccessor(id,confirmed){
   if(confirmed!==true)fail('Explicit fresh successor preparation required.');
   const prior=load(id),last=j.sent(prior);
   if(last?.hash!==id||j.lineage(prior).length>=8)fail('Not the latest original dispatch.');
   const proof=await engine.recover(prior);
   if(proof.status!=='receipt-failed')fail('Only an exact finalized FAILED receipt may permit new review.');
   // Re-quote with the exact original role, immutable draft and fixed cap.
   // The normal planner / joined state guards reject consumed or ineligible actions.
   const request=prior.terms.role==='organizer'?{phase:prior.phase,draft:prior.draft,saltHex:prior.saltHex,deployHash:prior.deployHash,feeCapStroops:prior.feeCapStroops}:
    {locator:prior.locator,source:prior.source,method:prior.terms.method,feeCapStroops:prior.feeCapStroops};
   const candidate=await quote(request);
   if(!sameIntent(prior,candidate)||candidate.hash===id||BigInt(candidate.sequence)<=BigInt(prior.sequence)||candidate.ledger<proof.ledger)fail('Fresh unconsumed action and new actor sequence required.');
   j.recordFailure(prior,proof);
   const raw={...candidate,predecessor:id};unsent(raw);return freezeQuote(raw);
  },
  async authorizeSign(id,confirmed){
   if(confirmed!==true)fail('Confirm the exact review before opening a wallet.');
   const raw=load(id);unsent(raw);
   const before=await engine.preflight(raw,null);j.markSign(raw,before);
   return {quoteHash:id,source:raw.source,unsignedXdr:raw.xdr,status:'wallet-review-authorized'};
  },
  async acceptSignature(id,response){
   const raw=load(id);unsent(raw);const before=j.sign(raw);
   engine.signature(raw,response);const after=await engine.preflight(raw,before.head);
   j.markSigned(raw,after);return {status:'signed-only-not-submitted',hash:id};
  },
  async send(id,response,confirmed){
   if(confirmed!==true)fail('Separate explicit confirmation required to send.');
   const raw=load(id);unsent(raw);const accepted=j.signed(raw);
   const signed=engine.signature(raw,response);
   await engine.preflight(raw,accepted.head);
   // Reserve the SEMANTIC action, not only the transaction hash, exactly once
   // before transport. Crash or ambiguous timeout is still dispatch-attempted.
   j.markDispatch(raw);
   try{
    const r=await adapters.submit(signed);
    const status=['PENDING','DUPLICATE','ERROR','TRY_AGAIN_LATER'].includes(r?.status)&&r?.hash===raw.hash?r.status:'UNKNOWN';
    j.markResponse(raw,status);
    return {status:'dispatch-attempted',reported:status,hash:id,replacementAllowed:false};
   }catch{
    // No rethrow that could imply no write; no automatic retry or replacement.
    try{j.markResponse(raw,'UNKNOWN');}catch{}
    return {status:'dispatch-attempted',reported:'UNKNOWN',hash:id,replacementAllowed:false};
   }
  },
  async recover(id){
   const raw=load(id),lineage=j.lineage(raw),attempt=lineage.find(a=>a.hash===id);
   if(!attempt)fail('No dispatch of this exact hash is recorded. No replacement or chain write requested.');
   try{const out=await engine.recover(raw);return out.status==='receipt-failed'?{...out,replacementAllowed:j.sent(raw)?.hash===id&&lineage.length<8,successorRequiresFreshReview:true}:out;}
   catch{return {status:'receipt-unreconciled',hash:id,replacementAllowed:false};}
  },
  get:id=>{const raw=load(id),attempt=j.sent(raw);return {raw,attempted:j.lineage(raw).some(a=>a.hash===id),originalAttempt:attempt?.hash??null};}
 });
}
module.exports={createGenericActionService};
