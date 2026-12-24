'use strict';

const {Address,Contract,Keypair,Networks,TransactionBuilder,rpc,scValToNative}=require('@stellar/stellar-sdk');
const {reviewerCase,ballot}=require('./reviewer.cjs');
const MAX_TEST_FEE=25000n;
const HASH=/^[a-f0-9]{64}$/;

class ReviewError extends Error{}
const denied=message=>{throw new ReviewError(message);};
const name=fn=>Buffer.from(fn.functionName.bytes).toString('utf8');
const hex=bytes=>Buffer.from(bytes).toString('hex');
function exactOperation(t,{reviewer,round,choice}){
 const op=t.operations?.[0],f=op?.func?.invokeContract;
 return !t.innerTransaction&&t.source===reviewer&&t.operations?.length===1&&!op.source&&op.type==='invokeHostFunction'&&f&&
  Address.fromScAddress(f.contractAddress).toString()===round&&name(f)===choice&&f.args.length===1&&scValToNative(f.args[0])===reviewer;
}
const rightAuth=sim=>sim.result?.auth?.length===1&&sim.result.auth[0].credentials.type==='sorobanCredentialsSourceAccount';

async function prepareBallot(api,model,address,choice,{now=()=>Date.now()}={}){
 if(!ballot(choice))denied('Choose Approve or Reject before reviewing the vote.');
 const c=reviewerCase(model,address);
 if(!c.allowed)denied('This wallet cannot vote in the current round state. Reopen the assigned case and check its status.');
 const network=await api.getNetwork();
 if(network.passphrase!==Networks.TESTNET)denied('The current network could not be verified as Stellar Testnet. No vote was prepared.');
 const source=await api.getAccount(address);
 const before=new TransactionBuilder(source,{fee:'1000',networkPassphrase:Networks.TESTNET}).setTimeout(180)
   .addOperation(new Contract(c.id).call(choice,new Address(address).toScVal())).build();
 const sim=await api.simulateTransaction(before);
 if(!rpc.Api.isSimulationSuccess(sim)||!rightAuth(sim))denied('Testnet did not confirm this exact vote. Check the current round before trying again.');
 if(!Number.isInteger(Number(sim.latestLedger))||Number(sim.latestLedger)<c.ledger||Number(sim.latestLedger)>c.end)
  denied('The review deadline or current ledger could not be confirmed. No vote was prepared.');
 const t=rpc.assembleTransaction(before,sim).build(), expected={reviewer:address,round:c.id,choice};
 const fee=BigInt(t.fee), expires=Number(t.timeBounds?.maxTime);
 if(!exactOperation(t,expected)||t.signatures.length!==0||t.sequence!==before.sequence||
  fee<100n||fee>MAX_TEST_FEE||!Number.isSafeInteger(expires)||expires<=Math.floor(now()/1000)+30||expires>Math.floor(now()/1000)+181){
  denied('The unsigned wallet request did not match the reviewed action, deadline or fee limit. Nothing was sent.');
 }
 return {choice,hash:hex(t.hash()),fee,expires:new Date(expires*1000).toISOString(),unsigned:t.toXDR()};
}

function inspectEnvelope(envelope,hash,{reviewer,round}){
 const bytes=typeof envelope==='string'?envelope:envelope.toXDR('base64');
 const t=TransactionBuilder.fromXDR(bytes,Networks.TESTNET);
 const p=TransactionBuilder.fromXDR(bytes,Networks.PUBLIC);
 if(hex(t.hash())!==hash||t.source!==reviewer||t.signatures.length!==1||!exactOperation(t,{reviewer,round,choice:'approve'})&&!exactOperation(t,{reviewer,round,choice:'reject'}))return null;
 const signature=t.signatures[0], key=Keypair.fromPublicKey(reviewer);
 const raw=typeof signature.signature==='function'?signature.signature():signature.signature;
 if(!raw||!key.verify(t.hash(),raw)||key.verify(p.hash(),raw))return null;
 return name(t.operations[0].func.invokeContract);
}

async function readBallotReceipt(api,readModel,address,hash,{verify=inspectEnvelope}={}){
 if(!HASH.test(hash))denied('Enter the 64-character Testnet transaction hash.');
 const network=await api.getNetwork();
 if(network.passphrase!==Networks.TESTNET)denied('The receipt source could not be verified as Stellar Testnet.');
 const r=await api.getTransaction(hash);
 // Fresh public state is read after the receipt, so we never report older payout state as current.
 const model=await readModel({fresh:true}), c=reviewerCase(model,address);
 if(!c.assigned)denied('This wallet is not assigned to the current dispute.');
 if(r.status==='NOT_FOUND')return {model,receipt:{status:'not-found',title:'No confirmed receipt yet',detail:'Testnet did not find this transaction. Wait and check the same hash again. Do not prepare another vote just because a receipt is missing.'}};
 if(r.status!=='SUCCESS')return {model,receipt:{status:'failed',title:'No vote confirmed from this receipt',detail:'Testnet did not report a successful vote for this hash. Check the round status before attempting anything else.'}};
 let choice;
 try{choice=verify(r.envelopeXdr,hash,{reviewer:address,round:c.id});}catch{choice=null;}
 if(!ballot(choice)) return {model,receipt:{status:'mismatch',title:'This receipt does not match the assigned vote',detail:'The transaction does not verify as a vote for this reviewer and round. No vote is credited here.'}};
 if(!Number.isInteger(r.ledger)||r.ledger>c.ledger||c.voted!==choice) return {model,receipt:{status:'unreconciled',title:'Receipt found; round not yet reconciled',detail:'The receipt and current round state do not agree yet. Check this same hash again. Do not prepare a duplicate vote.'}};
 return {model,receipt:{status:'confirmed',title:(choice==='approve'?'Approval':'Rejection')+' vote recorded',detail:'Stellar Testnet confirmed this vote at ledger '+r.ledger.toLocaleString('en-US')+'. A vote is not a payment. See the current award status above.',hash}};
}

module.exports={prepareBallot,readBallotReceipt,inspectEnvelope,ReviewError};
