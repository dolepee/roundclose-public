'use strict';

// Offline, deterministic ledger positions derived from the actual organizer
// planner, with a fresh ephemeral fixture-only key and read-only RPC doubles.
const a=require('node:assert/strict');
const {Address,Keypair,Networks,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {plannerInput,inspectDraft}=require('./operator-model.cjs');
const {deploymentOperation,normalizePolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const {syntheticOrganizerReceipt}=require('./native-organizer-recovery-fixture.cjs');
const {createNativeReceiptReader,createNativeParticipantFixtureReader}=require('./native-round-read.cjs');
const {createNativeOrganizerRecoveryDesk}=require('./native-organizer-recovery-desk.cjs');
const {createApp}=require('./server.cjs');
const CAP=40_000_000n;
const u64=v=>nativeToScVal(v,{type:'u64'});
const SYMBOL=v=>xdr.ScVal.scvSymbol(v);
const BOOLEAN=v=>xdr.ScVal.scvBool(v);
const U32=v=>xdr.ScVal.scvU32(v);

async function currentRoundFixture(){
 const key=Keypair.random(),sponsor=key.publicKey(),d=fixture('',{native:true,sponsor});
 const r=d.registry,draft=plannerInput(r.fields),preview=inspectDraft(r.fields).preview;
 const deploy=(await d.run('deploy')).unsignedEnvelope;
 const dReceipt=syntheticOrganizerReceipt(deploy,key,{applicationOrder:1});
 const p=fixture('',{native:true,sponsor,priorNativeDeployment:dReceipt,initialLedger:115,sourceSequence:'102'});
 const fund=(await p.run('fund')).unsignedEnvelope;
 const fReceipt=syntheticOrganizerReceipt(fund,key,{applicationOrder:2});
 a.equal(BigInt(fund.sequence),BigInt(deploy.sequence)+1n);
 a.ok(dReceipt.ledger<fReceipt.ledger);
 const receipts=new Map([[deploy.hash,dReceipt],[fund.hash,fReceipt]]);
 let mode='exact';
 const calls=[],inspections=[],sims=[];
 const network=()=>({passphrase:mode==='network'?Networks.PUBLIC:Networks.TESTNET});
 const currentLedger=121;
 const ledgerFor=()=>mode==='closed'?200:mode==='advanced'?122:currentLedger;
 function lookup(hash){
  const record=receipts.get(hash);a.ok(record,'read only a fixture phase hash');
  if((mode==='missing'||mode==='pruned')&&hash===fund.hash)return {status:'NOT_FOUND',txHash:hash,latestLedger:121,oldestLedger:mode==='pruned'?117:105};
  if(mode==='failed'&&hash===fund.hash)return {...record,status:'FAILED'};
  return record;
 }
 const readReceipt={getNetwork:async()=>{calls.push(['single','network']);return network();},
  getTransaction:async hash=>{calls.push(['single',hash]);return lookup(hash);}};
 const proof={
  network:Networks.TESTNET,round:r.round,asset:r.asset,assetKind:'stellar-asset-contract',codeHash:TESTED_WASM,ledger:currentLedger,
  roundObservation:'live-pinned-instance',observedAccounts:[{account:sponsor,active:true,sequence:fund.sequence}],
 };
 const transports={
  fetchImpl:async(url,options)=>{
   a.equal(url,'https://soroban-testnet.stellar.org');a.equal(options.redirect,'error');
   const call=JSON.parse(options.body);let result;
   if(call.method==='getNetwork'){calls.push(['pair','network']);result=network();}
   else{a.equal(call.method,'getTransaction');a.equal(call.params.xdrFormat,'base64');calls.push(['pair',call.params.hash]);
    if(mode==='unavailable')throw new Error('Synthetic transport unavailable');
    result=lookup(call.params.hash);
   }
   return {ok:true,json:async()=>({jsonrpc:'2.0',id:call.id,result})};
  },
  read:async(request,inspect)=>{
   a.deepEqual(request,{round:r.round,assetContract:r.asset,sponsor});
   inspections.push(request);
   return inspect({...proof,ledger:mode==='stale'?118:ledgerFor()});
  },
  wait:async()=>{},
  api:{async simulateTransaction(tx,_unused,auth){
   a.equal(auth,'enforce');a.equal(tx.signatures.length,0);a.equal(tx.operations.length,1);
   const call=tx.operations[0].func.invokeContract;
   a.equal(Address.fromScAddress(call.contractAddress).toString(),r.round);
   a.equal(Buffer.from(call.functionName.bytes).toString(),'inspect');a.deepEqual(call.args,[]);
   const ledger=ledgerFor();
   sims.push(ledger);
   const policy=normalizePolicy(preview.policy);
   if(mode==='policy')policy.claim_end++;
   const contract=deploymentOperation(policy,r.salt).body.invokeHostFunctionOp.hostFunction.createContractV2.constructorArgs[0];
   const state={approvals:U32(0),base_paid:U32(['advanced','accounting','closed'].includes(mode)?1:0),
    closed:BOOLEAN(mode==='closed'),decision:xdr.ScVal.scvVec([SYMBOL(mode==='closed'?'Expired':'Pending')]),
    funded:BOOLEAN(mode!=='unfunded'),rejections:U32(0),
    total_paid:u64(mode==='accounting'?6000001n:['advanced','closed'].includes(mode)?6000000n:0n),
    total_refunded:u64(mode==='closed'?3000000n:0n),tranche_expired:BOOLEAN(mode==='closed'),tranche_paid:U32(0)};
   const retval=xdr.ScVal.scvVec([contract,xdr.ScVal.scvMap(Object.entries(state).map(([name,val])=>
    new xdr.ScMapEntry({key:SYMBOL(name),val}))),xdr.ScVal.scvVec(preview.grants.map(g=>u64(g.bonus))),u64(preview.total)]);
   return {latestLedger:ledger,transactionData:{},result:{auth:[],retval}};
  }},
 };
 const reader=createNativeReceiptReader(transports),participantReader=createNativeParticipantFixtureReader(transports);
 const config={fixture:true,deployFeeCap:CAP,reader:readReceipt,readCurrentRound:reader.reopen};
 const maker=createNativeOrganizerRecoveryDesk(config);
 const terms={draft,saltHex:r.salt};
 const checkpoints={deploy:maker.checkpoint({...terms,phase:'deploy',envelope:deploy}),fund:maker.checkpoint({...terms,phase:'fund',envelope:fund})};
 a.ok(checkpoints.deploy&&checkpoints.fund);
 const app=({participantPublicOrigin}={})=>createApp({localOnly:true,organizerChain:()=>a.fail('These receipt pages cannot re-plan a transaction.'),nativeOrganizerRecovery:config,participantPublicOrigin});
 return {app,config,checkpoints,draft,r,receipts,calls,inspections,sims,participantReader,participantTransports:transports,
  mode:value=>{mode=value;},expected:{deploy:deploy.hash,fund:fund.hash}};
}
module.exports={currentRoundFixture};
