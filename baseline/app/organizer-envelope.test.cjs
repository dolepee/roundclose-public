'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Networks,TransactionBuilder,Address,scValToNative}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const parse=x=>TransactionBuilder.fromXDR(x,Networks.TESTNET);
test('one exact Testnet deployment envelope and one exact funding envelope, with positive checked fees and no signatures',async()=>{
 const f=fixture(),r=f.registry;
 for(const [phase,fee] of [['deploy','32857938'],['fund','766713']]){
  const checked=await f.run(phase), e=checked.unsignedEnvelope;
  a.equal(e.phase,phase);a.equal(e.source,r.sponsor);a.equal(e.issuer,r.issuer);
  a.equal(e.round,r.round);a.equal(e.asset,r.asset);a.equal(e.poolBaseUnits,r.pool);
  a.match(checked.limitation,/Full unsigned Testnet envelope/);
  a.equal(e.ledger,112);a.equal(e.expiresBeforeLedger,122);
  const tx=parse(e.xdr);a.equal(tx.sequence,'102');a.equal(tx.fee,fee);
  a.equal(tx.signatures.length,0);a.equal(tx.operations.length,1);a.equal(tx.source,r.sponsor);
  a.equal(Buffer.from(tx.hash()).toString('hex'),e.hash);
  a.deepEqual(tx.ledgerBounds,{minLedger:112,maxLedger:122});
  a.notEqual(Buffer.from(TransactionBuilder.fromXDR(e.xdr,Networks.PUBLIC).hash()).toString('hex'),e.hash);
  const h=tx.operations[0].func;
  if(phase==='deploy'){
   a.equal(h.type,'hostFunctionTypeCreateContractV2');
   a.deepEqual(scValToNative(h.createContractV2.constructorArgs[0]).baseline,[6000000n,3000000n]);
  }else{
   a.equal(Address.fromScAddress(h.invokeContract.contractAddress).toString(),r.round);
   const child=tx.operations[0].auth[0].rootInvocation.subInvocations[0].function.contractFn;
   a.deepEqual(child.args.map(scValToNative),[r.sponsor,r.round,9000000n]);
  }
 }
 a.deepEqual(f.metrics(),{chainReads:2,simulations:2,attempts:1});
});
test('wrong or stale checks do not export an organizer envelope',async()=>{
 for(const [phase,mode,match] of [
  ['deploy','wrong-constructor',/exact unsigned/],['deploy','wrong-deploy-return',/exact unsigned/],
  ['deploy','wrong-source',/must exist/],['deploy','duplicate-deploy',/already resolves/],
  ['deploy','mainnet',/did not match/],['deploy','stale',/simulation did not pass/],
  ['fund','wrong-method',/exact unsigned/],['fund','wrong-asset',/exact unsigned/],['fund','wrong-amount',/exact unsigned/],
  ['fund','wrong-sponsor',/exact unsigned/],['fund','wrong-destination',/exact unsigned/],['fund','extra-child',/exact unsigned/],
  ['fund','different-auth',/exact unsigned/],['fund','missing-auth',/exact unsigned/],['fund','wrong-fund-return',/exact unsigned/],
  ['fund','unexpected-assembled-fee',/exact unsigned/],['fund','over-cap',/above.*fund cap/],['fund','blocked-trustline',/must be authorized/],
  ['fund','already-funded',/untouched unfunded state/],['fund','restore',/restoration/],['fund','simulation-denied',/simulation did not pass/],
  ['fund','receipt-missing',/not confirmed/],
 ]){
  const f=fixture(mode);
  await a.rejects(()=>f.run(phase),e=>match.test(e.message),phase+':'+mode);
 }
 const stale=fixture('stale');await a.rejects(()=>stale.run('fund'),/simulation did not pass/);
 a.equal(stale.metrics().attempts,4);
 const wrong=fixture();
 await a.rejects(()=>wrong.run('fund',{saltHex:'45'.repeat(32)}),/exact action/);
 a.equal(wrong.metrics().simulations,0);
});
