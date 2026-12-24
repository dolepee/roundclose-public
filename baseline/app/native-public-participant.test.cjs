'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {request}=require('node:http');
const {createPublicReadGate}=require('./native-public-read-gate.cjs');
const {startNativePublicParticipantPreview}=require('./native-participant-fixture-desk.cjs');
const {publicParticipantFixture}=require('./native-public-participant-fixture.cjs');
const noProof=/id="participant-(?:result|role|round|funded|remaining)"/;
const toCompact=url=>new URL(url).hash.slice('#round-v1='.length);
const post=(server,body,origin=server.origin)=>fetch(server.url,{method:'POST',headers:{origin},body});
const form=(locator,account)=>new URLSearchParams({locator,account});

test('public entry has only normal participant assets and never exposes organizer, Varial, or transaction routes',async()=>{
 const server=await startNativePublicParticipantPreview();
 try{
  const page=await fetch(server.origin),body=await page.text();
  a.equal(page.url,server.url);a.equal(page.status,200);
  a.match(body,/Try a Testnet rehearsal/);a.match(body,/Open a shared round/);
  a.match(body,/Check whether a public address is assigned to a funded grant round/);
  a.match(body,/No sign-in or wallet required/);a.doesNotMatch(body,noProof);
  a.doesNotMatch(body,/Read my Varial|deployReference|fundReference|organizer\/native-current-round/);
  a.equal(page.headers.get('cache-control'),'no-store');
  a.equal(page.headers.get('set-cookie'),null);
  a.match(page.headers.get('content-security-policy'),/default-src 'none'.*form-action 'self'.*script-src 'self'/);
  for(const path of ['/organizer','/organizer/native-current-round','/organizer/native-reopen','/participant-wallet.js',
   '/review/assignment','/payout/prepare','/participant/native-fixture','/send','/rpc']){
   const resp=await fetch(server.origin+path);a.equal(resp.status,404,path);
   const forbidden=await fetch(server.origin+path,{method:'POST',headers:{origin:server.origin},body:new URLSearchParams()});
   a.equal(forbidden.status,404,path);
  }
  // Host header mismatch must not be trusted. No request can select an RPC.
  const mismatch=await new Promise((resolve,reject)=>{
   const q=request(server.url,{headers:{Host:'wrong.invalid'}},res=>{res.resume();res.once('end',()=>resolve(res.statusCode));});
   q.once('error',reject);q.end();
  });
  a.equal(mismatch,421);
  a.equal((await fetch(server.url+'?rpc=https://invalid.example')).status,400);
 }finally{await server.close();}
});

test('two distinct non-sample round links use fresh public checks with the same ordinary browser entry',async()=>{
 const {server,sample,ordinary,readCount}=await publicParticipantFixture();
 try{
  a.equal(new Set([sample,...ordinary].map(x=>x.f.r.round)).size,3);
  for(const [i,round] of ordinary.entries()){
   const readBefore=readCount(),page=await fetch(round.url);
   a.equal(page.url,server.url);a.equal(page.status,200);a.doesNotMatch(await page.text(),noProof);a.equal(readCount(),readBefore);
   const real=await post(server,form(toCompact(round.url),i?round.reviewer:round.recipient));
   a.equal(real.status,200);
   a.match(await real.text(),new RegExp(round.f.r.round));a.equal(readCount(),readBefore+3);
  }
  const sampleHit=await post(server,form(toCompact(sample.url),sample.recipient));
  a.equal(sampleHit.status,200);a.match(await sampleHit.text(),new RegExp(sample.f.r.round));
 }finally{await server.close();}
});

test('public input rejects oversized and invalid data before reads; crossed, pruned, stale, and unavailable proof stays hidden',async()=>{
 const {server,ordinary:[one,two],readCount}=await publicParticipantFixture();
 try{
  const locator=toCompact(one.url),good=form(locator,one.recipient);
  for(const [body,status,origin] of [
   [form('https://invalid.example/abc',one.recipient),400],[form(one.locator,one.recipient),400],
   [form(locator,'G'.repeat(56)),400],[form(locator,one.recipient),403,'https://invalid.example'],
   [new URLSearchParams([...good,['rpc','https://invalid.example']]),400],[new URLSearchParams({...Object.fromEntries(good),locator:'a'.repeat(4200)}),413],
  ]){
   const r=await post(server,body,origin);a.equal(r.status,status);
   a.doesNotMatch(await r.text(),noProof);
  }
  const streamed=await new Promise((resolve,reject)=>{
   const w=request(server.url,{method:'POST',headers:{origin:server.origin,'Content-Type':'application/x-www-form-urlencoded'}},
    res=>{res.resume();res.once('end',()=>resolve(res.statusCode));});
   w.once('error',reject);w.write('locator='+('x'.repeat(4000)));w.end();
  });
  a.equal(streamed,413);a.equal(readCount(),0);
  const crossed=await post(server,form(locator.replace(one.f.r.round,two.f.r.round),one.recipient));
  a.equal(crossed.status,422);a.doesNotMatch(await crossed.text(),noProof);a.equal(one.f.sims.length+two.f.sims.length,0);
  for(const [mode,status] of [['pruned',422],['stale',422],['unavailable',503]]){
   one.f.mode(mode);
   const r=await post(server,good);
   a.equal(r.status,status,mode);a.doesNotMatch(await r.text(),noProof);
  }
 }finally{await server.close();}
});

test('public bounded gate caps read starts and retains the slot after timeout until the old read drains',async()=>{
 let time=100;
 const cap=createPublicReadGate({maxChecks:2,windowMs:80,responseMs:20,now:()=>time});
 let resolveRead;
 const neverFinishes=new Promise(resolve=>{resolveRead=resolve;});
 const timed=cap(()=>neverFinishes);
 await a.rejects(timed,e=>e.status===503&&e.retryAfter===2);
 await a.rejects(cap(()=>a.fail('should not start a second backend call')),e=>e.status===429);
 resolveRead('late success must not be returned');
 await new Promise(resolve=>setImmediate(resolve));
 a.equal(await cap(()=>42),42);
 await a.rejects(cap(()=>a.fail('rate limit should stop this call')),e=>e.status===429&&e.retryAfter===1);
 time+=80;a.equal(await cap(()=>43),43);
});

test('public HTTP surface applies bounded rate limiting and hides prior results',async()=>{
 const {server,ordinary:[one],readCount}=await publicParticipantFixture();
 try{
  const input=form(toCompact(one.url),one.recipient);
  for(let i=0;i<8;i++)a.equal((await post(server,input)).status,200);
  const before=readCount();
  const r=await post(server,input);
  a.equal(r.status,429);a.ok(Number(r.headers.get('retry-after'))>0);
  a.match(await r.text(),/No assignment or amounts are shown/);a.equal(readCount(),before);
 }finally{await server.close();}
});
