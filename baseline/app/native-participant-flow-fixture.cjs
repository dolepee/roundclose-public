'use strict';

const {currentRoundFixture}=require('./native-current-round-fixture.cjs');
const {recoverNativeOrganizerReceipt}=require('./native-organizer-receipt-recovery.cjs');
const {saveNativePhaseReference,bindNativePhasePair}=require('./native-current-round-desk.cjs');
const {createNativeParticipantFixtureLocator}=require('./native-participant-locator.cjs');

async function participantFixture(){
 const f=await currentRoundFixture(),refs={};
 for(const phase of ['deploy','fund']){
  const checkpoint=JSON.parse(f.checkpoints[phase]);
  const result=await recoverNativeOrganizerReceipt({envelope:checkpoint.envelope,expectedHash:checkpoint.expectedHash,
   feeCapStroops:phase==='deploy'?f.config.deployFeeCap:1_000_000n,reader:f.config.reader});
  refs[phase]=saveNativePhaseReference({checkpoint,result,fixture:true});
 }
 const locator=await createNativeParticipantFixtureLocator({readFunding:f.config.readCurrentRound})(bindNativePhasePair(refs.deploy,refs.fund,true));
 f.calls.splice(0);f.sims.splice(0);f.inspections.splice(0);
 return {locator,f,reviewer:f.r.fields.reviewer1,recipient:f.r.fields.csv.split('\n')[1].split(',')[1]};
}
module.exports={participantFixture};

if(require.main===module){
 const {startNativeParticipantFixtureDesk}=require('./native-participant-fixture-desk.cjs');
 participantFixture().then(async({locator,f,reviewer,recipient})=>{
  const desk=await startNativeParticipantFixtureDesk(f.participantReader);
  // These are public identifiers for the local synthetic fixture only.
  console.log(JSON.stringify({url:desk.url,locator,reviewer,recipient},null,2));
 }).catch(()=>{
  console.error('The standalone participant fixture could not be started. No live action was taken.');
  process.exitCode=1;
 });
}
