'use strict';

const a=require('node:assert/strict');
const {test}=require('node:test');
const {shareFixture}=require('./native-round-sharing-fixture.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE}=require('./native-current-round-desk.cjs');
const {startNativeRoundSharingDesk}=require('./native-participant-fixture-desk.cjs');
const {localShareUrl,locatorFromCompact,PUBLIC_SAMPLE}=require('./native-round-share-link.cjs');

const bodyMatch=/id="participant-share-url" readonly rows="4" spellcheck="false">([^<]+)/;
const notVerified=/id="participant-(?:result|role|round|funded|remaining)"/;
const post=(url,origin,body)=>fetch(url,{method:'POST',headers:{origin},body:new URLSearchParams(body)});
const compact=url=>new URL(url).hash.slice('#round-v1='.length);

test('two distinct participant links issue only from checked funding and reopen without an organizer draft or account',{
 timeout:15000},async()=>{
 const rounds=await Promise.all([shareFixture(),shareFixture()]);
 try{
  a.notEqual(JSON.parse(rounds[0].locator).round,JSON.parse(rounds[1].locator).round);
  for(const round of rounds){
   const {desk,organizer,refs,recipient,locator,f}=round;
   const initial=await fetch(organizer);
   a.doesNotMatch(await initial.text(),bodyMatch);a.deepEqual(f.calls,[]);
   const e=await post(organizer,desk.origin,refs),body=await e.text();
   a.equal(e.status,200);
   const link=body.match(bodyMatch)[1];
   a.equal(link,localShareUrl(locator,true,desk.origin));
   a.doesNotMatch(link,/recipient|draft|fixture XLM|G[A-Z2-7]{55}|https?:.*https?:/);
   a.ok(!link.includes(recipient));a.equal(e.headers.get('set-cookie'),null);
   f.calls.splice(0);
   const newVisit=await fetch(link);
   a.equal(newVisit.status,200);a.equal(newVisit.url,desk.url);a.equal(newVisit.headers.get('set-cookie'),null);
   a.doesNotMatch(await newVisit.text(),notVerified);a.deepEqual(f.calls,[]);
   a.deepEqual(JSON.parse(locatorFromCompact(compact(link),true)),JSON.parse(locator));
   const verified=await post(link,desk.origin,{locator:compact(link),account:recipient});
   const proof=await verified.text();
   a.equal(verified.status,200);a.match(proof,/Assigned recipient in this fixture/);
   a.match(proof,new RegExp(JSON.parse(locator).round));a.match(proof,/0.9 fixture XLM/);
   a.equal(f.calls.length,3);
  }
 }finally{await Promise.all(rounds.map(r=>r.desk.close()));}
});

test('mixed receipts, invalid links, cross-origin requests, and stale state withhold the link or proof',async()=>{
 const [one,two]=await Promise.all([shareFixture(),shareFixture()]);
 try{
  const {refs,organizer,desk,f,locator,recipient}=one;
  const mixed=await post(organizer,desk.origin,{...refs,fundReference:two.refs.fundReference});
  a.equal(mixed.status,400);a.doesNotMatch(await mixed.text(),bodyMatch);
  a.deepEqual(f.calls,[]);
  const c=compact(localShareUrl(locator,true,desk.origin));
  for(const value of ['bad',c+'.private-draft',c.replace(/^fixture\./,'live.'),c.replace(/\.[0-9]+$/,'.4294967296'),'https://invalid.example/']){
   const res=await post(desk.url,desk.origin,{locator:value,account:recipient});
   a.equal(res.status,400);a.doesNotMatch(await res.text(),notVerified);a.deepEqual(f.calls,[]);
  }
  a.equal((await fetch(desk.url+'?account='+recipient)).status,400);
  a.equal((await post(desk.url,'https://invalid.example',{locator:c,account:recipient})).status,403);
  a.equal((await post(organizer,'https://invalid.example',refs)).status,403);
  a.deepEqual(f.calls,[]);
  const [type,round,...rest]=c.split('.');
  const wrongRound=[type,JSON.parse(two.locator).round,...rest].join('.');
  a.notEqual(wrongRound,c);
  const crossed=await post(desk.url,desk.origin,{locator:wrongRound,account:recipient});
  a.equal(crossed.status,422);a.doesNotMatch(await crossed.text(),notVerified);a.equal(f.calls.length,3);a.equal(f.sims.length,0);
  // The crossed participant locator fails after both receipts, before pinned inspect.
  f.mode('stale');
  const stale=await post(desk.url,desk.origin,{locator:c,account:recipient});
  a.equal(stale.status,422);a.doesNotMatch(await stale.text(),notVerified);
  const noLink=await post(organizer,desk.origin,refs);
  a.equal(noLink.status,422);a.doesNotMatch(await noLink.text(),bodyMatch);
 }finally{await Promise.all([one.desk.close(),two.desk.close()]);}
});

test('official anonymous landing opens with an optional same-flow sample and never exposes a wallet or write route',async()=>{
 const desk=await startNativeRoundSharingDesk();
 try{
  const page=await fetch(desk.origin),body=await page.text();
  a.equal(page.url,desk.url);a.equal(page.status,200);
  a.match(body,/Try the public Testnet rehearsal/);
  a.match(body,/Organizer: share a verified round/);
  a.ok(body.includes(PUBLIC_SAMPLE.path));
  a.equal(page.headers.get('set-cookie'),null);
  a.match(page.headers.get('content-security-policy'),/default-src 'none'.*script-src 'self'/);
  a.doesNotMatch(body,notVerified);
  a.doesNotMatch(body,/Read my Varial/);
  const r=await fetch(desk.origin+PUBLIC_SAMPLE.path);a.equal(r.url,desk.url);
  a.doesNotMatch(await r.text(),notVerified);
  a.equal((await fetch(desk.origin+'/participant-wallet.js')).status,404);
  a.equal((await fetch(desk.origin+'/send')).status,404);
  a.equal((await fetch(desk.origin+'/native-round-share.js')).status,200);
  const organizer=await fetch(desk.origin+NATIVE_CURRENT_ROUND_ROUTE);
  a.equal(organizer.status,200);a.doesNotMatch(await organizer.text(),bodyMatch);
 }finally{await desk.close();}
});

