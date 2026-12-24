'use strict';

// Wired only by createApp's explicit local QA injection; startup has no flag.
// Only public unsigned data is kept in this short-lived process-local map.
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {Networks}=require('@stellar/stellar-sdk');
const {exactIntent,checkedHead}=require('./native-wallet-approval.cjs');
const {deploymentId}=require('./organizer-testnet-identity.cjs');
const {policyDigest}=require('./organizer-testnet-plan.cjs');
const files=['organizer-asset.cjs','organizer-testnet-identity.cjs','native-wallet-approval.cjs',
 'native-organizer-approval-control.cjs'];
const fixtureSource=()=>fs.readFileSync(path.join(__dirname,'native-organizer-approval-qa.js'),'utf8');
function asset(route){
 if(route==='/organizer/native-qa-stellar.js'){
  const file=path.join(path.dirname(require.resolve('@stellar/stellar-sdk')),'../../dist/stellar-sdk.min.js');
  return fs.readFileSync(file);
 }
 if(route!=='/organizer/native-qa-approval.js')throw Error();
 const factories=files.map(name=>JSON.stringify('./'+name)+':function(require,module,exports){\n'+
  fs.readFileSync(path.join(__dirname,name),'utf8')+'\n}').join(',\n');
 return "'use strict';\n(()=>{\nconst factories={"+factories+"};\n"+
  "const modules=Object.create(null);const load=name=>{\n"+
  "if(name==='@stellar/stellar-sdk')return window.StellarSdk;\n"+
  "if(!Object.hasOwn(factories,name))throw Error('Unexpected fixture module');\n"+
  "if(modules[name])return modules[name].exports;\n"+
  "const m={exports:{}};modules[name]=m;factories[name](load,m,m.exports);return m.exports;};\n"+
  fixtureSource()+"\n})();";
}
function createApprovalQa({readFreshHead,clock=Date.now}={}){
 if(typeof readFreshHead!=='function'||typeof clock!=='function')throw new TypeError('An isolated QA head fixture is required.');
 const sessions=new Map();
 function issue({envelope,capStroops,readiness,phase,sponsor,saltHex,total,policy}){
  if(typeof capStroops!=='string'||!/^[1-9][0-9]{0,18}$/.test(capStroops))throw Error();
  const pinned=exactIntent(envelope,BigInt(capStroops));
  if(pinned.phase!==phase||pinned.source!==sponsor||pinned.round!==deploymentId(sponsor,saltHex)||
     envelope.poolBaseUnits!==String(total)||envelope.policyDigest!==policyDigest(policy)||!Number.isSafeInteger(readiness?.ledger)||
     readiness.ledger<pinned.ledger||readiness.ledger>=pinned.expiresBeforeLedger)throw Error();
  const now=clock();
  const until=Math.min(now+90_000,pinned.expiresAt);
  if(until<=now)throw Error();
  for(const [k,v] of sessions)if(v.until<=now)sessions.delete(k);
  if(sessions.size>=64)sessions.delete(sessions.keys().next().value);
  const session=randomBytes(24).toString('hex');
  // Never serialize arbitrary planner fields into the page, even in QA.
  const publicEnvelope=Object.freeze({status:'unsigned-envelope-only',network:'Stellar Testnet',
   source:pinned.source,phase:pinned.phase,round:pinned.round,asset:policy.asset,issuer:'',
   poolBaseUnits:String(total),policyDigest:envelope.policyDigest,ledger:pinned.ledger,
   expiresBeforeLedger:pinned.expiresBeforeLedger,expires:new Date(pinned.expiresAt).toISOString(),
   sequence:pinned.sequence,feeStroops:pinned.feeStroops,hash:pinned.hash,xdr:pinned.xdr});
  sessions.set(session,{envelope:publicEnvelope,pinned,until,firstLedger:readiness.ledger,reads:0});
  return Object.freeze({session,envelope:publicEnvelope,capStroops});
 }
 async function observe(session){
  const entry=/^[a-f0-9]{48}$/.test(session??'')?sessions.get(session):undefined;
  if(!entry||entry.until<=clock()||entry.busy||entry.reads>=2)throw Error();
  entry.busy=true;
  const readIndex=++entry.reads;
  try{
   const raw=await readFreshHead({source:entry.pinned.source,envelope:entry.envelope,readIndex});
   if(sessions.get(session)!==entry||entry.until<=clock()||raw?.ledger<entry.firstLedger)throw Error();
   const h=checkedHead(raw,entry.pinned,entry.previous,clock);
   entry.previous=h;
   return {network:Networks.TESTNET,source:entry.pinned.source,sequence:raw.sequence,
    ledger:h.ledger,hash:h.hash,closedAt:h.closedAt};
  }catch(e){sessions.delete(session);throw e;}
  finally{entry.busy=false;if(readIndex>=2)sessions.delete(session);}
 }
 return {asset,issue,observe};
}
module.exports={createApprovalQa};
