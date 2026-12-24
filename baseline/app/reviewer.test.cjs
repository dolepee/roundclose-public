'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {once}=require('node:events');
const {Account,Address,Networks,SorobanDataBuilder,StrKey,TransactionBuilder,xdr,scValToNative}=require('@stellar/stellar-sdk');
const {reviewerCase,renderReview}=require('./reviewer.cjs');
const {practice}=require('./reviewer-practice.cjs');
const {prepareBallot,readBallotReceipt,inspectEnvelope}=require('./reviewer-wallet.cjs');
const {createApp}=require('./server.cjs');

const hash='ca'.repeat(32);
const fixture=()=>practice('start',true);
const mockChain=({network=Networks.TESTNET,ledger=106,fee=8980n,authCount=1,error=false}={})=>{
 const calls=[];
 return {calls,api:{async getNetwork(){calls.push('network');return {passphrase:network};},async getAccount(a){calls.push('account');return new Account(a,'345');},
  async simulateTransaction(t){calls.push('simulate');if(error)return {_parsed:true,error:'unavailable',latestLedger:ledger};
   const f=t.operations[0].func.invokeContract;
   const auth=new xdr.SorobanAuthorizationEntry({credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation:new xdr.SorobanAuthorizedInvocation({function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(f),subInvocations:[]})});
   return {_parsed:true,latestLedger:ledger,minResourceFee:fee.toString(),transactionData:new SorobanDataBuilder().setResourceFee(fee),
    result:{auth:Array.from({length:authCount},()=>auth)}};
  },sendTransaction(){throw Error('Review path must not broadcast');}}};
};

test('one rejection leaves amount held and prevents the same reviewer from preparing another vote',()=>{
 const f=practice('reject-held'); const c=reviewerCase(f.model,f.address);
 assert.deepEqual([c.state,c.rejections,c.disputed,c.tranchePaid,c.allowed],['held',1,30000000n,0n,false]);
 assert.match(renderReview(f.model,{address:f.address}),/3 RCUSD still held/);
});
test('majority is not payment and partial redistribution shows exact remaining amount',()=>{
 const f=practice('rejected');
 assert.match(renderReview(f.model,{address:f.address}),/Rejected, redistribution in progress/);
 assert.match(renderReview(f.model,{address:f.address}),/3 RCUSD still to be collected/);
 f.model.state.tranche_paid=1; f.model.state.total_paid+=12000000n;
 assert.match(renderReview(f.model,{address:f.address}),/1\.8 RCUSD still to be collected/);
 assert.doesNotMatch(renderReview(f.model,{address:f.address}),/Disputed award redistributed/);
 const settled=practice('settled');
 assert.match(renderReview(settled.model,{address:settled.address}),/Disputed award redistributed/);
 assert.match(renderReview(settled.model,{address:settled.address}),/3 RCUSD paid from the disputed award/);
});
test('approval remains unpaid until the disputed recipient actually collects',()=>{
 const f=fixture(); f.model.state.approvals=3;f.model.state.decision=['Approved'];
 assert.match(renderReview(f.model,{address:f.address}),/Approved, payment not yet sent/);
 f.model.state.total_paid+=30000000n;f.model.state.tranche_paid=8;
 assert.match(renderReview(f.model,{address:f.address}),/Disputed award paid/);
});
test('review desk distinguishes last legal claim ledger, ended claim window, and completed refund',()=>{
 const f=fixture();const m=f.model;
 Object.assign(m.state,{decision:['Approved'],approvals:3});
 m.ledger=m.policy.claim_end;
 assert.match(renderReview(m,{address:f.address}),/3 RCUSD still to be collected/);
 m.ledger++;
 let html=renderReview(m,{address:f.address});assert.match(html,/Claim window ended/);
 assert.match(html,/3 RCUSD remains unclaimed/);
 assert.doesNotMatch(html,/still to be collected|can collect|refunded to the sponsor/);
 Object.assign(m.state,{closed:true,total_refunded:30000000n});
 html=renderReview(m,{address:f.address});
 assert.match(html,/0 RCUSD paid from the disputed award · 3 RCUSD refunded to the sponsor/);
 assert.doesNotMatch(html,/still to be collected|can collect/);
 Object.assign(m.state,{total_paid:280000000n,tranche_paid:8,total_refunded:0n});
 assert.match(renderReview(m,{address:f.address}),/Disputed award paid/);
});
test('contract cutoff is inclusive and inconsistent or duplicate-review records fail closed',()=>{
 const f=fixture();f.model.ledger=120;assert.equal(reviewerCase(f.model,f.address).allowed,true);
 f.model.ledger=121;assert.equal(reviewerCase(f.model,f.address).allowed,false);
 assert.match(renderReview(f.model,{address:f.address}),/Review window ended/);
 f.model.state.rejections=1;f.model.state.approvals=1;assert.throws(()=>reviewerCase(f.model,f.address),/incomplete/);
});
test('unassigned, secret-shaped and pasted markup are not displayed as wallet fields',()=>{
 const f=fixture();const outside=StrKey.encodeEd25519PublicKey(Buffer.alloc(32,91));
 assert.equal(reviewerCase(f.model,outside).assigned,false);
 const marked='S<script>alert("not a wallet")</script>';
 const s=renderReview(f.model,{address:marked});
 assert.doesNotMatch(s,/<script|not a wallet/);
 assert.match(s,/Never enter a secret key or recovery phrase/);
});
test('official pinned SDK builds unsigned exact named reject and approve with one reviewer, contract, and Testnet hash',async()=>{
 const f=fixture();
 for(const choice of ['approve','reject']){
  const {api,calls}=mockChain();const b=await prepareBallot(api,f.model,f.address,choice);
  const t=TransactionBuilder.fromXDR(b.unsigned,Networks.TESTNET), publicTx=TransactionBuilder.fromXDR(b.unsigned,Networks.PUBLIC);
  assert.equal(t.source,f.address); assert.equal(t.signatures.length,0); assert.equal(t.operations.length,1);
  const op=t.operations[0], inv=op.func.invokeContract;
  assert.equal(Address.fromScAddress(inv.contractAddress).toString(),f.model.id);
  assert.equal(Buffer.from(inv.functionName.bytes).toString(),choice);
  assert.deepEqual(inv.args.map(scValToNative),[f.address]);
  assert.equal(b.hash,Buffer.from(t.hash()).toString('hex'));assert.notEqual(b.hash,Buffer.from(publicTx.hash()).toString('hex'));
  assert.equal(b.fee,9980n);assert.deepEqual(calls,['network','account','simulate']);
  assert.equal(inspectEnvelope(b.unsigned,b.hash,{reviewer:f.address,round:f.model.id}),null,'unsigned must not count as a receipt');
 }
});
test('preparation rejects Mainnet, an over-cap fee, changed deadline, failed simulation and alternative authorization',async()=>{
 const f=fixture();
 for(const [options,message] of [[{network:Networks.PUBLIC},/Stellar Testnet/],[{fee:25001n},/fee limit/],[{ledger:121},/deadline/],[{error:true},/did not confirm/],[{authCount:2},/did not confirm/]]){
  const {api,calls}=mockChain(options);await assert.rejects(()=>prepareBallot(api,f.model,f.address,'reject'),message);
  if(options.network)assert.deepEqual(calls,['network']);
 }
});
test('unknown, wrong and unconfirmed receipts never turn into a payment or offer a retry vote',async()=>{
 const f=fixture();
 for(const [raw,verify,status] of [[{status:'NOT_FOUND'},()=>null,'not-found'],[{status:'SUCCESS',ledger:101,envelopeXdr:'irrelevant'},()=>null,'mismatch'],[{status:'SUCCESS',ledger:102,envelopeXdr:'valid elsewhere'},()=> 'reject','unreconciled']]){
  const api={getNetwork:async()=>({passphrase:Networks.TESTNET}),getTransaction:async()=>raw};
  const read=async opt=>{assert.deepEqual(opt,{fresh:true});return f.model;};
  const {receipt}=await readBallotReceipt(api,read,f.address,hash,{verify});assert.equal(receipt.status,status);
  const html=renderReview(f.model,{address:f.address,receipt,receiptHash:hash});
  assert.doesNotMatch(html,/Review exact vote|Disputed award redistributed/);
 }
});
test('receipt statement attests the vote, not payout; exact checked hash remains a Testnet link',async()=>{
 const f=practice('reject-held');
 const api={getNetwork:async()=>({passphrase:Networks.TESTNET}),getTransaction:async()=>({status:'SUCCESS',ledger:102,envelopeXdr:'stub'} )};
 const checked=await readBallotReceipt(api,async()=>f.model,f.address,hash,{verify:(x,got,scope)=>{
  assert.deepEqual([x,got,scope],['stub',hash,{reviewer:f.address,round:f.model.id}]);return 'reject';
 }});
 const html=renderReview(f.model,{address:f.address,receipt:checked.receipt,receiptHash:hash,expectedHash:hash});
 assert.match(html,/Rejection vote recorded/);assert.match(html,/A vote is not a payment/);assert.match(html,/Disputed award still held/);
 assert.ok(html.includes('https://stellar.expert/explorer/testnet/tx/'+hash));assert.match(html,/readonly/);
});

async function withServer(opts,fn){
 const s=createApp(opts).listen(0,'127.0.0.1');if(!s.listening)await once(s,'listening');
 const base='http://127.0.0.1:'+s.address().port;
 try{await fn({base,get:(path)=>fetch(base+path),post:(path,body,headers={})=>fetch(base+path,{method:'POST',body:new URLSearchParams(body),headers})});}
 finally{s.close();}
}

test('cold practice: select one case and exact vote, then observe held, available and paid, with zero ledger requests',async()=>{
 let reads=0; await withServer({readModel:async()=>{reads++;throw Error('Must not read');}},async({get,post})=>{
  assert.match(await(await get('/review/practice')).text(),/Open the sample dispute/);
  const f=fixture(),assigned=await(await get('/review/practice?case=assigned')).text();assert.match(assigned,/Review exact vote/);
  assert.match(assigned,/Three|3 cleared teams/);
  const draft=await(await post('/review/practice/prepare',{reviewer:f.address,round:f.model.id,vote:'reject'})).text();
  assert.match(draft,/Reject this award/);assert.match(draft,/This creates no wallet request/);assert.doesNotMatch(draft,/Get the unsigned wallet request|albedo\.link/);
  assert.match(await(await get('/review/practice?phase=reject-held')).text(),/3 RCUSD still held/);
  assert.match(await(await get('/review/practice?phase=rejected')).text(),/redistribution in progress/);
  assert.match(await(await get('/review/practice?phase=settled')).text(),/Disputed award redistributed/);
 });assert.equal(reads,0);
});
test('normal route verifies assignment and round before preparation; stale, duplicate, invalid and cross-origin submissions fail closed',async()=>{
 const f=fixture();let prepares=0, receipts=0;
 await withServer({readModel:async()=>f.model,prepare:async(_m,a,v)=>{prepares++;assert.equal(a,f.address);return {choice:v,hash,expires:'2026-12-18T11:00:00.000Z',fee:9978n,unsigned:'mock-unsigned-request'};},receipt:async()=>{receipts++;return {model:f.model,receipt:{status:'not-found',title:'No confirmed receipt yet',detail:'Wait.'}};}},async({base,get,post})=>{
  const index=await get('/review');assert.equal(index.status,200);assert.match(index.headers.get('Content-Security-Policy'),/form-action 'self'/);
  assert.match(await index.text(),/Your assigned public wallet address/);
  const denied=await post('/review/assignment',{reviewer:'S'+'B'.repeat(55)});assert.equal(denied.status,400);assert.doesNotMatch(await denied.text(),/SBBBBBBBBB/);
  assert.equal((await post('/review/assignment',{reviewer:f.address},{Origin:'https://external.invalid'})).status,400);
  assert.equal((await post('/review/assignment',{reviewer:f.address},{'Sec-Fetch-Site':'cross-site'})).status,400);
  assert.equal((await post('/review/assignment',[['reviewer',f.address],['reviewer',f.address]])).status,400);
  assert.equal((await get('/review/prepare')).status,405);
  assert.equal((await post('/review/prepare',{reviewer:f.address,round:'wrong',vote:'reject'})).status,409);assert.equal(prepares,0);
  assert.match(await(await post('/review/assignment',{reviewer:f.address},{Origin:base})).text(),/Assigned reviewer 1/);
  const prepared=await post('/review/prepare',{reviewer:f.address,round:f.model.id,vote:'reject'});assert.equal(prepared.status,200);
  const screen=await prepared.text();assert.match(screen,/reject\(Address\)/);assert.match(screen,/mock-unsigned-request/);assert.match(screen,/Keep automatic submission off/);assert.match(screen,/0\.0009978 test XLM/);assert.equal(prepares,1);
  assert.equal((await post('/review/receipt',{reviewer:f.address,round:f.model.id,hash:'12'.repeat(32),expected_hash:hash})).status,400);assert.equal(receipts,0);
  const observed=await post('/review/receipt',{reviewer:f.address,round:f.model.id,hash,expected_hash:hash});assert.match(await observed.text(),/No confirmed receipt yet/);assert.equal(receipts,1);
 });
});
test('cloud preview fails closed without a proof and still offers instrumented practice',async()=>{
 await withServer({readModel:async()=>{throw Error('No Testnet reachability');}},async({get})=>{
  const failed=await get('/review');assert.equal(failed.status,502);const page=await failed.text();
  assert.match(page,/No vote was prepared or sent/);assert.match(page,/\/review\/practice/);assert.doesNotMatch(page,/No Testnet reachability/);
 });
});
