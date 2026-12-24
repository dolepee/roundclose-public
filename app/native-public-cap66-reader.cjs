'use strict';

// Read-only native evidence. The official settlement reader is explicitly
// separate from the offline fixture reader, wallet and transaction routes.
const {Account,Address,Contract,Networks,StrKey,TransactionBuilder,rpc,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {OrganizerGateError,TestnetLedgerDrift,requireCurrentLedger}=require('./organizer-gate-error.cjs');
const {DRAFT_LIMIT,plannerInput,reopenDraft}=require('./operator-model.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,policyDigest,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const {readOfficialNativeInspection,createOfficialReadRpc}=require('./organizer-testnet-evidence.cjs');
const {verifyNativeFundingAfterPublicCap66}=require('./native-public-cap66-funding.cjs');
const ROOT='https://soroban-testnet.stellar.org';
const SCHEMA='roundclose/native-testnet-receipts/v1';
const PUBLIC_CAP66_FIXTURE=Symbol('public-cap66-paired-fixture'),PUBLIC_CAP66_OFFICIAL=Symbol('public-cap66-paired-official');
const ENABLE_PUBLIC_CAP66_PAIRED_READER=false;
const LIMIT=DRAFT_LIMIT+1024;
const ATTEMPTS=4;
const HASH=/^[a-f0-9]{64}$/;
const HEADER_MAX=4294967295;
const STATE_FIELDS=Object.freeze({
 funded:'scvBool',decision:'scvVec',approvals:'scvU32',rejections:'scvU32',base_paid:'scvU32',
 tranche_paid:'scvU32',total_paid:'scvU64',total_refunded:'scvU64',tranche_expired:'scvBool',closed:'scvBool',
});
const DECISIONS=new Set(['Pending','Approved','Rejected','Expired']);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const validLedger=n=>Number.isSafeInteger(n)&&n>0&&n<=HEADER_MAX;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
function unpack(Type,raw){
 if(typeof raw!=='string'||!raw.length||raw.length>1_000_000)throw Error();
 const value=Type.fromXDR(raw,'base64');
 if(value.toXDR('base64')!==raw)throw Error();
 return value;
}
const reference=x=>exact(x,['hash','ledger'])&&typeof x.hash==='string'&&HASH.test(x.hash)&&validLedger(x.ledger);
class NativeAttachError extends OrganizerGateError{
 constructor(code,message){super(message);this.name='NativeAttachError';this.code=code;}
}
const stop=(code,message)=>{throw new NativeAttachError(code,message);};
const packetError=()=>stop('invalid-packet','Use the original native Testnet draft, exact asset and salt, and two distinct public receipt references.');

function parsePacket(raw){
 if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>LIMIT)packetError();
 let p;
 try{p=JSON.parse(raw);}catch{packetError();}
 if(!exact(p,['schema','draft','assetContract','saltHex','deploy','fund'])||p.schema!==SCHEMA||
    p.assetContract!==NATIVE_TESTNET_XLM.sac||typeof p.saltHex!=='string'||!HASH.test(p.saltHex)||
    !reference(p.deploy)||!reference(p.fund)||p.deploy.hash===p.fund.hash||p.deploy.ledger>p.fund.ledger)
  packetError();
 const reopened=reopenDraft(JSON.stringify(p.draft));
 if(!reopened.preview||reopened.draftError||reopened.preview.policy.asset!==p.assetContract||
    p.draft?.provenance!=='entered-draft')packetError();
 return {...p,draft:plannerInput(reopened.data),policy:normalizePolicy(reopened.preview.policy),pool:reopened.preview.total,sponsor:reopened.preview.policy.sponsor};
}
function saveNativeReceiptPacket(values){
 if(!exact(values,['draft','assetContract','saltHex','deploy','fund']))packetError();
 const {draft,assetContract,saltHex,deploy,fund}=values;
 let raw;
 try{raw=JSON.stringify({schema:SCHEMA,draft,assetContract,saltHex,deploy,fund});}catch{packetError();}
 const p=parsePacket(raw);
 return JSON.stringify({schema:SCHEMA,draft:p.draft,assetContract:p.assetContract,saltHex:p.saltHex,deploy:p.deploy,fund:p.fund});
}

function symbolMap(value){
 if(value?.type!=='scvMap'||!Array.isArray(value.map))throw Error();
 const out=new Map();
 for(const entry of value.map){
  if(entry.key?.type!=='scvSymbol'||out.has(scValToNative(entry.key)))throw Error();
  out.set(scValToNative(entry.key),entry.val);
 }
 return out;
}

function readInspector(value,expectedPolicy){
 const v=value.type==='scvVec'?value.vec:null;
 if(v?.length!==4||v[2].type!=='scvVec'||!Array.isArray(v[2].vec)||
  !v[2].vec.every(n=>n.type==='scvU64')||v[3].type!=='scvU64')throw Error();
 const polity=symbolMap(v[0]),state=symbolMap(v[1]);
 if(polity.size!==expectedPolicy.size||[...expectedPolicy.keys()].some(k=>!polity.has(k))||
    state.size!==Object.keys(STATE_FIELDS).length||Object.entries(STATE_FIELDS).some(([k,type])=>state.get(k)?.type!==type))
  throw Error();
 const decision=state.get('decision').vec;
 if(decision?.length!==1||decision[0].type!=='scvSymbol'||!DECISIONS.has(scValToNative(decision[0])))throw Error();
 return {decoded:scValToNative(value),exactPolicy:[...expectedPolicy].every(([k,v])=>polity.get(k).toXDR('base64')===v.toXDR('base64'))};
}

function createNativeReceiptReader({api=new rpc.Server(ROOT,{timeout:8000}),fetchImpl=globalThis.fetch,clock=Date.now,
 read=(request,inspect)=>readOfficialNativeInspection(request,inspect,{fetchImpl,clock}),wait=sleep,permit,publicSettlementTerms}={}){
 const receiptRpc=createOfficialReadRpc(fetchImpl);
 async function receipt(ref){
  let meta;
  try{meta=await receiptRpc('getTransaction',{hash:ref.hash,xdrFormat:'base64'});}catch{
   stop('rpc-unavailable','Official Stellar Testnet did not return the requested receipt.');
  }
  if(!meta||meta.txHash!==ref.hash||!validLedger(meta.oldestLedger)||!validLedger(meta.latestLedger)||meta.oldestLedger>meta.latestLedger)
   stop('receipt-incomplete','Testnet did not return the exact receipt reference and a valid retention range.');
  if(meta.status==='NOT_FOUND'){
   if(ref.ledger<meta.oldestLedger)
    stop('receipt-outside-retention','The saved ledger is outside the current Testnet receipt retention range. Funding is not verified.');
   stop('receipt-not-found','The exact receipt was not found on Stellar Testnet. Funding is not verified.');
  }
  if(meta.status==='FAILED')stop('receipt-failed','Stellar Testnet reports that the exact transaction failed.');
  if(meta.status!=='SUCCESS'||meta.ledger!==ref.ledger||meta.ledger<meta.oldestLedger||meta.ledger>meta.latestLedger||
    meta.feeBump!==false||!meta.envelopeXdr||!meta.resultXdr||!meta.resultMetaXdr)
   stop('receipt-incomplete','The exact successful one-operation receipt or its recorded ledger and metadata could not be verified.');
  try{
   const env=unpack(xdr.TransactionEnvelope,meta.envelopeXdr);
   const result=unpack(xdr.TransactionResult,meta.resultXdr).result;
   if(env.type!=='envelopeTypeTx'||env.v1.tx.operations.length!==1||
      result.type!=='txSuccess'||result.results?.length!==1||result.results[0]?.type!=='opInner'||
      result.results[0].tr?.type!=='invokeHostFunction'||
      result.results[0].tr.invokeHostFunctionResult?.type!=='invokeHostFunctionSuccess')throw Error();
   return {hash:ref.hash,meta:{...meta,envelopeXdr:env,resultMetaXdr:unpack(xdr.TransactionMeta,meta.resultMetaXdr)}};
  }catch{stop('receipt-incomplete','The receipt did not contain canonical successful invocation result and metadata.');}
 }

 async function current({round,assetContract,sponsor,minLedger,expectedPolicy,verifySnapshot,requireCallback=false}){
  const attempts=ATTEMPTS;
  for(let attempt=1;attempt<=attempts;attempt++){
   try{
    let inspected=0, callbackOutput;
    const pinned=await read({round,assetContract,sponsor},async proof=>{
     if(requireCallback&&++inspected!==1)
      stop('state-incomplete','The pinned native read must perform exactly one inspection per attempt.');
     const account=proof?.observedAccounts?.[0];
     if(proof?.network!==Networks.TESTNET||proof.round!==round||proof.asset!==NATIVE_TESTNET_XLM.sac||
        proof.assetKind!=='stellar-asset-contract'||proof.codeHash!==TESTED_WASM||
        proof.roundObservation!=='live-pinned-instance'||!validLedger(proof.ledger)||proof.ledger<minLedger||
        proof.observedAccounts?.length!==1||account?.account!==sponsor||account.active!==true||
        typeof account.sequence!=='string'||!/^(0|[1-9]\d{0,18})$/.test(account.sequence)||
        BigInt(account.sequence)>=(1n<<63n)-1n)
      stop('state-incomplete','The exact live Testnet round, canonical native asset, pinned code and organizer account were not all verified.');
     const tx=new TransactionBuilder(new Account(sponsor,account.sequence),{fee:'1000',networkPassphrase:Networks.TESTNET})
      .setTimeout(25).addOperation(new Contract(round).call('inspect')).build();
     let sim;
     try{sim=await api.simulateTransaction(tx,undefined,'enforce');}
     catch{stop('rpc-unavailable','The official Testnet round inspection did not return. Nothing was submitted.');}
     const stateError='The unsigned Testnet round inspector did not return an unambiguous read-only state.';
     if(!sim||!validLedger(sim.latestLedger)||sim.error||sim.restorePreamble||!rpc.Api.isSimulationSuccess(sim)||!sim.result?.retval||
        !Array.isArray(sim.result.auth)||sim.result.auth.length!==0||
        (sim.stateChanges!==undefined&&(!Array.isArray(sim.stateChanges)||sim.stateChanges.length)))
      stop('state-incomplete',stateError);
     let inspection;
     try{inspection=readInspector(sim.result.retval,expectedPolicy);}
     catch{stop('state-incomplete',stateError);}
     const [policy,state,bonuses,pool]=inspection.decoded;
     if(!inspection.exactPolicy||state.tranche_expired!==(state.decision[0]==='Expired'))
      stop('proof-mismatch','Testnet returned a different native policy or inconsistent expiry state.');
     // Use the actual response ledger for semantics (including cutoff tests)
     // before considering a retry. It is never promoted to a pinned result.
     const anchor=null;
     if(anchor&&anchor.ledger!==sim.latestLedger)stop('state-incomplete',stateError);
     const verified=verifySnapshot({id:round,network:Networks.TESTNET,wasmHash:proof.codeHash,policy,state,bonuses,pool,
      ledger:sim.latestLedger,asset:NATIVE_TESTNET_XLM},
      {ledgerHash:anchor?.ledgerHash??proof.ledgerHash,sequence:account.sequence});
     if(!anchor)requireCurrentLedger(sim.latestLedger,proof.ledger,stateError);
     if(requireCallback)callbackOutput=verified;
     return verified;
    });
    if(requireCallback&&(inspected!==1||callbackOutput===undefined||pinned!==callbackOutput))
     stop('state-incomplete','The pinned reader did not return the exact verified inspection result.');
    return pinned;
   }catch(error){
    if(error instanceof TestnetLedgerDrift){
     if(attempt===attempts)stop('ledger-drift',attempts===1?'Single pinned read advanced. No state accepted; do not retry automatically.':'Stellar Testnet advanced during all four inspection attempts. No funded state was accepted.');
     await wait(100+attempt*73);
    }else if(error instanceof NativeAttachError)throw error;
    else if(error instanceof OrganizerGateError)
     stop('state-incomplete','The official Testnet reader could not confirm one fresh complete round state. No funded state was accepted.');
    else stop('rpc-unavailable','The official Testnet state read did not return. Nothing was submitted.');
   }
  }
 }

 // Separate public historical pair: no private journal or owner witness.
 // Default official constructor remains held and ordinary public V1 unchanged.
 if([PUBLIC_CAP66_FIXTURE,PUBLIC_CAP66_OFFICIAL].includes(permit))return Object.freeze({project:async raw=>{
  const {parsePublicCap66Locator,verifyPublicCap66Deployment}=require('./native-cap66-public-deployment.cjs');
  const {accounting}=require('./round-accounting.cjs'),{checkedWalletResponse}=require('./native-public-receipt-signature.cjs');
  const ref=parsePublicCap66Locator(raw);
  const fetchOuter=receiptRpc;
  const network=await fetchOuter('getNetwork',{}),outer=await fetchOuter('getTransaction',{hash:ref.deploy.outerHash,xdrFormat:'base64'});
  const checked=verifyPublicCap66Deployment(outer,ref,network);
  const fund=await receipt(ref.fund);
  const settlement=require('./native-public-cap66-settlement.cjs');
  const live=permit===PUBLIC_CAP66_OFFICIAL;
  const settlementTerms=live?settlement.LIVE:publicSettlementTerms;
  let clear=null,close=null;
  if(settlementTerms&&settlement.match(ref,settlementTerms)&&fund.meta.applicationOrder===settlementTerms.fundOrder){
   try{clear=settlement.checkReceipt(await receipt(settlementTerms.clear),settlementTerms.clear,{round:ref.round,afterLedger:ref.fund.ledger,afterOrder:fund.meta.applicationOrder,claimEnd:settlementTerms.claimEnd});}catch{/* aggregate remains separate; an absent specific receipt is not claimed */}
   if(clear&&settlementTerms.close&&settlementTerms.close.actor===checked.brand.source){
    try{close=settlement.checkReceipt(await receipt(settlementTerms.close),settlementTerms.close,{round:ref.round,afterLedger:clear.ledger,afterOrder:clear.applicationOrder,claimEnd:settlementTerms.claimEnd,method:'close'});}catch{/* never infer a refund receipt from aggregate state */}
   }
  }
  // Independently check exact ordinary sponsor signature, not just result/event.
  const env=fund.meta.envelopeXdr,tx=TransactionBuilder.fromXDR(env.toXDR('base64'),Networks.TESTNET);
  const verifyFundingSignature=()=>checkedWalletResponse({signerAddress:checked.brand.source,signedTxXdr:env.toXDR('base64')},
   {source:checked.brand.source,hash:ref.fund.hash,body:tx.toEnvelope().v1.tx.toXDR('base64')});
  verifyFundingSignature();
  const loc={round:ref.round,assetContract:NATIVE_TESTNET_XLM.sac,deploy:{hash:ref.deploy.innerHash,ledger:ref.deploy.ledger},fund:ref.fund};
  // Inner signature has already been verified; this unsigned body is used
  // solely to reconstruct canonical public terms, never sent.
  const p=participantPacket(loc,{meta:{envelopeXdr:checked.unsignedInner}});
  const ctor=deploymentOperation(p.policy,p.saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2;
  return current({round:ref.round,assetContract:NATIVE_TESTNET_XLM.sac,sponsor:p.sponsor,expectedPolicy:symbolMap(ctor.constructorArgs[0]),
   minLedger:Math.max(checked.brand.latestLedger,fund.meta.latestLedger,clear?.latestLedger??0,close?.latestLedger??0),requireCallback:true,verifySnapshot:(snapshot,{ledgerHash})=>{
    const verified=verifyNativeFundingAfterPublicCap66({draft:p.draft,saltHex:p.saltHex,fund,snapshot},{brand:checked.brand});
    const a=accounting(snapshot),s=snapshot.state,policy=snapshot.policy;
    if(typeof ledgerHash!=='string'||!HASH.test(ledgerHash))stop('state-incomplete','Public paired state did not pin an exact ledger.');
    const participant=ref.participant;
    const specificClear=clear?settlement.verifiedClear(clear,snapshot,settlementTerms):null;
    const specificClose=close?settlement.verifiedClose(close,snapshot,settlementTerms,specificClear):null;
    let assignment;
    if(participant){
     const i=policy.recipients.indexOf(participant),j=policy.reviewers.indexOf(participant);
     if(i>=0){
      const baseEligible=i!==a.contested&&!(s.base_paid&(1<<i)),trancheEligible=(a.approved?i===a.contested:a.rejected&&i!==a.contested&&a.bonus[i]>0n)&&!(s.tranche_paid&(1<<i));
      assignment=Object.freeze({address:participant,role:i===a.contested?'recipient-held':'recipient-clear',recipientIndex:i,
       baselineStroops:String(a.base[i]),baseRecordedPaid:!!(s.base_paid&(1<<i)),trancheRecordedPaid:!!(s.tranche_paid&(1<<i)),
       claimableFromState:a.claimable?String((baseEligible?a.base[i]:0n)+(trancheEligible?(a.approved?a.held:a.bonus[i]):0n)):'0',
       individualTransferReceiptVerified:Boolean(specificClear&&specificClear.actor===participant)});
     }else if(j>=0)assignment=Object.freeze({address:participant,role:'reviewer',reviewerIndex:j,recordedApproval:!!(s.approvals&(1<<j)),recordedRejection:!!(s.rejections&(1<<j)),individualVoteReceiptVerified:false});
     else assignment=Object.freeze({address:participant,role:participant===policy.sponsor?'sponsor':'unassigned'});
    }
    return Object.freeze({kind:live?'public-cap66-paired-testnet-state':'public-cap66-paired-synthetic-fixture',fixture:!live,
     network:Networks.TESTNET,round:ref.round,source:verified.source,asset:NATIVE_TESTNET_XLM.sac,wasmHash:TESTED_WASM,
     deploy:Object.freeze({outerHash:verified.deploy.hash,innerHash:verified.deploy.innerHash,feePayer:verified.deploy.feePayer,ledger:verified.deploy.ledger,applicationOrder:verified.deploy.applicationOrder,feeChargedStroops:verified.deploy.feeChargedStroops}),
     fund:Object.freeze({hash:verified.fund.hash,ledger:verified.fund.ledger,applicationOrder:fund.meta.applicationOrder}),
     ledger:snapshot.ledger,ledgerHash,claimEnd:policy.claim_end,decisionEnd:policy.decision_end,
     decision:a.status,decisionWindowEnded:snapshot.ledger>policy.decision_end,claimWindowEnded:snapshot.ledger>policy.claim_end,
     approvals:s.approvals.toString(2).replace(/0/g,'').length,rejections:s.rejections.toString(2).replace(/0/g,'').length,
     funded:true,closed:s.closed,totals:Object.freeze({fundedStroops:String(a.total),paidStroops:String(a.paid),refundedStroops:String(a.refunded),remainingStroops:String(a.remaining)}),
     ...(assignment?{assignment}:{}),...(specificClear?{specificClear}:{}),...(specificClose?{specificClose}:{}),individualSettlementReceiptsVerified:false,currentStateVerified:true,writesEnabled:false});
   }});
 }});
 throw Error('Public paired reader requires exact permit.');
}

// Rebuild only a technical validation packet from public evidence.

function participantPacket(locator,deploy){
 try{
  const env=deploy.meta.envelopeXdr,tx=TransactionBuilder.fromXDR(env.toXDR('base64'),Networks.TESTNET);
  if(Buffer.from(tx.hash()).toString('hex')!==locator.deploy.hash||!StrKey.isValidEd25519PublicKey(tx.source))throw Error();
  const [op]=env.v1.tx.operations;
  const host=op.body?.type==='invokeHostFunction'?op.body.invokeHostFunctionOp?.hostFunction:null;
  if(op.sourceAccount||host?.type!=='hostFunctionTypeCreateContractV2')throw Error();
  const ctor=host.createContractV2;
  const origin=ctor.contractIdPreimage?.type==='contractIdPreimageFromAddress'&&ctor.contractIdPreimage.fromAddress;
  if(!origin||Address.fromScAddress(origin.address).toString()!==tx.source||
     ctor.executable?.type!=='contractExecutableWasm'||ctor.constructorArgs?.length!==1)throw Error();
  const wasm=ctor.executable.wasmHash,salt=origin.salt;
  if(Buffer.from(wasm.value??wasm).toString('hex')!==TESTED_WASM)throw Error();
  const saltHex=Buffer.from(salt.value??salt).toString('hex');
  if(deploymentId(tx.source,saltHex)!==locator.round)throw Error();
  const value=ctor.constructorArgs[0];
  symbolMap(value);
  const policy=scValToNative(value);
  if(policy.sponsor!==tx.source||policy.asset!==locator.assetContract||!Array.isArray(policy.reviewers)||policy.reviewers.length!==3||
     !Array.isArray(policy.recipients)||policy.recipients.length<2||policy.recipients.length>16||
     !Array.isArray(policy.baseline)||policy.baseline.length!==policy.recipients.length)throw Error();
  // Keep decimal worksheet inputs ungrouped; the display formatter uses commas.
  const decimal=n=>{
   if(typeof n!=='bigint'||n<=0n)throw Error();
   const tail=String(n%10_000_000n).padStart(7,'0').replace(/0+$/,'');
   return String(n/10_000_000n)+(tail?'.'+tail:'');
  };
  const parts={title:'Public native grant terms',sponsor:policy.sponsor,asset:policy.asset,cap:decimal(policy.recipient_cap),
   now:String(locator.deploy.ledger),decision:String(policy.decision_end),claim:String(policy.claim_end),
   reviewer1:policy.reviewers[0],reviewer2:policy.reviewers[1],reviewer3:policy.reviewers[2],
   csv:'name,address,amount,lane\n'+policy.recipients.map((address,i)=>[
    'Award '+(i+1),address,decimal(policy.baseline[i]),i===policy.dispute?'hold':'clear',
   ].join(',')).join('\n')};
  const p=parsePacket(saveNativeReceiptPacket({draft:plannerInput(parts),assetContract:locator.assetContract,saltHex,
   deploy:locator.deploy,fund:locator.fund}));
  const expected=deploymentOperation(p.policy,saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2.constructorArgs[0];
  if(value.toXDR('base64')!==expected.toXDR('base64'))throw Error();
  return p;
 }catch{
  stop('proof-mismatch','The deployment did not prove the exact native round and public constructor terms.');
 }
}

function createPublicCap66ProjectionFixture({api,fetchImpl,read,clock,wait,publicSettlementTerms}={}){
 if(typeof api?.simulateTransaction!=='function'||typeof fetchImpl!=='function'||typeof read!=='function')throw Error('Explicit offline public receipt and pinned state adapters required.');
 return createNativeReceiptReader({api,fetchImpl,read,clock,wait,permit:PUBLIC_CAP66_FIXTURE,publicSettlementTerms});
}
function createHeldOfficialPublicCap66Projection(){
 if(!ENABLE_PUBLIC_CAP66_PAIRED_READER)throw Error('Public CAP66 paired reader disabled.');
 return createNativeReceiptReader({permit:PUBLIC_CAP66_OFFICIAL});
}

module.exports={createPublicCap66ProjectionFixture,createHeldOfficialPublicCap66Projection};
