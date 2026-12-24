'use strict';

const {Address,Keypair,Networks,StrKey,TransactionBuilder,scValToNative}=require('@stellar/stellar-sdk');
const {inspectEnvelope}=require('./reviewer-wallet.cjs');
const {account,ballot}=require('./reviewer.cjs');
const MAX_XDR=8192;
const MAX_FEE=25000n;
const fail=message=>{throw new Error(message);};

const method=f=>typeof f?.functionName?.bytes!=='undefined'&&Buffer.from(f.functionName.bytes).toString('utf8');
function exactCall(f,{round,reviewer,choice}){
 return f&&Address.fromScAddress(f.contractAddress).toString()===round&&method(f)===choice&&
  f.args.length===1&&scValToNative(f.args[0])===reviewer;
}

function verifyHandoff(encoded,{round,reviewer,choice,hash},{now=()=>Date.now()}={}){
 if(!StrKey.isValidContract(round)||!account(reviewer)||!ballot(choice)||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))
  fail('Use the actual round, reviewer, named decision, and exact fingerprint from the live review page.');
 if(typeof encoded!=='string'||encoded.length>MAX_XDR||!/^[A-Za-z0-9+\/]+={0,2}$/.test(encoded)||encoded.length%4!==0)
  fail('Expected one bounded base64 transaction. Never enter a seed or recovery phrase.');
 let tx, matched;
 try{
  tx=TransactionBuilder.fromXDR(encoded,Networks.TESTNET);
  if(tx.toXDR()===encoded)matched=inspectEnvelope(encoded,hash,{reviewer,round});
 }catch {}
 if(matched!==choice)fail('Mismatch. The named choice, reviewer signature, Testnet fingerprint or envelope could not be verified.');
 const hint=tx.signatures[0]?.hint?.value;
 if(!hint||!Buffer.from(hint).equals(Buffer.from(Keypair.fromPublicKey(reviewer).signatureHint())))
  fail('Mismatch. The signature hint does not identify the expected Testnet reviewer.');
 const op=tx.operations[0], auth=op.auth?.[0], invocation=auth?.rootInvocation, f=invocation?.function;
 let validAuth=false;try{
  validAuth=op.auth.length===1&&auth.credentials.type==='sorobanCredentialsSourceAccount'&&
   invocation.subInvocations.length===0&&f.type==='sorobanAuthorizedFunctionTypeContractFn'&&exactCall(f.contractFn,{round,reviewer,choice});
 }catch {}
 if(!validAuth)fail('Unexpected authorization. One exact source-account authorization is required.');
 const fee=BigInt(tx.fee), expiry=Number(tx.timeBounds?.maxTime), min=Number(tx.timeBounds?.minTime);
 const clock=Math.floor(now()/1000);
 if(fee<100n||fee>MAX_FEE)fail('The fee is outside the Testnet handoff limit.');
 if(!Number.isSafeInteger(clock)||!Number.isSafeInteger(expiry)||min!==0||expiry<=clock||expiry>clock+181)
  fail('The request is expired or outside the allowed short signing window. Reopen the case; do not resend this request.');
 return {
  result:'Exact signed Testnet vote verified offline. Nothing was sent.',
  network:'Stellar Testnet',round,reviewer,decision:choice,hash,
  maxTestFeeStroops:fee.toString(),expiresAtUtc:new Date(expiry*1000).toISOString(),
  limitation:'This does not confirm current round state, sequence, ledger acceptance, or payment.'
 };
}

async function run(args,input,options){
 if(args.length!==4||input.isTTY)fail('Usage: node app/reviewer-handoff.cjs ROUND REVIEWER approve|reject FINGERPRINT < PRIVATE_LOCAL_INPUT. Only public values belong in command arguments.');
 const [round,reviewer,choice,hash]=args;
 let size=0;
 const chunks=[];
 for await(const chunk of input){
  const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
  size+=bytes.length;if(size>MAX_XDR+2)fail('Expected one bounded base64 transaction.');
  chunks.push(bytes);
 }
 const encoded=Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');
 return verifyHandoff(encoded,{round,reviewer,choice,hash},options);
}
if(require.main===module){
 run(process.argv.slice(2),process.stdin).then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{
  console.error(error.message);process.exitCode=1;
 });
}
module.exports={verifyHandoff,run};
