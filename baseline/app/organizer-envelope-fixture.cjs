'use strict';
const assert=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,SorobanDataBuilder,xdr,nativeToScVal}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {NativeDeploymentLedgerDrift}=require('./organizer-gate-error.cjs');
const {createOfficialOrganizerReader}=require('./organizer-round-reader.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const c=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const fixtureSponsor=g(41),issuer=g(42),reviewers=[g(43),g(44),g(45)],recipients=[g(46),g(47)],salt='44'.repeat(32);
const pool=9_000_000n;
function fixture(initial='',{native=false,nativeWalletSetup=false,nativeApprovalReadiness,nativeApprovalQa,nativeOrganizerRecovery,sponsor=fixtureSponsor,priorNativeDeployment,initialLedger=112,sourceSequence='101',customDraft,customSalt,genericNativeLease=false,genericHeader,clock=Date.now}={}){
 const salt=customSalt??'44'.repeat(32);
 const round=deploymentId(sponsor,salt);
 const asset=native?Asset.native().contractId(Networks.TESTNET):new Asset('RCUSD',issuer).contractId(Networks.TESTNET);
 const fixtureIssuer=native?'':issuer;
 const fields=customDraft??{title:'Synthetic organizer envelope QA',asset,sponsor,cap:'1',now:'100',decision:'158',claim:'194',
 reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],
 csv:'name,address,amount,lane\nCleared team,'+recipients[0]+',0.6,clear\nDisputed team,'+recipients[1]+',0.3,hold'};
const checkedDraft=inspectDraft(fields).preview, {policy}=checkedDraft,input=plannerInput(fields),pool=checkedDraft.total;
const dOp=deploymentOperation(normalizePolicy(policy),salt), gFn=dOp.body.invokeHostFunctionOp.hostFunction;
const receipt=new TransactionBuilder(new Account(sponsor,'100'),{fee:'1000',networkPassphrase:Networks.TESTNET,
 timebounds:{minTime:'0',maxTime:'1900000000'}}).addOperation(dOp).build();
const deployHash=priorNativeDeployment?.txHash??Buffer.from(receipt.hash()).toString('hex'),defaultHash='fe'.repeat(32);
const ledgerHash=()=>genericNativeLease&&genericHeader?require('node:crypto').createHash('sha256').update(genericHeader().toXDR()).digest('hex'):defaultHash;
let ledger=initialLedger,nativeDeployReads=0;
const nativeDeployFloors=[];
const u64=n=>nativeToScVal(n,{type:'u64'}), address=x=>new Address(x).toScVal();
const insVal=state=>{
 const v={approvals:xdr.ScVal.scvU32(0),base_paid:xdr.ScVal.scvU32(0),closed:xdr.ScVal.scvBool(false),
  decision:xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Pending')]),funded:xdr.ScVal.scvBool(state==='already-funded'),
  rejections:xdr.ScVal.scvU32(0),total_paid:u64(0n),total_refunded:u64(0n),tranche_paid:xdr.ScVal.scvU32(0)};
 return xdr.ScVal.scvVec([gFn.createContractV2.constructorArgs[0],xdr.ScVal.scvMap(Object.entries(v).map(([key,val])=>
  new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol(key),val}))),xdr.ScVal.scvVec(checkedDraft.grants.map(g=>u64(g.bonus))),u64(pool)]);
};
const inv=(fn,subInvocations=[])=>new xdr.SorobanAuthorizedInvocation({function:fn,subInvocations});
const contractFn=call=>xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call);
const simulatedAuth=(host,mode)=>{
 let invocation;
 if(host.type==='hostFunctionTypeCreateContractV2'){
  const other=mode==='wrong-constructor'?deploymentOperation(normalizePolicy(policy),'00'.repeat(32)).body.invokeHostFunctionOp.hostFunction.createContractV2:host.createContractV2;
  invocation=inv(xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(other));
 }else{
  const call=host.invokeContract;
  const f=mode==='wrong-method'?new Contract(round).call('inspect').body.invokeHostFunctionOp.hostFunction.invokeContract:call;
  const transfer=new Contract(mode==='wrong-asset'?c(52):asset).call('transfer',
   address(mode==='wrong-sponsor'?g(52):sponsor),address(mode==='wrong-destination'?c(53):round),
   nativeToScVal(mode==='wrong-amount'?pool-1n:pool,{type:'i128'})).body.invokeHostFunctionOp.hostFunction.invokeContract;
  const leaf=inv(contractFn(transfer));
  invocation=inv(contractFn(f),mode==='extra-child'?[leaf,leaf]:[leaf]);
 }
 if(mode==='missing-auth')return [];
 const credentials=mode==='different-auth'?{type:'sorobanCredentialsAddress'}:xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
 return [new xdr.SorobanAuthorizationEntry({credentials,rootInvocation:invocation})];
};
 let mode=initial, chainReads=0, simulations=0, attempts=0;
 const state={};
 const snapshot=(r,observation)=>({network:mode==='mainnet'?Networks.PUBLIC:Networks.TESTNET,ledger,ledgerHash:ledgerHash(),asset,round:r,
  codeHash:TESTED_WASM,assetKind:'stellar-asset-contract',roundObservation:observation,
  observedAccounts:[{account:sponsor,active:true}]});
 const rows=keys=>keys.map(key=>{
  const type=key.type;
  let val;
  if(type==='configSetting')val={type,configSetting:{type:'configSettingStateArchival',stateArchivalSettings:{maxEntryTtl:150001}}};
  if(native&&type==='trustline')assert.fail('Native planning must not ask for a trustline');
  if(type==='account')val={type,account:{
   accountId:mode==='wrong-source'?new Address(g(63)).toScAddress().accountId:key.account.accountId,
   numSubEntries:2,seqNum:BigInt(sourceSequence),
   balance:native&&new Address(sponsor).toScAddress().accountId.toXDR('base64')===key.account.accountId.toXDR('base64')
    ? (mode==='insufficient-native-pool'?12_766_712n:mode==='native-deploy-fund-reserve'?45_857_937n:60_000_000n)
    :native&&mode==='no-native-headroom'?(1n<<63n)-1n:50_000_000n,
   ext:native&&mode==='native-selling-liability'?{v1:{liabilities:{selling:50_000_000n,buying:0n}}}:{},
  }};
  if(type==='trustline')val={type,trustLine:{accountId:key.trustLine.accountId,asset:key.trustLine.asset,
   balance:30_000_000n,limit:60_000_000n,flags:mode==='blocked-trustline'?2:1,ext:{}}};
  return {val,key,lastModifiedLedgerSeq:111};
 });
 const api={
  getNetwork:async()=>({passphrase:mode==='mainnet'?Networks.PUBLIC:Networks.TESTNET}),
  getTransaction:async h=>{
   if(h!==deployHash||mode==='receipt-missing')return {status:'NOT_FOUND'};
   return priorNativeDeployment??{status:'SUCCESS',ledger:111,envelopeXdr:receipt.toXDR()};
  },
  getLedgers:async()=>({latestLedger:ledger,ledgers:[{sequence:ledger,headerXdr:{hash:Buffer.from(ledgerHash(),'hex'),header:genericNativeLease&&genericHeader?genericHeader():{ledgerSeq:ledger,baseReserve:500000}}}]}),
  getLedgerEntries:async (...keys)=>({latestLedger:ledger,entries:rows(keys)}),
  async simulateTransaction(t,_leeway,record){
   assert.equal(t.source,sponsor);assert.equal(t.signatures.length,0);assert.equal(t.sequence,String(BigInt(sourceSequence)+1n));
   assert.equal(t.operations.length,1);
   const host=t.operations[0].func;
   if(host.type==='hostFunctionTypeInvokeContract'&&Buffer.from(host.invokeContract.functionName.bytes).toString()==='inspect'){
    assert.equal(record,undefined);
    return {latestLedger:ledger,transactionData:{},result:{retval:insVal(mode)}};
   }
   assert.equal(record,'record');assert.equal(t.ledgerBounds.minLedger,ledger);assert.equal(t.ledgerBounds.maxLedger,Math.min(policy.decision_end,ledger+(genericNativeLease?120:10)));
   simulations++;
   const deploy=host.type==='hostFunctionTypeCreateContractV2';
   const fee=mode==='over-cap'?'50000000':deploy?'32856938':'765713';
   if(mode==='simulation-denied')return {latestLedger:ledger,error:'simulated refusal'};
   const auth=simulatedAuth(host,mode);
   const retval=deploy?address(mode==='wrong-deploy-return'?c(55):round):u64(mode==='wrong-fund-return'?pool+1n:pool);
   const forward=mode==='stale'||(deploy&&(mode==='native-deploy-forward-always'||
     mode==='native-deploy-forward-then-backward'||(mode==='native-deploy-forward-once'&&simulations===1)));
   const reported=mode==='native-deploy-invalid-ledger'?0x100000001:forward?ledger+1:ledger;
   return {_parsed:true,id:'synthetic',events:[],minResourceFee:fee,latestLedger:reported,
    transactionData:new SorobanDataBuilder().setResourceFee(BigInt(mode==='unexpected-assembled-fee'?'1':fee)),
    result:{retval,auth},...(mode==='restore'?{restorePreamble:{}}:{})};
  },
 };
 const readers=createOfficialOrganizerReader(fixtureIssuer,{api,deployFeeCap:40_000_000n,clock,wait:async()=>{},
  read:async({round:r,assetContract})=>{assert.equal(assetContract,native?asset:undefined);chainReads++;return snapshot(r,mode==='duplicate-deploy'?'live-pinned-instance':'not-returned-by-live-ledger');},
  readPlanning:async({round:r,assetContract},keys)=>{assert.equal(assetContract,native?asset:undefined);chainReads++;attempts++;return {...snapshot(r,'live-pinned-instance'),planningRecord:{latestLedger:ledger,entries:rows(keys)}};},
  readNativeDeployment:async({round:r,assetContract},keys,{minFreshLedger})=>{
   assert.equal(assetContract,asset);assert(native);chainReads++;attempts++;nativeDeployReads++;nativeDeployFloors.push(minFreshLedger);
   if(mode==='native-deploy-batch-forward-once'&&nativeDeployReads===1){
    ledger++;throw new NativeDeploymentLedgerDrift('Synthetic known forward ledger',ledger);
   }
   if(nativeDeployReads>1&&['native-deploy-forward-once','native-deploy-forward-always'].includes(mode))ledger++;
   return {...snapshot(r,mode==='duplicate-deploy'?'live-pinned-instance':'not-returned-by-live-ledger'),
    planningRecord:{latestLedger:ledger,entries:rows(keys)}};
  },
 });
 const chain=attrs=>organizerRound(attrs,readers);
 return {app:createApp({readModel:()=>assert.fail('No default or external chain reader'),organizerChain:chain,nativeWalletSetup,nativeApprovalReadiness,nativeApprovalQa,nativeOrganizerRecovery,localOnly:Boolean(nativeApprovalQa||nativeOrganizerRecovery?.fixture)}),
  run:(phase,patch={})=>chain({input,phase,genericNativeLease,assetIssuer:fixtureIssuer,saltHex:salt,...(phase==='fund'?{deployHash}:{}),...patch}),
  registry:{fields,asset,issuer:fixtureIssuer,sponsor,salt,round,deployHash,pool:String(pool)},metrics:()=>({chainReads,simulations,attempts}),nativeDeployFloors:()=>[...nativeDeployFloors],mode:x=>{mode=x;},state};
}
if(require.main===module){
 const {app,registry,mode}=fixture(process.argv[2]==='--native'?'':process.argv[2],{native:process.argv[2]==='--native'});
 app.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({...registry,url:'http://127.0.0.1:'+app.address().port})));
 let lines='';
 process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{
  lines+=chunk;let nl;
  while((nl=lines.indexOf('\n'))>=0){
   const line=lines.slice(0,nl);lines=lines.slice(nl+1);
   if(line.startsWith('mode ')){mode(line.slice(5));console.log('mode set');}
   if(line==='end')app.close(()=>process.exit(0));
  }
 });
}
module.exports={fixture};
