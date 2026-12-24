'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const fs=require('node:fs');
const {createApp}=require('./server.cjs');
const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const {Networks}=require('@stellar/stellar-sdk');
const {sample}=require('./operator-model.cjs');

const forbidden=async()=>{throw Error('Read-only wallet helper must not call any chain path');};
const paths=['/organizer/varial-sdk.js','/organizer/native-wallet-onboarding.js'];
async function run(config,fn){
  const app=createApp({readModel:forbidden,organizerChain:forbidden,...config}).listen(0,'127.0.0.1');
  await once(app,'listening');
  const base='http://127.0.0.1:'+app.address().port;
  try{await fn(base);}finally{await new Promise(resolve=>app.close(resolve));}
}
test('native organizer wallet helper is off by default and in practice or without chain configuration',async()=>{
  for(const cfg of [{},{nativeWalletSetup:true,localOnly:true},{nativeWalletSetup:true,organizerChain:undefined}]){
    await run(cfg,async base=>{
      const r=await fetch(base+'/organizer'); assert.equal(r.status,200);
      assert.doesNotMatch(r.headers.get('content-security-policy'),/script-src/);
      assert.doesNotMatch(await r.text(),/data-native-wallet-setup|<script/);
      for(const p of paths)assert.equal((await fetch(base+p)).status,404);
    });
  }
});
test('only true local opt-in mounts the exact pinned official browser SDK and account helper',async()=>{
  await run({nativeWalletSetup:true},async base=>{
    const r=await fetch(base+'/organizer'); const page=await r.text();
    assert.match(r.headers.get('content-security-policy'),/script-src 'self'/);
    assert.doesNotMatch(r.headers.get('content-security-policy'),/unsafe|connect-src/);
    assert.match(page,/Use my Varial Testnet account/);
    assert.match(page,new RegExp(NATIVE_TESTNET_SAC));
    assert.ok(page.includes(Networks.TESTNET));
    assert.doesNotMatch(page,/Sign transaction|Submit to Stellar/);
    const asset=await fetch(base+paths[0]);
    assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/javascript/);
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()),fs.readFileSync(require.resolve('@stellar/varial-sdk')));
    const script=await fetch(base+paths[1]); assert.equal(script.status,200);
    assert.doesNotMatch(await script.text(),/\bsignTransaction\b|\bsubmitTransaction\b|localStorage|sessionStorage/);
    assert.equal((await fetch(base+paths[1],{method:'POST',body:'data'})).status,404);
  });
});
test('fictional and issued-token forms remain script-free after opt-in',async()=>{
  await run({nativeWalletSetup:true},async base=>{
    const demo=await fetch(base+'/organizer?example=1');
    assert.doesNotMatch(demo.headers.get('content-security-policy'),/script-src/);
    assert.doesNotMatch(await demo.text(),/data-native-wallet-setup|<script/);
    const existing=await fetch(base+'/organizer/preview',{method:'POST',body:new URLSearchParams(sample)});
    assert.equal(existing.status,200);
    assert.doesNotMatch(existing.headers.get('content-security-policy'),/script-src/);
    assert.doesNotMatch(await existing.text(),/data-native-wallet-setup|<script/);
  });
});
