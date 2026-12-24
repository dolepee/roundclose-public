
'use strict';
const {OrganizerGateError,TestnetLedgerDrift,NativeDeploymentLedgerDrift,requireCurrentLedger}=require('./organizer-gate-error.cjs');
const {Account,Contract,Networks,TransactionBuilder,rpc,scValToNative}=require('@stellar/stellar-sdk');
const {readPlanningLedger,planningLedgerKeys}=require('./organizer-readiness.cjs');
const {readOfficialEvidence,readOfficialPlanningEvidence,readOfficialNativeDeploymentEvidence}=require('./organizer-testnet-evidence.cjs');

const ROOT='https://soroban-testnet.stellar.org';
const FUND_READ_ATTEMPTS=4,NATIVE_DEPLOY_READ_ATTEMPTS=3;
const stop=msg=>{throw new OrganizerGateError(msg);};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const {nativeTestnetAsset}=require('./organizer-asset.cjs');
function createOfficialOrganizerReader(assetIssuer,{api=new rpc.Server(ROOT,{timeout:8000}),read=readOfficialEvidence,
 readPlanning=readOfficialPlanningEvidence,readNativeDeployment=readOfficialNativeDeploymentEvidence,wait=sleep,deployFeeCap,genericFundFeeCap,clock=Date.now}={}){
 async function inspect({round,sponsor,proof,account}){
  if(proof?.network!==Networks.TESTNET||proof?.roundObservation!=='live-pinned-instance'||
     !proof?.observedAccounts?.some(a=>a.account===sponsor&&a.active===true))
   stop('The exact live round and organizer were not verified on Stellar Testnet.');
  if(account.accountId()!==sponsor)stop('Stellar returned a different organizer account.');
  const probe=new TransactionBuilder(account,{fee:'1000',networkPassphrase:Networks.TESTNET}).setTimeout(25)
   .addOperation(new Contract(round).call('inspect')).build();
  const sim=await api.simulateTransaction(probe);
  const message='The current contract read did not agree with the pinned code/asset ledger. Retry without sending anything.';
  if(sim?.restorePreamble)stop(message);
  if(!rpc.Api.isSimulationSuccess(sim)||!sim.result?.retval)stop(message);
  requireCurrentLedger(sim.latestLedger,proof.ledger,message);
  const result=scValToNative(sim.result.retval);
  if(!Array.isArray(result)||result.length!==4)stop('The live round inspector did not return the expected structure.');
  const [policy,state,bonuses,pool]=result;
  return {id:round,network:proof.network,wasmHash:proof.codeHash,policy,state,bonuses,pool,ledger:sim.latestLedger,
   asset:{sac:proof.asset,code:nativeTestnetAsset(proof.asset)?'XLM':'RCUSD',issuer:assetIssuer}};
 }
 const readers={
  async readReceipt(hash){
   if((await api.getNetwork())?.passphrase!==Networks.TESTNET)stop('Receipt source did not verify Stellar Testnet.');
   return api.getTransaction(hash);
  },
  async readFundedRound({round,sponsor}){
   const proof=await read({round,assetIssuer,accounts:[sponsor]});
   if(proof?.network!==Networks.TESTNET||proof?.roundObservation!=='live-pinned-instance'||(proof.observedAccounts?.[0]?.account!==sponsor||proof.observedAccounts[0].active!==true))
    stop('The exact live round and organizer were not verified on Stellar Testnet.');
   return inspect({round,sponsor,proof,account:await api.getAccount(sponsor)});
  },
  async readSnapshot(p,{operation,deploy}={}){
   if(!operation)stop('The exact unsigned operation is missing.');
   const accounts=[...new Set([p.sponsor,...p.recipients,...p.reviewers])],args={round:p.round,assetIssuer,accounts,...(nativeTestnetAsset(p.asset)?{assetContract:p.asset}:{})};
   if(p.phase==='deploy'){
    const native=nativeTestnetAsset(p.asset);
    const max=native?NATIVE_DEPLOY_READ_ATTEMPTS:1;
    let minFreshLedger=0;
    for(let attempt=1;attempt<=max;attempt++){
     try{
      const proof=native?await readNativeDeployment(args,planningLedgerKeys(p),{minFreshLedger}):await read(args);
      if(proof?.roundObservation!=='not-returned-by-live-ledger')
       stop('That deployment salt already resolves to a live contract. Never deploy over it.');
      if(native&&(!proof.planningRecord||proof.planningRecord.latestLedger!==proof.ledger||proof.ledger<minFreshLedger))
       stop('The complete native Testnet deployment snapshot did not agree with the current ledger. Nothing was sent.');
      const snapshot=await readPlanningLedger(api,p,proof,operation,{deployFeeCap,genericFundFeeCap,now:clock});
      return {...snapshot,deploymentSlot:{salt:p.saltHex,source:p.sponsor,contract:p.round,available:true}};
     }catch(error){
      if(!native||!(error instanceof NativeDeploymentLedgerDrift))throw error;
      if(!Number.isSafeInteger(error.latestObservedLedger)||error.latestObservedLedger<1||error.latestObservedLedger>0xffffffff||
         error.latestObservedLedger<=minFreshLedger)
       stop('The native Testnet deployment check moved backward or returned an invalid ledger. Nothing was sent.');
      minFreshLedger=error.latestObservedLedger;
      if(attempt===max)stop('Stellar Testnet advanced during all three deployment checks. The draft is unchanged; check the same phase again. Nothing was sent.');
      await wait(100+attempt*73);
     }
    }
   }
   if(p.phase!=='fund'||!deploy)stop('Funding requires the exact verified deployment receipt.');
   for(let attempt=1;attempt<=FUND_READ_ATTEMPTS;attempt++){
    try{
     const proof=await readPlanning(args,planningLedgerKeys(p));
     if(proof?.roundObservation!=='live-pinned-instance'||!proof?.planningRecord||
        !proof?.observedAccounts?.some(a=>a.account===p.sponsor&&a.active===true))
      stop('The exact live round and organizer were not verified on Stellar Testnet.');
     if(!Number.isSafeInteger(deploy.ledger)||deploy.ledger<1||deploy.ledger>proof.ledger)
      stop('The deploy receipt and current unfunded state do not agree on the planning ledger.');
     const {inspection:current,...snapshot}=await readPlanningLedger(api,p,proof,operation,{deployFeeCap,genericFundFeeCap,now:clock,
      readInspection:seq=>inspect({round:p.round,sponsor:p.sponsor,proof,account:new Account(p.sponsor,seq)})});
     if(!current||current.ledger!==snapshot.ledger)stop('The deploy receipt and current unfunded state do not agree on the planning ledger.');
     const s=current.state;
     return {...snapshot,round:{id:p.round,wasmHash:current.wasmHash,policy:current.policy,pool:current.pool,
      deployReceipt:{...deploy,status:'SUCCESS',source:p.sponsor,contract:p.round},
      state:{funded:s.funded,closed:s.closed,pending:s.decision?.[0]==='Pending',approvals:s.approvals,
       rejections:s.rejections,basePaid:s.base_paid,tranchePaid:s.tranche_paid,totalPaid:s.total_paid,totalRefunded:s.total_refunded}}};
    }catch(error){
     if(!(error instanceof TestnetLedgerDrift)||attempt===FUND_READ_ATTEMPTS)throw error;
     await wait(100+attempt*73);
    }
   }
  }
 };
 return readers;
}
module.exports={createOfficialOrganizerReader};
