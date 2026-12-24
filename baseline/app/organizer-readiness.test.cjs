'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Address,Asset,Contract,Networks,StrKey,xdr}=require('@stellar/stellar-sdk');
const {readPlanningLedger,safetyAccount,lineAvailability,deployFeeCapFromSetting}=require('./organizer-readiness.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const a=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const sponsor=g(20), issuer=g(21), reviewers=[g(22),g(23),g(24)], recipients=[g(25),g(26)];
const asset=new Asset('RCUSD',issuer).contractId(Networks.TESTNET), round=a(27), wasmHash='dd'.repeat(32), ledgerHash='ef'.repeat(32);
const proof={network:Networks.TESTNET,asset,assetKind:'stellar-asset-contract',round,ledger:101,ledgerHash,codeHash:wasmHash};
const p={phase:'fund',round,sponsor,issuer,reviewers,recipients,asset,wasmHash};
const op=new Contract(round).call('fund');
function f(mutate){
 const state={baseReserve:500000,latest:101,minResourceFee:'1234',readinessLedger:101,trustFlags:1,
  reserveBalance:4_500_000n,lastModified:100,restorePreamble:undefined,maxEntryTtl:150000,balance:10_000_000n};
 if(mutate)mutate(state);
 return {
  getLedgerEntries:async (...keys)=>({latestLedger:state.latest,entries:keys.flatMap(key=>{
   const type=key.type, configSetting={type:'configSettingStateArchival', stateArchivalSettings:{maxEntryTtl:state.maxEntryTtl}};
   let val;
   if(type==='configSetting')val={type,configSetting};
   if(type==='account')val={type,account:{accountId:key.account.accountId,numSubEntries:2,seqNum:11n,balance:state.reserveBalance,ext:{}}};
   if(type==='trustline')val={type,trustLine:{accountId:key.trustLine.accountId,asset:key.trustLine.asset,
    balance:state.balance,limit:30_000_000n,flags:state.trustFlags,ext:{}}};
   return val?[{val,key,lastModifiedLedgerSeq:state.lastModified}]:[];
  })}),
  getLedgers:async()=>({latestLedger:state.latest,ledgers:[{sequence:101,headerXdr:{hash:Buffer.from(ledgerHash,'hex'),header:{ledgerSeq:101,baseReserve:state.baseReserve}}}]}),
  simulateTransaction:async (tx,_leeway,mode)=>{
   assert.equal(mode,'record');assert.equal(tx.fee,'1000');
   assert.equal(tx.source,sponsor);assert.equal(tx.signatures.length,0);assert.equal(tx.sequence,'12');
   assert.equal(tx.operations.length,1);
   assert.equal(Address.fromScAddress(tx.operations[0].func.invokeContract.contractAddress).toString(),round);
   return {latestLedger:state.readinessLedger,minResourceFee:state.minResourceFee,transactionData:{},
    result:{retval:xdr.ScVal.scvU64(xdr.Uint64.fromString('12'))},restorePreamble:state.restorePreamble};
  }};
}
test('official reader derives same-ledger classic eligibility, TTL, spendable funds and receive headroom; it only simulates unsigned',async()=>{
 const s=await readPlanningLedger(f(),p,proof,op);
 assert.equal(s.maxTtl,149999);
 assert.equal(s.accounts[sponsor].feeReady,true);
 assert.equal(s.accounts[sponsor].assetBalance,'10000000');
 assert.equal(s.accounts[recipients[1]].receiveHeadroom,'20000000');
 const uncertified=await readPlanningLedger(f(s=>s.trustFlags=2),p,proof,op);
 assert.equal(uncertified.accounts[sponsor].assetAuthorized,false);
 assert.equal(safetyAccount({balance:8_000_000n,numSubEntries:4,ext:{v1:{liabilities:{selling:1_000_000n},ext:{v2:{numSponsoring:2,numSponsored:1}}}}},500000n),3_500_000n);
 assert.deepEqual(lineAvailability({balance:30n,limit:100n,flags:1,ext:{v1:{liabilities:{buying:8n,selling:3n}}}}),
  {assetAuthorized:true,assetBalance:'27',receiveHeadroom:'62'});
});
test('official preflight refuses cross-ledger, stale TTL, insufficient reserve, restoration, or out-of-cap fee',async()=>{
 for(const [change,error] of [
  [v=>v.latest=102,/advanced/],[v=>v.readinessLedger=102,/simulation/],
  [v=>v.reserveBalance=2_900_000n,/spendable/],[v=>v.minResourceFee='9999999',/above the 0.1 test XLM fund cap/],
  [v=>v.restorePreamble={transactionData:{}},/restoration/],[v=>v.maxEntryTtl=80000,/network storage/i],
  [v=>v.lastModified=102,/future/]
 ])await assert.rejects(()=>readPlanningLedger(f(change),p,proof,op),error);
});


test('default deploy and fixed funding guards accept fee at 0.1 test XLM, refuse one stroop over',async()=>{
 for(const phase of ['deploy','fund']){
  const make=x=>f(s=>{s.minResourceFee=x;});
  const plan=await readPlanningLedger(make('999000'),{...p,phase},proof,op);
  assert.deepEqual(plan.feePolicy,{estimateStroops:'1000000',capStroops:'1000000',estimateXlm:'0.1',capXlm:'0.1'});
  await assert.rejects(()=>readPlanningLedger(make('999001'),{...p,phase},proof,op),new RegExp('0.1000001 test XLM, above the 0.1 test XLM '+phase+' cap'));
 }
});
test('explicit local deploy cap admits the measured RC fee and never raises the fund cap',async()=>{
 const exactLiveResourceFee='32856938'; // Official Lab recorded it; this test is fixture replay, not live.
 const make=n=>f(s=>{s.minResourceFee=exactLiveResourceFee;s.reserveBalance=n;});
 const options={deployFeeCap:deployFeeCapFromSetting('4')};
 await assert.rejects(()=>readPlanningLedger(make(50_000_000n),{...p,phase:'deploy'},proof,op),/above the 0.1 test XLM deploy cap/);
 const plan=await readPlanningLedger(make(50_000_000n),{...p,phase:'deploy'},proof,op,options);
 assert.deepEqual(plan.feePolicy,{estimateStroops:'32857938',capStroops:'40000000',estimateXlm:'3.2857938',capXlm:'4'});
 await assert.rejects(()=>readPlanningLedger(make(50_000_000n),p,proof,op,options),/above the 0.1 test XLM fund cap/);
 const barelyTooLittle=2_000_000n+32_857_938n+1_000_000n-1n;
 await assert.rejects(()=>readPlanningLedger(make(barelyTooLittle),{...p,phase:'deploy'},proof,op,options),/projected 3.2857938 test XLM fee plus 0.1 spendable/);
 await readPlanningLedger(make(barelyTooLittle+1n),{...p,phase:'deploy'},proof,op,options);
 const makeBoundary=x=>f(s=>{s.minResourceFee=x;s.reserveBalance=50_000_000n;});
 await readPlanningLedger(makeBoundary('39999000'),{...p,phase:'deploy'},proof,op,options);
 await assert.rejects(()=>readPlanningLedger(makeBoundary('39999001'),{...p,phase:'deploy'},proof,op,options),/above the 4 test XLM deploy cap/);
});
test('operator cap parsing is exact and rejects malformed or out-of-range settings',async()=>{
 assert.equal(deployFeeCapFromSetting(undefined),1_000_000n);
 assert.equal(deployFeeCapFromSetting('0.1'),1_000_000n);
 assert.equal(deployFeeCapFromSetting('3.2857938'),32_857_938n);
 assert.equal(deployFeeCapFromSetting('5.0000000'),50_000_000n);
 for(const invalid of ['','0.09','0.0999999','5.0000001','6','5e0',' 4','04','+4','4.','4.00000001','4,5',4,null])
  assert.throws(()=>deployFeeCapFromSetting(invalid),/ROUND_TESTNET_DEPLOY_MAX_FEE_XLM/);
 await assert.rejects(()=>readPlanningLedger(f(),{...p,phase:'deploy'},proof,op,{deployFeeCap:50_000_001n}),/local Testnet deployment fee cap is invalid/);
});


const {nativeToScVal}=require('@stellar/stellar-sdk');
const {createOfficialOrganizerReader}=require('./organizer-round-reader.cjs');
const {TestnetLedgerDrift}=require('./organizer-gate-error.cjs');
const {planningLedgerKeys}=require('./organizer-readiness.cjs');
const deployProof={hash:'ab'.repeat(32),ledger:99};
const inspectVal=nativeToScVal([{},{
 funded:false,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0,total_refunded:0,
},[0,0],9_000_000]);
function combinedHarness({advance=0,headerAdvance=0,wrongHeader=false,fee='1234',restore=false,
 businessFailure=false,waitForAll=false,trustFlags=1}={}){
 const calls=[],pauses=[];
 let attempt=0,issued=[];
 const originals=f(state=>{state.trustFlags=trustFlags;});
 const inspect=tx=>Buffer.from(tx.operations[0].func.invokeContract.functionName.bytes).toString()==='inspect';
 const release=()=>{
  if(issued.length===3)issued.splice(0).forEach(resolve=>resolve());
 };
 const barrier=()=>waitForAll?new Promise(resolve=>{issued.push(resolve);release();}):Promise.resolve();
 const api={
  getAccount(){throw Error('Unexpected sponsor reread');},
  getLedgerEntries(){throw Error('Unexpected duplicate readiness read');},
  async getLedgers(args){
   calls.push('header');
   const ledger=100+attempt;
   assert.equal(args.startLedger,ledger);
   await barrier();
   return {latestLedger:ledger+Number(attempt<=headerAdvance),ledgers:[{sequence:ledger,
    headerXdr:{hash:Buffer.from(wrongHeader?'ab'.repeat(32):ledgerHash,'hex'),header:{ledgerSeq:ledger,baseReserve:500000}}}]};
  },
  async simulateTransaction(tx,_,mode){
   const inspectCall=inspect(tx);
   calls.push(inspectCall?'inspect':'fund');
   assert.equal(tx.signatures.length,0);assert.equal(tx.source,sponsor);assert.equal(tx.sequence,'12');
   assert.equal(mode,inspectCall?undefined:'record');
   const ledger=100+attempt;
   await barrier();
   if(!inspectCall&&(typeof businessFailure==='function'?businessFailure(attempt):businessFailure))
    return {latestLedger:ledger,error:'business refusal'};
   return {latestLedger:ledger+Number(!inspectCall&&attempt<=advance),minResourceFee:typeof fee==='function'?fee(attempt):fee,transactionData:{},
    result:{retval:inspectCall?inspectVal:xdr.ScVal.scvU64(xdr.Uint64.fromString('9000000'))},
    restorePreamble:!inspectCall&&(typeof restore==='function'?restore(attempt):restore)?{transactionData:{}}:undefined};
  },
 };
 const reader=createOfficialOrganizerReader(issuer,{api,read(){throw Error('Unexpected second code-proof fetch');},
  readPlanning:async(args,keys)=>{
   attempt++;
   calls.push('combined');
   assert.deepEqual(args,{round,assetIssuer:issuer,accounts:[sponsor,...recipients,...reviewers]});
   assert.deepEqual(keys.map(k=>k.toXDR('base64')),planningLedgerKeys(p).map(k=>k.toXDR('base64')));
   const planningRecord=await originals.getLedgerEntries(...keys);planningRecord.latestLedger=100+attempt;
   return {...proof,ledger:100+attempt,roundObservation:'live-pinned-instance',observedAccounts:[{account:sponsor,active:true}],planningRecord};
  },wait:async ms=>{pauses.push(ms);},
 });
 return {...reader,calls,pauses};
}
test('funding reads use one combined proof and sequence, with both independent unsigned simulations and header in parallel',{timeout:2000},async()=>{
 const h=combinedHarness({waitForAll:true});
 const s=await h.readSnapshot(p,{operation:op,deploy:deployProof});
 assert.deepEqual(h.calls,['combined','header','fund','inspect']);
 assert.deepEqual(h.pauses,[]);
 assert.equal(s.ledger,101);assert.equal(s.round.state.funded,false);
 assert.equal(s.round.deployReceipt.ledger,99);assert.equal(s.round.policy===undefined,false);
 assert.equal(String(s.round.pool),'9000000');
});
test('forward drift refreshes the entire combined snapshot and retries only four times',async()=>{
 const h=combinedHarness({advance:1});
 const s=await h.readSnapshot(p,{operation:op,deploy:deployProof});
 assert.equal(s.ledger,102);
 assert.equal(h.calls.filter(c=>c==='combined').length,2);
 assert.equal(h.pauses.length,1);
 const capped=combinedHarness({advance:99});
 await assert.rejects(()=>capped.readSnapshot(p,{operation:op,deploy:deployProof}),TestnetLedgerDrift);
 assert.equal(capped.calls.filter(c=>c==='combined').length,4);assert.equal(capped.pauses.length,3);
});
test('receipt, wrong header hash, restoration, business failure and cap refusals cannot become successful on retry',async()=>{
 const missing=combinedHarness();
 await assert.rejects(()=>missing.readSnapshot(p,{operation:op}),/exact verified deployment receipt/);
 assert.deepEqual(missing.calls,[]);
 const future=combinedHarness();
 await assert.rejects(()=>future.readSnapshot(p,{operation:op,deploy:{...deployProof,ledger:999}}),/unfunded state do not agree/);
 assert.deepEqual(future.calls,['combined']);
 for(const [states,m] of [
  [{wrongHeader:true},/base reserve was not verified/],
  [{restore:true,advance:99},/restoration/],
  [{businessFailure:true},/restoration/],
  [{fee:'999001'},/above the 0.1 test XLM fund cap/],
 ]){
  const h=combinedHarness(states);
  await assert.rejects(()=>h.readSnapshot(p,{operation:op,deploy:deployProof}),m);
  assert.equal(h.calls.filter(x=>x==='combined').length,1);
  assert.equal(h.pauses.length,0);
 }
});


test('a newer concurrent header cannot mask firm denial, restoration or the funding fee cap',async()=>{
 for(const [states,message] of [
  [{businessFailure:n=>n===1},/simulation did not pass/],
  [{restore:n=>n===1},/restoration/],
  [{fee:n=>n===1?'999001':'1234'},/0.1000001 test XLM, above the 0.1 test XLM fund cap/],
 ]){
  // The next attempt would otherwise pass. Assert we never make it.
  const h=combinedHarness({headerAdvance:1,...states});
  await assert.rejects(()=>h.readSnapshot(p,{operation:op,deploy:deployProof}),
   e=>!(e instanceof TestnetLedgerDrift)&&message.test(e.message));
  assert.deepEqual(h.calls,['combined','header','fund','inspect']);
  assert.deepEqual(h.pauses,[]);
 }
 const unauthorized=combinedHarness({headerAdvance:1,trustFlags:2});
 await assert.rejects(()=>unauthorized.readSnapshot(p,{operation:op,deploy:deployProof}),/trustlines must be authorized/);
 assert.deepEqual(unauthorized.calls,['combined']);
 assert.deepEqual(unauthorized.pauses,[]);
 const h=combinedHarness({headerAdvance:1});
 assert.equal((await h.readSnapshot(p,{operation:op,deploy:deployProof})).ledger,102);
 assert.equal(h.calls.filter(x=>x==='combined').length,2);
});
