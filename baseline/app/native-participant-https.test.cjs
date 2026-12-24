'use strict';

const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {request}=require('node:http');
const {createApp}=require('./server.cjs');
const {canonicalParticipantOrigin,publicShareUrl}=require('./native-round-share-link.cjs');
const {startNativePublicParticipantPreview}=require('./native-participant-fixture-desk.cjs');
const {participantFixture}=require('./native-participant-flow-fixture.cjs');
const {verifiedReferences}=require('./native-round-sharing-fixture.cjs');

const route='/organizer/native-current-round';
const fakeOrigin='https://roundclose.example';
const locals=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;};
const stop=server=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
const form=(origin,saved)=>({method:'POST',headers:{origin},body:new URLSearchParams(saved)});

test('the participant origin is an explicit canonical HTTPS origin without secret or navigational fields',()=>{
 for(const good of ['https://roundclose.example','https://roundclose.example:8443','https://127.0.0.1:9443'])
  a.equal(canonicalParticipantOrigin(good),good);
 for(const bad of [undefined,null,false,'','http://roundclose.example','//roundclose.example','https://roundclose.example/',
  'https://ROUNDclose.example','https://roundclose.example:443','https://roundclose.example:0','https://roundclose.example:65536',
  'https://roundclose.example/path','https://roundclose.example?','https://roundclose.example#',
  'https://name@roundclose.example','https://name:secret@roundclose.example','https://roundclose.example.',
  ' https://roundclose.example','https://roundclose.example\\@invalid.example','https://not_a_dns_name.example'])
  a.throws(()=>canonicalParticipantOrigin(bad),/canonical HTTPS participant origin/);
 a.throws(()=>createApp({localOnly:true,participantPublicOrigin:fakeOrigin}),/current round check/);
});

test('the integrated private organizer emits its configured HTTPS link only from same-round verified evidence',async()=>{
 const [one,two]=await Promise.all([participantFixture(),participantFixture()]);
 const [first,second]=await Promise.all([verifiedReferences(one.f),verifiedReferences(two.f)]);
 const app=one.f.app({participantPublicOrigin:fakeOrigin}),origin=await locals(app),page=origin+route;
 try{
  one.f.calls.splice(0);
  const initial=await fetch(page);
  a.equal(initial.status,200);a.doesNotMatch(await initial.text(),/id="participant-share-url"/);
  const crossed=await fetch(page,form(origin,{...first,fundReference:second.fundReference}));
  a.equal(crossed.status,400);a.doesNotMatch(await crossed.text(),/id="participant-share-url"/);a.deepEqual(one.f.calls,[]);
  const forged=await fetch(page,form(fakeOrigin,first));
  a.equal(forged.status,403);a.deepEqual(one.f.calls,[]);
  const reply=await fetch(page,{...form(origin,first),headers:{origin,'X-Forwarded-Host':'wrong.invalid','X-Forwarded-Proto':'http'}});
  a.equal(reply.status,200);
  const body=await reply.text(),shared=publicShareUrl(one.locator,true,fakeOrigin);
  a.match(body,/Your organizer desk stays private/);
  a.ok(body.includes('href="'+shared+'"'));
  a.doesNotMatch(shared,/wrong.invalid|private|draft|Cleared|[?]/);
  a.notEqual(new URL(shared).origin,origin);
  one.f.mode('pruned');
  const stale=await fetch(page,form(origin,first));
  a.equal(stale.status,422);a.doesNotMatch(await stale.text(),/id="participant-share-url"/);
 }finally{await stop(app);}
});

test('configured participant entry uses a fixed host and same-origin submit guard, never forwarded headers',async()=>{
 await a.rejects(startNativePublicParticipantPreview({participantPublicOrigin:'http://wrong.invalid'}),/canonical HTTPS/);
 const desk=await startNativePublicParticipantPreview({participantPublicOrigin:fakeOrigin});
 const access=(path,{headers={},method='GET'}={})=>new Promise((resolve,reject)=>{
  const q=request(desk.loopbackOrigin+path,{headers,method},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  q.on('error',reject);q.end();
 });
 try{
  const host={'Host':'roundclose.example'};
  a.equal(desk.origin,fakeOrigin);a.equal((await fetch(desk.loopbackOrigin)).status,421);
  a.equal(await access('/',{headers:{'X-Forwarded-Host':'roundclose.example','X-Forwarded-Proto':'https'}}),421);
  a.equal(await access('/participant/native-testnet',{headers:{...host,'X-Forwarded-Host':'wrong.invalid','X-Forwarded-Proto':'http'}}),200);
  a.equal(await access('/participant/native-testnet',{method:'POST',headers:{...host,Origin:'https://wrong.invalid',
    'X-Forwarded-Host':'roundclose.example','Content-Type':'application/x-www-form-urlencoded'}}),403);
  for(const path of ['/organizer','/organizer/native-current-round','/organizer/native-reopen','/participant-wallet.js',
   '/review/assignment','/payout/prepare','/send','/rpc']){
   a.equal(await access(path,{headers:host}),404,path);
   a.equal(await access(path,{method:'POST',headers:{...host,Origin:fakeOrigin}}),404,path);
  }
 }finally{await desk.close();}
});
