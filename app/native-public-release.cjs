'use strict';
// Public participant candidate launcher, disabled until a separate reviewed release.
const {startHeldOfficialPublicCap66Desk}=require('./native-public-cap66-desk.cjs');
async function main(){
 if(process.argv.length===2){const port=process.env.PORT===undefined?0:Number(process.env.PORT);if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid port');return startHeldOfficialPublicCap66Desk({port,participantPublicOrigin:process.env.ROUND_PUBLIC_PARTICIPANT_ORIGIN});}
 if(process.argv.length!==3||!['--fixture','--product-fixture','--combined-fixture'].includes(process.argv[2]))throw Error('Unsupported launch mode');
 require('../qa/Loopback-Only.cjs');const {start}=require('./native-public-release-fixture.cjs');
 return start({productFixture:process.argv[2]!=='--fixture',walletFixture:process.argv[2]==='--combined-fixture'});
}
if(require.main===module)main().then(d=>console.log('RoundClose local synthetic fixture: '+d.origin),()=>{console.error('RoundClose production release held. No server started.');process.exitCode=71});
