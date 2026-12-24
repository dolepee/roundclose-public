'use strict';

const assert=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,SorobanDataBuilder,xdr,nativeToScVal,scValToNative}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const sponsor=g(51),issuer=g(52),reviewers=[g(53),g(54),g(55)],recipients=[g(56),g(57)],salt='42'.repeat(32);
const sac=new Asset('RCUSD',issuer).contractId(Networks.TESTNET),id=deploymentId(sponsor,salt);
const fields={title:'Synthetic two-recipient QA',asset:sac,sponsor,cap:'1',now:'100',decision:'158',claim:'194',
 reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],
 csv:'name,address,amount,lane\nCleared team,'+recipients[0]+',0.6,clear\nDisputed team,'+recipients[1]+',0.3,hold'};
const {policy,grants}=inspectDraft(fields).preview, defaultRead=()=>assert.fail('No default or external reader');
function synthetic(operation,source,seq,ledger){
 const tx=new TransactionBuilder(new Account(source,seq),{fee:'1000',networkPassphrase:Networks.TESTNET}).setTimebounds(0,1900000000).addOperation(operation).build();
 return {hash:Buffer.from(tx.hash()).toString('hex'),envelopeXdr:tx.toXDR(),status:'SUCCESS',ledger};
}
const deploy=synthetic(deploymentOperation(normalizePolicy(policy),salt),sponsor,'100',108);
const fund=synthetic(new Contract(id).call('fund'),sponsor,'101',111);
function syntheticPayment(method,slot,amount,ledger,to){
 const tx=synthetic(new Contract(id).call(method,...(slot===null?[]:[xdr.ScVal.scvU32(slot)])),recipients[0],String(1000+ledger+(to===sponsor?42:0)),ledger);
 const transfer=new xdr.ContractEvent({ext:xdr.ExtensionPoint.v0(),contractId:new xdr.ContractId(StrKey.decodeContract(sac)),
  type:xdr.ContractEventType.contract,body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({
   topics:[xdr.ScVal.scvSymbol('transfer'),new Address(id).toScVal(),new Address(to).toScVal(),xdr.ScVal.scvString('RCUSD:'+issuer)],
   data:nativeToScVal(amount,{type:'i128'}),
  }))});
 return {...tx,returnValue:nativeToScVal(amount,{type:'u64'}),events:{contractEventsXdr:[[transfer]]}};
}
const fixed=syntheticPayment('claim_base',0,6000000n,113,recipients[0]);
const bonus=syntheticPayment('claim_tranche',0,3000000n,115,recipients[0]);
const wrong=syntheticPayment('claim_base',0,6000000n,113,sponsor);
const missing='f0'.repeat(32);
function fixture(){
 let ledger=112,stage=0,readCount=0,prepareCount=0,receiptCount=0;
 const state=()=>({
  funded:true,closed:false,decision:[stage===2?'Rejected':'Pending'],approvals:0,rejections:stage===2?3:0,
  base_paid:stage>=1?1:0,tranche_paid:stage===3?1:0,total_paid:stage===3?9000000n:stage>=1?6000000n:0n,total_refunded:0n,
  ...(stage===3?{decision:['Rejected'],rejections:3}:{}),
 });
 const readers={readReceipt:async hash=>[deploy,fund].find(x=>x.hash===hash),
  readFundedRound:async ({round,sponsor:account})=>{
   assert.equal(round,id);assert.equal(account,sponsor);readCount++;
   return {id,ledger,network:Networks.TESTNET,wasmHash:TESTED_WASM,policy,pool:9000000n,state:state(),
    asset:{sac,issuer,code:'RCUSD'},bonuses:grants.map(x=>x.bonus),receipts:[]};
  }};
 const settlementApi={
  getNetwork:async()=>({passphrase:Networks.TESTNET}),
  getAccount:async address=>new Account(address,'110'),
  simulateTransaction:async tx=>{
   const op=tx.operations[0].func.invokeContract,name=Buffer.from(op.functionName.bytes).toString();
   assert.equal(Address.fromScAddress(op.contractAddress).toString(),id);
   assert.equal(scValToNative(op.args[0]),0);
   assert.ok(name==='claim_base'&&stage===0||name==='claim_tranche'&&stage===2);
   assert.equal(tx.source,recipients[0]);assert.equal(tx.signatures.length,0);prepareCount++;
   const retval=nativeToScVal(name==='claim_base'?6000000n:3000000n,{type:'u64'});
   return {_parsed:true,id:'test',latestLedger:ledger,minResourceFee:'23000',events:[],
    transactionData:new SorobanDataBuilder().setResourceFee(23000n),result:{auth:[],retval}};
  },
  getTransaction:async hash=>{
   receiptCount++;
   if(hash===missing)return {status:'NOT_FOUND'};
   if(hash===fixed.hash){stage=1;ledger=113;return fixed;}
   if(hash===wrong.hash)return wrong;
   if(hash===bonus.hash){stage=3;ledger=115;return bonus;}
   return {status:'NOT_FOUND'};
  },
 };
 return {app:createApp({readModel:defaultRead,organizerChain:p=>organizerRound(p,readers),settlementApi}),
  promote:()=>{assert.equal(stage,1);stage=2;ledger=114;},
  metrics:()=>({readCount,prepareCount,receiptCount}),registry:{fields,salt,id,issuer,recipient:recipients[0],deploy:deploy.hash,fund:fund.hash,
   receipts:{fixed:fixed.hash,bonus:bonus.hash,wrong:wrong.hash,missing}}};
}
if(require.main===module){
 const {app,registry,promote,metrics}=fixture();
 // Private QA process, with fixture advancement on stdin only (no app endpoint).
 app.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({...registry,url:'http://127.0.0.1:'+app.address().port})));
 let lines='';
 process.stdin.setEncoding('utf8');
 process.stdin.on('data',chunk=>{
  lines+=chunk;let nl;
  while((nl=lines.indexOf('\n'))>=0){
   const line=lines.slice(0,nl);lines=lines.slice(nl+1);
   if(line==='promote'){promote();console.log('promoted');}
   if(line==='metrics')console.log(JSON.stringify(metrics()));
   if(line==='end')app.close(()=>process.exit(0));
  }
 });
}
module.exports={fixture};
