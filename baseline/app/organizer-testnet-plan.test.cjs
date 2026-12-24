'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Address,Asset,Networks,StrKey,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {inspectDraft,plannerInput,sample}=require('./operator-model.cjs');
const {planOrganizerTestnet}=require('./organizer-testnet-plan.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const cid=StrKey.encodeContract(Buffer.alloc(32,12)), issuer=g(30);
const asset=new Asset('RCUSD',issuer).contractId(Networks.TESTNET), wasmHash='23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2', saltHex='ab'.repeat(32);
const draft={title:'Synthetic custom round',asset,sponsor:g(20),cap:'10',now:'100',decision:'115',claim:'125',
 reviewer1:g(21),reviewer2:g(22),reviewer3:g(23),
 csv:'name,address,amount,lane\nWest,'+g(40)+',4.0000001,clear\nEast,'+g(41)+',1.0000002,hold\nSouth,'+g(42)+',2.0000003,clear'};
const policy=inspectDraft(draft).preview.policy;
const accounts=Object.fromEntries([g(20),g(21),g(22),g(23),g(40),g(41),g(42)].map(a=>[a,{active:true,assetAuthorized:true,feeReady:true,assetBalance:'80000000',receiveHeadroom:'90000000'}]));
const snapshot=()=>({network:Networks.TESTNET,ledger:101,maxTtl:130000,asset:{contract:asset,issuer,decimals:7,canonical:true},code:{hash:wasmHash,available:true},accounts:structuredClone(accounts),
 deploymentSlot:{salt:saltHex,source:g(20),available:true},
 round:{id:cid,wasmHash,deployReceipt:{hash:'de'.repeat(32),ledger:100,status:'SUCCESS',contract:cid,source:g(20)},policy:structuredClone(policy),pool:'70000006',
 state:{funded:false,closed:false,pending:true,approvals:0,rejections:0,basePaid:0,tranchePaid:0,totalPaid:0n,totalRefunded:0n}}});
const deployHash='de'.repeat(32);
const options=(phase,m=snapshot())=>({input:plannerInput(draft),phase,assetIssuer:issuer,wasmHash,
 ...(phase==='deploy'?{saltHex}:{round:cid,deployHash}),readSnapshot:async request=>{
  if(phase==='deploy'&&!Object.hasOwn(m.deploymentSlot,'contract'))m.deploymentSlot.contract=request.round;
  return m;
 }});
test('custom decimal units and entered row order are encoded exactly in one unsigned operation',async()=>{
 let reads=0;
 const r=await planOrganizerTestnet({...options('deploy'),readSnapshot:async x=>{
  reads++;assert.deepEqual(x.recipients,[g(40),g(41),g(42)]);
  assert.equal(x.saltHex,saltHex);
  assert.equal(StrKey.isValidContract(x.round),true);
  const s=snapshot();s.deploymentSlot.contract=x.round;return s;
 }});
 assert.equal(reads,1);
 const op=xdr.Operation.fromXDR(r.operationXdr,'base64');
 const f=op.body.invokeHostFunctionOp.hostFunction;
 assert.equal(f.type,'hostFunctionTypeCreateContractV2');
 assert.equal(op.sourceAccount,null);
 const create=f.createContractV2;
 assert.equal(Buffer.from(create.executable.wasmHash.value).toString('hex'),wasmHash);
 assert.equal(Address.fromScAddress(create.contractIdPreimage.fromAddress.address).toString(),g(20));
 const p=scValToNative(create.constructorArgs[0]);
 assert.deepEqual(p.recipients,policy.recipients);
 assert.deepEqual(p.reviewers,policy.reviewers);
 assert.deepEqual(p.baseline,[40000001n,10000002n,20000003n]);
 assert.equal(p.dispute,1);
 assert.equal(p.claim_end,125);
 assert.equal(p.decision_end,115);
 assert.equal(r.poolBaseUnits,'70000006');
 assert.equal(r.network,'Stellar Testnet');
 assert.equal(StrKey.isValidContract(r.round),true);
 const windowsInput=plannerInput({...draft,csv:draft.csv.replaceAll('\n','\r\n')});
 const windows=await planOrganizerTestnet({...options('deploy'),input:windowsInput});
 assert.equal(windows.policyDigest,r.policyDigest);
 assert.equal(windows.operationXdr,r.operationXdr);
 const alternate=await planOrganizerTestnet({...options('deploy'),saltHex:'cd'.repeat(32),readSnapshot:async req=>{
  const s=snapshot();s.deploymentSlot={salt:req.saltHex,source:g(20),contract:req.round,available:true};return s;
 }});
 assert.notEqual(alternate.round,r.round);
 assert.match(r.limitation,/No transaction envelope/);
});
test('fund needs successful same-contract deploy and exact untouched initialized state; no redeploy included',async()=>{
 const r=await planOrganizerTestnet({...options('fund'),readSnapshot:async req=>{
  assert.equal(req.deployHash,deployHash);assert.equal(req.round,cid);return snapshot();
 }});
 await assert.rejects(()=>planOrganizerTestnet({...options('fund'),deployHash:undefined}),/deployment transaction hash/);
 await assert.rejects(()=>planOrganizerTestnet({...options('fund'),deployHash:'ff'.repeat(32)}),/confirmed deployment/);
 const f=xdr.Operation.fromXDR(r.operationXdr,'base64').body.invokeHostFunctionOp.hostFunction.invokeContract;
 assert.equal(Buffer.from(f.functionName.bytes).toString(),'fund');
 assert.equal(f.args.length,0);
 assert.equal(Address.fromScAddress(f.contractAddress).toString(),cid);
 assert.equal(r.policyDigest,(await planOrganizerTestnet(options('deploy'))).policyDigest);
 for(const mutate of [
  s=>s.round.deployReceipt.status='NOT_FOUND', s=>s.round.deployReceipt.ledger=102,
  s=>s.round.deployReceipt.contract=asset, s=>s.round.deployReceipt.source=g(21), s=>s.round.pool='70000007',
  s=>s.round.policy.recipients.reverse(), s=>s.round.policy.baseline[0]='40000002',
  s=>s.round.state.funded=true,s=>s.round.state.approvals=1,s=>s.round.wasmHash='12'.repeat(32),
 ]){
  const m=snapshot();mutate(m);await assert.rejects(()=>planOrganizerTestnet(options('fund',m)),/confirmed deployment/);
 }
});
test('policy, fictional accounts, network, expiry, asset, code, eligibility and money checks fail closed',async()=>{
 const invalid=async (extra,pattern)=>assert.rejects(()=>planOrganizerTestnet({...options('deploy'),...extra}),pattern);
 await invalid({input:{...plannerInput(draft),fields:{...draft,claim:'100'}}},/Correct/);
 await invalid({input:plannerInput(sample)},/fictional/);
 await invalid({input:{...plannerInput(draft),fields:{...draft,sponsor:sample.sponsor}}},/Fictional/);
 await invalid({assetIssuer:g(90)},/canonical/);
 await invalid({readSnapshot:undefined},/verified Testnet reader/);
 for(const [mutate,what] of [
  [m=>m.network=Networks.PUBLIC,/verify Stellar Testnet/],[m=>m.ledger=115,/ledger/],[m=>m.maxTtl=120960,/horizon/],
  [m=>m.asset.decimals=6,/decimals/],[m=>m.code.available=false,/code is missing/],
  [m=>m.accounts[g(21)].active=false,/active/],[m=>m.accounts[g(21)].feeReady=false,/Reviewer transaction fees/],[m=>m.accounts[g(20)].assetBalance='70000005',/funding/],
  [m=>m.accounts[g(41)].assetAuthorized=false,/authorization/],[m=>m.accounts[g(40)].receiveHeadroom='40000000',/headroom/],
  [m=>m.deploymentSlot.available=false,/deployment slot/],[m=>m.deploymentSlot.contract=cid,/deployment slot/],
 ]){
  const m=snapshot();mutate(m);await assert.rejects(()=>planOrganizerTestnet(options('deploy',m)),what);
 }
});
