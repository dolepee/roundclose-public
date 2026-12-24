'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {Address,Asset,Networks,StrKey,xdr}=require('@stellar/stellar-sdk');
const {readOfficialEvidence,checkedEntries,roundEvidenceKeys}=require('./organizer-testnet-evidence.cjs');
const issuer=StrKey.encodeEd25519PublicKey(Buffer.alloc(32,9)),round=StrKey.encodeContract(Buffer.alloc(32,10));
const asset=new Asset('RCUSD',issuer).contractId(Networks.TESTNET);
const wasm=Buffer.from('synthetic code bytes, not deployed'),wasmHash=createHash('sha256').update(wasm).digest('hex');
const params={wasmHash,round,asset,accounts:[issuer]};
const [codeKey,assetKey,roundKey,accountKey]=roundEvidenceKeys(params);
const hdr={sequence:101,id:'fe'.repeat(32),closeTime:'2000',protocolVersion:27};
const row=(key,data)=>({key,xdr:data.toXDR('base64'),lastModifiedLedgerSeq:100,liveUntilLedgerSeq:120});
const code=(bytes=wasm)=>row(codeKey,xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({
 ext:xdr.ContractCodeEntryExt.v0(),hash:Buffer.from(wasmHash,'hex'),code:bytes,
})));
function instance(key,address,executable=xdr.ContractExecutable.contractExecutableStellarAsset()){
 return row(key,xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
  ext:xdr.ExtensionPoint.v0(),contract:new Address(address).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),
  durability:xdr.ContractDataDurability.persistent,val:xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({executable,storage:null})),
 })));
}
function accountRow(address){
 return row(accountKey,xdr.LedgerEntryData.account(new xdr.AccountEntry({
  accountId:new Address(address).toScAddress().accountId,balance:xdr.Int64.fromString('150000000'),
  seqNum:xdr.Int64.fromString('123'),numSubEntries:0,inflationDest:null,flags:0,homeDomain:Buffer.alloc(0),
  thresholds:Buffer.from([1,0,0,0]),signers:[],ext:xdr.AccountEntryExt.v0(),
 })));
}
const fixture=()=>({params,before:{...hdr},after:{...hdr},now:2_005_000,result:{latestLedger:101,entries:[code(),instance(assetKey,asset)]}});
test('partial pinned WASM and SAC identity prove neither free deployment slot nor complete planner readiness',()=>{
 const f=fixture();
 const p=checkedEntries(f);
 assert.equal(p.kind,'partial-read-only-evidence');assert.equal(p.plannerReady,false);
 assert.equal(p.roundObservation,'not-returned-by-live-ledger');
 assert.equal(p.codeHash,wasmHash);assert.equal(p.assetKind,'stellar-asset-contract');
 assert.deepEqual(p.observedAccounts,[{account:issuer,active:false}]);
 f.result.entries.push(instance(roundKey,round,xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHash,'hex'))));
 f.result.entries.push(accountRow(issuer));
 const complete=checkedEntries(f);
 assert.equal(complete.roundObservation,'live-pinned-instance');
 assert.deepEqual(complete.observedAccounts,[{account:issuer,active:true}]);
 assert.ok(complete.missing.includes('account fee readiness'));
 f.result.entries.pop();f.result.entries.push(accountRow(StrKey.encodeEd25519PublicKey(Buffer.alloc(32,8))));
 assert.throws(()=>checkedEntries(f),/Account record does not match/);
});
test('stale/cross-ledger, missing/forged code and wrong asset identities fail closed',()=>{
 for(const [edit,expected] of [
  [f=>f.now+=60_000,/fresh ledger/],[f=>f.after.sequence++,/fresh ledger/],
  [f=>f.result.latestLedger++,/fresh ledger/],[f=>f.result.entries[0].liveUntilLedgerSeq=100,/Pinned WASM/],
  [f=>f.result.entries.shift(),/Pinned WASM/],[f=>f.result.entries[0]=code(Buffer.from('changed')),/hash/],
  [f=>f.result.entries[1]=instance(assetKey,round),/requested key/],
  [f=>f.result.entries.push(f.result.entries[1]),/duplicated/],
  [f=>f.result.entries.push(instance(roundKey,round)),/pinned WASM/],
 ]){
  const f=fixture();edit(f);assert.throws(()=>checkedEntries(f),expected);
 }
});
test('transport sends only allowlisted read methods to pinned official Testnet, and rejects a wrong network or missing readiness',async()=>{
 const methods=[];
 const run=passphrase=>readOfficialEvidence({round,assetIssuer:issuer,accounts:[issuer]},{clock:()=>2_005_000,fetchImpl:async(url,options)=>{
  assert.equal(url,'https://soroban-testnet.stellar.org');
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  const x=JSON.parse(options.body);methods.push(x.method);
  assert.ok(['getNetwork','getLatestLedger','getLedgerEntries'].includes(x.method));
  return {ok:true,json:async()=>({jsonrpc:'2.0',id:x.id,result:x.method==='getNetwork'?{passphrase}:
   x.method==='getLatestLedger'?hdr:{latestLedger:101,entries:[]}})};
 }});
 await assert.rejects(()=>run(Networks.PUBLIC),/did not report Stellar Testnet/);
 assert.deepEqual(methods.splice(0),['getNetwork']);
 await assert.rejects(()=>run(Networks.TESTNET),/Pinned WASM/);
 assert.deepEqual(methods,['getNetwork','getLatestLedger','getLedgerEntries','getLatestLedger']);
});


test('combined proof admits canonical readiness records from the same ledger but not future or duplicated evidence',()=>{
 const cfg=xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({configSettingId:xdr.ConfigSettingId.configSettingStateArchival}));
 const k=cfg.toXDR('base64');
 const f=fixture();
 // Only the raw batch transport is being tested. Readiness validates requested record kinds separately.
 f.result.entries.push({...accountRow(issuer),key:k});
 const p=checkedEntries({...f,after:undefined,planningKeys:[k,accountKey]});
 assert.equal(p.planningRecord.latestLedger,101);
 assert.deepEqual(p.planningRecord.entries.map(r=>r.key.toXDR('base64')),[k]);
 assert.throws(()=>checkedEntries({...f,planningKeys:[k],result:{...f.result,latestLedger:102}}),/fresh ledger/);
 f.result.entries.push({...accountRow(issuer),key:k});
 assert.throws(()=>checkedEntries({...f,planningKeys:[k]}),/duplicated/);
});
test('combined transport requests one deduplicated ledger-entry batch and no duplicate head read',async()=>{
 const {readOfficialPlanningEvidence}=require('./organizer-testnet-evidence.cjs');
 const {TestnetLedgerDrift}=require('./organizer-gate-error.cjs');
 const methods=[];
 const keys=[xdr.LedgerKey.fromXDR(accountKey,'base64')];
 const expected=roundEvidenceKeys({...params,wasmHash:'23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2'});
 await assert.rejects(()=>readOfficialPlanningEvidence({round,assetIssuer:issuer,accounts:[issuer]},keys,{
  clock:()=>2_005_000,fetchImpl:async(url,options)=>{
   assert.equal(url,'https://soroban-testnet.stellar.org');
   const req=JSON.parse(options.body);methods.push(req.method);
   if(req.method==='getLedgerEntries')assert.deepEqual(req.params.keys,expected);
   return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result:req.method==='getNetwork'?{passphrase:Networks.TESTNET}:
    req.method==='getLatestLedger'?hdr:{latestLedger:102,entries:[]}})};
  },
 }),TestnetLedgerDrift);
 assert.deepEqual(methods,['getNetwork','getLatestLedger','getLedgerEntries']);
});
