'use strict';
const {startNativeParticipantTestnetDesk}=require('./native-participant-fixture-desk.cjs');
if(require.main===module)startNativeParticipantTestnetDesk().then(
 desk=>console.log('RoundClose Stellar Testnet participant check: '+desk.url),
 ()=>{console.error('The loopback participant desk could not be opened. Nothing was signed or sent.');process.exitCode=1;}
);
