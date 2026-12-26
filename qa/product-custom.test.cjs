'use strict';
const a=require('node:assert/strict'),{test}=require('node:test'),{StrKey}=require('@stellar/stellar-sdk');
const {buildCustomDraft,buildDraft,reduce,accounting,exportPracticeManifest,importPracticeManifest}=require('../app/product-model.cjs');
const {start}=require('../app/native-public-release-fixture.cjs');
const addr=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const C=StrKey.encodeContract(Buffer.alloc(32,88));
const make=(n=16)=>({title:'Entered practice round',asset:C,sponsor:addr(80),cap:'2',now:'250',decision:'260',claim:'280',reviewer1:addr(81),reviewer2:addr(82),reviewer3:addr(83),csv:['name,address,amount,lane',...Array.from({length:n},(_,i)=>['Award '+(i+1),addr(i+1),'1',i===n-1?'hold':'clear'].join(','))].join('\n')});
test('2 and 16 independently editable distinct recipients, exact cap and deadlines',()=>{
 for(const n of [2,16]){const f=make(n),d=buildCustomDraft(f);a.equal(d.grants.length,n);a.equal(new Set(d.policy.recipients).size,n);a.equal(d.policy.dispute,n-1);a.equal(d.ledger,250);a.equal(d.pool,BigInt(n)*10000000n);a.equal(d.policy.recipient_cap,'20000000');a.equal(d.policy.decision_end,260);a.equal(d.policy.claim_end,280);a.equal(d.bonuses.reduce((x,y)=>x+y),10000000n);}
});
test('negative controls reject invalid role, roster, duplicates, deadlines, cap, possible credentials',()=>{
 const f=make(16),rows=f.csv.split('\n');
 const mutate=(i,v)=>rows.map((r,j)=>i===j?v:r).join('\n');
 for(const bad of [
  {...f,csv:rows.slice(0,2).join('\n')},
  {...f,csv:f.csv+'\nExtra,'+addr(65)+',1,clear'},
  {...f,sponsor:'not-a-G-address'}, {...f,asset:addr(40)}, {...f,reviewer2:f.reviewer1}, {...f,reviewer3:f.sponsor},
  {...f,csv:mutate(2,'Duplicate,'+addr(1)+',1,clear')},{...f,csv:mutate(2,'Sponsor,'+f.sponsor+',1,clear')},{...f,csv:mutate(2,'Reviewer,'+f.reviewer1+',1,clear')},
  {...f,csv:mutate(2,'Another held,'+addr(2)+',1,hold')},{...f,csv:f.csv.replace(',1,hold',',1,clear')},
  {...f,csv:mutate(2,'Old paid,'+addr(2)+',1,paid')},{...f,decision:f.now},{...f,claim:f.decision},
  {...f,now:'4294967280',decision:'4294967290',claim:'4294967295'},{...f,claim:'4294967296'},
  {...f,cap:'1'},{...f,csv:mutate(2,'Rounding,'+addr(2)+',1.00000001,clear')},
  {...f,title:'S'+'A'.repeat(55)}
 ])a.throws(()=>buildCustomDraft(bad));
});
test('16th held row claims only after distinct two votes; high-index clear and exact close',()=>{
 let d=buildCustomDraft(make());d=reduce(d,'fund');d=reduce(d,'claim-base',14);a.match(d.events.at(-1).message,/Award 15/);a.throws(()=>reduce(d,'claim-base',14));a.throws(()=>reduce(d,'claim-tranche',15));a.throws(()=>reduce(d,'approve',3));
 d=reduce(d,'approve',2);a.throws(()=>reduce(d,'reject',2));d=reduce(d,'approve',0);a.equal(accounting(d).paid,10000000n);d=reduce(d,'claim-tranche',15);a.match(d.events.at(-1).message,/Award 16/);
 a.throws(()=>reduce(d,'close'));d=reduce(d,'claim-passed');d=reduce(d,'close');a.equal(d.ledger,281);a.equal(accounting(d).paid,20000000n);a.equal(accounting(d).refunded,140000000n);a.equal(accounting(d).remaining,0n);
});
test('2-recipient rejection fully redistributes, timeout retains clear eligibility',()=>{
 let d=reduce(buildCustomDraft(make(2)),'fund');d=reduce(d,'reject',0);d=reduce(d,'reject',1);d=reduce(d,'claim-base',0);d=reduce(d,'claim-tranche',0);a.equal(accounting(d).paid,20000000n);
 d=reduce(d,'claim-passed');d=reduce(d,'close');a.equal(accounting(d).refunded,0n);
 let t=reduce(buildCustomDraft(make(2)),'fund');t=reduce(t,'decision-passed');t=reduce(t,'expire');a.equal(accounting(t).refunded,10000000n);
 t=reduce(t,'claim-base',0);t=reduce(t,'claim-passed');t=reduce(t,'close');a.equal(accounting(t).remaining,0n);
});
test('saved manifest exact round trip, no prior activity or transaction data; fail closed for edits and duplicates',()=>{
 const d=reduce(reduce(buildCustomDraft(make()),'fund'),'claim-base',0),m=exportPracticeManifest(d),raw=JSON.stringify(m,null,2),reopened=importPracticeManifest(raw);
 a.deepEqual(reopened.policy,d.policy);a.deepEqual(reopened.grants,d.grants);a.notEqual(reopened.id,d.id);a.equal(reopened.state.funded,false);a.equal(reopened.events.length,0);a.equal(accounting(reopened).paid,0n);
 a.deepEqual(exportPracticeManifest(reopened),m);
 for(const bad of [
  raw.replace('Entered practice round','Altered practice round'),
  raw.replace('"cap": "2"','"cap": "3"'),
  raw.replace('"cap": "2"','"cap": "9", "cap": "2"'),
  raw.replace('"scope":','"maySign":true,"scope":'),
  raw.replace('LOCAL PRACTICE ONLY','LIVE'),
  JSON.stringify({...m,policySha256:'0'.repeat(64)}),JSON.stringify({...m,draftSha256:'0'.repeat(64)}),
  JSON.stringify({schema:m.schema,signedXdr:'AAAA'}),'{notjson}'
 ])a.throws(()=>importPracticeManifest(bad));
});
test('round entered from user-facing HTTP workspace, arbitrary roster and manifest, role/CSRF/practice isolation',async()=>{
 const server=await start({productFixture:true});
 try {
  const origin=server.origin;
  async function get(cookie){const res=await fetch(origin+'/workspace',{headers:cookie?{cookie}:{}});a.equal(res.status,200);return {body:await res.text(),cookie:cookie||res.headers.get('set-cookie').split(';')[0]};}
  const take=(b)=>b.match(/name="csrf" value="([a-f0-9]{48})"/)[1];
  let page=await get();const first=page.cookie;
  async function post(fields,originHeader=origin,csrf=take(page.body)){const res=await fetch(origin+'/workspace',{method:'POST',redirect:'manual',headers:{cookie:first,origin:originHeader,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,csrf})});return res.status;}
  a.match(page.body,/Grant roster CSV/);a.match(page.body,/Save or reopen a practice plan/);
  a.equal(await post({action:'plan-custom',...make(16)},'http://evil.test'),403);
  a.equal(await post({action:'plan-custom',...make(16)}),303);page=await get(first);a.equal((page.body.match(/class="award-row"/g)||[]).length,16);a.match(page.body,/Award 16/);
  const encoded=page.body.match(/id="manifest-export"[^>]*>([\s\S]*?)<\/textarea>/)[1];
  const raw=encoded.replace(/&(?:amp|lt|gt|quot|#39);/g,e=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[e]));
  a.equal(await post({action:'import-manifest',manifest:raw}),303);page=await get(first);a.match(page.body,/Reopened as a new unfunded practice draft/);
  a.equal(await post({action:'fund'}),303);page=await get(first);
  a.equal(await post({action:'plan-custom',...make(2)}),303);page=await get(first);a.match(page.body,/locked policy cannot be modified/i);
  a.equal(await post({action:'import-manifest',manifest:raw}),303);page=await get(first);a.match(page.body,/Start a new practice round before importing/);
  a.equal(await post({action:'claim-base',index:'14'}),303);page=await get(first);a.match(page.body,/Award 15 collected the clear award/);
  a.equal(await post({action:'approve',index:'15'}),303);page=await get(first);a.match(page.body,/cannot cast this vote/);
  a.equal(await post({action:'approve',index:'0'}),303);page=await get(first);a.equal(await post({action:'approve',index:'1'}),303);page=await get(first);
  a.equal(await post({action:'claim-tranche',index:'15'}),303);page=await get(first);a.match(page.body,/Award 16 collected the held award/);
  const second=await get();a.notEqual(second.cookie,first);a.match(second.body,/Studio North/);a.doesNotMatch(second.body,/Award 16 collected the held award/);
  a.equal((await fetch(origin+'/evidence',{method:'POST'})).status,405);a.equal((await fetch(origin+'/organizer')).status,404);
 }finally{await server.close();}
});
test('approved or rejected unclaimed payout presentation tracks cutoff, close and paid bits',async()=>{
 const server=await start({productFixture:true});
 try{
  const origin=server.origin;
  let cookie,body;
  async function get(){const res=await fetch(origin+'/workspace',{headers:cookie?{cookie}:{}});a.equal(res.status,200);cookie ||= res.headers.get('set-cookie').split(';')[0];body=await res.text();}
  async function post(fields){const csrf=body.match(/name="csrf" value="([a-f0-9]{48})"/)[1];const res=await fetch(origin+'/workspace',{method:'POST',redirect:'manual',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,csrf})});a.equal(res.status,303);await get();}
  const rows=()=>body.split('<div class="award-row">').slice(1).map(x=>x.split('<div class="review-row">')[0]);
  const vector=()=>[...body.split('<div class="summary">')[1].split('<section class="balance">')[0].matchAll(/<strong>([^<]+)<\/strong>/g)].map(x=>x[1]);
  await get();a.match(body,/no current ledger, on-network TTL, asset contract or trustline check/);
  // Approved, held unclaimed. Clear paid must remain Collected while other clear and held return only after close.
  await post({action:'fund'});await post({action:'claim-base',index:'0'});await post({action:'approve',index:'0'});await post({action:'approve',index:'1'});
  a.match(rows()[2],/Held award unlocked/);a.match(rows()[2],/>Claim held award</);a.deepEqual(vector(),['900','600','0','300']);
  await post({action:'claim-passed'});a.match(rows()[2],/Claim window ended; awaiting close/);a.doesNotMatch(rows()[2],/Held award unlocked|>Claim held award</);
  a.match(rows()[1],/Claim window ended; awaiting close/);a.doesNotMatch(rows()[1],/>Claim clear award</);a.match(rows()[0],/>Collected</);a.deepEqual(vector(),['900','600','0','300']);
  await post({action:'close'});a.match(rows()[2],/Unclaimed; returned to sponsor/);a.match(rows()[1],/Unclaimed; returned to sponsor/);a.match(rows()[0],/>Collected</);a.deepEqual(vector(),['900','600','300','0']);
  a.doesNotMatch(body,/>Claim held award<|>Claim clear award<|>Claim bonus<|Held award unlocked/);
  // Rejection activates prospective capped bonuses independently of base; one collected bonus and unclaimed counterpart remain distinct.
  await post({action:'reset'});await post({action:'fund'});await post({action:'reject',index:'0'});await post({action:'reject',index:'1'});
  a.match(rows()[0],/Bonus 100: Available/);a.match(rows()[1],/Bonus 100: Available/);a.match(rows()[1],/>Claim bonus</);
  await post({action:'claim-tranche',index:'0'});await post({action:'claim-base',index:'1'});
  a.match(rows()[0],/Bonus 100: Collected/);
  await post({action:'claim-passed'});a.match(rows()[0],/Claim window ended; awaiting close · Bonus 100: Collected/);a.match(rows()[1],/Collected · Bonus 100: Claim window ended; awaiting close/);a.doesNotMatch(body,/>Claim bonus<|>Claim clear award</);
  await post({action:'close'});a.match(rows()[0],/Unclaimed; returned to sponsor · Bonus 100: Collected/);a.match(rows()[1],/Collected · Bonus 100: Unclaimed; returned to sponsor/);a.deepEqual(vector(),['900','200','700','0']);a.doesNotMatch(body,/>Claim bonus<|>Claim clear award<|>Claim held award</);
  // Fully claimed before cutoff leaves zero remaining, with no active claim even before closure.
  await post({action:'reset'});await post({action:'fund'});await post({action:'approve',index:'0'});await post({action:'approve',index:'1'});
  await post({action:'claim-base',index:'0'});await post({action:'claim-base',index:'1'});await post({action:'claim-tranche',index:'2'});
  a.deepEqual(vector(),['900','900','0','0']);a.match(rows()[2],/Held award collected/);a.doesNotMatch(body,/>Claim bonus<|>Claim clear award<|>Claim held award</);
  await post({action:'claim-passed'});await post({action:'close'});a.deepEqual(vector(),['900','900','0','0']);a.match(rows()[2],/Held award collected/);a.doesNotMatch(body,/Unclaimed; returned to sponsor/);
  // Huge ledger is hypothetical, not falsely made equivalent to a live TTL-safe plan.
  await post({action:'reset'});await post({action:'plan-custom',...make(2),claim:'3999999999'});a.match(body,/3,999,999,999/);a.match(body,/no current ledger, on-network TTL, asset contract or trustline check/);
 }finally{await server.close();}
});
