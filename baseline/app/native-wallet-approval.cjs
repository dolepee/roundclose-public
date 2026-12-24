'use strict';

// Inert wallet approval boundary. No runtime route, RPC implementation, storage,
// signer key, fee payment, submission, retry or background wallet request.
const {Address,Keypair,Networks,StrKey,TransactionBuilder,hash,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_SAC}=require('./organizer-asset.cjs');
const {TESTED_WASM,deploymentId}=require('./organizer-testnet-identity.cjs');
const XDR_MAX=24_000;
const HEX=/^[a-f0-9]{64}$/;
const DEC=/^[1-9][0-9]{0,18}$/;
const u32=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const hex=b=>Array.from(b,v=>v.toString(16).padStart(2,'0')).join('');
const canonical=(x,T)=>{
 if(typeof x!=='string'||x.length<1||x.length>XDR_MAX)throw Error();
 const v=T.fromXDR(x,'base64');if(v.toXDR('base64')!==x)throw Error();
 return v;
};
const addr=v=>Address.fromScAddress(v).toString();
const method=v=>String.fromCharCode(...v.functionName.bytes);
class OrganizerApprovalError extends Error{
 constructor(code,message){super(message);this.name='OrganizerApprovalError';this.code=code;}
}
const stop=(code,message)=>{throw new OrganizerApprovalError(code,message);};
const badEnvelope=()=>stop('envelope-mismatch','The checked unsigned transaction does not match the exact native Testnet action.');
const changed=()=>stop('wallet-response','The returned signature or transaction did not match this organizer action. Nothing was sent.');

function exactIntent(raw,capStroops,{genericNativeLease=false}={}){
 try{
  // Caller supplies the exact unsigned envelope produced by checkedEnvelope,
  // not user-edited wallet text. Recheck supported shape and displayed terms.
  if(raw?.status!=='unsigned-envelope-only'||raw.network!=='Stellar Testnet'||raw.asset!==NATIVE_TESTNET_SAC||raw.issuer!==''||
     !StrKey.isValidEd25519PublicKey(raw.source)||!StrKey.isValidContract(raw.round)||!['deploy','fund'].includes(raw.phase)||
     !HEX.test(raw.hash??'')||!HEX.test(raw.policyDigest??'')||!DEC.test(raw.feeStroops??'')||
     !DEC.test(raw.poolBaseUnits??'')||typeof capStroops!=='bigint'||capStroops<=0n||BigInt(raw.feeStroops)>capStroops||
     BigInt(raw.poolBaseUnits)>(1n<<63n)-1n)badEnvelope();
  const env=canonical(raw.xdr,xdr.TransactionEnvelope);
  const transaction=TransactionBuilder.fromXDR(raw.xdr,Networks.TESTNET);
  const [op]=env.type==='envelopeTypeTx'?env.v1.tx.operations:[];
  const operation=op?.body?.invokeHostFunctionOp;
  const host=operation?.hostFunction;
  const auth=operation?.auth?.[0], root=auth?.rootInvocation, fn=root?.function;
  if(!op||env.v1.tx.operations.length!==1||op.sourceAccount!==null||op.body.type!=='invokeHostFunction'||
     operation.auth.length!==1||auth.credentials?.type!=='sorobanCredentialsSourceAccount'||
     !Array.isArray(root?.subInvocations)||transaction.source!==raw.source||transaction.sequence!==raw.sequence||
     transaction.fee!==raw.feeStroops||transaction.signatures.length!==0||
     !u32(raw.ledger)||!u32(raw.expiresBeforeLedger)||raw.expiresBeforeLedger<=raw.ledger||
     raw.expiresBeforeLedger-raw.ledger>(genericNativeLease===true?120:10)||
     genericNativeLease===true&&(!Number.isSafeInteger(raw.quoteIssuedAt)||!Number.isSafeInteger(raw.quotedHeadClosedAt)||!HEX.test(raw.quotedHeadHash??'')||Date.parse(raw.expires)-raw.quoteIssuedAt>600000||Date.parse(raw.expires)-raw.quoteIssuedAt<599000)||transaction.ledgerBounds?.minLedger!==raw.ledger||
     transaction.ledgerBounds?.maxLedger!==raw.expiresBeforeLedger||transaction.timeBounds?.minTime!=='0'||
     !Number.isSafeInteger(Number(transaction.timeBounds?.maxTime))||
     raw.expires!==new Date(Number(transaction.timeBounds.maxTime)*1000).toISOString()||hex(transaction.hash())!==raw.hash)
   badEnvelope();
  if(raw.phase==='deploy'){
   const call=host?.createContractV2, origin=call?.contractIdPreimage?.fromAddress;
   const constructor=call?.constructorArgs?.[0];
   const policy=constructor&&scValToNative(constructor);
   const salt=origin?.salt?.value??origin?.salt;
   if(host?.type!=='hostFunctionTypeCreateContractV2'||call?.constructorArgs.length!==1||
      !origin||addr(origin.address)!==raw.source||deploymentId(raw.source,hex(salt))!==raw.round||
      call.executable.type!=='contractExecutableWasm'||hex(call.executable.wasmHash.value??call.executable.wasmHash)!==TESTED_WASM||
      hex(hash(constructor.toXDR()))!==raw.policyDigest||policy?.sponsor!==raw.source||policy.asset!==raw.asset||
      !Array.isArray(policy.baseline)||policy.baseline.reduce((total,n)=>total+n,0n)!==BigInt(raw.poolBaseUnits)||
      fn?.type!=='sorobanAuthorizedFunctionTypeCreateContractV2HostFn'||
      fn.createContractV2HostFn.toXDR('base64')!==call.toXDR('base64')||root.subInvocations.length!==0)
    badEnvelope();
  }else{
   const call=host?.invokeContract, [nested]=root.subInvocations;
   const transfer=nested?.function?.contractFn;
   if(host?.type!=='hostFunctionTypeInvokeContract'||!call||addr(call.contractAddress)!==raw.round||method(call)!=='fund'||
      call.args.length!==0||fn?.type!=='sorobanAuthorizedFunctionTypeContractFn'||fn.contractFn.toXDR('base64')!==call.toXDR('base64')||
      root.subInvocations.length!==1||nested.function.type!=='sorobanAuthorizedFunctionTypeContractFn'||nested.subInvocations.length!==0||
      !transfer||addr(transfer.contractAddress)!==NATIVE_TESTNET_SAC||method(transfer)!=='transfer'||transfer.args.length!==3||
      transfer.args[0].type!=='scvAddress'||scValToNative(transfer.args[0])!==raw.source||
      transfer.args[1].type!=='scvAddress'||scValToNative(transfer.args[1])!==raw.round||
      transfer.args[2].type!=='scvI128'||scValToNative(transfer.args[2])!==BigInt(raw.poolBaseUnits))badEnvelope();
  }
  return Object.freeze({phase:raw.phase,hash:raw.hash,xdr:raw.xdr,source:raw.source,round:raw.round,feeStroops:raw.feeStroops,
   ledger:raw.ledger,sequence:raw.sequence,expiresBeforeLedger:raw.expiresBeforeLedger,expiresAt:Date.parse(raw.expires),body:env.v1.tx.toXDR('base64')});
 }catch(error){if(error instanceof OrganizerApprovalError)throw error;badEnvelope();}
}

function checkedWalletResponse(response,payload){
 if(response?.error)stop('declined','Wallet approval was not completed. Nothing was sent.');
 try{
  if(response?.signerAddress!==payload.source)changed();
  const env=canonical(response.signedTxXdr,xdr.TransactionEnvelope);
  if(env.type!=='envelopeTypeTx'||env.v1.tx.toXDR('base64')!==payload.body||env.v1.signatures.length!==1)changed();
  const parsed=TransactionBuilder.fromXDR(response.signedTxXdr,Networks.TESTNET);
  const [signature]=parsed.signatures;
  const key=Keypair.fromPublicKey(payload.source);
  if(hex(parsed.hash())!==payload.hash||hex(signature.hint.value??signature.hint)!==hex(key.signatureHint())||
     !key.verify(parsed.hash(),signature.signature.value??signature.signature))changed();
  return response.signedTxXdr;
 }catch(error){if(error instanceof OrganizerApprovalError)throw error;changed();}
}

function checkedHead(head,payload,previous,clock){
 const now=clock();
 if(!Number.isSafeInteger(now)||head?.network!==Networks.TESTNET||!u32(head.ledger)||!HEX.test(head.hash??'')||
    !Number.isSafeInteger(head.closedAt)||now-head.closedAt< -2000||now-head.closedAt>35000||head.ledger<payload.ledger||
    (previous&&(head.ledger<previous.ledger||(head.ledger===previous.ledger&&(head.hash!==previous.hash||head.closedAt!==previous.closedAt))||
      (head.ledger>previous.ledger&&(head.hash===previous.hash||head.closedAt<previous.closedAt)))))
  stop('ledger-unverified','A current official Stellar Testnet ledger could not be confirmed. Nothing was sent.');
 if(head.source!==payload.source||typeof head.sequence!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(head.sequence)||
    BigInt(head.sequence)+1n!==BigInt(payload.sequence))
  stop('account-sequence','The organizer’s transaction sequence changed. Recheck this draft before preparing a new request.');
 const reserve=previous?0:2, ms=previous?0:10000;
 if(head.ledger>=payload.expiresBeforeLedger-reserve||now>=payload.expiresAt-ms)
  stop('expired','This request expired or is too close to expiry. Recheck the same draft before requesting a new approval.');
 return Object.freeze({ledger:head.ledger,hash:head.hash,closedAt:head.closedAt});
}

async function step(call,limit,code,message){
 let timeout;
 try{
  return await Promise.race([
   Promise.resolve().then(call),
   new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new OrganizerApprovalError(code,message)),limit);}),
  ]);
 }catch(error){if(error instanceof OrganizerApprovalError)throw error;stop(code,message);}
 finally{clearTimeout(timeout);}
}

function createOrganizerApproval({wallet,readFreshHead,clock=Date.now}={}){
 if(typeof readFreshHead!=='function'||typeof clock!=='function'||
    ['isConnected','getNetwork','getAddress','signTransaction'].some(k=>typeof wallet?.[k]!=='function'))
  throw new TypeError('Use explicit wallet and official Testnet head adapters.');
 let busy=false,pendingWallet;
 const requested=new Set();
 const walletError='Varial could not confirm the selected Testnet organizer. Nothing was sent.';
 const ledgerError='A current official Stellar Testnet ledger could not be confirmed. Nothing was sent.';
 async function active(source){
  const n=await step(()=>wallet.getNetwork(),5000,'wallet-unverified',walletError);
  if(n?.error||n?.network!=='TESTNET'||n.networkPassphrase!==Networks.TESTNET)
   stop('wallet-network','Select Stellar Testnet in Varial. No approval was requested for this network.');
  const a=await step(()=>wallet.getAddress(),5000,'wallet-unverified',walletError);
  if(a?.error||a?.address!==source)stop('wallet-account','Select the exact draft organizer in Varial. The active account does not match.');
 }
 async function approve(raw,{confirmed=false,feeCapStroops}={}){
  if(confirmed!==true)stop('not-confirmed','Review the exact action and explicitly request wallet approval first.');
  if(busy||pendingWallet)stop('approval-in-progress','Wait for the current wallet approval. Nothing new was requested.');
  const payload=exactIntent(raw,feeCapStroops);
  if(requested.has(payload.hash))stop('already-requested','This exact request was already opened. Recheck the draft before a new approval.');
  if(requested.size>=128)stop('approval-limit','Restart this isolated approval session before requesting another transaction.');
  busy=true;
  try{
   const possible=await step(()=>wallet.isConnected(),4000,'wallet-unverified',walletError);
   if(possible?.error||possible?.isConnected!==true)stop('wallet-unverified',walletError);
   await active(payload.source);
   const before=checkedHead(await step(()=>readFreshHead(payload.source),5000,'ledger-unverified',ledgerError),payload,null,clock);
   requested.add(payload.hash);
   // Official Varial SDK signTransaction returns signed XDR only. Passing
   // networkPassphrase + address requests the exact reviewed Testnet signer.
   // This controller has no submission adapter and never calls any send API.
   const request=Promise.resolve().then(()=>wallet.signTransaction(payload.xdr,{
     networkPassphrase:Networks.TESTNET,address:payload.source,
   }));
   pendingWallet=request;
   const clear=()=>{if(pendingWallet===request)pendingWallet=undefined;};
   // Racing a timeout cannot cancel the wallet's existing prompt. Keep the
   // approval gate locked until it actually settles, and discard a late result.
   request.then(clear,clear);
   const r=await step(()=>request,45000,'wallet-timeout',
     'No wallet approval was confirmed. Close the outstanding wallet prompt before starting another action. Nothing was sent.');
   const signedXdr=checkedWalletResponse(r,payload);
   await active(payload.source);
   const after=checkedHead(await step(()=>readFreshHead(payload.source),5000,'ledger-unverified',ledgerError),payload,before,clock);
   return Object.freeze({kind:'signed-only-not-submitted',network:Networks.TESTNET,source:payload.source,round:payload.round,
    phase:payload.phase,hash:payload.hash,feeStroops:payload.feeStroops,verifiedAtLedger:after.ledger,signedXdr});
  }finally{busy=false;}
 }
 return Object.freeze({approve});
}
module.exports={createOrganizerApproval,OrganizerApprovalError,exactIntent,checkedHead,checkedWalletResponse};
