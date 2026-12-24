'use strict';
require('../Loopback-Only.cjs');
const {test}=require('node:test'),a=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto');
const {startPublicCap66FixtureDesk,startHeldOfficialPublicCap66Desk,KNOWN_LOCATOR}=require('./native-public-cap66-desk.cjs');
const route='/proof/recorded-timeout',prefix='https://horizon-testnet.stellar.org/transactions/';
const hashes=['078ccfbedbaadb17ea4c3d6d660fb48d48d3deff8864901ae0625b67d752e19d','ed84c74765ff0974d2f5321dc7a852473a17aefb57b9200dae096cd1d9a5743e','39537c16a0bc2aeb56dccab89c52a18c186ea908ec3874440c36bd0b449ce430','16ece8bf4d961510192db7cfeb51011afa536cde9eee48c66c461f82acf1e62e'];
const req=(s,p,method='GET',body='',headers={})=>new Promise((resolve,reject)=>{
 const u=new URL(s.origin);const r=http.request({hostname:'127.0.0.1',port:u.port,path:p,method,headers},v=>{let b='';v.setEncoding('utf8');v.on('data',x=>b+=x);v.on('end',()=>resolve({status:v.statusCode,b,headers:v.headers}));});r.on('error',reject);r.end(body);
});
test('held production and default fixture never mount the record',async()=>{
 a.throws(()=>startHeldOfficialPublicCap66Desk({}));
 const s=await startPublicCap66FixtureDesk({sample:KNOWN_LOCATOR,reader:{project(){throw Error('not called')}}});
 try{a.equal((await req(s,route)).status,404);a.doesNotMatch((await req(s,'/')).b,/Open recorded Dec 22/);}finally{await s.close()}
});
test('explicit local exhibit is byte exact, read-only; failure remains separate',async()=>{
 let reads=0;const s=await startPublicCap66FixtureDesk({sample:KNOWN_LOCATOR,recordedFixture:true,reader:{project(){reads++;throw Error('fabricated no verification');}}});
 try{
 let x=await req(s,route);a.equal(x.status,200);a.equal(crypto.createHash('sha256').update(x.b).digest('hex'),'7e7b0a768ae8199712f6aa15f31b603e1a918f151d35339ae7bdbf82ce57e7bd');
 a.match(x.b,/No live verification/);a.match(x.b,/No held approval or payout proved/);a.deepEqual([...x.b.matchAll(/href="https:\/\/horizon-testnet.stellar.org\/transactions\/([a-f0-9]{64})"/g)].map(z=>z[1]),hashes);
 a.match(x.headers['content-security-policy'],/style-src 'sha256-/);a.equal(x.headers['referrer-policy'],'no-referrer');a.equal((await req(s,route,'POST')).status,405);a.equal((await req(s,route+'-other')).status,404);a.equal(reads,0);
 a.match((await req(s,'/')).b,/href="\/proof\/recorded-timeout"/);a.match((await req(s,'/proof')).b,/historical example, no live verification/);
 a.doesNotMatch((await req(s,'/participant/paired-testnet')).b,/Open recorded Dec 22/);
 const l=KNOWN_LOCATOR,form=new URLSearchParams({round:l.round,outerHash:l.deploy.outerHash,innerHash:l.deploy.innerHash,deployLedger:l.deploy.ledger,fundHash:l.fund.hash,fundLedger:l.fund.ledger}).toString();
 x=await req(s,'/proof','POST',form,{origin:s.origin,'content-type':'application/x-www-form-urlencoded','content-length':Buffer.byteLength(form)});
 a.equal(x.status,422);a.match(x.b,/Evidence not verified/);a.match(x.b,/No assignment, balance or state is shown/);a.match(x.b,/historical example, no live verification/);a.doesNotMatch(x.b,/id="result"/);a.equal(reads,1);
 }finally{await s.close()}
});
