'use strict';

const {participantFixture}=require('./native-participant-flow-fixture.cjs');
const {recoverNativeOrganizerReceipt}=require('./native-organizer-receipt-recovery.cjs');
const {saveNativePhaseReference,NATIVE_CURRENT_ROUND_ROUTE}=require('./native-current-round-desk.cjs');
const {startNativeRoundSharingFixtureDesk}=require('./native-participant-fixture-desk.cjs');

async function verifiedReferences(f){
 const refs={};
 for(const phase of ['deploy','fund']){
  const checkpoint=JSON.parse(f.checkpoints[phase]);
  const result=await recoverNativeOrganizerReceipt({envelope:checkpoint.envelope,expectedHash:checkpoint.expectedHash,
   feeCapStroops:phase==='deploy'?f.config.deployFeeCap:1_000_000n,reader:f.config.reader});
  refs[phase+'Reference']=saveNativePhaseReference({checkpoint,result,fixture:true});
 }
 return refs;
}
async function shareFixture(){
 const {f,locator,recipient,reviewer}=await participantFixture();
 const refs=await verifiedReferences(f);
 const desk=await startNativeRoundSharingFixtureDesk({reader:f.participantReader,readOrganizer:f.config.readCurrentRound});
 f.calls.splice(0);
 return {f,locator,recipient,reviewer,refs,desk,organizer:desk.origin+NATIVE_CURRENT_ROUND_ROUTE};
}
module.exports={shareFixture,verifiedReferences};
