'use strict';

const {once}=require('node:events');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createApp}=require('./server.cjs');
const {practice}=require('./reviewer-practice.cjs');
const {sample}=require('./operator-model.cjs');

test('one normal local entry links board, organizer worksheet and reviewer practice without any RPC, wallet or writes', async t=>{
 let reads=0,prepares=0,receipts=0;
 const app=createApp({localOnly:true,readModel:async()=>{reads++;throw Error('not allowed');},
   prepare:async()=>{prepares++;throw Error('not allowed');},
   receipt:async()=>{receipts++;throw Error('not allowed');}});
 app.listen(0,'127.0.0.1');
 await once(app,'listening');t.after(()=>new Promise(done=>app.close(done)));
 const base='http://127.0.0.1:'+app.address().port;
 const view=path=>fetch(base+path);
 const send=(path,data)=>fetch(base+path,{method:'POST',body:new URLSearchParams(data)});
 const landing=await view('/');
 assert.equal(landing.status,200);
 const b=await landing.text();
 assert.match(b,/Fictional practice board/); assert.match(b,/href="\/organizer">Organizer worksheet/);
 assert.match(b,/href="\/review">Reviewer desk/);
 assert.doesNotMatch(b,/https:\/\/stellar\.expert|horizon-testnet/);
 const draft=await view('/organizer');
 assert.equal(draft.status,200);assert.match(await draft.text(),/aria-current="page">Organizer worksheet/);
 assert.equal((await view('/operator.css')).status,200);
 const preview=await send('/organizer/preview',sample);
 assert.equal(preview.status,200);
 assert.match(await preview.text(),/Paid<\/dt><dd>0<small>No payment evidence in a draft/);
 assert.equal(preview.headers.get('referrer-policy'),'same-origin');
 for(const headers of [{Origin:'https://external.invalid'},{Origin:'null'},{'Sec-Fetch-Site':'cross-site'}]) {
  assert.equal((await fetch(base+'/organizer/preview',{method:'POST',headers,body:new URLSearchParams(sample)})).status,403);
 }
 const blocked=await send('/organizer/preview',{...sample,csv:sample.csv.replace(',hold',',paid')});
 assert.equal(blocked.status,422);
 const reviewer=await view('/review');
 assert.equal(reviewer.url,base+'/review/practice');
 const practiceHtml=await reviewer.text();assert.match(practiceHtml,/aria-current="page">Reviewer desk/);
 assert.match(practiceHtml,/Open the sample dispute/);assert.doesNotMatch(practiceHtml,/Albedo|unsigned transaction/);
 const f=practice('start',true);
 const vote=await send('/review/practice/prepare',{reviewer:f.address,round:f.model.id,vote:'reject'});
 assert.equal(vote.status,200); assert.match(await vote.text(),/This creates no wallet request/);
 for(const route of ['/review/assignment','/review/prepare','/review/receipt']) {
  assert.equal((await send(route,{reviewer:f.address,round:f.model.id,vote:'reject'})).status,403);
 }
 assert.deepEqual([reads,prepares,receipts],[0,0,0]);
});

test('normal product HTTP routes fail closed on unknown accounting and show funded, refunded and cutoff states from explicit data', async t=>{
 const held=()=>practice('start',true).model;
 let chosen=held(), prepared=0;
 const app=createApp({readModel:async()=>chosen,prepare:async()=>{prepared++;throw Error('must not prepare');}});
 app.listen(0,'127.0.0.1');await once(app,'listening');t.after(()=>new Promise(done=>app.close(done)));
 const base='http://127.0.0.1:'+app.address().port;
 const get=path=>fetch(base+path);
 Object.assign(chosen.state,{funded:false,base_paid:0,total_paid:0n});
 let r=await get('/');assert.equal(r.status,200);
 let h=await r.text();assert.match(h,/>0 RCUSD in escrow</);assert.match(h,/Planned funding: 28 RCUSD/);
 chosen=practice('rejected',true).model;chosen.ledger=161;
 Object.assign(chosen.state,{closed:true,tranche_paid:1,total_paid:262000000n,total_refunded:18000000n});
 r=await get('/');assert.equal(r.status,200);h=await r.text();
 assert.match(h,/1\.2 RCUSD redistributed; 1\.8 RCUSD refunded/);assert.doesNotMatch(h,/claimable/i);
 r=await get('/review');h=await r.text();assert.match(h,/1\.2 RCUSD paid from the disputed award · 1\.8 RCUSD refunded/);
 chosen=held();Object.assign(chosen.state,{decision:['Approved'],approvals:3});
 chosen.ledger=160;r=await get('/');assert.match(await r.text(),/original recipient can collect/);
 r=await get('/review');assert.match(await r.text(),/3 RCUSD still to be collected/);
 chosen.ledger=161;r=await get('/');h=await r.text();
 assert.match(h,/claim cutoff passed/);assert.doesNotMatch(h,/original recipient can collect|refunded to the sponsor/);
 r=await get('/review');h=await r.text();assert.match(h,/Claim window ended/);assert.doesNotMatch(h,/still to be collected|can collect/);
 Object.assign(chosen.state,{closed:true,total_refunded:30000000n});r=await get('/');h=await r.text();
 assert.match(h,/3 RCUSD was refunded to the sponsor/);assert.doesNotMatch(h,/original recipient can collect/);
 delete chosen.state.total_refunded;
 r=await get('/');assert.equal(r.status,502);assert.match(await r.text(),/not shown as confirmed/);
 r=await get('/review');assert.equal(r.status,502);assert.match(await r.text(),/No vote was prepared or sent/);
 assert.equal(prepared,0);
});

test('an archived funding link is suppressed until current funding and a current or earlier receipt ledger agree', async t=>{
 const m=practice('start',true).model;
 m.roundName='A';
 const archived=(hash,ledger)=>({label:'fund A',status:'SUCCESS',hash:hash.repeat(64),ledger});
 m.receipts=[archived('b',102),archived('a',100)];
 Object.assign(m.state,{funded:false,base_paid:0,total_paid:0n});
 const app=createApp({readModel:async()=>m});app.listen(0,'127.0.0.1');await once(app,'listening');
 t.after(()=>new Promise(done=>app.close(done)));
 const get=()=>fetch('http://127.0.0.1:'+app.address().port+'/');
 let page=await(await get()).text();
 assert.match(page,/Round awaiting funding/);assert.match(page,/>0 RCUSD in escrow</);
 assert.doesNotMatch(page,/Archived funding receipt|horizon-testnet/);
 Object.assign(m.state,{funded:true,base_paid:7,total_paid:250000000n});
 page=await(await get()).text();assert.match(page,/Archived funding receipt/);
 assert.match(page,new RegExp('transactions/'+'a'.repeat(64)));
 assert.doesNotMatch(page,new RegExp('transactions/'+'b'.repeat(64)));
 assert.match(page,/not an independent live receipt check/);
 delete m.ledger;
 const unavailable=await get();assert.equal(unavailable.status,502);
 assert.doesNotMatch(await unavailable.text(),/horizon-testnet/);
});
test('fixed archived links require a matching currently paid grant slot on the selected round', async t=>{
 const m=practice('start',true).model;m.roundName='A';
 Object.assign(m.state,{base_paid:5,total_paid:170000000n});
 m.receipts=[
  {label:'A fixed payout 0',status:'SUCCESS',ledger:100,hash:'a'.repeat(64)},
  {label:'A fixed payout 1',status:'SUCCESS',ledger:100,hash:'b'.repeat(64)},
  {label:'A fixed payout 2',status:'SUCCESS',ledger:102,hash:'c'.repeat(64)},
  {label:'A fixed payout 2',status:'SUCCESS',ledger:101,hash:'d'.repeat(64)},
  {label:'B fixed payout 0',status:'SUCCESS',ledger:100,hash:'e'.repeat(64)},
 ];
 const app=createApp({readModel:async()=>m});app.listen(0,'127.0.0.1');await once(app,'listening');
 t.after(()=>new Promise(done=>app.close(done)));
 const page=await(await fetch('http://127.0.0.1:'+app.address().port+'/')).text();
 assert.match(page,/Archived fixed payment · Recipient 01/);
 assert.match(page,/Archived fixed payment · Recipient 03/);
 assert.doesNotMatch(page,/Archived fixed payment · Recipient 02/);
 for(const ok of ['a','d'])assert.match(page,new RegExp('transactions/'+ok.repeat(64)));
 for(const bad of ['b','c','e'])assert.doesNotMatch(page,new RegExp('transactions/'+bad.repeat(64)));
});
