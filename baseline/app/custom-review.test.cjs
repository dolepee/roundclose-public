'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const reviewers=[g(71),g(72),g(73)],recipients=[g(81),g(82)],saltHex='42'.repeat(32),pool='9000000';
function envelope(operation,sponsor,seq){
 return new TransactionBuilder(new Account(sponsor,seq),{fee:'100',networkPassphrase:Networks.TESTNET,
  timebounds:{minTime:'0',maxTime:'1800000000'}}).addOperation(operation).build();
}
function receipt(operation,sponsor,seq,ledger){
 // Synthetic and unsigned, never a live receipt.
 const tx=envelope(operation,sponsor,seq);
 assert.equal(tx.signatures.length,0);
 return {hash:Buffer.from(tx.hash()).toString('hex'),envelopeXdr:tx.toXDR(),status:'SUCCESS',ledger};
}
function fixture(title,sponsor,issuer){
 const sac=new Asset('RCUSD',issuer).contractId(Networks.TESTNET),id=deploymentId(sponsor,saltHex);
 const fields={title,asset:sac,sponsor,cap:'1',now:'100',decision:'158',claim:'194',
  reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],
  csv:'name,address,amount,lane\nPrivate label,'+recipients[0]+',0.6,clear\nQuiet team,'+recipients[1]+',0.3,hold'};
 const {policy,grants}=inspectDraft(fields).preview;
 const state={funded:true,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n};
 const model={id,network:Networks.TESTNET,ledger:112,wasmHash:TESTED_WASM,policy,pool,state,
  asset:{sac,issuer,code:'RCUSD'},bonuses:grants.map(x=>x.bonus),receipts:[]};
 return {id,model,input:plannerInput(fields),issuer,
  deploy:receipt(deploymentOperation(normalizePolicy(policy),saltHex),sponsor,'101',108),
  fund:receipt(new Contract(id).call('fund'),sponsor,'102',111)};
}
async function listen(t,app){
 await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(()=>app.close());
 const base='http://127.0.0.1:'+app.address().port;
 return {get:path=>fetch(base+path),post:(path,data)=>fetch(base+path,{method:'POST',body:new URLSearchParams(data)})};
}
test('verified custom attach routes assignment, preview and receipt to that exact rechecked round',async t=>{
 const original=fixture('Default round',g(51),g(52)),a=fixture('Custom A',g(61),g(62)),b=fixture('Custom B',g(63),g(64));
 const fixtures=[a,b],reads=[],prepares=[],receipts=[];
 let defaultReads=0,blockId;
 const {get,post}=await listen(t,createApp({
  readModel:async()=>{defaultReads++;return original.model;},
  organizerChain:proof=>organizerRound(proof,{
    readReceipt:async hash=>fixtures.flatMap(f=>[f.deploy,f.fund]).find(r=>r.hash===hash),
    readFundedRound:async ({round})=>{
     reads.push(round);
     if(round===blockId)throw Error('Simulated verification unavailable');
     return fixtures.find(f=>f.id===round)?.model;
    },
   }),
  prepare:async (m,address,choice)=>{
   prepares.push(m.id);
   const tx=envelope(new Contract(m.id).call(choice,new Address(address).toScVal()),address,'103');
   return {choice,hash:Buffer.from(tx.hash()).toString('hex'),fee:100n,expires:'2027-01-15T08:00:00.000Z',unsigned:tx.toXDR()};
  },
  receipt:async (read,address,hash)=>{
   const model=await read({fresh:true});
   receipts.push({round:model.id,address,hash});
   return {model,receipt:{status:'not-found',title:'No confirmed receipt yet',detail:'Nothing was sent.'}};
  },
 }));
 async function attach(f){
  const res=await post('/organizer/chain',{savedDraft:JSON.stringify(f.input),phase:'attach',assetIssuer:f.issuer,saltHex,deployHash:f.deploy.hash,fundHash:f.fund.hash});
  assert.equal(res.status,200);
  const body=await res.text();
  assert.match(body,/Independently checked funding receipt/);
  assert.ok(body.includes(f.id));
  const path=body.match(/href="(\/review\/round\/[a-f0-9]{32})">Review this exact round/)?.[1];
  assert.ok(path);assert.ok(!path.includes(f.id));assert.doesNotMatch(path,/Private|Quiet/);
  return path;
 }
 const routeA=await attach(a),routeB=await attach(b);assert.notEqual(routeA,routeB);
 assert.deepEqual(reads,[a.id,b.id]);
 const open=await get(routeA);assert.equal(open.status,200);
 assert.ok((await open.text()).includes(routeA+'/assignment'));
 const assigned=await post(routeA+'/assignment',{reviewer:reviewers[0]});assert.equal(assigned.status,200);
 const html=await assigned.text();
 assert.ok(html.includes('name="round" value="'+a.id+'"'));
 assert.ok(html.includes('action="'+routeA+'/prepare"'));assert.ok(html.includes('action="'+routeA+'/receipt"'));
 assert.ok(!html.includes(original.id));assert.doesNotMatch(html,/Private label|Quiet team/);
 const cross=await post(routeA+'/prepare',{reviewer:reviewers[0],round:b.id,vote:'reject'});
 assert.equal(cross.status,409);assert.deepEqual(prepares,[]);
 const preview=await post(routeA+'/prepare',{reviewer:reviewers[0],round:a.id,vote:'reject'});
 assert.equal(preview.status,200);const exact=await preview.text();
 assert.match(exact,/reject\(Address\)/);assert.ok(exact.includes(a.id));assert.ok(exact.includes(routeA+'/receipt'));
 const hash=exact.match(/name="expected_hash" value="([a-f0-9]{64})"/)?.[1];assert.ok(hash);
 assert.deepEqual(prepares,[a.id]);
 const check=await post(routeA+'/receipt',{reviewer:reviewers[0],round:a.id,hash,expected_hash:hash});
 assert.equal(check.status,200);assert.match(await check.text(),/No confirmed receipt yet/);
 assert.deepEqual(receipts,[{round:a.id,address:reviewers[0],hash}]);
 assert.deepEqual(reads,[a.id,b.id,a.id,a.id,a.id,a.id,a.id,a.id]);
 const other=await post(routeB+'/assignment',{reviewer:reviewers[0]});assert.ok((await other.text()).includes('name="round" value="'+b.id+'"'));
 assert.equal(defaultReads,0);
 const unknown=await get('/review/round/'+'0'.repeat(32));assert.equal(unknown.status,404);
 assert.match(await unknown.text(),/No other round was opened/);assert.equal(defaultReads,0);
 blockId=a.id;
 assert.equal((await get(routeA)).status,502);
 const stillBlocked=await post(routeA+'/prepare',{reviewer:reviewers[0],round:a.id,vote:'approve'});
 assert.equal(stillBlocked.status,502);assert.match(await stillBlocked.text(),/No other round was opened/);
 assert.deepEqual(prepares,[a.id]);assert.equal(defaultReads,0);
 const fallback=await post('/review/assignment',{reviewer:reviewers[0]});
 assert.ok((await fallback.text()).includes('name="round" value="'+original.id+'"'));assert.equal(defaultReads,1);
 const practice=await get('/review/practice');assert.equal(practice.status,200);
 assert.match(await practice.text(),/Practice/);
});
test('default offline preview refuses custom URLs and still opens only reviewer practice',async t=>{
 let calls=0;const {get}=await listen(t,createApp({localOnly:true,readModel:()=>{calls++;throw Error();},organizerChain:()=>{calls++;throw Error();}}));
 const res=await get('/review/round/'+'1'.repeat(32));assert.equal(res.status,403);
 assert.match(await res.text(),/No other round was opened/);
 assert.equal((await get('/review')).status,200);assert.equal(calls,0);
});
