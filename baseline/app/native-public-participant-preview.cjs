'use strict';

const {startNativePublicParticipantPreview}=require('./native-participant-fixture-desk.cjs');
if(require.main===module)startNativePublicParticipantPreview({participantPublicOrigin:process.env.ROUND_PUBLIC_PARTICIPANT_ORIGIN}).then(
 desk=>console.log(desk.origin===desk.loopbackOrigin?'RoundClose local public-entry preview: '+desk.url:
  'RoundClose participant backend listening locally at '+desk.loopbackOrigin+' for configured HTTPS origin '+desk.origin+'; no HTTPS ingress was started.'),
 ()=>{console.error('Could not start the local participant preview. Nothing was signed or sent.');process.exitCode=1;}
);
