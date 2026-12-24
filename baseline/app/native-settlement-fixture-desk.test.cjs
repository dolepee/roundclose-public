'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),http=require('node:http');
const {createOperatorHandler,createOperatorServer}=require('./operator-server.cjs');
const {createNativeReceiptReader}=require('./native-round-read.cjs');
const {startNativeSettlementFixtureDesk}=require('./native-settlement-fixture-desk.cjs');
const {deskFixture}=require('./native-settlement-adapter-fixture.cjs');
const ROUTE='/organizer/native-settlement';

async function run(t,mode){
 const fixture=deskFixture(mode),desk=await startNativeSettlementFixtureDesk(fixture.reader);
 t.after(desk.close);
 const post=async(packet=fixture.input(),{origin=desk.origin,contentType,raw=false}={})=>{
  const body=raw?packet:new URLSearchParams({savedSettlementPacket:packet});
  const response=await fetch(desk.url,{method:'POST',body,headers:{
   ...(origin!==null?{Origin:origin}:{}),...(contentType?{'Content-Type':contentType}:{}),
  }});
  return {status:response.status,body:await response.text()};
 };
 return {...desk,...fixture,post};
}
const noVerified=html=>a.doesNotMatch(html,/id="summary-|id="held-summary"|id="settlement-receipts"|Fixture settlement reconciled|Recorded decision:/);

test('the opt-in desk uses a separately branded fixture reader; normal and integrated organizer have no route',async t=>{
 await a.rejects(()=>startNativeSettlementFixtureDesk({reconcile(){}}),/explicit offline/);
 await a.rejects(()=>startNativeSettlementFixtureDesk(createNativeReceiptReader()),/explicit offline/);
 for(const server of [createOperatorServer(),http.createServer(createOperatorHandler({integrated:true}))]){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const blind=await fetch(origin+ROUTE);a.equal(blind.status,404);
  const organizer=await fetch(origin+'/organizer');a.equal(organizer.status,200);
  a.doesNotMatch(await organizer.text(),/Offline fixture receipt packet|native-settlement/);
 }
 const x=await run(t,'closed'), page=await fetch(x.url);
 a.equal(page.status,200);a.equal(page.headers.get('cache-control'),'no-store');
 a.match(page.headers.get('content-security-policy'),/form-action 'self'/);
 a.equal(page.headers.get('referrer-policy'),'same-origin');
 const html=await page.text();
 a.match(html,/Offline fixture \/ read only/);
 a.match(html,/not a live Testnet result/);
 a.match(html,/label for="savedSettlementPacket"/);
 a.match(html,/href="\/organizer\/native-settlement" aria-label="RoundClose settlement receipts"/);
 a.doesNotMatch(html,/href="\/organizer"|Preview draft|Reopen draft|Back to organizer worksheet/);
 noVerified(html);a.deepEqual(x.requests,[]);a.ok(Object.isFrozen(x.reader));
 const start=await fetch(x.origin+'/',{redirect:'manual'});
 a.equal(start.status,302);a.equal(start.headers.get('location'),ROUTE);
 for(const url of ['/style.css','/operator.css']){
  const css=await fetch(x.origin+url);
  a.equal(css.status,200);a.match(css.headers.get('content-type'),/^text\/css/);
 }
 for(const [method,route] of [['GET','/organizer'],['GET','/organizer/reopen'],['POST','/organizer/preview'],
  ['POST','/organizer/reopen'],['POST','/organizer/chain']]){
  const blocked=await fetch(x.origin+route,method==='GET'?{method}:{method,body:new URLSearchParams({savedDraft:'{}'})});
  a.equal(blocked.status,404);
 }
});

test('closed and zero-transfer close render exact fixture payout/refund amounts and no vote receipt claim',async t=>{
 const a0=await run(t,'closed'), got=await a0.post();
 a.equal(got.status,200);a.match(got.body,/Fixture settlement reconciled/);a.match(got.body,/<strong>Closed<\/strong>/);
 for(const [id,text] of Object.entries({funded:'0.9',paid:'0.8',refunded:'0.1',remaining:'0'}))
  a.ok(got.body.includes('id="summary-'+id+'">'+text+' fixture XLM<'));
 for(const label of ['Cleared payout','Disputed award paid','Final close refund','Individual vote receipts and vote order were not verified'])
  a.ok(got.body.includes(label));
 for(const ref of a0.f.actions)a.ok(got.body.includes(ref.hash));
 a.doesNotMatch(got.body,/id="held-summary"|envelopeXdr|href="https:/);
 const x1=await run(t,'zero-close'), zero=await x1.post();
 a.equal(zero.status,200);
 a.match(zero.body,/Dispute timeout refund/);a.match(zero.body,/Close recorded without a transfer/);
 a.match(zero.body,/id="summary-paid">0\.7 fixture XLM</);a.match(zero.body,/id="summary-refunded">0\.2 fixture XLM</);
});

test('open fixture distinguishes an exact held award from all remaining committed funds',async t=>{
 const x=await run(t,'held'), got=await x.post();
 a.equal(got.status,200);a.match(got.body,/<strong>Open<\/strong>/);
 a.match(got.body,/Recorded decision: Pending/);
 a.match(got.body,/id="summary-paid">0\.6 fixture XLM</);
 a.match(got.body,/id="summary-remaining">0\.3 fixture XLM</);
 a.match(got.body,/0\.2 fixture XLM remains held for the disputed award/);
 a.doesNotMatch(got.body,/Disputed award paid|Final close refund/);
});

test('missing, pruned, stale and mismatched reports show no partial verified history',async t=>{
 for(const [mode,message] of [['missing','missing from this fixture'],['pruned','outside the retained fixture history'],['stale','fresh pinned fixture state']]){
  const x=await run(t,mode),got=await x.post();
  a.equal(got.status,422);a.ok(got.body.includes(message));
  a.match(got.body,/Settlement not verified/);a.match(got.body,/aria-invalid="true"/);noVerified(got.body);
 }
 const x=await run(t,'closed'),p=JSON.parse(x.input());
 p.settlements.pop();const partial=await x.post(JSON.stringify(p));
 a.equal(partial.status,422);noVerified(partial.body);
});

test('origin, encoding, invalid input and duplicate fields cannot trigger a reader or echo a packet',async t=>{
 const x=await run(t,'closed');
 for(const origin of ['https://example.invalid','null',null])a.equal((await x.post(x.input(),{origin})).status,403);
 a.equal((await x.post(x.input(),{contentType:'application/json'})).status,415);
 const fake='UNTRUSTED_<script>raw_packet</script>';
 const invalid=await x.post(fake);
 a.equal(invalid.status,400);noVerified(invalid.body);a.ok(!invalid.body.includes('raw_packet'));
 const repeated=await x.post('savedSettlementPacket=one&savedSettlementPacket=two',{raw:true,contentType:'application/x-www-form-urlencoded'});
 a.equal(repeated.status,400);noVerified(repeated.body);
 a.deepEqual(x.requests,[]);
});
