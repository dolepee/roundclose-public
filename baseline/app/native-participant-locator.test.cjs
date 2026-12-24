'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {currentRoundFixture}=require('./native-current-round-fixture.cjs');
const {recoverNativeOrganizerReceipt}=require('./native-organizer-receipt-recovery.cjs');
const {saveNativePhaseReference,bindNativePhasePair}=require('./native-current-round-desk.cjs');
const {createNativeParticipantFixtureLocator,parseNativeParticipantLocator}=require('./native-participant-locator.cjs');

async function scenario(){
 const f=await currentRoundFixture();
 const refs={};
 for(const phase of ['deploy','fund']){
  const checkpoint=JSON.parse(f.checkpoints[phase]),result=await recoverNativeOrganizerReceipt({
   envelope:checkpoint.envelope,expectedHash:checkpoint.expectedHash,feeCapStroops:phase==='deploy'?f.config.deployFeeCap:1_000_000n,reader:f.config.reader});
  refs[phase]=saveNativePhaseReference({checkpoint,result,fixture:true});
 }
 return {f,packet:bindNativePhasePair(refs.deploy,refs.fund,true)};
}
test('new participant handoff uses actually verified paired native fixtures, is portable, and carries no draft, names or claimed role',async()=>{
 const {f,packet}=await scenario();
 const issue=createNativeParticipantFixtureLocator({readFunding:f.config.readCurrentRound});
 const raw=await issue(packet);
 const loc=parseNativeParticipantLocator(raw,{expectedProvenance:'synthetic-fixture'});
 a.deepEqual(Object.keys(loc),['schema','network','provenance','round','assetContract','deploy','fund']);
 a.equal(loc.round,f.r.round);
 a.equal(loc.deploy.hash,f.expected.deploy);a.equal(loc.fund.hash,f.expected.fund);
 a.equal(loc.provenance,'synthetic-fixture');a.equal(Object.isFrozen(loc.fund),true);a.ok(raw.length<500);
 for(const secretOrRoster of [f.r.fields.title,'Cleared team','Disputed team',f.r.sponsor,f.r.fields.reviewer1,
  'currentLedger','verifiedAt','fundedStroops','balance','signature','xdr','token','role','draft'])
  a.ok(!raw.includes(secretOrRoster),secretOrRoster);
 a.deepEqual(f.sims,[121]);
 f.mode('advanced');
 a.equal(await issue(packet),raw,'changing current balance does not turn a locator into stale proof');
 a.deepEqual(f.sims,[121,122]);
});
test('old success and unsafe read outcomes produce no participant locator',async()=>{
 const {f,packet}=await scenario();
 const issue=createNativeParticipantFixtureLocator({readFunding:f.config.readCurrentRound});
 f.calls.splice(0);
 await a.rejects(issue('{"schema":"roundclose/organizer-draft/v1"}'));
 a.deepEqual(f.calls,[]);
 for(const mode of ['missing','pruned','stale','unfunded','policy','accounting']){
  f.mode(mode);await a.rejects(issue(packet),mode);
 }
 const receiptOnly=createNativeParticipantFixtureLocator({readFunding:async()=>({status:'receipt-confirmed'})});
 await a.rejects(receiptOnly(packet),/No exact/);
 f.mode('exact');
 const checked=await f.config.readCurrentRound(packet);
 for(const edit of [
  p=>{p.currentLedger=0;},p=>{p.fund.ledger++;},p=>{p.remainingCommittedStroops='9000001';},
  p=>{p.source='Not organizer';},p=>{p.fundedStroops='42';},p=>{p.round=p.asset.sac;},
 ]) {
  const result=structuredClone(checked);edit(result.funding);
  await a.rejects(createNativeParticipantFixtureLocator({readFunding:async()=>result})(packet),/No exact/);
 }
});
test('recipient-side parser refuses fixture/live mismatch, unsupported networks, duplicate receipts and private extras',async()=>{
 const {f,packet}=await scenario(),raw=await createNativeParticipantFixtureLocator({readFunding:f.config.readCurrentRound})(packet);
 const loc=JSON.parse(raw);const parse=v=>parseNativeParticipantLocator(v,{expectedProvenance:'synthetic-fixture'});
 a.throws(()=>parseNativeParticipantLocator(raw));
 for(const tweak of [
  {draft:f.draft},{reviewer:f.r.fields.reviewer1},{signingRequest:'synthetic'}, {network:'Mainnet'}, {round:loc.assetContract},
  {assetContract:loc.round},{fund:loc.deploy},{fund:{...loc.fund,ledger:loc.deploy.ledger-1}},
  {fund:{...loc.fund,ledger:'116'}},{fund:{...loc.fund,privateLabel:'personal'}},
 ]) a.throws(()=>parse(JSON.stringify({...loc,...tweak})),/No exact/);
 a.throws(()=>parse('x'.repeat(2400)),/No exact/);
});

test('only a fixture producer exists, and absent or opposite read provenance is never silently assumed',async()=>{
 const {f,packet}=await scenario();
 const mod=require('./native-participant-locator.cjs');
 a.equal(Object.hasOwn(mod,'createNativeParticipantLocator'),false);
 a.throws(()=>createNativeParticipantFixtureLocator({readFunding:f.config.readCurrentRound,fixture:false}),/explicit isolated/);
 const raw=await createNativeParticipantFixtureLocator({readFunding:f.config.readCurrentRound})(packet);
 a.throws(()=>parseNativeParticipantLocator(raw),/No exact/);
 a.throws(()=>parseNativeParticipantLocator(raw,{expectedProvenance:'stellar-testnet-receipt'}),/No exact/);
 a.equal(parseNativeParticipantLocator(raw,{expectedProvenance:'synthetic-fixture'}).provenance,'synthetic-fixture');
});
