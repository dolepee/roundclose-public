'use strict';

// A locator is public routing data, not proof. The receiving reader must
// verify both receipts and a fresh pinned state before showing a result.
const {StrKey}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {nativeReceiptBinding}=require('./native-round-read.cjs');
const SCHEMA='roundclose/native-participant-locator/v1';
const MAX_BYTES=1200;
const HEX=/^[a-f0-9]{64}$/;
const INTEGER=/^(0|[1-9][0-9]{0,18})$/;
const ledger=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const contract=v=>typeof v==='string'&&StrKey.isValidContract(v)&&v!==NATIVE_TESTNET_XLM.sac;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const ref=v=>exact(v,['hash','ledger'])&&typeof v.hash==='string'&&HEX.test(v.hash)&&ledger(v.ledger);
const FIXTURE='synthetic-fixture',LIVE='stellar-testnet-receipt';
const stop=()=>{throw new Error('No exact native participant locator was verified.');};
const same=(x,y)=>ref(x)&&x.hash===y.hash&&x.ledger===y.ledger;

function parseNativeParticipantLocator(raw,{expectedProvenance}={}){
 if(![FIXTURE,LIVE].includes(expectedProvenance)||typeof raw!=='string'||!raw.length||Buffer.byteLength(raw,'utf8')>MAX_BYTES)stop();
 let x;
 try{x=JSON.parse(raw);}catch{stop();}
 if(!exact(x,['schema','network','provenance','round','assetContract','deploy','fund'])||
    x.schema!==SCHEMA||x.network!=='Stellar Testnet'||x.provenance!==expectedProvenance||
    !contract(x.round)||x.assetContract!==NATIVE_TESTNET_XLM.sac||!ref(x.deploy)||!ref(x.fund)||
    x.deploy.hash===x.fund.hash||x.deploy.ledger>x.fund.ledger)stop();
 return Object.freeze({schema:SCHEMA,network:'Stellar Testnet',provenance:x.provenance,round:x.round,assetContract:x.assetContract,
  deploy:Object.freeze({hash:x.deploy.hash,ledger:x.deploy.ledger}),fund:Object.freeze({hash:x.fund.hash,ledger:x.fund.ledger})});
}

function createNativeParticipantFixtureLocator(options){
 if(!exact(options,['readFunding'])||typeof options.readFunding!=='function')
  throw new TypeError('Use an explicit isolated native funding fixture.');
 const {readFunding}=options;
 return async rawPacket=>{
  nativeReceiptBinding(rawPacket); // Reject malformed saved evidence without a read.
  return fromCheckedFunding(rawPacket,await readFunding(rawPacket),FIXTURE);
 };
}

// Both locator types contain only public identifiers. Production issuer
// calls this after the independent official funding check already completed.
function fromCheckedFunding(rawPacket,checked,provenance){
  const b=nativeReceiptBinding(rawPacket),p=checked?.funding;
  if(checked?.kind!=='native-funding-read-only'||p?.round!==b.round||p.source!==b.source||
     !Object.entries(NATIVE_TESTNET_XLM).every(([k,v])=>p.asset?.[k]===v)||
     !same(p.deploy,b.deploy)||!same(p.fund,b.fund)||!ledger(p.currentLedger)||p.currentLedger<b.fund.ledger||
     p.fundedStroops!==b.pool||typeof p.remainingCommittedStroops!=='string'||
     !INTEGER.test(p.remainingCommittedStroops)||BigInt(p.remainingCommittedStroops)>BigInt(b.pool))stop();
  const raw=JSON.stringify({schema:SCHEMA,network:'Stellar Testnet',provenance,round:b.round,
   assetContract:NATIVE_TESTNET_XLM.sac,deploy:{hash:b.deploy.hash,ledger:b.deploy.ledger},fund:{hash:b.fund.hash,ledger:b.fund.ledger}});
  parseNativeParticipantLocator(raw,{expectedProvenance:provenance});
  return raw; // No draft, names, roster, amounts, proof status, signature, or temporary handle.
}
const liveParticipantLocator=(packet,checked)=>fromCheckedFunding(packet,checked,LIVE);
module.exports={createNativeParticipantFixtureLocator,parseNativeParticipantLocator,liveParticipantLocator};
