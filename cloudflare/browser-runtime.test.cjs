'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),dist=path.join(root,'cloudflare-dist'),S=require('@stellar/stellar-sdk'),M=require('../app/product-model.cjs'),R=require('../app/public-native-round-readonly.cjs');
const f=JSON.parse(fs.readFileSync(path.join(root,'evidence/sbr7q/final-state-derived.json'))),entry=fs.readFileSync(path.join(__dirname,'browser-entry.js'),'utf8'),bundle=fs.readFileSync(path.join(dist,'roundclose-browser.js'),'utf8'),sdk=fs.readFileSync(path.join(dist,'stellar-sdk.min.js'),'utf8');
function browser(){const ctx=vm.createContext({TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,Buffer:undefined,console,crypto:crypto.webcrypto,structuredClone,URL,URLSearchParams,fetch:()=>{throw Error('NO_EXTERNAL')},AbortSignal,AbortController,Event,EventTarget,MessageEvent,Headers,Request,Response,ReadableStream,TransformStream,Blob,FormData,performance,setTimeout,clearTimeout,atob,btoa});
 try{vm.runInContext(sdk,ctx)}catch(e){throw Error('SDK browser VM: '+e.message);}assert.equal(typeof ctx.StellarSdk.hash,'function');
 assert.ok(bundle.includes(entry));try{vm.runInContext(bundle.replace(entry,'globalThis.fixtureModules={model:RC_REQUIRE("./product-model.cjs"),reader:RC_REQUIRE("./public-native-round-readonly.cjs"),view:RC_REQUIRE("./product-view.cjs")};'),ctx)}catch(e){throw Error('browser modules: '+e.message);}return ctx.fixtureModules;}
const j=x=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?v.toString():v);
test('actual shipped browser bundle executes exact planner SHA/manifest and lifecycle parity',()=>{
 const b=browser().model,n=M.buildDraft(),bx=b.buildDraft();assert.equal(j(b.exportPracticeManifest(bx)),j(M.exportPracticeManifest(n)));let x=bx,y=n;
 for(const [a,i] of [['fund'],['claim-base',0],['approve',0],['approve',1],['claim-tranche',2],['claim-passed'],['close']]){x=b.reduce(x,a,i);y=M.reduce(y,a,i);assert.equal(j(x.state),j(y.state));assert.equal(j(b.accounting(x)),j(M.accounting(y)));}
 const man=JSON.stringify(b.exportPracticeManifest(x)),reopened=b.importPracticeManifest(man);assert.equal(reopened.state.funded,false);assert.equal(j(b.exportPracticeManifest(reopened)),man);assert.throws(()=>b.importPracticeManifest(man.replace('draftSha256','bad')));
});
test('actual shipped browser SDK + reader replay exact public state, wrong code denied, no transport',()=>{
 const b=browser().reader,input={round:f.round,batchRaw:JSON.stringify(f.batch),horizonRaw:JSON.stringify(f.horizon),checkpointRaw:JSON.stringify(f.checkpoint),clock:f.clock};
 assert.equal(j(b.project(input)),j(R.project(input)));assert.equal(b.project(input).closed,true);assert.equal(j(b.keys(f.round)),j(R.keys(f.round)));
 const c=structuredClone(f),k=R.keys(f.round);c.batch.result.entries.find(x=>x.key===k.code).xdr=c.batch.result.entries.find(x=>x.key===k.round).xdr;assert.throws(()=>b.project({...input,batchRaw:JSON.stringify(c.batch)}),/WASM/);assert.throws(()=>b.keys(S.Asset.native().contractId(S.Networks.TESTNET)));
});
test('static dist explicit only, CSP forms cannot POST, no private/raw paths',()=>{
 const files=[];function rec(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())rec(p);else files.push(path.relative(dist,p));}}rec(dist);
 assert.deepEqual(files.sort(),['404.html','LICENSES.txt','_headers','evidence/index.html','favicon.svg','guide/index.html','index.html','inspect/index.html','product.css','proof/recorded-timeout/index.html','roundclose-browser.js','stellar-sdk.min.js','workspace/index.html'].sort());
 const h=fs.readFileSync(path.join(dist,'_headers'),'utf8');assert.match(h,/form-action 'none'/);assert.match(h,/connect-src https:\/\/soroban-rpc.testnet.stellar.gateway.fm https:\/\/horizon-testnet.stellar.org/);const home=fs.readFileSync(path.join(dist,'index.html'),'utf8'),proof=fs.readFileSync(path.join(dist,'evidence/index.html'),'utf8');assert.match(home,/Public Testnet/);assert.match(proof,/0\.8/);assert.equal(new Set([...proof.matchAll(/https:\/\/horizon-testnet.stellar.org\/transactions\/([a-f0-9]{64})/g)].map(x=>x[1])).size,13);assert.doesNotMatch(home,/Request personal wallet signature/);
});
