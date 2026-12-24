'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {participantFixture}=require('./native-participant-flow-fixture.cjs');
const {startNativeParticipantTestnetDesk,NATIVE_PARTICIPANT_TESTNET_ROUTE}=require('./native-participant-fixture-desk.cjs');
const {parseNativeParticipantLocator,liveParticipantLocator}=require('./native-participant-locator.cjs');
const {createNativeOrganizerReopen}=require('./native-organizer-reopen.cjs');
const {createApp}=require('./server.cjs');
const {recoverNativeOrganizerReceipt}=require('./native-organizer-receipt-recovery.cjs');
const {saveNativePhaseReference,bindNativePhasePair}=require('./native-current-round-desk.cjs');

test('standalone Testnet desk is not mounted by the default app and rejects fixture, private fields and invalid accounts before official reads',async()=>{
 const {locator,reviewer}=await participantFixture();
 const desk=await startNativeParticipantTestnetDesk(),normal=createApp({localOnly:true});
 normal.listen(0,'127.0.0.1');await once(normal,'listening');
 const live={...JSON.parse(locator),provenance:'stellar-testnet-receipt'};
 const send=(input,origin=desk.origin)=>fetch(desk.url,{method:'POST',headers:{origin},body:new URLSearchParams(input)});
 try{
  const r=await fetch(desk.origin),body=await r.text();
  a.equal(r.url,desk.url);a.equal(r.status,200);
  a.match(r.headers.get('content-security-policy'),/script-src 'self'/);
  a.match(r.headers.get('cache-control'),/no-store/);
  a.match(body,/Stellar Testnet only/);a.match(body,/does not check wallet ownership/);
  a.match(body,/Read my Varial Testnet address/);a.doesNotMatch(body,/participant-(?:role|round|funded|remaining)"/);
  a.equal((await fetch(desk.origin+'/participant/native-fixture')).status,404);
  a.equal((await fetch(desk.url+'?role=reviewer')).status,400);
  a.equal((await fetch('http://127.0.0.1:'+normal.address().port+NATIVE_PARTICIPANT_TESTNET_ROUTE)).status,404);
  for(const [raw,account] of [[locator,reviewer],[JSON.stringify({...live,draft:{private:'dont-render'}}),reviewer],
    [JSON.stringify({...live,round:reviewer}),reviewer],[JSON.stringify(live),'G'.repeat(56)]]){
   const result=await send({locator:raw,account});
   a.equal(result.status,400);
   const failure=await result.text();
   a.match(failure,/Round not verified/);a.doesNotMatch(failure,/dont-render|participant-(?:role|round|funded|remaining)"/);
  }
  a.equal((await send({locator:JSON.stringify(live),account:reviewer},'https://invalid.example')).status,403);
  a.equal((await send([['locator',JSON.stringify(live)],['account',reviewer],['account',reviewer]])).status,400);
 }finally{await desk.close();await new Promise(resolve=>normal.close(resolve));}
});

test('organizer export is compact public routing data and only follows verified nonfixture paired funding',async()=>{
 const {f}=await participantFixture();
 const refs={};
 for(const phase of ['deploy','fund']){
  const checkpoint=JSON.parse(f.checkpoints[phase]);
  const result=await recoverNativeOrganizerReceipt({envelope:checkpoint.envelope,expectedHash:checkpoint.expectedHash,
   feeCapStroops:phase==='deploy'?f.config.deployFeeCap:1_000_000n,reader:f.config.reader});
  refs[phase]=saveNativePhaseReference({checkpoint,result,fixture:true});
 }
 const raw=bindNativePhasePair(refs.deploy,refs.fund,true);
 const pair={action:'/organizer/native-current-round',limit:1200},read=f.config.readCurrentRound;
 const fixture=await createNativeOrganizerReopen(read,{fixture:true,paired:pair}).check(raw);
 a.equal(fixture.status,200);a.doesNotMatch(fixture.body,/id="participant-locator"/);
 const ordinary=await createNativeOrganizerReopen(read).check(raw);
 a.equal(ordinary.status,200);a.doesNotMatch(ordinary.body,/id="participant-locator"/);
 const saved=await createNativeOrganizerReopen(read,{paired:pair}).check(raw);
 a.equal(saved.status,200);a.match(saved.body,/id="participant-locator"/);
 const checked=await read(raw),locator=liveParticipantLocator(raw,checked);
 a.equal(parseNativeParticipantLocator(locator,{expectedProvenance:'stellar-testnet-receipt'}).round,checked.funding.round);
 a.doesNotMatch(locator,/Cleared team|Disputed team|fixture|draft|sponsor|amount|reviewer|recipient|xdr/i);
 a.throws(()=>parseNativeParticipantLocator(locator,{expectedProvenance:'synthetic-fixture'}));
 for(const invalid of [{...checked,funding:{...checked.funding,currentLedger:1}},{...checked,funding:{...checked.funding,remainingCommittedStroops:'999999999'}}]){
  a.throws(()=>liveParticipantLocator(raw,invalid));
 }
 f.mode('pruned');
 const unavailable=await createNativeOrganizerReopen(read,{paired:pair}).check(raw);
 a.equal(unavailable.status,422);a.doesNotMatch(unavailable.body,/id="participant-locator"/);
});
