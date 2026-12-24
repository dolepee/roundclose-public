'use strict';
const a=require('node:assert/strict'),{test}=require('node:test');
const {createHash}=require('node:crypto');
const {Address,Networks,StrKey,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {checkedEntries,roundEvidenceKeys,readOfficialNativeDeploymentEvidence}=require('./organizer-testnet-evidence.cjs');
const {OrganizerGateError,NativeDeploymentLedgerDrift}=require('./organizer-gate-error.cjs');

const code=Buffer.from('synthetic native deployment code, not uploaded'),wasmHash=createHash('sha256').update(code).digest('hex');
const address=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const params={asset:NATIVE_TESTNET_SAC,round:StrKey.encodeContract(Buffer.alloc(32,63)),accounts:[address(53),address(54)],wasmHash};
const keys=roundEvidenceKeys(params);
const id=xdr.ConfigSettingId.configSettingStateArchival;
const cfgKey=xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({configSettingId:id}));
const acctKeys=params.accounts.map(account=>xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId:new Address(account).toScAddress().accountId})));
const planKeys=[cfgKey,...acctKeys].map(k=>k.toXDR('base64'));
const hdr={sequence:112,id:'fa'.repeat(32),closeTime:'2000',protocolVersion:30};
const next={...hdr,sequence:113,id:'fb'.repeat(32),closeTime:'2005'};
function row(key,d){return {key,xdr:d.toXDR('base64'),lastModifiedLedgerSeq:111,liveUntilLedgerSeq:555};}
function instance(addr,executable){
 const storage=xdr.ScVal.scvLedgerKeyContractInstance();
 return xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ext:xdr.ExtensionPoint.v0(),
  contract:new Address(addr).toScAddress(),key:storage,durability:xdr.ContractDataDurability.persistent,
  val:xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({executable,storage:null}))}));
}
function config(ttl){
 const archive=new xdr.StateArchivalSettings({
  maxEntryTtl:ttl,minTemporaryTtl:16,minPersistentTtl:120960,persistentRentRateDenominator:1n,tempRentRateDenominator:1n,
  maxEntriesToArchive:100,liveSorobanStateSizeWindowSampleSize:10,liveSorobanStateSizeWindowSamplePeriod:64,
  evictionScanSize:1000,startingEvictionScanLevel:7,
 });
 return xdr.LedgerEntryData.configSetting(xdr.ConfigSettingEntry.configSettingStateArchival(archive));
}
function account(ac,seqNum=17n,balance=20000000n){
 return xdr.LedgerEntryData.account(new xdr.AccountEntry({accountId:new Address(ac).toScAddress().accountId,
  balance,seqNum,numSubEntries:0,inflationDest:null,flags:0,homeDomain:Buffer.alloc(0),
  thresholds:Buffer.from([1,0,0,0]),signers:[],ext:xdr.AccountEntryExt.v0()}));
}
function proof({forward=false}={}){
 const after=forward?next:hdr;
 return {params,before:hdr,after,now:2_006_000,planningKeys:planKeys,nativeDeployment:true,
  result:{latestLedger:after.sequence,entries:[
   row(keys[0],xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({
    ext:xdr.ContractCodeEntryExt.v0(),hash:Buffer.from(wasmHash,'hex'),code,
   }))),
   row(keys[1],instance(params.asset,xdr.ContractExecutable.contractExecutableStellarAsset())),
   row(planKeys[0],config(150001)),row(keys[3],account(params.accounts[0])),row(keys[4],account(params.accounts[1])),
  ]}};
}
test('one complete pinned native deploy read includes the exact code, asset, active accounts, settings and unused round slot',()=>{
 const result=checkedEntries(proof());
 a.equal(result.ledger,112);a.equal(result.ledgerHash,hdr.id);
 a.equal(result.roundObservation,'not-returned-by-live-ledger');
 a.equal(result.planningRecord.entries.length,3);
 a.deepEqual(result.observedAccounts,params.accounts.map(ac=>({account:ac,active:true,sequence:'17'})));
});
test('only complete native forward evidence is restartable; malformed, wrong account, stale and occupied slot observations remain terminal',()=>{
 a.throws(()=>checkedEntries(proof({forward:true})),e=>e instanceof NativeDeploymentLedgerDrift&&e.latestObservedLedger===113);
 for(const change of [
  x=>{x.result.latestLedger=0x100000001;},
  x=>{x.after={...next,closeTime:'1980'};},
  x=>{x.after={...next,sequence:111};},
  x=>{x.after={...next,id:hdr.id};},
  x=>{x.result.entries.splice(0,1);},
  x=>{x.result.entries.splice(3,1);},
  x=>{x.result.entries.splice(2,1);},
  x=>{x.result.entries[2]=row(planKeys[0],config(8));},
  x=>{x.result.entries[3]=row(keys[3],account(address(62)));},
  x=>{x.result.entries[4]=row(keys[4],account(params.accounts[1],-1n));},
  x=>{x.result.entries[4]=row(keys[4],account(params.accounts[1],17n,-1n));},
  x=>{x.result.entries[0].xdr+=' ';},
  x=>{x.result.entries[0].liveUntilLedgerSeq=0x100000001;},
  x=>{x.result.entries.push(row(keys[2],instance(params.round,xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHash,'hex')))));},
 ]){
  const x=proof({forward:true});change(x);
  a.throws(()=>checkedEntries(x),e=>e instanceof OrganizerGateError&&!(e instanceof NativeDeploymentLedgerDrift));
 }
});
test('a second complete batch cannot mask a backward first observation with a still-newer terminal header',()=>{
 const current=proof({forward:true});
 a.throws(()=>checkedEntries({...current,minFreshLedger:112}),
  e=>e instanceof NativeDeploymentLedgerDrift&&e.latestObservedLedger===113);
 const end={...next,sequence:114,id:'fc'.repeat(32),closeTime:'2010'};
 const bad={...proof(),minFreshLedger:113,now:2_011_000,after:end};
 a.throws(()=>checkedEntries(bad),e=>e instanceof OrganizerGateError&&!(e instanceof NativeDeploymentLedgerDrift)&&/moved backward/.test(e.message));
 a.throws(()=>checkedEntries({...bad,before:next}),e=>e instanceof OrganizerGateError&&
  !(e instanceof NativeDeploymentLedgerDrift)&&/moved backward/.test(e.message));
 a.throws(()=>checkedEntries({...bad,before:next,result:{...bad.result,latestLedger:113}}),
  e=>e instanceof NativeDeploymentLedgerDrift&&e.latestObservedLedger===114);
});
test('native official deployment transport requests one exact batched read and checks its boundary without simulation or writes',async()=>{
 const methods=[];
 const args={round:params.round,assetContract:params.asset,accounts:params.accounts};
 const read=()=>readOfficialNativeDeploymentEvidence(args,[cfgKey,...acctKeys],{
  clock:()=>2_006_000,
  fetchImpl:async(url,opts)=>{
   a.equal(url,'https://soroban-testnet.stellar.org');a.equal(opts.credentials,'omit');a.equal(opts.redirect,'error');
   const {method,params,id}=JSON.parse(opts.body);methods.push(method);
   if(method==='getLedgerEntries'){
    a.equal(params.xdrFormat,'base64');a.equal(params.keys.length,6);
    a.ok(planKeys.every(k=>params.keys.includes(k)));
   }
   return {ok:true,json:async()=>({jsonrpc:'2.0',id,result:method==='getNetwork'?{passphrase:Networks.TESTNET}:
    method==='getLatestLedger'?hdr:{latestLedger:112,entries:[]}})};
  },
 });
 await a.rejects(read(),/Pinned WASM/);
 a.deepEqual(methods,['getNetwork','getLatestLedger','getLedgerEntries','getLatestLedger']);
 a.throws(()=>readOfficialNativeDeploymentEvidence({...args,assetContract:params.round},[cfgKey,...acctKeys]),/canonical Testnet XLM/);
 a.throws(()=>readOfficialNativeDeploymentEvidence(args,[cfgKey,acctKeys[0],acctKeys[0]]),/exact accounts/);
});
test('native organizer retries the full checked plan at a forward boundary, preserves the exact draft and enforces the retry and fee bounds',async()=>{
 for(const [mode,metrics,ledger] of [
  ['native-deploy-batch-forward-once',{chainReads:2,simulations:1,attempts:2},113],
  ['native-deploy-forward-once',{chainReads:2,simulations:2,attempts:2},113],
 ]){
  const f=fixture(mode,{native:true}), e=(await f.run('deploy')).unsignedEnvelope;
  a.equal(e.ledger,ledger);a.equal(e.source,f.registry.sponsor);a.equal(e.round,f.registry.round);
  a.equal(e.poolBaseUnits,f.registry.pool);
  a.deepEqual(f.metrics(),metrics);
  a.deepEqual(f.nativeDeployFloors(),[0,113]);
 }
 for(const [mode,error,metrics] of [
  ['native-deploy-forward-always',/all three deployment checks/,{chainReads:3,simulations:3,attempts:3}],
  ['native-deploy-forward-then-backward',/snapshot did not agree/,{chainReads:2,simulations:1,attempts:2}],
  ['native-deploy-invalid-ledger',/invalid deployment ledger/,{chainReads:1,simulations:1,attempts:1}],
  ['duplicate-deploy',/already resolves/,{chainReads:1,simulations:0,attempts:1}],
  ['over-cap',/deploy cap/,{chainReads:1,simulations:1,attempts:1}],
  ['wrong-constructor',/exact unsigned/,{chainReads:1,simulations:1,attempts:1}],
 ]){
  const f=fixture(mode,{native:true});await a.rejects(f.run('deploy'),error,mode);a.deepEqual(f.metrics(),metrics);
  if(mode==='native-deploy-forward-always')a.deepEqual(f.nativeDeployFloors(),[0,113,114]);
 }
 const rc=fixture();
 await rc.run('deploy');
 a.deepEqual(rc.metrics(),{chainReads:1,simulations:1,attempts:0});
});
