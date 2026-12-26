'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),M=require('../app/public-native-round-readonly-HELD.cjs');
const raw=fs.readFileSync(path.join(__dirname,'sbr7q-state-observed-derived.json'));
a.equal(crypto.createHash('sha256').update(raw).digest('hex'),'5a252ce99e4331784866d1eaacf6a5e7b717ba58177609b18f0dc6591c3eeebf');
const f=JSON.parse(raw),run=x=>M.project({round:x.round,batchRaw:JSON.stringify(x.batch),horizonRaw:JSON.stringify(x.horizon),checkpointRaw:JSON.stringify(x.checkpoint),clock:x.clock});
test('canonical historical funded round projection has actual remaining native balance, no fresh or receipt eligibility claim',()=>{const v=run(f);a.equal(v.ledger,6440875);a.equal(v.paid,'8000000');a.equal(v.refunded,'0');a.equal(v.remaining,'1000000');a.equal(v.nativeBalance,'1000000');a.equal(v.closed,false);a.equal(v.receiptProvenanceVerified,false);a.equal(v.maySign,false);a.equal(v.maySend,false);});
test('bounded exact state projection rejects malformed identity, stale header, missing/duplicate/foreign entries, tampered canonical bytes',()=>{
 const edits=[x=>x.round='invalid',x=>x.clock+=36000,x=>x.horizon.hash='0'.repeat(64),x=>x.checkpoint.result.ledgers[0].hash='0'.repeat(64),x=>x.batch.result.entries.pop(),x=>x.batch.result.entries.push(x.batch.result.entries[0]),x=>x.batch.result.entries[0].key='AAAA',x=>x.batch.result.entries[0].xdr+='=',x=>x.batch.result.entries[0].liveUntilLedgerSeq=x.batch.result.latestLedger-1];
 for(const edit of edits){let c=structuredClone(f);edit(c);a.throws(()=>run(c));}
});
test('actual reader hard-off before any network; generic source no action authority',async()=>{const old=global.fetch;let n=0;global.fetch=()=>{n++;throw Error('NO NETWORK')};try{await a.rejects(()=>M.open(f.round),/held/);a.equal(n,0);}finally{global.fetch=old;}});
