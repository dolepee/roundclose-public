'use strict';
const assert=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,SorobanDataBuilder,xdr,nativeToScVal,scValToNative}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {inspectDraft}=require('./operator-model.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const sponsor=g(51),issuer=g(52),reviewers=[g(53),g(54),g(55)],recipients=[g(56),g(57)],salt='43'.repeat(32);
const sac=new Asset('RCUSD',issuer).contractId(Networks.TESTNET),id=deploymentId(sponsor,salt);
const fields={title:'Synthetic final close QA',asset:sac,sponsor,cap:'1',now:'100',decision:'158',claim:'194',
 reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],
 csv:'name,address,amount,lane\nCleared team,'+recipients[0]+',0.6,clear\nDisputed team,'+recipients[1]+',0.3,hold'};
const {policy,grants}=inspectDraft(fields).preview;
function envelope(operation,source,seq,ledger){
 const tx=new TransactionBuilder(new Account(source,String(seq)),{fee:'1000',networkPassphrase:Networks.TESTNET,
  timebounds:{minTime:'0',maxTime:'1900000000'}}).addOperation(operation).build();
 assert.equal(tx.signatures.length,0);
 return {hash:Buffer.from(tx.hash()).toString('hex'),envelopeXdr:tx.toXDR(),status:'SUCCESS',ledger};
}
const deploy=envelope(deploymentOperation(normalizePolicy(policy),salt),sponsor,100,108);
const fund=envelope(new Contract(id).call('fund'),sponsor,101,111);
const missing='f0'.repeat(32);
function makeMeta(method,amount,ledger,seq,destination=sponsor){
 const tx=envelope(new Contract(id).call(method),recipients[0],seq,ledger);
 const e=new xdr.ContractEvent({ext:xdr.ExtensionPoint.v0(),contractId:new xdr.ContractId(StrKey.decodeContract(sac)),
  type:xdr.ContractEventType.contract,body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({
   topics:[xdr.ScVal.scvSymbol('transfer'),new Address(id).toScVal(),new Address(destination).toScVal(),xdr.ScVal.scvString('RCUSD:'+issuer)],
   data:nativeToScVal(amount,{type:'i128'}),
  }))});
 return {...tx,returnValue:nativeToScVal(amount,{type:'u64'}),events:{contractEventsXdr:amount?[[e]]:[]}};
}
function fixture(mode){
 const expected=mode==='zero'?0n:mode==='split'?6000000n:3000000n;
 const close=makeMeta('close',expected,196,200),wrong=makeMeta('close',expected,196,201,recipients[1]);
 const prior=makeMeta('expire_dispute',3000000n,159,199);
 let ledger=194,closed=false,prepareCount=0,receiptCount=0,readCount=0,networkCount=0;
 const state=()=>({
  funded:true,closed,decision:[mode==='zero'?'Approved':closed||mode==='split'?'Expired':'Pending'],
  approvals:mode==='zero'?3:0,rejections:0,base_paid:mode==='split'?0:1,tranche_paid:mode==='zero'?2:0,
  total_paid:mode==='zero'?9000000n:mode==='split'?0n:6000000n,
  total_refunded:mode==='zero'?0n:mode==='split'?closed?9000000n:3000000n:closed?3000000n:0n,
 });
 const readers={
  readReceipt:async hash=>[deploy,fund].find(x=>x.hash===hash),
  readFundedRound:async ({round,sponsor:account})=>{
   assert.equal(round,id);assert.equal(account,sponsor);readCount++;
   return {id,ledger,network:Networks.TESTNET,wasmHash:TESTED_WASM,policy,pool:9000000n,state:state(),
    asset:{sac,issuer,code:'RCUSD'},bonuses:grants.map(x=>x.bonus),receipts:[]};
  },
 };
 const settlementApi={
  getNetwork:async()=>{networkCount++;return {passphrase:Networks.TESTNET};},
  getAccount:async address=>new Account(address,'110'),
  simulateTransaction:async tx=>{
   assert.equal(ledger,195);assert.equal(closed,false);
   const op=tx.operations[0].func.invokeContract;
   assert.equal(Address.fromScAddress(op.contractAddress).toString(),id);
   assert.equal(Buffer.from(op.functionName.bytes).toString(),'close');
   assert.deepEqual(op.args.map(scValToNative),[]);assert.equal(tx.source,recipients[0]);assert.equal(tx.signatures.length,0);
   prepareCount++;
   return {_parsed:true,id:'test',latestLedger:ledger,minResourceFee:'23000',events:[],
    transactionData:new SorobanDataBuilder().setResourceFee(23000n),result:{auth:[],retval:nativeToScVal(expected,{type:'u64'})}};
  },
  getTransaction:async hash=>{
   receiptCount++;
   if(hash===close.hash){closed=true;ledger=196;return close;}
   if(hash===prior.hash&&mode==='split')return prior;
   if(hash===wrong.hash)return wrong;
   return {status:'NOT_FOUND'};
  },
 };
 return {app:createApp({readModel:()=>assert.fail('No default or external reader'),organizerChain:p=>organizerRound(p,readers),settlementApi}),
  pastCutoff:()=>{assert.equal(ledger,194);ledger=195;},
  metrics:()=>({readCount,prepareCount,receiptCount,networkCount}),registry:{fields,salt,id,issuer,expected:String(expected),
   recipient:recipients[0],deploy:deploy.hash,fund:fund.hash,receipts:{close:close.hash,earlier:prior.hash,wrong:wrong.hash,missing}}};
}
if(require.main===module){
 const {app,registry,pastCutoff,metrics}=fixture(process.argv[2]);
 app.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({...registry,url:'http://127.0.0.1:'+app.address().port})));
 let lines='';
 process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{
  lines+=chunk;let nl;
  while((nl=lines.indexOf('\n'))>=0){
   const line=lines.slice(0,nl);lines=lines.slice(nl+1);
   if(line==='past-cutoff'){pastCutoff();console.log('past cutoff');}
   if(line==='metrics')console.log(JSON.stringify(metrics()));
   if(line==='end')app.close(()=>process.exit(0));
  }
 });
}
module.exports={fixture};
