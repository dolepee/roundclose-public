'use strict';

const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {parseNativeParticipantLocator}=require('./native-participant-locator.cjs');
const PARTICIPANT_PATH='/participant/native-testnet';
const FIXTURE_PATH='/participant/native-fixture';
const PREFIX='#round-v1=';
const COMPACT=/^(live|fixture)\.(C[A-Z2-7]{55})\.([a-f0-9]{64})\.([1-9]\d{0,9})\.([a-f0-9]{64})\.([1-9]\d{0,9})$/;
const provenance=fixture=>fixture?'synthetic-fixture':'stellar-testnet-receipt';

function compactFor(locator,fixture){
 const {round,deploy,fund}=parseNativeParticipantLocator(locator,{expectedProvenance:provenance(fixture)});
 return [fixture?'fixture':'live',round,deploy.hash,deploy.ledger,fund.hash,fund.ledger].join('.');
}
function locatorFromCompact(raw,fixture){
 const match=typeof raw==='string'&&raw.length<=220&&COMPACT.exec(raw);
 if(!match||match[1]!== (fixture?'fixture':'live'))throw Error('Invalid RoundClose link.');
 const [,mode,round,deployHash,deployLedger,fundHash,fundLedger]=match;
 const candidate=JSON.stringify({schema:'roundclose/native-participant-locator/v1',network:'Stellar Testnet',provenance:provenance(fixture),
  round,assetContract:NATIVE_TESTNET_XLM.sac,deploy:{hash:deployHash,ledger:Number(deployLedger)},fund:{hash:fundHash,ledger:Number(fundLedger)}});
 return JSON.stringify(parseNativeParticipantLocator(candidate,{expectedProvenance:provenance(fixture)}));
}
function pathFor(locator,fixture){
 return (fixture?FIXTURE_PATH:PARTICIPANT_PATH)+PREFIX+compactFor(locator,fixture);
}
function localShareUrl(locator,fixture,origin){
 if(!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)||Number(origin.split(':').at(-1))>65535)throw Error('Use a loopback origin.');
 return origin+pathFor(locator,fixture);
}
// Trusted startup configuration, never derived from request headers or form data.
function canonicalParticipantOrigin(value){
 const invalid=()=>{throw new TypeError('Use a canonical HTTPS participant origin without credentials, path, query, hash, or trailing slash.');};
 if(typeof value!=='string'||value.length>260||!value.startsWith('https://'))invalid();
 let url;
 try{url=new URL(value);}catch{invalid();}
 if(url.protocol!=='https:'||url.origin!==value||url.pathname!=='/'||url.port==='0'||url.username||url.password||url.search||url.hash||
   !url.hostname.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
  invalid();
 return url.origin;
}
function publicShareUrl(locator,fixture,value){
 return canonicalParticipantOrigin(value)+pathFor(locator,fixture);
}
const SAMPLE_LOCATOR=JSON.stringify({
 schema:'roundclose/native-participant-locator/v1',network:'Stellar Testnet',provenance:'stellar-testnet-receipt',
 round:'CCNCRDHMWMHGPBV4XCPSS2ZFE3A6B3WZIDRPD4LZUNHIVFHDUF7J3PF4',
 assetContract:NATIVE_TESTNET_XLM.sac,
 deploy:{hash:'ebc3dba6aaa4dc00407932b11d49cc4fcc7806f69d863d9149c5005338b356a5',ledger:6352754},
 fund:{hash:'5beb9ab73da5debb680e48ddd7559518a1940bb549d590af502394623dba259e',ledger:6352756},
});
const PUBLIC_SAMPLE=Object.freeze({
 path:pathFor(SAMPLE_LOCATOR,false),
 address:'GCWO4IQZD27PUUPGNCWC5FGSDHI2UPA2UVQPYVIJQCF4JOKJYBAPT6ZM',
});
module.exports={PARTICIPANT_PATH,FIXTURE_PATH,localShareUrl,canonicalParticipantOrigin,publicShareUrl,pathFor,compactFor,locatorFromCompact,PUBLIC_SAMPLE};
