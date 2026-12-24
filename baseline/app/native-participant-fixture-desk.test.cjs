'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {Keypair}=require('@stellar/stellar-sdk');
const {participantFixture}=require('./native-participant-flow-fixture.cjs');
const {createNativeReceiptReader,createNativeParticipantFixtureReader}=require('./native-round-read.cjs');
const {NATIVE_PARTICIPANT_FIXTURE_ROUTE:ROUTE,startNativeParticipantFixtureDesk}=require('./native-participant-fixture-desk.cjs');
const {createApp}=require('./server.cjs');

const post=(desk,locator,account,origin=desk.origin)=>fetch(desk.url,{method:'POST',headers:{origin},body:new URLSearchParams({locator,account})});
const pair=f=>[['pair','network'],['pair',f.expected.deploy],['pair',f.expected.fund]];
const amounts='participant-funded|participant-remaining';
const withheld=/id="participant-(?:verified|role|address|funded|remaining|ledger|round)"/;
const noPrivate=(html,f)=>{
 for(const text of [f.r.fields.title,'Cleared team','Disputed team','Public fixture grant terms','Award 1',f.r.fields.reviewer2,
  f.r.fields.reviewer3,'savedSettlementPacket','signatureBase','transactionXdr','submitTx',f.expected.deploy,f.expected.fund])
  a.equal(html.includes(text),false,text);
};

test('cold participant open independently rereads both receipts and pinned accounting, then checks only the typed public address',async()=>{
 const {locator,f,recipient,reviewer}=await participantFixture();
 const external=Keypair.random().publicKey();
 const aDesk=await startNativeParticipantFixtureDesk(f.participantReader);
 try{
  const initial=await fetch(aDesk.origin);
  a.equal(initial.status,200);a.equal(initial.url,aDesk.url);
  a.match(await initial.text(),/Synthetic fixture only/);
  a.deepEqual(f.calls,[]);
  const r=await post(aDesk,locator,reviewer),html=await r.text();
  a.equal(r.status,200);
  a.match(html,/Fixture receipts and fresh state verified/);
  a.match(html,/Assigned reviewer in this fixture/);
  a.match(html,/not check wallet ownership/);
  a.match(html,/0\.9 fixture XLM/);noPrivate(html,f);
  a.match(html,new RegExp(reviewer));
  a.doesNotMatch(html,new RegExp(recipient));
  a.deepEqual(f.calls,pair(f));a.deepEqual(f.sims,[121]);
 }finally{await aDesk.close();}
 const bDesk=await startNativeParticipantFixtureDesk(f.participantReader);
 try{
  f.mode('advanced');
  const r=await post(bDesk,locator,recipient),html=await r.text();
  a.equal(r.status,200);
  a.match(html,/Assigned recipient in this fixture/);
  a.match(html,/id="participant-remaining">0\.3 fixture XLM/);
  a.doesNotMatch(html,new RegExp(reviewer));
  noPrivate(html,f);
  f.mode('closed');
  const closed=await post(bDesk,locator,external),body=await closed.text();
  a.equal(closed.status,200);a.match(body,/No reviewer or recipient assignment in this fixture/);
  a.match(body,/id="participant-remaining">0 fixture XLM/);
  a.match(body,/not a wallet balance, an individual award or a payout receipt/);
  a.deepEqual(f.calls,[...pair(f),...pair(f),...pair(f)]);a.deepEqual(f.sims,[121,122,200]);
 }finally{await bDesk.close();}
});

test('a current mismatch, loss of receipt, or wrong network withholds state, amounts and even the supplied address',async()=>{
 const {locator,f,reviewer}=await participantFixture(),desk=await startNativeParticipantFixtureDesk(f.participantReader);
 try{
  for(const mode of ['missing','pruned','failed','stale','unfunded','policy','accounting','network','unavailable']){
   f.mode(mode);
   const r=await post(desk,locator,reviewer),html=await r.text();
   a.equal(r.status,422,mode);
   a.match(html,/No amounts or assignment are shown/,mode);
   a.doesNotMatch(html,withheld,mode);
   a.doesNotMatch(html,new RegExp(reviewer),mode);
   noPrivate(html,f);
  }
 }finally{await desk.close();}
});

test('wrong round, swapped, wrong-ledger, or noncanonical deployment receipts never confer a role or accounting',async()=>{
 const {locator,f,reviewer}=await participantFixture(),desk=await startNativeParticipantFixtureDesk(f.participantReader);
 const x=JSON.parse(locator),wrong=Keypair.random().rawPublicKey(),{StrKey}=require('@stellar/stellar-sdk');
 try{
  for(const altered of [
   {...x,round:StrKey.encodeContract(wrong)},
   {...x,deploy:{...x.deploy,ledger:x.deploy.ledger-1}},
   {...x,deploy:{hash:x.fund.hash,ledger:x.deploy.ledger},fund:{hash:x.deploy.hash,ledger:x.fund.ledger}},
  ]){
   const r=await post(desk,JSON.stringify(altered),reviewer);
   a.equal(r.status,422);a.doesNotMatch(await r.text(),withheld);
  }
  const original=f.receipts.get(x.deploy.hash);
  f.receipts.set(x.deploy.hash,{...original,envelopeXdr:f.receipts.get(x.fund.hash).envelopeXdr});
  const mismatch=await post(desk,locator,reviewer);
  a.equal(mismatch.status,422);a.doesNotMatch(await mismatch.text(),withheld);a.deepEqual(f.sims,[]);
 }finally{await desk.close();}
});

test('no URL, private locator, duplicate or unverified POST fields can preselect a role or perform a read',async()=>{
 const {locator,f,reviewer}=await participantFixture(),desk=await startNativeParticipantFixtureDesk(f.participantReader);
 try{
  const r=await fetch(desk.url+'?role=reviewer&account='+reviewer);
  a.equal(r.status,400);a.doesNotMatch(await r.text(),new RegExp(reviewer));
  for(const [bad,account] of [
   [JSON.stringify({...JSON.parse(locator),role:'reviewer'}),reviewer],
   [JSON.stringify({...JSON.parse(locator),draft:f.draft}),reviewer],
   [JSON.stringify({...JSON.parse(locator),provenance:'stellar-testnet-receipt'}),reviewer],
   [locator,'S'.repeat(56)],[locator,reviewer.toLowerCase()],['x'.repeat(1201),reviewer],
  ]){
   const res=await post(desk,bad,account);
   a.equal(res.status,400);a.doesNotMatch(await res.text(),withheld);
  }
  const duplicate=await fetch(desk.url,{method:'POST',headers:{origin:desk.origin},body:new URLSearchParams([
   ['locator',locator],['account',reviewer],['account',reviewer]])});
  a.equal(duplicate.status,400);
  const foreign=await post(desk,locator,reviewer,'https://invalid.example');
  a.equal(foreign.status,403);
  a.equal((await fetch(desk.origin+'/organizer')).status,404);
  a.equal((await fetch(desk.url,{method:'PUT'})).status,405);
  a.deepEqual(f.calls,[]);a.deepEqual(f.sims,[]);
 }finally{await desk.close();}
});

test('only an explicitly branded fixture reader can open a desk; the normal app mounts no route',async()=>{
 await a.rejects(startNativeParticipantFixtureDesk({open:()=>a.fail('Never run arbitrary mode'),}),
  /explicit offline participant fixture reader/);
 a.throws(()=>createNativeParticipantFixtureReader(),/explicit receipt, inspection and pinned-read adapters/);
 a.equal(createNativeReceiptReader().open,undefined);
 const app=createApp({localOnly:true});
 app.listen(0,'127.0.0.1');await once(app,'listening');
 try{
  const res=await fetch('http://127.0.0.1:'+app.address().port+ROUTE);
  a.equal(res.status,404);
  a.doesNotMatch(await res.text(),new RegExp(amounts));
 }finally{await new Promise(resolve=>app.close(resolve));}
});
