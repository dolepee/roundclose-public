'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Networks}=require('@stellar/stellar-sdk');
const {createNativeReceiptReader,createNativeSettlementFixtureReader,NativeAttachError}=require('./native-round-read.cjs');
const {TestnetLedgerDrift}=require('./organizer-gate-error.cjs');
const {fixture,c}=require('./native-settlement-adapter-fixture.cjs');
const matches=k=>e=>e instanceof NativeAttachError&&e.code===k;

test('offline-only adapter fetches only exact saved references and does not expose an app settlement route',async()=>{
 a.deepEqual(Object.keys(createNativeReceiptReader()),['reopen']);
 a.throws(()=>createNativeSettlementFixtureReader(),/explicit/);
 a.throws(()=>createNativeSettlementFixtureReader({fetchImpl:()=>{},api:{simulateTransaction:()=>{}}}),/explicit/);
 const x=fixture();
 const got=await x.reader.reconcile(x.input());
 a.equal(got.kind,'native-settlement-fixture-adapter');
 a.deepEqual(got.settlement.totals,{funded:'9000000',paid:'8000000',refunded:'1000000',remaining:'0'});
 a.deepEqual(got.decisionEvidence,{state:'Approved',basis:'pinned-contract-state',
  individualVoteReceiptsVerified:false,voteOrderVerified:false});
 a.equal(got.settlement.closed,true);
 a.equal(got.settlement.receipts.length,3);
 a.deepEqual(x.requests.map(r=>r.method),['getNetwork',...new Array(5).fill('getTransaction')]);
 a.deepEqual(x.requests.slice(1).map(r=>r.params.hash),[x.f.deploy.hash,x.f.fund.hash,...x.f.actions.map(r=>r.hash)]);
 a.deepEqual(x.observations,[1082]);a.deepEqual(x.simulations,[1082]);a.deepEqual(x.waits,[]);
 a.ok(!JSON.stringify(got).includes('envelopeXdr'));
});

test('exact reference packet refuses extra vote claims, duplicate or oversized lists before any read',async()=>{
 const x=fixture(), valid=x.input();
 for(const modify of [
  y=>{y.voteHistory=[{approved:true}];},
  y=>{y.settlements[0].signature='never accepted';},
  y=>{y.settlements[0]=y.nativeReceiptPacket.fund;},
  y=>{y.settlements.push(y.settlements[0]);},
  y=>{y.settlements[0].ledger='1000';},
  y=>{y.settlements[0].ledger=999;},
  y=>{y.settlements=new Array(33).fill(y.settlements[0]);},
  y=>{y.nativeReceiptPacket.assetContract=c(99);},
 ]){
  const parsed=JSON.parse(valid);modify(parsed);
  await a.rejects(()=>x.reader.reconcile(JSON.stringify(parsed)),matches('invalid-settlement-packet'));
 }
 for(const bad of [null,'','x'.repeat(64000),JSON.stringify(JSON.parse(valid).nativeReceiptPacket)])
  await a.rejects(()=>x.reader.reconcile(bad),matches('invalid-settlement-packet'));
 a.deepEqual(x.requests,[]);a.deepEqual(x.simulations,[]);
});

test('missing, expired, failed or wrong receipt references never return partial settlement',async()=>{
 for(const [edit,k] of [
  [(r,m)=>{m.status='NOT_FOUND';},'settlement-receipt-not-found'],
  [(r,m)=>{m.status='NOT_FOUND';m.oldestLedger=r.ledger+1;},'settlement-receipt-outside-retention'],
  [(r,m)=>{m.status='FAILED';},'settlement-receipt-failed'],
  [(r,m)=>{m.txHash='dd'.repeat(32);},'settlement-receipt-incomplete'],
  [(r,m)=>{m.ledger++;},'settlement-receipt-incomplete'],
 ]){
  let action;
  const x=fixture({editReceipt:(r,m)=>{if(r.hash===action)edit(r,m);}});
  action=x.f.actions[0].hash;
  await a.rejects(()=>x.reader.reconcile(x.input()),matches(k));
  a.deepEqual(x.observations,[]);a.deepEqual(x.simulations,[]);
 }
 const x=fixture({edit:f=>{f.actions.splice(1,1);}});
 await a.rejects(()=>x.reader.reconcile(x.input()),matches('settlement-accounting-mismatch'));
 a.deepEqual(x.simulations,[1082]);
});

test('inspection must be as new as the receipts and replay waits for the final pinned read',async()=>{
 const stale=fixture({edit:f=>{f.actions[0].meta.latestLedger++;}});
 await a.rejects(()=>stale.reader.reconcile(stale.input()),matches('state-incomplete'));
 a.deepEqual(stale.simulations,[]);
 const unstable=fixture({after:()=>{throw new TestnetLedgerDrift('Fixture head advanced after inspection.');}});
 await a.rejects(()=>unstable.reader.reconcile(unstable.input()),matches('ledger-drift'));
 a.deepEqual(unstable.simulations,[1082,1083,1084,1085]);a.equal(unstable.waits.length,3);
 const retry=fixture({kind:'expiry',after:i=>{if(i===1)throw new TestnetLedgerDrift('Fixture head advanced after inspection.');}});
 const got=await retry.reader.reconcile(retry.input());
 a.deepEqual(retry.simulations,[1082,1083]);a.equal(retry.waits.length,1);
 a.equal(got.settlement.currentLedger,1083);
 a.equal(got.settlement.explicitExpiry,true);a.equal(got.settlement.receipts.at(-1).stroops,'0');
 a.equal(got.decisionEvidence.voteOrderVerified,false);
});
test('wrong reported network does not fetch receipts, and no-actions never hides a paid bit',async()=>{
 const wrong=fixture({network:Networks.PUBLIC});
 await a.rejects(()=>wrong.reader.reconcile(wrong.input()),matches('wrong-network'));
 a.deepEqual(wrong.requests.map(r=>r.method),['getNetwork']);a.deepEqual(wrong.simulations,[]);
 const open=fixture({edit:f=>{
  f.actions=[];f.snapshot.state={...f.snapshot.state,decision:['Pending'],closed:false,approvals:1,
   base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n};
 }});
 const proof=await open.reader.reconcile(open.input());
 a.deepEqual(proof.settlement.receipts,[]);
 a.equal(proof.settlement.totals.remaining,'9000000');
 a.deepEqual(proof.decisionEvidence,{state:'Pending',basis:'pinned-contract-state',
  individualVoteReceiptsVerified:false,voteOrderVerified:false});
 open.f.snapshot.state.base_paid=1;open.f.snapshot.state.total_paid=6000000n;
 await a.rejects(()=>open.reader.reconcile(open.input()),matches('settlement-accounting-mismatch'));
});

test('a fixture integration must return the one completed pinned inspection, not a replacement state',async()=>{
 for(const readerBehavior of ['uninspected','substituted','repeated']){
  const f=fixture({readerBehavior});
  await a.rejects(()=>f.reader.reconcile(f.input()),matches('state-incomplete'));
  a.deepEqual(f.simulations,readerBehavior==='uninspected'?[]:[1082]);
  a.deepEqual(f.waits,[]);
 }
});
test('malformed receipt order is terminal before even a forward read can run',async()=>{
 for(const [name,refId,modify] of [
  ['missing settlement order','first',(m)=>{delete m.applicationOrder;}],
  ['string settlement order','first',(m)=>{m.applicationOrder='3';}],
  ['zero settlement order','first',(m)=>{m.applicationOrder=0;}],
  ['non-integer settlement order','first',(m)=>{m.applicationOrder=3.5;}],
  ['out-of-range settlement order','first',(m)=>{m.applicationOrder=4294967296;}],
  ['duplicated retained position','second',(m,f)=>{m.applicationOrder=f.actions[0].meta.applicationOrder;}],
  ['settlement not after funding','first',(m,f)=>{m.applicationOrder=f.fund.meta.applicationOrder;}],
  ['fund and deployment share position','fund',(m,f)=>{m.applicationOrder=f.deploy.meta.applicationOrder;}],
  ['no deployment order','deploy',(m)=>{delete m.applicationOrder;}],
  ['no funding order','fund',(m)=>{delete m.applicationOrder;}],
  ['fund ordered before deployment','deploy',(m,f)=>{m.applicationOrder=f.fund.meta.applicationOrder+1;}],
 ]){
  const x=fixture({
   editReceipt:(r,m)=>{
    const target={first:x.f.actions[0],second:x.f.actions[1],deploy:x.f.deploy,fund:x.f.fund}[refId];
    if(r.hash===target.hash)modify(m,x.f);
   },
   after:()=>{throw new TestnetLedgerDrift('If called, this fixture would report true forward movement.');},
  });
  await a.rejects(()=>x.reader.reconcile(x.input()),matches('settlement-receipt-reference'),name);
  a.deepEqual(x.observations,[],name);a.deepEqual(x.simulations,[],name);a.deepEqual(x.waits,[],name);
 }
});

test('valid reordered saved references replay by ledger position after a genuine forward retry',async()=>{
 const x=fixture({after:i=>{if(i===1)throw new TestnetLedgerDrift('Fixture moved forward.');}});
 const input=JSON.parse(x.input());input.settlements.reverse();
 const got=await x.reader.reconcile(JSON.stringify(input));
 a.deepEqual(x.requests.slice(3).map(r=>r.params.hash),input.settlements.map(r=>r.hash));
 a.deepEqual(got.settlement.receipts.map(r=>r.hash),x.f.actions.map(r=>r.hash));
 a.deepEqual(x.simulations,[1082,1083]);a.equal(x.waits.length,1);
 a.equal(got.settlement.closed,true);a.equal(got.settlement.totals.remaining,'0');
});
