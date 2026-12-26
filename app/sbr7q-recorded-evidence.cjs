'use strict';
// Historical chain-public receipt bytes only; no owner grants, custody or action authority.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const S=require('@stellar/stellar-sdk'),{xdr,Networks,TransactionBuilder,Keypair,scValToNative,Address}=S;
const H=b=>crypto.createHash('sha256').update(b).digest('hex'),J=x=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?v.toString():v);
const hex=x=>Buffer.from(x?.value??x).toString('hex');
const pin='8b8dcca4ab9af6abfda36d7a60e00e0803c03e25e4af40461fb6accdba3f4af2';
const decode=(T,b)=>{const x=T.fromXDR(b,'base64');assert.equal(x.toXDR('base64'),b);return x;};
function readSbr7q(base){
 const dir=path.join(base,'sbr7q'),ib=fs.readFileSync(path.join(dir,'index.json'));assert.equal(H(ib),pin);
 const e=JSON.parse(ib),r=e.receipts,z=e.state;assert.equal(e.schema,'roundclose/recorded-sbr7q-lifecycle/v2');
 assert.deepEqual(r.map(x=>x.stage),['deploy','fund','clear','reviewer-a','reviewer-b','held','close']);
 assert.equal(new Set(r.map(x=>x.hash)).size,7);assert(r.every((x,i)=>!i||x.ledger>r[i-1].ledger));
 assert.equal(r[0].actor,r[1].actor);assert.notEqual(r[3].actor,r[4].actor);
 assert.equal(r[2].actor,r[3].actor);assert.equal(r[5].actor,r[3].actor);assert.equal(r[6].actor,r[3].actor);assert.notEqual(r[6].actor,r[0].actor);
 assert(r[4].ledger<=e.decisionEnd&&r[5].ledger<=e.claimEnd&&r[6].ledger>e.claimEnd&&z.ledger>=r[6].ledger);
 const sac='CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',wasm='23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2';
 let policy,prevState;
 for(const [i,row] of r.entries()){
  const bytes=fs.readFileSync(path.join(dir,row.stage+'.json'));assert.equal(H(bytes),row.receiptSha256);
  const q=JSON.parse(bytes).result;assert.equal(q.status,'SUCCESS');assert.equal(q.txHash,row.hash);assert.equal(q.ledger,row.ledger);assert.equal(q.applicationOrder,row.applicationOrder);assert.equal(q.feeBump,false);
  const envelope=decode(xdr.TransactionEnvelope,q.envelopeXdr),t=TransactionBuilder.fromXDR(q.envelopeXdr,Networks.TESTNET);
  assert.equal(envelope.type,'envelopeTypeTx');assert.equal(Buffer.from(t.hash()).toString('hex'),row.hash);assert.equal(t.source,row.actor);assert.equal(t.signatures.length,1);assert(Keypair.fromPublicKey(t.source).verify(t.hash(),t.signatures[0].signature));assert.equal(t.operations.length,1);
  const tx=decode(xdr.TransactionResult,q.resultXdr),meta=decode(xdr.TransactionMeta,q.resultMetaXdr);assert.equal(tx.result.type,'txSuccess');assert.equal(tx.feeCharged.toString(),row.feeStroops);assert.equal(meta.type,'v4');
  const ret=meta.v4.sorobanMeta.returnValue,events=meta.v4.operations[0].events;
  assert.equal(Buffer.from(tx.result.results[0].tr.invokeHostFunctionResult.success.value).toString('hex'),Buffer.from(S.hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:ret,events}).toXDR())).toString('hex'));
  const fn=t.operations[0].func;
  if(i===0){assert.equal(fn.type,'hostFunctionTypeCreateContractV2');assert.equal(hex(fn.createContractV2.executable.wasmHash),wasm);policy=scValToNative(fn.createContractV2.constructorArgs[0]);assert.equal(scValToNative(ret),e.round);assert.equal(events.length,0);}
  else{
   assert.equal(fn.type,'hostFunctionTypeInvokeContract');const inv=fn.invokeContract;assert.equal(Address.fromScAddress(inv.contractAddress).toString(),e.round);
   assert.equal(inv.functionName.toString(),['','fund','claim_base','approve','approve','claim_tranche','close'][i]);
   const args=inv.args.map(scValToNative);if(i===2||i===5)assert.equal(args[0],i===2?0:1);if(i===3||i===4)assert.equal(args[0],row.actor);if(i===6){assert.equal(args.length,0);assert.equal(row.destination,policy.sponsor);assert.equal(t.operations[0].auth.length,0);}
   if([1,2,5,6].includes(i)){
    assert.equal(scValToNative(ret).toString(),row.amountStroops);assert.equal(events.length,1);const ev=events[0];assert.equal(Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(ev.contractId)).toString(),sac);
    assert.deepEqual(ev.body.v0.topics.map(scValToNative),['transfer',i===1?row.actor:e.round,i===1?e.round:row.destination,'native']);assert.equal(scValToNative(ev.body.v0.data).toString(),row.amountStroops);
   }else{assert.equal(events.length,0);assert.deepEqual(scValToNative(ret),[i===3?'Pending':'Approved']);}
   const updates=meta.v4.operations[0].changes.filter(c=>c.type==='ledgerEntryUpdated'&&c.updated.data.type==='contractData'&&c.updated.data.contractData.val.type==='scvContractInstance'&&Address.fromScAddress(c.updated.data.contractData.contract).toString()===e.round);
   assert.equal(updates.length,1);const inst=updates[0].updated.data.contractData.val.instance;assert.equal(hex(inst.executable.wasmHash),wasm);
   const fields=Object.fromEntries(inst.storage.map(v=>[scValToNative(v.key)[0],scValToNative(v.val)]));assert.equal(J(fields.Policy),J(policy));assert.equal(fields.Pool.toString(),'9000000');prevState=fields.State;
  }
 }
 assert.equal(policy.sponsor,r[0].actor);assert.equal(policy.asset,sac);assert.equal(policy.reviewers[0],r[3].actor);assert.equal(policy.reviewers[1],r[4].actor);assert.equal(policy.recipients[0],r[2].destination);assert.equal(policy.recipients[1],r[5].destination);assert.equal(policy.claim_end,e.claimEnd);assert.equal(policy.decision_end,e.decisionEnd);assert.equal(policy.dispute,1);assert.deepEqual(policy.baseline.map(String),['6000000','2000000','1000000']);
 assert.equal(prevState.funded,true);assert.equal(prevState.approvals,3);assert.deepEqual(prevState.decision,['Approved']);assert.equal(prevState.total_paid.toString(),z.paid);assert.equal(prevState.total_refunded.toString(),z.refunded);assert.equal(prevState.closed,true);assert.equal(prevState.base_paid,1);assert.equal(prevState.tranche_paid,2);assert.equal(z.closed,true);assert.equal(e.closeReceipt,r[6].hash);assert.equal(e.freshLiveCheck,false);assert.equal(z.remaining,'0');assert.equal(z.nativeBalance,'0');const cardBytes=fs.readFileSync(path.join(dir,'close-public-card.json'));assert.equal(H(cardBytes),r[6].publicCardSha256);const card=JSON.parse(cardBytes);assert.equal(card.hash,r[6].hash);assert.equal(card.destination,policy.sponsor);assert.equal(card.feeStroops,r[6].feeStroops);assert.equal(card.postLedger,z.ledger);assert.equal(card.postHash,z.headerHash);assert.equal(card.closed,true);assert.equal(card.receiptSha256,r[6].receiptSha256);const fBytes=fs.readFileSync(path.join(dir,'final-state-derived.json'));assert.equal(H(fBytes),z.derivedStateSha256);const f=JSON.parse(fBytes),state=require('./public-native-round-readonly-HELD.cjs').project({round:f.round,batchRaw:JSON.stringify(f.batch),horizonRaw:JSON.stringify(f.horizon),checkpointRaw:JSON.stringify(f.checkpoint),clock:f.clock});assert.equal(state.round,e.round);assert.equal(state.ledger,z.ledger);assert.equal(state.hash,z.headerHash);assert.equal(state.closed,true);assert.equal(state.committedPool,z.funded);assert.equal(state.paid,z.paid);assert.equal(state.refunded,z.refunded);assert.equal(state.remaining,z.remaining);assert.equal(state.nativeBalance,z.nativeBalance);assert.equal(state.receiptProvenanceVerified,false);assert.equal(BigInt(z.funded),BigInt(z.paid)+BigInt(z.refunded)+BigInt(z.remaining));
 return e;
}
module.exports={readSbr7q};
