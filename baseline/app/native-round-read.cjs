'use strict';

// Read-only native evidence. The official settlement reader is explicitly
// separate from the offline fixture reader, wallet and transaction routes.
const {Account,Address,Contract,Networks,StrKey,TransactionBuilder,rpc,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {OrganizerGateError,TestnetLedgerDrift,requireCurrentLedger}=require('./organizer-gate-error.cjs');
const {DRAFT_LIMIT,plannerInput,reopenDraft}=require('./operator-model.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const {readOfficialNativeInspection,readOfficialNativeJoinedInspection,createOfficialReadRpc}=require('./organizer-testnet-evidence.cjs');
const {verifyNativeFunding}=require('./native-funding-proof.cjs');

const ROOT='https://soroban-testnet.stellar.org';
const SCHEMA='roundclose/native-testnet-receipts/v1';
const SETTLEMENT_SCHEMA='roundclose/native-testnet-settlement-references/v1';
const MAX_SETTLEMENT_REFS=32, SETTLEMENT_READ_BATCH=4;
const FIXTURE_SETTLEMENT=Symbol('fixture-settlement');
const OFFICIAL_SETTLEMENT=Symbol('official-settlement');
const FIXTURE_PARTICIPANT=Symbol('fixture-participant');
const OFFICIAL_PARTICIPANT=Symbol('official-participant');
const FIXTURE_ACTION=Symbol('fixture-action'), OFFICIAL_ACTION=Symbol('official-action');
const ENABLE_OFFICIAL_ACTION_READER=false;
const FIXTURE_JOINED_ACTION=Symbol('fixture-joined-action');
const LIMIT=DRAFT_LIMIT+1024;
const NATIVE_SETTLEMENT_LIMIT=LIMIT+4096;
const settlementFixtureReaders=new WeakSet(),participantFixtureReaders=new WeakSet();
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

function parseSettlementPacket(raw){
 const fail=()=>stop('invalid-settlement-packet','Use the original native receipt packet and a distinct bounded list of exact settlement receipt references.');
 if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>NATIVE_SETTLEMENT_LIMIT)fail();
 let x,p;
 try{
  x=JSON.parse(raw);
  if(!exact(x,['schema','nativeReceiptPacket','settlements'])||x.schema!==SETTLEMENT_SCHEMA||
     !Array.isArray(x.settlements)||x.settlements.length>MAX_SETTLEMENT_REFS||!x.settlements.every(reference))throw Error();
  p=parsePacket(JSON.stringify(x.nativeReceiptPacket));
 }catch{fail();}
 const hashes=[p.deploy.hash,p.fund.hash,...x.settlements.map(r=>r.hash)];
 if(new Set(hashes).size!==hashes.length||x.settlements.some(r=>r.ledger<p.fund.ledger))fail();
 return {p,refs:x.settlements};
}

// Reject malformed execution positions before any pinned read can classify a
// forward ledger. The verifier still replays accounting and rechecks position
// integrity against the final pinned snapshot.
function checkSettlementReceiptPositions(deploy,fund,actions){
 const fail=()=>stop('settlement-receipt-reference',
  'Settlement ledger positions are incomplete, duplicated or out of order. No settlement history was verified.');
 const position=r=>{
  const {ledger,applicationOrder:order}=r?.meta??{};
  if(!validLedger(ledger)||!validLedger(order)||(r.ledger!==undefined&&r.ledger!==ledger))fail();
  return {ledger,order};
 };
 const before=(a,b)=>a.ledger<b.ledger||(a.ledger===b.ledger&&a.order<b.order);
 const d=position(deploy),f=position(fund);
 if(!before(d,f))fail();
 const occupied=new Set();
 for(const ref of actions){
  const p=position(ref),key=String(p.ledger)+':'+String(p.order);
  if(!before(f,p)||occupied.has(key))fail();
  occupied.add(key);
 }
}

function saveNativeSettlementReferences({nativeReceiptPacket,settlements}={}){
 let raw;
 try{raw=JSON.stringify({schema:SETTLEMENT_SCHEMA,nativeReceiptPacket:
  typeof nativeReceiptPacket==='string'?JSON.parse(nativeReceiptPacket):nativeReceiptPacket,settlements});}catch{raw='';}
 const {p,refs}=parseSettlementPacket(raw);
 return JSON.stringify({schema:SETTLEMENT_SCHEMA,nativeReceiptPacket:{
  schema:SCHEMA,draft:p.draft,assetContract:p.assetContract,saltHex:p.saltHex,deploy:p.deploy,fund:p.fund,
 },settlements:refs});
}

// Small public-data binding shared by the live and offline receipt views. The
// reader still independently verifies every proof before rendering.
function nativeSettlementBinding(raw){
 const {p,refs}=parseSettlementPacket(raw);
 return {round:deploymentId(p.sponsor,p.saltHex),source:p.sponsor,deploy:p.deploy,fund:p.fund,refs,pool:p.pool.toString(),
  held:String(p.policy.baseline[p.policy.dispute]),contested:p.policy.dispute,recipients:[...p.policy.recipients]};
}

function nativeReceiptBinding(raw){
 const p=parsePacket(raw);
 return {round:deploymentId(p.sponsor,p.saltHex),source:p.sponsor,deploy:p.deploy,fund:p.fund,pool:p.pool.toString()};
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
 read=(request,inspect)=>readOfficialNativeInspection(request,inspect,{fetchImpl,clock}),joinedRead=(request,inspect)=>readOfficialNativeJoinedInspection(request,inspect,{fetchImpl,clock}),wait=sleep,permit}={}){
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

 async function current({round,assetContract,sponsor,minLedger,expectedPolicy,verifySnapshot,requireCallback=false,actor}){
  for(let attempt=1;attempt<=ATTEMPTS;attempt++){
   try{
    let inspected=0, callbackOutput;
    const joined=actor!==undefined&&(permit===OFFICIAL_ACTION||permit===FIXTURE_JOINED_ACTION);
    const pinned=await (joined?joinedRead:read)({round,assetContract,sponsor,...(joined?{actor}:{})},async proof=>{
     if(requireCallback&&++inspected!==1)
      stop('state-incomplete','The pinned native read must perform exactly one inspection per attempt.');
     const account=proof?.observedAccounts?.[0];
     if(proof?.network!==Networks.TESTNET||proof.round!==round||proof.asset!==NATIVE_TESTNET_XLM.sac||
        proof.assetKind!=='stellar-asset-contract'||proof.codeHash!==TESTED_WASM||
        proof.roundObservation!=='live-pinned-instance'||!validLedger(proof.ledger)||proof.ledger<minLedger||
        proof.observedAccounts?.length!==(joined&&actor!==sponsor?2:1)||account?.account!==sponsor||account.active!==true||
        typeof account.sequence!=='string'||!/^(0|[1-9]\d{0,18})$/.test(account.sequence)||
        BigInt(account.sequence)>=(1n<<63n)-1n)
      stop('state-incomplete','The exact live Testnet round, canonical native asset, pinned code and organizer account were not all verified.');
     if(joined){
      const {instanceTuple,canonicalBudgetHead}=require('./native-generic-budget.cjs'),inspection=readInspector(instanceTuple(proof.joinedRoundEntry),expectedPolicy),[policy,state,bonuses,pool]=inspection.decoded;
      if(!inspection.exactPolicy||state.tranche_expired!==(state.decision[0]==='Expired'))stop('proof-mismatch','Joined current native immutable policy did not match.');
      const head=await canonicalBudgetHead(proof,actor,api,clock);
      const snapshot=verifySnapshot({id:round,network:Networks.TESTNET,wasmHash:proof.codeHash,policy,state,bonuses,pool,ledger:proof.ledger,asset:NATIVE_TESTNET_XLM,ledgerHash:proof.ledgerHash});
      callbackOutput=Object.freeze({snapshot,head});return callbackOutput;
     }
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
     const verified=verifySnapshot({id:round,network:Networks.TESTNET,wasmHash:proof.codeHash,policy,state,bonuses,pool,
      ledger:sim.latestLedger,asset:NATIVE_TESTNET_XLM,...(permit===FIXTURE_ACTION||permit===OFFICIAL_ACTION||permit===FIXTURE_JOINED_ACTION?{ledgerHash:proof.ledgerHash}:{})});
     requireCurrentLedger(sim.latestLedger,proof.ledger,stateError);
     if(requireCallback)callbackOutput=verified;
     return verified;
    });
    if(requireCallback&&(inspected!==1||callbackOutput===undefined||pinned!==callbackOutput))
     stop('state-incomplete','The pinned reader did not return the exact verified inspection result.');
    return pinned;
   }catch(error){
    if(error instanceof TestnetLedgerDrift){
     if(attempt===ATTEMPTS)stop('ledger-drift','Stellar Testnet advanced during all four inspection attempts. No funded state was accepted.');
     await wait(100+attempt*73);
    }else if(error instanceof NativeAttachError)throw error;
    else if(error instanceof OrganizerGateError)
     stop('state-incomplete','The official Testnet reader could not confirm one fresh complete round state. No funded state was accepted.');
    else stop('rpc-unavailable','The official Testnet state read did not return. Nothing was submitted.');
   }
  }
 }

 async function verifyNetwork(){
  let network;
  try{network=await receiptRpc('getNetwork',{});}catch{stop('rpc-unavailable','Official Stellar Testnet identity could not be checked.');}
  if(network?.passphrase!==Networks.TESTNET)stop('wrong-network','The receipt service did not report Stellar Testnet.');
 }

 async function pinnedFunding(p,round,deploy,fund,requireCallback=false,includeStatus=false){
  const ctor=deploymentOperation(p.policy,p.saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2;
  return current({round,assetContract:p.assetContract,sponsor:p.sponsor,expectedPolicy:symbolMap(ctor.constructorArgs[0]),requireCallback,
   minLedger:Math.max(deploy.meta.latestLedger,fund.meta.latestLedger),verifySnapshot:snapshot=>{
    try{
     const proof=verifyNativeFunding({draft:p.draft,saltHex:p.saltHex,deploy,fund,snapshot});
     return includeStatus?{...proof,closed:snapshot.state.closed}:proof;
    }
    catch(error){
     if(!(error instanceof OrganizerGateError))throw error;
     stop('proof-mismatch','The exact native funding event and independently read current policy/accounting did not agree.');
    }
   }});
 }

 async function reopen(raw){
  const p=parsePacket(raw),round=deploymentId(p.sponsor,p.saltHex);
  await verifyNetwork();
  const deploy=await receipt(p.deploy),fund=await receipt(p.fund);
  const proof=await pinnedFunding(p,round,deploy,fund);
  // current only returns after the inspect and pinned read agree.
  // This is deliberately not a board or an attestation to individual payouts.
  return {kind:'native-funding-read-only',funding:proof};
 }

 async function openParticipant(raw,account){
  const live=permit===OFFICIAL_PARTICIPANT;
  const invalid=()=>stop('invalid-participant','Use the matching participant locator and one public Stellar G address.');
  if(typeof account!=='string'||account.length!==56||!StrKey.isValidEd25519PublicKey(account))invalid();
  let locator;
  try{
   // Lazy import: the independent fixture issuer uses nativeReceiptBinding.
   const {parseNativeParticipantLocator}=require('./native-participant-locator.cjs');
   locator=parseNativeParticipantLocator(raw,{expectedProvenance:live?'stellar-testnet-receipt':'synthetic-fixture'});
  }catch{invalid();}
  await verifyNetwork();
  const deploy=await receipt(locator.deploy),fund=await receipt(locator.fund);
  const p=participantPacket(locator,deploy);
  const proof=await pinnedFunding(p,locator.round,deploy,fund,true,live);
  // The input address does not authenticate the visitor. Assignment
  // derives from the independently pinned constructor/state.
  const assignment=p.policy.reviewers.includes(account)?'reviewer':
   p.policy.recipients.includes(account)?'recipient':'unassigned';
  return Object.freeze({kind:live?'native-participant-testnet':'native-participant-fixture',round:proof.round,account,assignment,
   ledger:proof.currentLedger,fundedStroops:proof.fundedStroops,remainingStroops:proof.remainingCommittedStroops,
   ...(live?{closed:proof.closed,deploy:Object.freeze(proof.deploy),fund:Object.freeze(proof.fund)}:{})});
 }

 // Private action context. Do not broaden the public participant response.
 async function openAction(raw,actor){
  const live=permit===OFFICIAL_ACTION;
  const {parseNativeParticipantLocator}=require('./native-participant-locator.cjs');
  let loc;
  try{loc=parseNativeParticipantLocator(raw,{expectedProvenance:live?'stellar-testnet-receipt':'synthetic-fixture'});}
  catch{stop('invalid-action-locator','Use the matching exact native Testnet locator.');}
  await verifyNetwork();
  const [deploy,fund]=await Promise.all([receipt(loc.deploy),receipt(loc.fund)]),p=participantPacket(loc,deploy);
  const ctor=deploymentOperation(p.policy,p.saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2;
  const result=await current({round:loc.round,assetContract:p.assetContract,sponsor:p.sponsor,actor,
   expectedPolicy:symbolMap(ctor.constructorArgs[0]),requireCallback:true,
   minLedger:Math.max(deploy.meta.latestLedger,fund.meta.latestLedger),verifySnapshot:snapshot=>{
    try{verifyNativeFunding({draft:p.draft,saltHex:p.saltHex,deploy,fund,snapshot});}
    catch{stop('proof-mismatch','Native funding and current immutable policy/accounting did not agree.');}
    if(!HASH.test(snapshot.ledgerHash??''))stop('state-incomplete','Exact pinned action ledger hash is missing.');
    return snapshot;
   }});
  return Object.freeze({kind:live?'native-action-testnet-context':'native-action-fixture-context',locator:loc,snapshot:result.snapshot??result,...(result.head?{head:result.head}:{})});
 }
 async function reconcile(raw){
  const {p,refs}=parseSettlementPacket(raw),round=deploymentId(p.sponsor,p.saltHex);
  let network;
  try{network=await receiptRpc('getNetwork',{});}
  catch{stop('rpc-unavailable','Official Stellar Testnet identity could not be checked.');}
  if(network?.passphrase!==Networks.TESTNET)stop('wrong-network','The receipt service did not report Stellar Testnet.');
  const deploy=await receipt(p.deploy),fund=await receipt(p.fund),actions=[];
  for(let i=0;i<refs.length;i+=SETTLEMENT_READ_BATCH){
   try{
    const batch=await Promise.all(refs.slice(i,i+SETTLEMENT_READ_BATCH).map(async ref=>({...await receipt(ref),ledger:ref.ledger})));
    actions.push(...batch);
   }catch(error){
    if(error instanceof NativeAttachError)
     stop('settlement-'+error.code,'An exact settlement receipt is unavailable or invalid. No settlement history was verified.');
    throw error;
   }
  }
  checkSettlementReceiptPositions(deploy,fund,actions);
  const ctor=deploymentOperation(p.policy,p.saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2;
  const snapshot=await current({round,assetContract:p.assetContract,sponsor:p.sponsor,
   expectedPolicy:symbolMap(ctor.constructorArgs[0]),requireCallback:true,
   minLedger:Math.max(deploy.meta.latestLedger,fund.meta.latestLedger,...actions.map(r=>r.meta.latestLedger)),
   verifySnapshot:snapshot=>{
    try{verifyNativeFunding({draft:p.draft,saltHex:p.saltHex,deploy,fund,snapshot});}
    catch(error){
     if(!(error instanceof OrganizerGateError))throw error;
     stop('proof-mismatch','The original funding and current native policy/accounting do not agree.');
    }
    return snapshot;
   }});
  // Do not replay against the candidate snapshot passed to the callback.
  // The trusted reader has now enforced the returned, fresh pinned head.
  const {verifyNativeSettlement,NativeSettlementEvidenceError}=require('./native-settlement-proof.cjs');
  let proof;
  try{proof=verifyNativeSettlement({draft:p.draft,saltHex:p.saltHex,deploy,fund,snapshot,actions});}
  catch(error){
   if(!(error instanceof NativeSettlementEvidenceError))throw error;
   stop('settlement-'+error.code,'The submitted settlement receipts did not fully reconcile. No settlement history was verified.');
  }
  return {kind:permit===OFFICIAL_SETTLEMENT?'native-settlement-live-adapter':'native-settlement-fixture-adapter',settlement:proof,decisionEvidence:{
   state:proof.decision,basis:'pinned-contract-state',individualVoteReceiptsVerified:false,voteOrderVerified:false,
  }};
 }
 if(permit===FIXTURE_ACTION||permit===OFFICIAL_ACTION||permit===FIXTURE_JOINED_ACTION)return {open:openAction};
 if(permit===FIXTURE_PARTICIPANT||permit===OFFICIAL_PARTICIPANT)return {open:openParticipant};
 return permit===FIXTURE_SETTLEMENT||permit===OFFICIAL_SETTLEMENT?{reopen,reconcile}:{reopen};
}

// Rebuild only a technical validation packet, without importing a private
// organizer draft. Exact constructor XDR, source/salt derived round, funding
// event and snapshot proof still have to agree in the existing readers.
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

function createNativeParticipantFixtureReader({api,fetchImpl,read,clock,wait}={}){
 if(typeof api?.simulateTransaction!=='function'||typeof fetchImpl!=='function'||typeof read!=='function')
  throw new TypeError('The offline participant fixture requires explicit receipt, inspection and pinned-read adapters.');
 const reader=Object.freeze({open:createNativeReceiptReader({api,fetchImpl,read,clock,wait,permit:FIXTURE_PARTICIPANT}).open});
 participantFixtureReaders.add(reader);
 return reader;
}

// Do not accept endpoint, receipt or simulation overrides in the live path.
function createOfficialNativeParticipantReader(){
 return Object.freeze({open:createNativeReceiptReader({permit:OFFICIAL_PARTICIPANT}).open});
}

// No endpoint or transport is accepted from the live operator route.
function createOfficialNativeSettlementReader(){
 return Object.freeze({reconcile:createNativeReceiptReader({permit:OFFICIAL_SETTLEMENT}).reconcile});
}

// An offline integration seam only. All transports must be explicitly supplied
// by the fixture owner. The normal reader, app and server cannot opt in through
// a form, environment flag or runtime configuration.
function createNativeSettlementFixtureReader({api,fetchImpl,read,clock,wait}={}){
 if(typeof api?.simulateTransaction!=='function'||typeof fetchImpl!=='function'||typeof read!=='function')
  throw new TypeError('The offline settlement fixture requires explicit receipt, inspection and pinned-read adapters.');
 const reader=Object.freeze({reconcile:createNativeReceiptReader({api,fetchImpl,read,clock,wait,permit:FIXTURE_SETTLEMENT}).reconcile});
 settlementFixtureReaders.add(reader);
 return reader;
}
function createNativeActionFixtureReader({api,fetchImpl,read,clock,wait}={}){
 if(typeof api?.simulateTransaction!=='function'||typeof fetchImpl!=='function'||typeof read!=='function')throw TypeError('Explicit native action fixture adapters required.');
 return Object.freeze({open:createNativeReceiptReader({api,fetchImpl,read,clock,wait,permit:FIXTURE_ACTION}).open});
}
function createNativeJoinedActionFixtureReader({api,fetchImpl,joinedRead,clock,wait}={}){
 if(typeof api?.getLedgers!=='function'||typeof fetchImpl!=='function'||typeof joinedRead!=='function')throw TypeError('Explicit offline joined action fixture required.');
 return Object.freeze({open:createNativeReceiptReader({api,fetchImpl,joinedRead,clock,wait,permit:FIXTURE_JOINED_ACTION}).open});
}
function createHeldOfficialNativeActionReader(){
 if(!ENABLE_OFFICIAL_ACTION_READER)throw Error('Official action reader activation held.');
 return Object.freeze({open:createNativeReceiptReader({permit:OFFICIAL_ACTION}).open});
}
module.exports={createNativeJoinedActionFixtureReader,createNativeActionFixtureReader,createHeldOfficialNativeActionReader,createNativeReceiptReader,createOfficialNativeSettlementReader,saveNativeReceiptPacket,nativeReceiptBinding,NativeAttachError,
 createNativeSettlementFixtureReader,saveNativeSettlementReferences,nativeSettlementBinding,NATIVE_SETTLEMENT_LIMIT,
 isNativeSettlementFixtureReader:reader=>settlementFixtureReaders.has(reader),
 createOfficialNativeParticipantReader,
 createNativeParticipantFixtureReader,isNativeParticipantFixtureReader:reader=>participantFixtureReaders.has(reader)};
