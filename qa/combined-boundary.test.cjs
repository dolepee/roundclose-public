'use strict';
const a=require('node:assert/strict'),{test}=require('node:test');
const {start}=require('../app/native-public-release-fixture.cjs');
const {startHeldOfficialDesk}=require('../baseline/app/native-generic-server.cjs');
test('combined native wallet mount is explicit, same-origin-only, not default/public or recorded evidence',async()=>{
 a.throws(()=>startHeldOfficialDesk('/tmp/never-opened'));
 for(const opts of [{},{productFixture:true},{walletFixture:true}]){
  const s=await start(opts);try{a.equal((await fetch(s.origin+'/native-action')).status,404);}finally{await s.close();}
 }
 const s=await start({productFixture:true,walletFixture:true});
 try{
  const home=await(await fetch(s.origin)).text();a.match(home,/Open native wallet QA/);
  const r=await fetch(s.origin+'/native-action'),text=await r.text();a.equal(r.status,200);a.match(text,/Offline fixture only/);
  a.equal((await fetch(s.origin+'/api/send',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403);
  a.equal((await fetch(s.origin+'/api/send',{method:'POST',headers:{origin:s.origin,'content-type':'application/json'},body:'{}'})).status,403);
  a.equal((await fetch(s.origin+'/api/send')).status,404);
  const evidence=await(await fetch(s.origin+'/evidence')).text();a.equal((evidence.match(/href="https:\/\/horizon-testnet.stellar.org\/transactions\//g)||[]).length,13);a.doesNotMatch(evidence,/Synthetic QA only/);
 }finally{await s.close();}
});
