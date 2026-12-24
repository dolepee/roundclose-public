'use strict';
const {createHash}=require('node:crypto');
const {Address,Networks,TransactionBuilder,rpc,scValToNative,xdr}=require('@stellar/stellar-sdk');
const {OrganizerGateError}=require('./organizer-gate-error.cjs');
const HASH=/^[a-f0-9]{64}$/;
const DEC=/^[1-9]\d{0,19}$/;
const stop=()=>{throw new OrganizerGateError('Testnet did not verify an exact unsigned transaction for this organizer and action. Nothing was sent.');};
const bytes=x=>x?.toXDR('base64');
const addr=value=>Address.fromScAddress(value).toString();
const hash=t=>Buffer.from(t.hash()).toString('hex');
function limits(p,ledger){
 const t=p.envelopeTerms;
 if(!Number.isSafeInteger(t?.decisionEnd)||t.decisionEnd>4294967295||t.decisionEnd<=ledger+2||
    !HASH.test(t.policyDigest??'')||!DEC.test(t.poolBaseUnits??''))stop();
 return {minLedger:ledger,maxLedger:Math.min(t.decisionEnd,ledger+(t.genericNativeLease===true?120:10))};
}

function exactAuthorization(p,operation,sim){
 const opts=p.envelopeTerms, auth=sim.result?.auth, retval=sim.result?.retval;
 const host=operation.body?.invokeHostFunctionOp?.hostFunction;
 if(!Array.isArray(auth)||auth.length!==1||auth[0].credentials?.type!=='sorobanCredentialsSourceAccount')stop();
 const root=auth[0].rootInvocation, f=root?.function, sub=root?.subInvocations;
 if(!Array.isArray(sub))stop();
 if(p.phase==='deploy'){
  const create=host?.createContractV2, arg=create?.constructorArgs;
  if(host?.type!=='hostFunctionTypeCreateContractV2'||!create||arg.length!==1||
     createHash('sha256').update(arg[0].toXDR()).digest('hex')!==opts.policyDigest||
     addr(create.contractIdPreimage.fromAddress.address)!==p.sponsor||
     Buffer.from(create.contractIdPreimage.fromAddress.salt.value??create.contractIdPreimage.fromAddress.salt).toString('hex')!==p.saltHex||
     Buffer.from(create.executable.wasmHash.value??create.executable.wasmHash).toString('hex')!==p.wasmHash||
     f?.type!=='sorobanAuthorizedFunctionTypeCreateContractV2HostFn'||bytes(f.createContractV2HostFn)!==bytes(create)||sub.length!==0||
     retval?.type!=='scvAddress'||scValToNative(retval)!==p.round)stop();
 }else{
  const call=host?.invokeContract, [nested]=sub, transfer=nested?.function?.contractFn;
  if(host?.type!=='hostFunctionTypeInvokeContract'||!call||addr(call.contractAddress)!==p.round||
     Buffer.from(call.functionName.bytes).toString()!=='fund'||call.args.length!==0||
     f?.type!=='sorobanAuthorizedFunctionTypeContractFn'||bytes(f.contractFn)!==bytes(call)||sub.length!==1||
     nested.function.type!=='sorobanAuthorizedFunctionTypeContractFn'||!transfer||nested.subInvocations.length!==0||
     addr(transfer.contractAddress)!==p.asset||Buffer.from(transfer.functionName.bytes).toString()!=='transfer'||
     transfer.args.length!==3||transfer.args[0].type!=='scvAddress'||transfer.args[1].type!=='scvAddress'||
     transfer.args[2].type!=='scvI128'||scValToNative(transfer.args[0])!==p.sponsor||
     scValToNative(transfer.args[1])!==p.round||scValToNative(transfer.args[2])!==BigInt(opts.poolBaseUnits)||
     retval?.type!=='scvU64'||scValToNative(retval)!==BigInt(opts.poolBaseUnits))stop();
 }
 return auth;
}

function assembleOrganizerEnvelope({p,proof,operation,tx,simulation,fee,feeCap,now,quoteHead,quoteIssuedAt}){
 try{
  const auth=exactAuthorization(p,operation,simulation), bound=limits(p,proof.ledger);
  const built=rpc.assembleTransaction(tx,simulation).build();
  const encoded=built.toXDR(), parsed=TransactionBuilder.fromXDR(encoded,Networks.TESTNET);
  const env=xdr.TransactionEnvelope.fromXDR(encoded,'base64');
  const envelopeOperation=env.type==='envelopeTypeTx'&&env.v1.tx.operations?.[0];
  const op=envelopeOperation?.body?.invokeHostFunctionOp;
  const maxTime=Number(parsed.timeBounds?.maxTime);
  if(!envelopeOperation||env.v1.tx.operations.length!==1||envelopeOperation.sourceAccount!=null||
     envelopeOperation.body.type!=='invokeHostFunction'||bytes(op.hostFunction)!==bytes(operation.body.invokeHostFunctionOp.hostFunction)||
     op.auth.length!==auth.length||op.auth.some((entry,i)=>bytes(entry)!==bytes(auth[i]))||
     parsed.source!==p.sponsor||parsed.signatures.length!==0||parsed.sequence!==tx.sequence||
     !Number.isSafeInteger(maxTime)||maxTime<Math.floor(now()/1000)+10||parsed.timeBounds.maxTime!==tx.timeBounds.maxTime||
     parsed.ledgerBounds?.minLedger!==bound.minLedger||parsed.ledgerBounds?.maxLedger!==bound.maxLedger||
     BigInt(parsed.fee)!==fee||fee<=0n||fee>feeCap||hash(parsed)!==hash(built))stop();
  return {status:'unsigned-envelope-only',network:'Stellar Testnet',source:p.sponsor,phase:p.phase,
   round:p.round,asset:p.asset,issuer:p.issuer,poolBaseUnits:p.envelopeTerms.poolBaseUnits,policyDigest:p.envelopeTerms.policyDigest,
   ledger:proof.ledger,...(p.envelopeTerms.genericNativeLease===true?{quoteIssuedAt,quotedHeadHash:quoteHead.hash,quotedHeadClosedAt:quoteHead.closedAt}:{}),expiresBeforeLedger:bound.maxLedger,expires:new Date(maxTime*1000).toISOString(),
   sequence:parsed.sequence,feeStroops:String(fee),hash:hash(parsed),xdr:encoded};
 }catch(e){if(e instanceof OrganizerGateError)throw e;stop();}
}

function checkedEnvelope(e,{p,s,phase,operation,round,assetIssuer,total,digest,genericNativeLease=false}){
 if(e===undefined)return undefined;
 try{
  const parsed=TransactionBuilder.fromXDR(e.xdr,Networks.TESTNET);
  const env=xdr.TransactionEnvelope.fromXDR(e.xdr,'base64');
  const [op,...rest]=env.type==='envelopeTypeTx'?env.v1.tx.operations:[];
  if(e.status!=='unsigned-envelope-only'||e.network!=='Stellar Testnet'||e.source!==p.sponsor||e.phase!==phase||
     e.round!==round||e.asset!==p.asset||e.issuer!==assetIssuer||e.poolBaseUnits!==String(total)||e.policyDigest!==digest||
     e.ledger!==s.ledger||e.ledger!==parsed.ledgerBounds?.minLedger||e.expiresBeforeLedger!==parsed.ledgerBounds?.maxLedger||
     e.expiresBeforeLedger!==Math.min(p.decision_end,e.ledger+(genericNativeLease?120:10))||
     genericNativeLease&&(e.quoteIssuedAt!==s.quoteIssuedAt||e.quotedHeadHash!==s.quoteHead?.hash||e.quotedHeadClosedAt!==s.quoteHead?.closedAt||Date.parse(e.expires)-e.quoteIssuedAt>600000||Date.parse(e.expires)-e.quoteIssuedAt<599000)||
     e.expires!==new Date(Number(parsed.timeBounds?.maxTime)*1000).toISOString()||
     e.feeStroops!==s.feePolicy?.estimateStroops||e.feeStroops!==parsed.fee||BigInt(e.feeStroops)>BigInt(s.feePolicy.capStroops)||
     parsed.source!==e.source||parsed.sequence!==e.sequence||parsed.signatures.length!==0||hash(parsed)!==e.hash||
     !op||rest.length||op.sourceAccount!=null||op.body.type!=='invokeHostFunction'||
     bytes(op.body.invokeHostFunctionOp.hostFunction)!==bytes(operation.body.invokeHostFunctionOp.hostFunction))stop();
  return e;
 }catch(e){if(e instanceof OrganizerGateError)throw e;stop();}
}
module.exports={limits,assembleOrganizerEnvelope,checkedEnvelope};
