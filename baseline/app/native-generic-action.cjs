'use strict';
// Generic exact ordinary native XLM actions. No wallet keys, no transport
// construction, no chain writes without an explicit service adapter.
const {Account,Address,Contract,Networks,StrKey,TransactionBuilder,rpc,hash,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {TESTED_WASM,policyDigest}=require('./organizer-testnet-plan.cjs');
const {accounting}=require('./round-accounting.cjs');
const {reopenDraft,plannerInput}=require('./operator-model.cjs');
const {exactIntent,checkedHead,checkedWalletResponse}=require('./native-wallet-approval.cjs');
const {verifyNativeActionTransfer}=require('./native-settlement-proof.cjs');
const {recoverNativeOrganizerReceipt}=require('./native-organizer-receipt-recovery.cjs');
const {parseNativeParticipantLocator}=require('./native-participant-locator.cjs');
const {budget}=require('./native-generic-budget.cjs');
const H=/^[a-f0-9]{64}$/,U=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff,seq=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x);
const bits=n=>n.toString(2).replace(/0/g,'').length,has=(m,i)=>Boolean(m&(1<<i));
const hex=b=>Buffer.from(b).toString('hex'),fail=msg=>{throw Error(msg)};
const ROLES=new Set(['approve','reject','claim_base','claim_tranche','expire_dispute','close']);
const MAX_ROLE_FEE=1000000000n, MAX_DEPLOY_FEE=4000000000n;
const ledgerMax=(x,n)=>Math.min(0xffffffff,x+n);
const canonical=(T,v)=>{if(typeof v!=='string'||!v.length||v.length>1_000_000)fail('Malformed XDR.');const p=T.fromXDR(v,'base64');if(p.toXDR('base64')!==v)fail('Noncanonical XDR.');return p;};
function checkContext(c,raw,fixture){
 const l=parseNativeParticipantLocator(raw,{expectedProvenance:fixture?'synthetic-fixture':'stellar-testnet-receipt'}),m=c?.snapshot;
 if(c?.kind!==(fixture?'native-action-fixture-context':'native-action-testnet-context')||JSON.stringify(c.locator)!==JSON.stringify(l)||
 m?.id!==l.round||m.network!==Networks.TESTNET||m.wasmHash!==TESTED_WASM||!Object.entries(NATIVE_TESTNET_XLM).every(([k,v])=>m.asset?.[k]===v)||
 !m.state?.funded||m.policy?.asset!==NATIVE_TESTNET_XLM.sac||m.ledger<l.fund.ledger||!U(m.ledger)||!H.test(m.ledgerHash??''))fail('Native round and original receipts not independently verified.');
 const p=m.policy;
 if(!StrKey.isValidEd25519PublicKey(p.sponsor)||p.reviewers?.length!==3||p.recipients?.length<2||
  [p.sponsor,...p.reviewers,...p.recipients].some(a=>!StrKey.isValidEd25519PublicKey(a))||
  new Set([p.sponsor,...p.reviewers,...p.recipients]).size!==1+p.reviewers.length+p.recipients.length)fail('Round roles are inconsistent.');
 accounting(m);return m;
}
function roleTerms(m,source,method){
 if(!StrKey.isValidEd25519PublicKey(source)||!ROLES.has(method))fail('Choose a native round role action.');
 const p=m.policy,s=m.state,a=accounting(m),reviewer=p.reviewers.indexOf(source),recipient=p.recipients.indexOf(source);
 if(!s.funded||s.closed)fail('Round is not open.');
 let index=null,destination=null,amount=0n,expected,cutoff=0xffffffff,role,version;
 if(method==='approve'||method==='reject'){
  if(reviewer<0||!a.pending||m.ledger>p.decision_end||has(s.approvals|s.rejections,reviewer))fail('This wallet cannot vote on this round.');
  index=reviewer;role='reviewer';cutoff=p.decision_end;
  expected=(method==='approve'?bits(s.approvals):bits(s.rejections))===1?(method==='approve'?'Approved':'Rejected'):'Pending';
  version=[s.approvals,s.rejections];
 }else if(method==='claim_base'||method==='claim_tranche'){
  if(recipient<0||!a.claimable||has(method==='claim_base'?s.base_paid:s.tranche_paid,recipient))fail('Assigned recipient and available claim required.');
  index=recipient;role='recipient';cutoff=p.claim_end;destination=source;
  if(method==='claim_base'&&recipient!==a.contested)amount=a.base[recipient];
  if(method==='claim_tranche'&&a.approved&&recipient===a.contested)amount=a.held;
  if(method==='claim_tranche'&&a.rejected&&recipient!==a.contested)amount=a.bonus[recipient];
  if(amount<=0n)fail('This role has no applicable payable award.');
  expected=String(amount);version=method==='claim_base'?'clear':a.status;
 }else{
  if(source!==p.sponsor&&reviewer<0&&recipient<0)fail('Select the sponsor or an assigned independent fee-paying relay.');
  role=source===p.sponsor?'sponsor':'relay';destination=p.sponsor;
  if(method==='expire_dispute'){
   if(!a.pending||m.ledger<=p.decision_end)fail('The unresolved decision window is not over.');
   amount=a.held;version='pending-expiry';
  }else{
   if(m.ledger<=p.claim_end)fail('Close is only available after the claim cutoff.');
   amount=a.remaining;version=[a.paid.toString(),a.refunded.toString(),a.status];
  }
  expected=String(amount);
 }
 const arg=role==='reviewer'?[new Address(source).toScVal()]:role==='recipient'?[xdr.ScVal.scvU32(index)]:[];
 const operation=new Contract(m.id).call(method,...arg);
 const semantic=method==='approve'||method==='reject'?'vote:'+index:method==='claim_base'||method==='claim_tranche'?method+':'+index:method;
 return {operation,terms:{round:m.id,source,asset:NATIVE_TESTNET_XLM.sac,role,method,index,destination,amountStroops:String(amount),expected,cutoff,policyDigest:policyDigest(m.policy),version,semantic:m.id+':'+semantic}};
}
function quoteFee(value,method){
 if(typeof value!=='string'||!/^[1-9][0-9]{0,12}$/.test(value))fail('Explicit fee cap required.');
 const v=BigInt(value);if(v>(method==='deploy'?MAX_DEPLOY_FEE:MAX_ROLE_FEE))fail('Fee cap exceeds the configured Testnet action limit.');return v;
}
function checkActorHead(h,source,now){
 if(h?.network!==Networks.TESTNET||h.source!==source||!U(h.ledger)||!H.test(h.hash??'')||!Number.isSafeInteger(h.closedAt)||
 now-h.closedAt< -2000||now-h.closedAt>35000||!seq(h.sequence)||BigInt(h.sequence)>=(1n<<63n)-1n)fail('Current exact Testnet account not verified.');
 return h;
}
function createNativeActionEngine({fixture,readAction,readJoinedAction,readHead,simulate,prepareOrganizer,readReceipt,clock=Date.now,wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 if(typeof fixture!=='boolean'||[readAction,readHead,simulate,prepareOrganizer,readReceipt].some(f=>typeof f!=='function'))throw TypeError('Explicit isolated/fixed Testnet adapters required.');
 if(!fixture&&typeof readJoinedAction!=='function')throw TypeError('Joined official role adapter required.');
 async function joined(locator,source){
  if(typeof readJoinedAction==='function'){
   const c=await readJoinedAction(locator,source),m=checkContext(c,locator,fixture),h=checkActorHead(c.head,source,clock());
   if(h.ledger!==m.ledger||h.hash!==m.ledgerHash||!/^\d{1,19}$/.test(h.spendableStroops??''))fail('Joined exact head or reserve did not match.');
   return {m,h};
  }
  // No XDR or simulation until an independently pinned round and actor head
  // agree. Only complete forward observations are retried; no transaction retry.
  for(let i=0;i<4;i++){
   const c=await readAction(locator),m=checkContext(c,locator,fixture);
   const h=checkActorHead(await readHead(source),source,clock());
   if(h.ledger===m.ledger){if(h.hash!==m.ledgerHash)fail('Round and actor differ at the same ledger hash.');return {m,h};}
   if(h.ledger<m.ledger)fail('Account observation went backwards.');
   if(i<3)await wait(120+i*83);
  }
  fail('Ledger advanced during every round/account read. Prepare again; nothing signed.');
 }
 function genericPayload(raw,cap){
  const env=canonical(xdr.TransactionEnvelope,raw.xdr),tx=TransactionBuilder.fromXDR(raw.xdr,Networks.TESTNET);
  if(env.type!=='envelopeTypeTx'||tx.signatures.length||tx.operations.length!==1||env.v1.tx.operations[0].sourceAccount!==null||
   tx.source!==raw.source||hex(tx.hash())!==raw.hash||tx.sequence!==raw.sequence||tx.fee!==raw.feeStroops||BigInt(tx.fee)>cap||
   tx.ledgerBounds?.minLedger!==raw.ledger||tx.ledgerBounds?.maxLedger!==raw.expiresBeforeLedger||raw.expiresBeforeLedger-raw.ledger>120||
   tx.timeBounds?.minTime!=='0'||Date.parse(raw.expires)!==Number(tx.timeBounds.maxTime)*1000||!Number.isSafeInteger(raw.quoteIssuedAt)||!Number.isSafeInteger(raw.quotedHeadClosedAt)||!H.test(raw.quotedHeadHash??'')||Date.parse(raw.expires)-raw.quoteIssuedAt>600000||Date.parse(raw.expires)-raw.quoteIssuedAt<599000||raw.round!==raw.terms.round||raw.source!==raw.terms.source)
   fail('Unsigned exact role transaction did not match. Nothing sent.');
  const t=raw.terms,args=t.role==='reviewer'?[new Address(t.source).toScVal()]:t.role==='recipient'?[xdr.ScVal.scvU32(t.index)]:[];
  const desired=new Contract(t.round).call(t.method,...args).body.invokeHostFunctionOp.hostFunction;
  const invoke=env.v1.tx.operations[0].body.invokeHostFunctionOp;
  if(!ROLES.has(t.method)||!invoke||invoke.hostFunction.toXDR('base64')!==desired.toXDR('base64')||BigInt(tx.fee)<100n)fail('Role method or arguments changed.');
  if(t.role==='reviewer'){
   const r=invoke.auth?.[0]?.rootInvocation;
   if(invoke.auth?.length!==1||invoke.auth[0].credentials.type!=='sorobanCredentialsSourceAccount'||r?.function?.type!=='sorobanAuthorizedFunctionTypeContractFn'||
    r.function.contractFn.toXDR('base64')!==desired.invokeContract.toXDR('base64')||r.subInvocations.length!==0)fail('Role authorization changed.');
  }else if(invoke.auth?.length!==0)fail('Unexpected settlement authorization.');
  return {phase:raw.terms.method,hash:raw.hash,xdr:raw.xdr,source:raw.source,round:raw.round,feeStroops:raw.feeStroops,ledger:raw.ledger,sequence:raw.sequence,
   expiresBeforeLedger:raw.expiresBeforeLedger,expiresAt:Date.parse(raw.expires),body:env.v1.tx.toXDR('base64')};
 }
 function payload(raw){
  const cap=quoteFee(raw.feeCapStroops,raw.terms.method);
  if(raw.terms.role==='organizer'){
   if(raw.terms.round!==raw.round||raw.terms.source!==raw.source||raw.terms.method!==raw.phase||raw.terms.semantic!==raw.round+':'+raw.phase||
    raw.terms.policyDigest!==raw.policyDigest||raw.terms.poolStroops!==raw.poolBaseUnits)fail('Organizer review identity changed.');
   return exactIntent(raw,cap,{genericNativeLease:true});
  }
  return genericPayload(raw,cap);
 }
 async function quoteRoleOnce({locator,source,method,feeCapStroops}){
  const cap=quoteFee(feeCapStroops,method),{m,h}=await joined(locator,source),{operation,terms}=roleTerms(m,source,method);
  const end=Math.min(terms.cutoff,ledgerMax(h.ledger,120));
  if(end<=h.ledger+2)fail('Insufficient ledger runway for this quote.');
  const quoteIssuedAt=clock();
  const tx=new TransactionBuilder(new Account(source,h.sequence),{fee:'1000',networkPassphrase:Networks.TESTNET,timebounds:{minTime:'0',maxTime:String(Math.floor(quoteIssuedAt/1000)+600)}})
   .setLedgerbounds(h.ledger,end).addOperation(operation).build();
  const sim=await simulate(tx,terms.role==='reviewer'?'record':'enforce');
  const expected=terms.role==='reviewer'?xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(terms.expected)]):xdr.ScVal.scvU64(xdr.Uint64.fromString(terms.amountStroops));
  const auth=sim?.result?.auth,call=operation.body.invokeHostFunctionOp.hostFunction.invokeContract;
  if(!rpc.Api.isSimulationSuccess(sim)||sim.restorePreamble||!U(sim.latestLedger)||!Array.isArray(auth)||sim.result.retval?.toXDR('base64')!==expected.toXDR('base64'))fail('Exact role simulation did not verify at the pinned ledger.');
  if(terms.role==='reviewer'){
   const root=auth[0]?.rootInvocation;
   if(auth.length!==1||auth[0].credentials?.type!=='sorobanCredentialsSourceAccount'||root?.function?.type!=='sorobanAuthorizedFunctionTypeContractFn'||
    root.function.contractFn.toXDR('base64')!==call.toXDR('base64')||root.subInvocations?.length!==0)fail('Unexpected reviewer authorization tree.');
  }else if(auth.length)fail('Permissionless settlement must not request contract authorization.');
  // Only a complete successful simulation with validated exact auth/result may
  // request a new unsigned snapshot; never reuse a different-ledger simulation.
  if(sim.latestLedger!==h.ledger){
   if(sim.latestLedger>h.ledger&&sim.latestLedger-h.ledger<=3){const e=Error('Ledger advanced during unsigned simulation.');e.readOnlyDrift=true;throw e;}
   fail('Simulation ledger was invalid or moved backward.');
  }
  const built=rpc.assembleTransaction(tx,sim).build(),env=canonical(xdr.TransactionEnvelope,built.toXDR());
  const op=env.v1?.tx?.operations?.[0],inv=op?.body?.invokeHostFunctionOp;
  if(inv?.hostFunction?.toXDR('base64')!==operation.body.invokeHostFunctionOp.hostFunction.toXDR('base64')||inv.auth?.length!==auth.length||
   inv.auth.some((v,i)=>v.toXDR('base64')!==auth[i].toXDR('base64')))fail('Assembled operation or auth changed.');
  const raw={kind:'roundclose-generic-action-quote/v1',fixture,network:'Stellar Testnet',round:m.id,source,terms,locator,
   feeCapStroops,feeStroops:built.fee,sequence:built.sequence,ledger:h.ledger,quoteIssuedAt,quotedHeadHash:h.hash,quotedHeadClosedAt:h.closedAt,expiresBeforeLedger:end,expires:new Date(Number(built.timeBounds.maxTime)*1000).toISOString(),hash:hex(built.hash()),xdr:built.toXDR()};
  genericPayload(raw,cap);budget(h,raw.feeStroops);return raw;
 }
 async function quoteRole(input){
  for(let i=0;i<3;i++)try{return await quoteRoleOnce(input);}catch(e){if(!e.readOnlyDrift||i===2)throw e;await wait(100+i*70);}
 }
 async function quoteOrganizer({draft,saltHex,phase,deployHash,feeCapStroops}){
  if(!['deploy','fund'].includes(phase))fail('Choose organizer deploy or fund.');
  const cleaned=reopenDraft(JSON.stringify(draft));
  if(!cleaned.preview||cleaned.draftError)fail('Use the exact validated entered draft; no extra or sensitive fields.');
  draft=plannerInput(cleaned.data);
  const cap=quoteFee(feeCapStroops,phase);
  const checked=await prepareOrganizer({input:draft,saltHex,phase,assetIssuer:'',genericNativeLease:true,...(phase==='fund'?{deployHash}:{})},cap);
  const raw=checked?.unsignedEnvelope,p=exactIntent(raw,cap,{genericNativeLease:true});
  const terms={role:'organizer',round:p.round,source:p.source,asset:raw.asset,method:phase,index:null,destination:phase==='fund'?p.round:null,
   amountStroops:phase==='fund'?raw.poolBaseUnits:'0',poolStroops:raw.poolBaseUnits,policyDigest:raw.policyDigest,semantic:p.round+':'+phase};
  return {...raw,kind:'roundclose-generic-action-quote/v1',fixture,terms,feeCapStroops,draft,saltHex,...(phase==='fund'?{deployHash}:{})};
 }
 async function preflight(raw,prior){
  if(raw.fixture!==fixture)fail('Fixture and official scope cannot mix.');
  const p=payload(raw);
  let h;
  if(raw.terms.role==='organizer')h=checkActorHead(await readHead(p.source),p.source,clock());
  else{
   const observed=await joined(raw.locator,p.source);
   h=observed.h;
   if(h.ledger===raw.ledger&&(h.hash!==raw.quotedHeadHash||h.closedAt!==raw.quotedHeadClosedAt))fail('Quote ledger identity changed.');
   const {terms}=roleTerms(observed.m,p.source,raw.terms.method);
   if(JSON.stringify(terms)!==JSON.stringify(raw.terms))fail('The relevant role state changed; obtain a new unsigned quote.');
  }
  if(h.ledger===raw.ledger&&(h.hash!==raw.quotedHeadHash||h.closedAt!==raw.quotedHeadClosedAt))fail('Quote ledger identity changed.');
  budget(h,p.feeStroops,raw.terms.role==='organizer'&&raw.phase==='fund'?raw.terms.poolStroops:'0');
  const checked=checkedHead(h,p,prior,clock);
  return checked;
 }
 function signature(raw,response){return checkedWalletResponse(response,payload(raw));}
 async function recover(raw){
  const p=payload(raw);
  if(raw.terms.role==='organizer'){
   const out=await recoverNativeOrganizerReceipt({envelope:raw,feeCapStroops:BigInt(raw.feeCapStroops),expectedHash:p.hash,genericNativeLease:true,reader:{getNetwork:async()=>{const n=await readReceipt(null);return n;},getTransaction:readReceipt}});
   if(out.status==='receipt-confirmed'&&p.phase==='fund'){
    const d=await readReceipt(raw.deployHash);
    if(d?.status!=='SUCCESS'||d.txHash!==raw.deployHash||!U(d.ledger)||d.ledger>out.ledger)fail('Original deployment not reverified.');
    const locator=JSON.stringify({schema:'roundclose/native-participant-locator/v1',network:'Stellar Testnet',provenance:fixture?'synthetic-fixture':'stellar-testnet-receipt',
     round:p.round,assetContract:NATIVE_TESTNET_XLM.sac,deploy:{hash:raw.deployHash,ledger:d.ledger},fund:{hash:out.hash,ledger:out.ledger}});
    const m=checkContext(await (readJoinedAction?readJoinedAction(locator,p.source):readAction(locator)),locator,fixture);
    if(policyDigest(m.policy)!==raw.terms.policyDigest)fail('Recovered funding does not match the immutable draft.');
    return {...out,locator,currentRoundVerified:true};
   }
   return out;
  }
  const net=await readReceipt(null);if(net?.passphrase!==Networks.TESTNET)fail('Wrong receipt network.');
  const receipt=await readReceipt(p.hash);
  if(receipt?.txHash!==p.hash||!U(receipt.oldestLedger)||!U(receipt.latestLedger)||receipt.oldestLedger>receipt.latestLedger||receipt.latestLedger<p.ledger)fail('Exact receipt identity unavailable.');
  if(receipt.status==='NOT_FOUND'){
   if(['envelopeXdr','resultXdr','resultMetaXdr','returnValue'].some(k=>Object.hasOwn(receipt,k)))fail('Unconfirmed response carried receipt data.');
   return {status:receipt.oldestLedger>p.ledger?'receipt-retention-incomplete':'receipt-not-found',hash:p.hash,replacementAllowed:false};
  }
  if(!['SUCCESS','FAILED'].includes(receipt.status)||receipt.feeBump!==false||!U(receipt.ledger)||!U(receipt.applicationOrder)||
     receipt.ledger<Math.max(receipt.oldestLedger,p.ledger)||receipt.ledger>receipt.latestLedger||receipt.ledger>=p.expiresBeforeLedger||
     typeof receipt.createdAt!=='string'||!/^[1-9][0-9]{0,15}$/.test(receipt.createdAt)||Number(receipt.createdAt)*1000>p.expiresAt)fail('Receipt timing or scope did not match.');
  signature(raw,{signerAddress:p.source,signedTxXdr:receipt.envelopeXdr});
  const result=canonical(xdr.TransactionResult,receipt.resultXdr),r=result.result,operationResult=r.results?.[0],op=operationResult?.tr?.invokeHostFunctionResult;
  const fee=BigInt(String(result.feeCharged));
  if(fee<=0n||fee>BigInt(p.feeStroops)||r.results?.length!==1||operationResult?.type!=='opInner'||operationResult?.tr?.type!=='invokeHostFunction'||!op)fail('Receipt result or fee did not match.');
  if(receipt.status==='FAILED'){
   if(r.type!=='txFailed'||op.type==='invokeHostFunctionSuccess')fail('Failed receipt inconsistent.');
   return {status:'receipt-failed',hash:p.hash,ledger:receipt.ledger,applicationOrder:receipt.applicationOrder,feeChargedStroops:String(fee),resultDigest:hex(hash(result.toXDR())),metaDigest:require('./native-generic-failed-meta.cjs').verifiedFailedMeta(receipt,p.source,fee),replacementAllowed:false};
  }
  if(r.type!=='txSuccess'||op.type!=='invokeHostFunctionSuccess')fail('Receipt did not prove successful action.');
  const ctx=await (readJoinedAction?readJoinedAction(raw.locator,p.source):readAction(raw.locator)),m=checkContext(ctx,raw.locator,fixture),a=accounting(m),t=raw.terms;
  if(m.ledger<receipt.latestLedger||policyDigest(m.policy)!==t.policyDigest||receipt.ledger>t.cutoff)fail('Receipt and latest immutable round could not reconcile.');
  if(t.role==='reviewer'){
   const meta=canonical(xdr.TransactionMeta,receipt.resultMetaXdr),events=meta.v4?.operations,rv=meta.v4?.sorobanMeta?.returnValue;
   const decision=rv?.type==='scvVec'&&rv.vec?.length===1&&rv.vec[0].type==='scvSymbol'&&scValToNative(rv.vec[0]);
   if(meta.type!=='v4'||events?.length!==1||events[0].events?.length!==0||!['Pending',t.method==='approve'?'Approved':'Rejected'].includes(decision)||
    !Buffer.from(op.success.value).equals(Buffer.from(hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:rv,events:events[0].events}).toXDR())))||
    (receipt.returnValue!==undefined&&canonical(xdr.ScVal,receipt.returnValue).toXDR('base64')!==rv.toXDR('base64'))||
    m.policy.reviewers[t.index]!==p.source||!has(t.method==='approve'?m.state.approvals:m.state.rejections,t.index))fail('Exact vote result and fresh voted bit did not agree.');
  }else{
   const amount=BigInt(t.amountStroops);
   verifyNativeActionTransfer({receipt:{hash:p.hash,meta:receipt},maxLedger:m.ledger,round:p.round,method:t.method,index:t.index,destination:t.destination,amount});
   if(t.role==='recipient'){
    if(m.policy.recipients[t.index]!==p.source||!has(t.method==='claim_base'?m.state.base_paid:m.state.tranche_paid,t.index)||a.paid<amount)fail('Recipient payment bit did not reconcile.');
   }else if(t.method==='expire_dispute'){
    if(!a.expired||a.refunded<amount||receipt.ledger<=m.policy.decision_end)fail('Expiry receipt and current state did not reconcile.');
   }else if(!m.state.closed||a.remaining!==0n||a.refunded<amount||receipt.ledger<=m.policy.claim_end)fail('Close receipt and current state did not reconcile.');
  }
  return {status:'receipt-confirmed',hash:p.hash,ledger:receipt.ledger,applicationOrder:receipt.applicationOrder,feeChargedStroops:String(fee),replacementAllowed:false,currentRoundVerified:true,decision:a.status};
 }
 return Object.freeze({quoteRole,quoteOrganizer,preflight,payload,signature,recover});
}
module.exports={createNativeActionEngine,roleTerms,checkContext,MAX_ROLE_FEE,MAX_DEPLOY_FEE};
