'use strict';
// Historical PUBLIC receipt evidence, not a private owner approval or a
// dispatch capability. Never return signed XDR or use a private journal.
const {Address,Keypair,Networks,StrKey,TransactionBuilder,hash,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {checkedWalletResponse}=require('./native-public-receipt-signature.cjs');
const {deploymentId,deploymentOperation,normalizePolicy,policyDigest,TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const H=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),U=x=>Number.isSafeInteger(x)&&x>0&&x<=0xffffffff;
const stop=()=>{throw Error('Exact historical public CAP-66 deployment could not be verified.');};
const b64=x=>x.toXDR('base64'),hex=x=>Buffer.from(x?.value??x).toString('hex');
const publicProofs=new WeakMap();
function canonical(Type,s){if(typeof s!=='string'||!s.length||s.length>1_000_000)stop();const d=Type.fromXDR(s,'base64');if(b64(d)!==s)stop();return d;}
const own=(o,k)=>Object.hasOwn(Object.getOwnPropertyDescriptor(o??{},k)??{},'value');
function parsePublicCap66Locator(input){
 if(typeof input!=='string'||Buffer.byteLength(input)>1200)stop();const r=JSON.parse(input);
 const exact=(o,keys)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===keys.length&&keys.every(k=>own(o,k));
 if(!exact(r,['schema','round','deploy','fund',...(own(r,'participant')?['participant']:[])])||r.schema!=='roundclose/public-cap66-native-receipts/v1'||
  !StrKey.isValidContract(r.round)||!exact(r.deploy,['outerHash','innerHash','ledger'])||!exact(r.fund,['hash','ledger'])||
  ![r.deploy.outerHash,r.deploy.innerHash,r.fund.hash].every(H)||new Set([r.deploy.outerHash,r.deploy.innerHash,r.fund.hash]).size!==3||
  !U(r.deploy.ledger)||!U(r.fund.ledger)||r.fund.ledger<r.deploy.ledger||
  (own(r,'participant')&&!StrKey.isValidEd25519PublicKey(r.participant)))stop();
 return Object.freeze({schema:r.schema,round:r.round,deploy:Object.freeze({...r.deploy}),fund:Object.freeze({...r.fund}),...(r.participant?{participant:r.participant}:{})});
}
function verifyPublicCap66Deployment(raw,locator,network){
 try{
  const ref=locator.deploy;
  if(network?.passphrase!==Networks.TESTNET||network.protocolVersion!==30||raw?.status!=='SUCCESS'||raw.txHash!==ref.outerHash||raw.feeBump!==true||
   raw.ledger!==ref.ledger||!U(raw.ledger)||!U(raw.oldestLedger)||!U(raw.latestLedger)||raw.oldestLedger>raw.ledger||raw.latestLedger<raw.ledger||
   !Number.isSafeInteger(raw.applicationOrder)||raw.applicationOrder<1||raw.applicationOrder>0x7fffffff||
   typeof raw.createdAt!=='string'||!/^[1-9][0-9]{0,15}$/.test(raw.createdAt))stop();
  const env=canonical(xdr.TransactionEnvelope,raw.envelopeXdr);
  if(env.type!=='envelopeTypeTxFeeBump'||env.feeBump.signatures.length!==1)stop();
  const outer=TransactionBuilder.fromXDR(raw.envelopeXdr,Networks.TESTNET),inner=outer.innerTransaction;
  if(hex(outer.hash())!==ref.outerHash||hex(inner.hash())!==ref.innerHash||!StrKey.isValidEd25519PublicKey(outer.feeSource)||
   !StrKey.isValidEd25519PublicKey(inner.source)||inner.signatures.length!==1)stop();
  const payerKey=Keypair.fromPublicKey(outer.feeSource),sig=outer.signatures[0];
  if(hex(sig.hint)!==hex(payerKey.signatureHint())||!payerKey.verify(outer.hash(),sig.signature?.value??sig.signature))stop();
  const ie=inner.toEnvelope(),body=ie.v1.tx;
  checkedWalletResponse({signerAddress:inner.source,signedTxXdr:b64(ie)},{source:inner.source,hash:ref.innerHash,body:b64(body)});
  const op=body.operations[0],call=op?.body?.invokeHostFunctionOp,ctor=call?.hostFunction?.createContractV2,origin=ctor?.contractIdPreimage?.fromAddress;
  if(ie.type!=='envelopeTypeTx'||body.operations.length!==1||op.sourceAccount!==null||op.body.type!=='invokeHostFunction'||
   call.hostFunction.type!=='hostFunctionTypeCreateContractV2'||ctor.contractIdPreimage.type!=='contractIdPreimageFromAddress'||!origin||
   Address.fromScAddress(origin.address).toString()!==inner.source||ctor.executable?.type!=='contractExecutableWasm'||hex(ctor.executable.wasmHash)!==TESTED_WASM||
   ctor.constructorArgs.length!==1||body.memo.type!=='memoNone'||body.ext.type!=='sorobanData')stop();
  const saltHex=hex(origin.salt),policy=normalizePolicy(scValToNative(ctor.constructorArgs[0]));
  if(!H(saltHex)||deploymentId(inner.source,saltHex)!==locator.round||policy.sponsor!==inner.source||policy.asset!==NATIVE_TESTNET_XLM.sac||
   b64(ctor)!==b64(deploymentOperation(policy,saltHex).body.invokeHostFunctionOp.hostFunction.createContractV2))stop();
  const [auth]=call.auth,root=auth?.rootInvocation;
  if(call.auth.length!==1||auth.credentials?.type!=='sorobanCredentialsSourceAccount'||root?.subInvocations?.length!==0||
   root.function?.type!=='sorobanAuthorizedFunctionTypeCreateContractV2HostFn'||b64(root.function.createContractV2HostFn)!==b64(ctor))stop();
  const resource=body.ext.sorobanData.resourceFee,bid=BigInt(inner.fee),total=BigInt(outer.fee),minTime=BigInt(inner.timeBounds?.minTime??'-1'),maxTime=BigInt(inner.timeBounds?.maxTime??'0');
  if(typeof resource!=='bigint'||resource<=4294967295n||bid<100n||total!==resource+2n*bid||total>(1n<<63n)-1n||
   !U(inner.ledgerBounds?.minLedger)||!U(inner.ledgerBounds?.maxLedger)||raw.ledger<inner.ledgerBounds.minLedger||raw.ledger>=inner.ledgerBounds.maxLedger||
   minTime!==0n||BigInt(raw.createdAt)>=maxTime||maxTime<=0n)stop();
  const result=canonical(xdr.TransactionResult,raw.resultXdr),pair=result.result.innerResultPair,ops=pair?.result?.result?.results;
  if(result.result.type!=='txFeeBumpInnerSuccess'||hex(pair.transactionHash)!==ref.innerHash||pair.result.result.type!=='txSuccess'||ops.length!==1||
   result.feeCharged<=0n||result.feeCharged>total||ops[0]?.type!=='opInner'||ops[0].tr.type!=='invokeHostFunction'||ops[0].tr.invokeHostFunctionResult.type!=='invokeHostFunctionSuccess')stop();
  const meta=canonical(xdr.TransactionMeta,raw.resultMetaXdr),effect=meta.v4?.sorobanMeta?.returnValue,events=meta.v4?.operations?.[0]?.events;
  if(meta.type!=='v4'||meta.v4.operations.length!==1||!Array.isArray(events)||effect?.type!=='scvAddress'||effect.address?.type!=='scAddressTypeContract'||
   Address.fromScAddress(effect.address).toString()!==locator.round||
   hex(ops[0].tr.invokeHostFunctionResult.success)!==hex(hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:effect,events}).toXDR())))stop();
  const brand=Object.freeze({kind:'independently-verified-public-cap66-deployment',hash:ref.outerHash,innerHash:ref.innerHash,
   source:inner.source,feePayer:outer.feeSource,round:locator.round,ledger:raw.ledger,applicationOrder:raw.applicationOrder,
   feeChargedStroops:String(result.feeCharged),feeBump:true,latestLedger:raw.latestLedger});
  publicProofs.set(brand,Object.freeze({source:inner.source,round:locator.round,saltHex,policyDigest:policyDigest(policy),
   poolBaseUnits:String(policy.baseline.reduce((a,n)=>a+BigInt(n),0n)),fundHash:locator.fund.hash,fundLedger:locator.fund.ledger}));
  // Strip the inner signature entirely. Only this unsigned public constructor
  // body is used internally for canonical technical worksheet reconstruction.
  return Object.freeze({brand,unsignedInner:xdr.TransactionEnvelope.envelopeTypeTx(new xdr.TransactionV1Envelope({tx:body,signatures:[]}))});
 }catch{stop();}
}
function readPublicCap66Deployment(brand,terms){
 const p=publicProofs.get(brand);
 if(!p||Object.entries(p).some(([k,v])=>terms[k]!==v)||terms.expectedWasm!==TESTED_WASM)stop();
 return Object.freeze({hash:brand.hash,innerHash:brand.innerHash,feePayer:brand.feePayer,ledger:brand.ledger,
  applicationOrder:brand.applicationOrder,feeChargedStroops:brand.feeChargedStroops,latestLedger:brand.latestLedger,feeBump:true});
}
module.exports={parsePublicCap66Locator,verifyPublicCap66Deployment,readPublicCap66Deployment};
