'use strict';
// Entirely isolated in-memory chain + test wallet, real Stellar SDK XDR and
// ephemeral generated test keys. No network, no user credentials, no real asset.
const {Account,Address,Asset,Contract,Keypair,Networks,StrKey,TransactionBuilder,SorobanDataBuilder,hash,nativeToScVal,xdr}=require('@stellar/stellar-sdk');
const {createHash,randomBytes}=require('node:crypto');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {TESTED_WASM,deploymentId,deploymentOperation,normalizePolicy}=require('./organizer-testnet-plan.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {createNativeActionFixtureReader,createNativeJoinedActionFixtureReader}=require('./native-round-read.cjs');
const {fixture:organizerFixture}=require('./organizer-envelope-fixture.cjs');
const {roleTerms}=require('./native-generic-action.cjs');
const {accounting}=require('./round-accounting.cjs');
const addr=a=>new Address(a).toScVal(),u64=n=>nativeToScVal(n,{type:'u64'}),hex=b=>Buffer.from(b).toString('hex');
const outer=xdr.ExtensionPoint.v0,tokenId=new xdr.ContractId(StrKey.decodeContract(NATIVE_TESTNET_XLM.sac));
const fail=m=>{throw Error(m);},clone=structuredClone;
function encodedReceipt(tx,ledger,order,returned,events,now,failMode=false){
 const commitment=hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:returned,events}).toXDR());
 const invoked=failMode?xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped():xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(commitment);
 const op=xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(invoked));
 const resultXdr=new xdr.TransactionResult({feeCharged:xdr.Int64.fromString('700'),result:failMode?xdr.TransactionResultResult.txFailed([op]):xdr.TransactionResultResult.txSuccess([op]),ext:xdr.TransactionResultExt.v0()}).toXDR('base64');
 const resultMetaXdr=xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({ext:outer(),txChangesBefore:[],operations:failMode?[]:[new xdr.OperationMetaV2({ext:outer(),changes:[],events})],txChangesAfter:[],sorobanMeta:new xdr.SorobanTransactionMetaV2({ext:xdr.SorobanTransactionMetaExt.v0(),returnValue:failMode?null:returned}),events:[],diagnosticEvents:[]})).toXDR('base64');
 return {txHash:hex(tx.hash()),envelopeXdr:tx.toXDR('base64'),oldestLedger:100,latestLedger:ledger,ledger,applicationOrder:order,feeBump:false,status:failMode?'FAILED':'SUCCESS',createdAt:String(Math.floor(now/1000)),resultXdr,resultMetaXdr,...(failMode?{}:{returnValue:returned.toXDR('base64')})};
}
function transfer(from,to,amount){
 return new xdr.ContractEvent({ext:outer(),contractId:tokenId,type:xdr.ContractEventType.contract,body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({topics:[xdr.ScVal.scvSymbol('transfer'),addr(from),addr(to),xdr.ScVal.scvString('native')],data:nativeToScVal(amount,{type:'i128'})}))});
}
function inspection(m,salt){
 const p=deploymentOperation(m.policy,salt).body.invokeHostFunctionOp.hostFunction.createContractV2.constructorArgs[0];
 const state=Object.entries(m.state).map(([k,v])=>new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol(k),val:typeof v==='boolean'?xdr.ScVal.scvBool(v):typeof v==='bigint'?u64(v):Array.isArray(v)?xdr.ScVal.scvVec(v.map(xdr.ScVal.scvSymbol)):xdr.ScVal.scvU32(v)}));
 return xdr.ScVal.scvVec([p,xdr.ScVal.scvMap(state),xdr.ScVal.scvVec(m.bonuses.map(u64)),u64(m.pool)]);
}
function createGenericFixture({now=Date.now}={}){
 const labels=['Sponsor','Reviewer A','Reviewer B','Reviewer C','Clear recipient','Held recipient','Later recipient'];
 const keys=labels.map(()=>Keypair.random()),addresses=keys.map(k=>k.publicKey()),[sponsor,...rest]=addresses;
 const reviewers=rest.slice(0,3),recipients=rest.slice(3),salt=randomBytes(32).toString('hex'),round=deploymentId(sponsor,salt);
 const fields={title:'Native wallet fixture',asset:NATIVE_TESTNET_XLM.sac,sponsor,cap:'1',now:'100',decision:'240',claim:'360',reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],csv:'name,address,amount,lane\nClear,'+recipients[0]+',0.6,clear\nHeld,'+recipients[1]+',0.2,hold\nLater,'+recipients[2]+',0.1,clear'};
 const draft=plannerInput(fields),preview=inspectDraft(fields).preview,policy=normalizePolicy(preview.policy),sequences=new Map(addresses.map(a=>[a,100n]));
 let ledger=112,closedAt=now(),mode='normal',dispatches=0,simulations=0,inspectionCount=0,current=null,deployReceipt=null,fundReceipt=null,receiptEdit=null,readQueue=[],wallet=null;
 const stored=new Map(),z=Buffer.alloc(32);
 const header=()=>new xdr.LedgerHeader({ledgerVersion:30,previousLedgerHash:z,scpValue:new xdr.StellarValue({txSetHash:z,closeTime:BigInt(Math.floor(closedAt/1000)),upgrades:[],ext:xdr.StellarValueExt.stellarValueBasic()}),txSetResultHash:z,bucketListHash:z,ledgerSeq:ledger,totalCoins:1000000000000n,feePool:0n,inflationSeq:0,idPool:0n,baseFee:100,baseReserve:500000,maxTxSetSize:1000,skipList:[z,z,z,z],ext:xdr.LedgerHeaderExt.v0()});
 const headerHash=()=>createHash('sha256').update(header().toXDR()).digest('hex');
 const balance='100000000000';

 const getReceipt=async h=>{
  if(h===null)return {passphrase:Networks.TESTNET};
  if(['hide-receipt','pruned'].includes(mode)||!stored.has(h))return {status:'NOT_FOUND',txHash:h,oldestLedger:mode==='pruned'?ledger:100,latestLedger:ledger};
  const r={...stored.get(h),latestLedger:ledger};receiptEdit?.(r);return r;
 };
 const readHead=async source=>{
  if(!sequences.has(source))fail('Fixture wallet not registered.');
  let h={source,network:Networks.TESTNET,ledger,hash:headerHash(),closedAt:Math.floor(closedAt/1000)*1000,sequence:String(sequences.get(source)),spendableStroops:'100000000000'};
  if(readQueue.length)h={...h,...readQueue.shift()};
  return h;
 };
 const model=()=>{if(!current)fail('Not deployed.');return {...clone(current),ledger};};
 const api={getLedgers:async({startLedger,pagination})=>{if(startLedger!==ledger||pagination.limit!==1)fail('Wrong synthetic canonical header.');return {ledgers:[{sequence:ledger,headerXdr:{hash:Buffer.from(headerHash(),'hex'),header:header()}}]};},simulateTransaction:async(tx,resources,authMode)=>{
  if(resources!==undefined||authMode!=='enforce'||tx.signatures.length||tx.source!==sponsor||tx.operations.length!==1||
   Buffer.from(tx.operations[0].func.invokeContract.functionName.bytes).toString()!=='inspect')fail('Wrong independent inspection.');
  inspectionCount++;return {latestLedger:ledger,transactionData:{},result:{auth:[],retval:inspection(model(),salt)}};
 }};
 const pinned=async({round:r,assetContract,sponsor:s},inspectFn)=>{
  if(r!==round||assetContract!==NATIVE_TESTNET_XLM.sac||s!==sponsor)fail('Wrong fixture round.');
  return inspectFn({network:Networks.TESTNET,round,asset:assetContract,assetKind:'stellar-asset-contract',codeHash:TESTED_WASM,
   roundObservation:'live-pinned-instance',ledger,ledgerHash:headerHash(),observedAccounts:[{account:sponsor,active:true,sequence:String(sequences.get(sponsor))}]});
 };
 const fetchImpl=async(url,init)=>{
  if(url!=='https://soroban-testnet.stellar.org'||init.method!=='POST'||init.redirect!=='error'||init.credentials!=='omit')fail('Unexpected fixture read target.');
  const req=JSON.parse(init.body);
  if(!['getNetwork','getTransaction'].includes(req.method))fail('Unexpected fixture read.');
  const result=await getReceipt(req.method==='getNetwork'?null:req.params.hash);return {ok:true,json:async()=>({jsonrpc:'2.0',id:req.id,result})};
 };
 const reader=createNativeActionFixtureReader({api,fetchImpl,read:pinned,clock:now,wait:async()=>{}});
 const joinedReader=createNativeJoinedActionFixtureReader({api,fetchImpl,clock:now,wait:async()=>{},joinedRead:async({round:r,assetContract,sponsor:s,actor},inspectFn)=>{
  if(r!==round||assetContract!==NATIVE_TESTNET_XLM.sac||s!==sponsor||!sequences.has(actor))fail('Wrong fixture joined role.');
  const storage=inspection(model(),salt).vec.map((val,i)=>new xdr.ScMapEntry({key:xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(['Policy','State','Bonus','Pool'][i])]),val}));
  const raw=xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({ext:outer(),contract:new Address(round).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),durability:xdr.ContractDataDurability.persistent,val:xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({executable:xdr.ContractExecutable.contractExecutableWasm(Buffer.from(TESTED_WASM,'hex')),storage}))}));
  return inspectFn({network:Networks.TESTNET,round,asset:assetContract,assetKind:'stellar-asset-contract',codeHash:TESTED_WASM,roundObservation:'live-pinned-instance',ledger,ledgerHash:headerHash(),joinedRoundEntry:raw.toXDR('base64'),observedAccounts:[...new Set([sponsor,actor])].map(account=>({account,active:true,sequence:String(sequences.get(account)),balanceStroops:balance,sellingLiabilitiesStroops:'0',reserveUnits:'2'}))});
 }});
 async function readJoinedAction(loc,source){
  const c=await joinedReader.open(loc,source);
  return readQueue.length?{...c,head:{...c.head,...readQueue.shift()}}:c;
 }

 const prepareOrganizer=async(input,cap)=>{
  if(JSON.stringify(input.input)!==JSON.stringify(draft)||input.saltHex!==salt||input.assetIssuer!==''||input.phase==='fund'&&input.deployHash!==deployReceipt?.txHash||
     input.phase==='deploy'&&current||input.phase==='fund'&&current?.state.funded)fail('Exact synthetic draft and phase required.');
  const f=organizerFixture('',{native:true,sponsor,customDraft:fields,customSalt:salt,priorNativeDeployment:deployReceipt,initialLedger:ledger,genericNativeLease:true,genericHeader:header,clock:now,sourceSequence:String(sequences.get(sponsor))});
  return f.run(input.phase);
 };
 function operationAuth(call){
  return [new xdr.SorobanAuthorizationEntry({credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),rootInvocation:new xdr.SorobanAuthorizedInvocation({function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),subInvocations:[]})})];
 }
 const simulate=async(tx,modeIn)=>{
  simulations++;
  const f=tx.operations[0].func.invokeContract,method=Buffer.from(f.functionName.bytes).toString('utf8'),{operation,terms}=roleTerms(model(),tx.source,method);
  if(tx.signatures.length||tx.operations.length!==1||tx.sequence!==String(sequences.get(tx.source)+1n)||tx.ledgerBounds.minLedger!==ledger||
     f.toXDR('base64')!==operation.body.invokeHostFunctionOp.hostFunction.invokeContract.toXDR('base64')||
     modeIn!==(terms.role==='reviewer'?'record':'enforce'))fail('Incorrect exact simulation.');
  const expected=terms.role==='reviewer'?xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(terms.expected)]):u64(BigInt(terms.amountStroops));
  return {_parsed:true,id:'synthetic',events:[],minResourceFee:'1000',latestLedger:mode==='sim-drift'?ledger+1:ledger,
   transactionData:new SorobanDataBuilder().setResourceFee(1000n),result:{retval:mode==='bad-return'?u64(1n):expected,auth:mode==='extra-auth'?operationAuth(f):terms.role==='reviewer'?operationAuth(f):[]}};
 };
 const submit=async signed=>{
  dispatches++;
  if(mode==='throw-before')throw Error('Synthetic transport failure');
  const tx=TransactionBuilder.fromXDR(signed,Networks.TESTNET),source=tx.source,key=keys.find(k=>k.publicKey()===source),host=tx.operations[0]?.func;
  if(!key||tx.operations.length!==1||tx.signatures.length!==1||!key.verify(tx.hash(),tx.signatures[0].signature.value??tx.signatures[0].signature)||tx.sequence!==String(sequences.get(source)+1n))fail('Fixture send not authenticated.');
  if(mode==='finalized-failed'){
   sequences.set(source,sequences.get(source)+1n);ledger++;closedAt=now();
   const receipt=encodedReceipt(tx,ledger,1,xdr.ScVal.scvVoid(),[],now(),true);stored.set(receipt.txHash,receipt);
   return {status:'PENDING',hash:receipt.txHash};
  }
  let returned,events=[];
  if(host.type==='hostFunctionTypeCreateContractV2'){
   if(current||source!==sponsor||host.toXDR('base64')!==deploymentOperation(policy,salt).body.invokeHostFunctionOp.hostFunction.toXDR('base64'))fail('Wrong fixture deploy.');
   returned=addr(round);
   current={id:round,asset:{...NATIVE_TESTNET_XLM},wasmHash:TESTED_WASM,network:Networks.TESTNET,policy:clone(policy),bonuses:preview.grants.map(g=>g.bonus),pool:preview.total,
    state:{funded:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n,closed:false,tranche_expired:false}};
  }else{
   const f=host.invokeContract,method=Buffer.from(f.functionName.bytes).toString('utf8');
   if(Address.fromScAddress(f.contractAddress).toString()!==round)fail('Wrong fixture contract.');
   if(method==='fund'){
    if(!current||current.state.funded||source!==sponsor||f.args.length)fail('Wrong fixture fund.');
    current.state.funded=true;returned=u64(current.pool);events=[transfer(sponsor,round,current.pool)];
   }else{
    const {terms,operation}=roleTerms(model(),source,method),s=current.state;
    if(f.toXDR('base64')!==operation.body.invokeHostFunctionOp.hostFunction.invokeContract.toXDR('base64'))fail('Wrong role arguments.');
    if(terms.role==='reviewer'){
     const mask=method==='approve'?'approvals':'rejections';s[mask]|=1<<terms.index;
     s.decision=[terms.expected];returned=xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(terms.expected)]);
    }else{
     const value=BigInt(terms.amountStroops);returned=u64(value);if(value>0n)events=[transfer(round,terms.destination,value)];
     if(terms.role==='recipient'){s[method==='claim_base'?'base_paid':'tranche_paid']|=1<<terms.index;s.total_paid+=value;}
     else{if(s.decision[0]==='Pending'){s.decision=['Expired'];s.tranche_expired=true;}if(method==='close')s.closed=true;s.total_refunded+=value;}
    }
   }
  }
  sequences.set(source,sequences.get(source)+1n);ledger++;closedAt=now();
  if(current.state.funded)accounting(model());
  const receipt=encodedReceipt(tx,ledger,1,returned,events,now());
  stored.set(receipt.txHash,receipt);
  if(host.type==='hostFunctionTypeCreateContractV2')deployReceipt=receipt;
  else if(Buffer.from(host.invokeContract.functionName.bytes).toString('utf8')==='fund')fundReceipt=receipt;
  if(mode==='throw-after')throw Error('Synthetic response loss after commit');
  return {status:'PENDING',hash:receipt.txHash};
 };
 function sign(source,unsigned){
  const key=keys.find(k=>k.publicKey()===source);if(!key)fail('No synthetic wallet.');
  const tx=TransactionBuilder.fromXDR(unsigned,Networks.TESTNET);if(tx.source!==source||tx.signatures.length)fail('Wrong signer fixture.');
  tx.sign(key);return {signerAddress:source,signedTxXdr:tx.toXDR()};
 }
 return {fixture:true,labels:labels.map((label,i)=>({label,address:addresses[i]})),sponsor,reviewers,recipients,draft,salt,round,
  adapters:{readAction:loc=>reader.open(loc),readJoinedAction,readHead,simulate,prepareOrganizer,readReceipt:getReceipt,submit,wait:async()=>{}},
  sign,signMessage:(source,message)=>{const k=keys.find(k=>k.publicKey()===source);if(!k)fail('No synthetic login wallet.');return {signerAddress:source,signature:Buffer.from(k.signMessage(message)).toString('base64')};},select:i=>{if(!Number.isInteger(i)||!keys[i])fail('Synthetic account unavailable.');wallet=addresses[i];return wallet;},
  selected:()=>wallet,
  state:()=>model(),ledger:()=>ledger,advance:target=>{if(!Number.isSafeInteger(target)||target<ledger)fail('Cannot rewind fixture.');ledger=target;closedAt=now();},
  setMode:x=>{mode=x;},setReceiptEdit:f=>{receiptEdit=f;},queueHeads:(...hs)=>{readQueue=hs;},metrics:()=>({dispatches,simulations,inspectionCount}),stored};
}
module.exports={createGenericFixture,encodedReceipt,transfer};
