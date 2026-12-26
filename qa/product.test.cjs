'use strict';
const a=require('node:assert/strict'),{test}=require('node:test');
const {DEFAULT,buildDraft,reduce,accounting}=require('../app/product-model.cjs');
const {readEvidence,validateOrdinary,validateLegacy}=require('../app/product-evidence.cjs');
const {start}=require('../app/native-public-release-fixture.cjs');
const {spawnSync}=require('node:child_process');
const {StrKey}=require('@stellar/stellar-sdk');
const copy=structuredClone, fund=()=>reduce(buildDraft(),'fund'), action=(m,...steps)=>steps.reduce((s,[op,i])=>reduce(s,op,i),m);
test('original organizer validates draft, cap, precision and redistribution capacity',()=>{
 let d=buildDraft();a.equal(d.pool,9000000000n);a.equal(d.policy.dispute,2);a.equal(d.bonuses.reduce((x,y)=>x+y),2000000000n);
 for(const fields of [{cap:'600',a:'600',b:'600',c:'200'},{a:'1.00000001'},{held:'3'},{title:'S'+'A'.repeat(55)}])a.throws(()=>buildDraft({...DEFAULT,...fields}));
 a.equal(buildDraft({...DEFAULT,held:'1'}).policy.dispute,1);
});
test('fund exactly once; clear claim independent of review; duplicate fails',()=>{
 let d=buildDraft();a.throws(()=>reduce(d,'claim-base',0));d=reduce(d,'fund');a.throws(()=>reduce(d,'fund'));a.throws(()=>reduce(d,'claim-base',2));
 d=reduce(d,'claim-base',0);a.equal(accounting(d).paid,6000000000n);a.equal(d.state.decision,'Pending');a.throws(()=>reduce(d,'claim-base',0));a.throws(()=>reduce(d,'claim-tranche',2));
});
test('distinct two-vote approval, vote is not payout, held claim exact',()=>{
 let d=action(fund(),['claim-base',0],['approve',0]);a.equal(d.state.decision,'Pending');a.throws(()=>reduce(d,'claim-tranche',2));a.throws(()=>reduce(d,'reject',0));
 d=reduce(d,'approve',1);a.equal(d.state.decision,'Approved');a.equal(accounting(d).paid,6000000000n);
 a.throws(()=>reduce(d,'approve',2));a.throws(()=>reduce(d,'claim-tranche',0));d=reduce(d,'claim-tranche',2);a.equal(accounting(d).paid,8000000000n);a.throws(()=>reduce(d,'claim-tranche',2));
 d=action(d,['claim-passed'],['close']);a.equal(accounting(d).refunded,1000000000n);a.equal(accounting(d).remaining,0n);a.throws(()=>reduce(d,'close'));
});
test('rejection activates capped bonuses only, clear baselines unchanged',()=>{
 let d=action(fund(),['reject',0],['reject',1]);const q=accounting(d);a.equal(q.status,'Rejected');a.equal(q.bonus[0],1000000000n);a.equal(q.bonus[1],1000000000n);
 a.throws(()=>reduce(d,'claim-tranche',2));d=action(d,['claim-base',0],['claim-tranche',0],['claim-base',1],['claim-tranche',1]);
 a.equal(accounting(d).paid,9000000000n);a.equal(accounting(d).remaining,0n);
});
test('split vote and timeout return only held; clear claim remains open',()=>{
 let d=action(fund(),['approve',0],['reject',1]);a.throws(()=>reduce(d,'expire'));a.throws(()=>reduce(d,'close'));
 d=action(d,['decision-passed'],['expire']);a.equal(accounting(d).refunded,2000000000n);a.throws(()=>reduce(d,'approve',2));a.throws(()=>reduce(d,'claim-tranche',2));
 d=action(d,['claim-base',0],['claim-base',1],['claim-passed'],['close']);a.equal(accounting(d).paid,7000000000n);a.equal(accounting(d).refunded,2000000000n);
});
test('claim cutoff and direct close with pending decision, no extra money',()=>{
 let d=action(fund(),['claim-base',0],['claim-passed']);a.throws(()=>reduce(d,'claim-base',1));a.throws(()=>reduce(d,'approve',0));
 d=reduce(d,'close');a.equal(accounting(d).status,'Expired');a.equal(accounting(d).paid,6000000000n);a.equal(accounting(d).refunded,3000000000n);a.equal(accounting(d).remaining,0n);
});
test('recorded evidence exact prior and recent, no promoted unproved votes',()=>{
 const {old,recent}=readEvidence();a.equal(old.recordedReceipts.length,4);a.equal(recent.verifiedVotes.length,0);a.equal(recent.verifiedHeldClaim,null);
 a.throws(()=>validateOrdinary({...recent,reviewerVoteReceiptsVerified:true}));a.throws(()=>validateOrdinary({...recent,verifiedHeldClaim:{hash:'5'.repeat(64)},heldPayoutReceiptVerified:true}));
 a.throws(()=>validateLegacy({...old,verifiedStateAsOfRecordedLedger:{...old.verifiedStateAsOfRecordedLedger,approvalCount:1}}));
 a.throws(()=>validateLegacy({...old,recordedReceipts:old.recordedReceipts.map((r,i)=>i===0?{...r,publicReceiptUrl:'http://evil.test'}:r)}));
});
test('future verified receipt projection uses distinct ordered reviewers, exact amount and cutoff',()=>{
 const r=readEvidence().recent,actor=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
 const votes=[0,1].map((_,i)=>({round:r.round,role:['Reviewer A','Reviewer B'][i],action:'approve',publicActor:actor(i+1),independentlyVerified:true,hash:(i?'b':'a').repeat(64),ledger:r.verificationLedger+1+i,applicationOrder:1}));
 const claim={round:r.round,action:'claim_tranche',publicRecipient:actor(4),independentlyVerified:true,hash:'c'.repeat(64),ledger:r.verificationLedger+3,applicationOrder:1,amountStroops:'2000000'};
 const candidate={...r,verifiedVotes:votes,reviewerVoteReceiptsVerified:true,verifiedHeldClaim:claim,heldPayoutReceiptVerified:true,verificationLedger:r.verificationLedger+3};
 a.equal(validateOrdinary(candidate).verifiedHeldClaim.amountStroops,'2000000');
 for(const mod of [{verifiedVotes:[votes[0],{...votes[1],publicActor:votes[0].publicActor}]},{verifiedVotes:[votes[0],{...votes[1],ledger:r.decisionEnd+1}]},{verifiedHeldClaim:{...claim,amountStroops:'2000001'}},{verifiedHeldClaim:{...claim,hash:votes[1].hash}},{verifiedHeldClaim:{...claim,round:actor(5)}},{verifiedHeldClaim:{...claim,ledger:claim.ledger-2}}])a.throws(()=>validateOrdinary({...candidate,...mod}));
});
test('product fixture routes, origin + per-session CSRF, replay and old routes remain held',async()=>{
 const server=await start({productFixture:true});
 try{
 const origin=server.origin;let res=await fetch(origin+'/workspace');a.equal(res.status,200);let cookie=res.headers.get('set-cookie').split(';')[0],html=await res.text();
 const csrf=()=>html.match(/name="csrf" value="([a-f0-9]{48})"/)[1];const c=csrf();
 const post=(fields,originHeader=origin,cookieHeader=cookie)=>fetch(origin+'/workspace',{method:'POST',redirect:'manual',headers:{origin:originHeader,cookie:cookieHeader,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)});
 a.equal((await post({action:'fund',csrf:c},'http://bad.test')).status,403);
 a.equal((await post({action:'fund',csrf:c},origin,'rcpractice=bad')).status,403);
 a.equal((await post({action:'fund',csrf:c})).status,303);
 a.equal((await post({action:'fund',csrf:c})).status,403);
 res=await fetch(origin+'/workspace',{headers:{cookie}});html=await res.text();a.match(html,/Practice pool funded/);
 const other=await fetch(origin+'/workspace');a.match(await other.text(),/Fund practice pool/);
 a.equal((await fetch(origin+'/evidence',{method:'POST'})).status,405);
 a.equal((await fetch(origin+'/private-cap66')).status,404);
 a.equal((await fetch(origin+'/organizer')).status,404);
 const evidence=await(await fetch(origin+'/evidence')).text();a.equal((evidence.match(/href="https:\/\/horizon-testnet.stellar.org\/transactions\//g)||[]).length,13);a.match(evidence,/No verified receipt in this exhibit yet/);
 a.equal((await fetch(origin+'/participant/paired-testnet')).status,200);
 a.equal((await fetch(origin+'/participant/native-testnet')).status,200);
 }finally{await server.close();}
 const held=spawnSync(process.execPath,['app/native-public-release.cjs'],{encoding:'utf8'});a.equal(held.status,71);a.equal(held.stdout,'');
});
