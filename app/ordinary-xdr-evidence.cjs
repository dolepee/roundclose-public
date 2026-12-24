'use strict';
// Offline evidence check only. Do not pass these historical objects to a live
// authority reader; the Lab storage observation was not pinned to an RPC head.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createRequire}=require('node:module');
const product=path.resolve(__dirname,'..');
const fromProduct=createRequire(path.join(product,'package.json'));
const sdk=fromProduct('@stellar/stellar-sdk');
const {xdr,Networks,TransactionBuilder,Keypair,scValToNative,hash}=sdk;
const {verifyNativeFunding}=fromProduct('./baseline/app/native-funding-proof.cjs');
const {NATIVE_TESTNET_XLM}=fromProduct('./baseline/app/organizer-asset.cjs');
const {deploymentId,TESTED_WASM}=fromProduct('./baseline/app/organizer-testnet-plan.cjs');
const {plannerInput}=fromProduct('./baseline/app/operator-model.cjs');
const {accounting}=fromProduct('./baseline/app/round-accounting.cjs');
const PINS=Object.freeze({"deployment-observed.json":"69dd8de5a4e33d260f35451949486ef57c39aa709933d9c8cb622b5eba4d8028","funding-observed.json":"b88f614e7d4c86530e1364777cd5634d216dff6998dac33292004577895763a1","storage-observed.json":"49461d7ca1382c550ac1b5319eee08956737487ca8bfbf877b057b5484c14cb5"});
function verifyHistoricalEvidence(base=path.join(product,'evidence')){
const read=f=>{
 const b=fs.readFileSync(path.join(base,'ordinary-xdr',f));
 assert.equal(require('node:crypto').createHash('sha256').update(b).digest('hex'),PINS[f]);
 return JSON.parse(b.toString('utf8'));
};
const d=read('deployment-observed.json'),f=read('funding-observed.json'),s=read('storage-observed.json');
const checks=[];
function check(name,fn){fn();checks.push(name);}
const decode=(T,raw)=>{const o=T.fromXDR(raw,'base64');assert.equal(o.toXDR('base64'),raw);return o;};
const hex=x=>Buffer.from(x?.value??x).toString('hex');
let dt,ft,salt,meta,model,verified;
check('Deployment and funding canonical XDR, exact hashes, same public sponsor signatures',()=>{
  for(const [row,expectedFee] of [[d,10191089n],[f,212651n]]){
   const e=decode(xdr.TransactionEnvelope,row.envelopeXdr);
   assert.equal(e.type,'envelopeTypeTx');
   const t=TransactionBuilder.fromXDR(row.envelopeXdr,Networks.TESTNET);
   assert.equal(hex(t.hash()),row.txHash);
   assert.equal(t.source,s.policy.sponsor);
   assert.equal(t.signatures.length,1);
   assert(Keypair.fromPublicKey(t.source).verify(t.hash(),t.signatures[0].signature));
   assert.equal(e.v1.tx.operations.length,1);
   const r=decode(xdr.TransactionResult,row.resultXdr);
   assert.equal(r.result.type,'txSuccess');
   assert.equal(BigInt(r.feeCharged.toString()),expectedFee);
   if(row===d)dt=t;else ft=t;
  }
  assert.equal(BigInt(ft.sequence),BigInt(dt.sequence)+1n);
});
check('Public constructor salt, contract derivation, deployed WASM',()=>{
 const op=decode(xdr.TransactionEnvelope,d.envelopeXdr).v1.tx.operations[0];
 const fn=op.body.invokeHostFunctionOp.hostFunction;
 assert.equal(fn.type,'hostFunctionTypeCreateContractV2');
 const create=fn.createContractV2;
 salt=hex(create.contractIdPreimage.fromAddress.salt);
 assert.equal(deploymentId(dt.source,salt),s.contract);
 assert.equal(hex(create.executable.wasmHash),s.wasmHash);
 assert.equal(s.wasmHash,TESTED_WASM);
 assert.equal(create.constructorArgs.length,1);
 const p=scValToNative(create.constructorArgs[0]);
 assert.equal(JSON.stringify(p,(_,v)=>typeof v==='bigint'?v.toString():v),JSON.stringify(s.policy));
});
check('Fund receipt canonical metadata v4 and committed result hash',()=>{
 meta=decode(xdr.TransactionMeta,f.resultMetaXdr);
 assert.equal(meta.type,'v4');
 const operation=meta.v4.operations[0];
 assert.equal(operation.events.length,1);
 const ret=meta.v4.sorobanMeta.returnValue;
 assert.equal(scValToNative(ret),9000000n);
 const success=decode(xdr.TransactionResult,f.resultXdr).result.results[0].tr.invokeHostFunctionResult;
 assert.equal(hex(success.success.value),hex(hash(new xdr.InvokeHostFunctionSuccessPreImage({returnValue:ret,events:operation.events}).toXDR())));
});
check('Receipt instance update and observed Lab storage agree exactly',()=>{
 const changes=meta.v4.operations[0].changes;
 const matches=changes.filter(c=>c.type==='ledgerEntryUpdated'&&c.updated.data.type==='contractData'&&c.updated.data.contractData.val.type==='scvContractInstance');
 assert.equal(matches.length,1);
 const entry=matches[0].updated.data.contractData;
 assert.equal(matches[0].updated.lastModifiedLedgerSeq,f.ledger);
 const instance=entry.val.instance;
 assert.equal(hex(instance.executable.wasmHash),s.wasmHash);
 const fields=Object.fromEntries(instance.storage.map(x=>[scValToNative(x.key)[0],scValToNative(x.val)]));
 const canonical=v=>JSON.stringify(v,(_,value)=>typeof value==='bigint'?value.toString():value);
 assert.equal(canonical(fields.Policy),canonical(s.policy));
 assert.equal(canonical(fields.State),canonical(s.state));
 assert.equal(canonical(fields.Bonus),canonical(s.bonuses));
 assert.equal(canonical(fields.Pool),canonical(s.pool));
});
check('Product verifies real deployment, native funding event, accounting and immutable policy',()=>{
 const p=s.policy;
 const amount=x=>{const n=BigInt(x);return String(n/10000000n)+'.'+String(n%10000000n).padStart(7,'0');};
 const draft=plannerInput({
  title:'Recovered public policy (historical)',asset:p.asset,sponsor:p.sponsor,
  cap:amount(p.recipient_cap),now:String(d.ledger),decision:String(p.decision_end),claim:String(p.claim_end),
  reviewer1:p.reviewers[0],reviewer2:p.reviewers[1],reviewer3:p.reviewers[2],
  csv:['name,address,amount,lane',...p.recipients.map((r,i)=>['Recipient '+(i+1),r,amount(p.baseline[i]),i===p.dispute?'hold':'clear'].join(','))].join('\n')
 });
 assert(draft);
 model={network:Networks.TESTNET,id:s.contract,wasmHash:s.wasmHash,asset:NATIVE_TESTNET_XLM,ledger:f.ledger,policy:p,state:s.state,bonuses:s.bonuses,pool:s.pool};
 const args={draft,saltHex:salt,deploy:{hash:d.txHash,meta:d},fund:{hash:f.txHash,meta:f},snapshot:model};
 verified=verifyNativeFunding(args);
 assert.equal(verified.fundedStroops,'9000000');
 assert.equal(verified.remainingCommittedStroops,'9000000');
 assert.equal(accounting(model).paid,0n);
 for(const [name,mutate] of [
  ['wrong deployment hash',a=>a.deploy.hash='0'.repeat(64)],
  ['wrong funding hash',a=>a.fund.hash='0'.repeat(64)],
  ['wrong result commitment',a=>a.fund.meta.resultXdr=d.resultXdr],
  ['wrong immutable pool',a=>a.snapshot.pool='9000001'],
  ['false paid balance',a=>a.snapshot.state.total_paid='1'],
  ['false closed state',a=>a.snapshot.state.closed=true],
 ]){const a=structuredClone(args);mutate(a);assert.throws(()=>verifyNativeFunding(a));checks.push('Reject '+name);}
});
return Object.freeze({
 scope:'Historical public receipt verification only; observed state from official Lab export; not authorization, same-head live proof, or payout.',
 checks,round:s.contract,sponsor:s.policy.sponsor,wasm:s.wasmHash,
 deploy:{hash:d.txHash,ledger:d.ledger,applicationOrder:d.applicationOrder,feeStroops:10191089},fund:{hash:f.txHash,ledger:f.ledger,applicationOrder:f.applicationOrder,feeStroops:212651},
 historicalLedger:f.ledger,poolStroops:verified.fundedStroops,remainingCommitted:verified.remainingCommittedStroops,
 paidStroops:model.state.total_paid,refundedStroops:model.state.total_refunded,decision:model.state.decision[0],
 publicObservation:{ledger:f.latestLedger,closeTimeIso:new Date(Number(f.latestLedgerCloseTime)*1000).toISOString(),decisionEnd:s.policy.decision_end,claimEnd:s.policy.claim_end,
 note:'Latest ledger and storage were read separately; no live eligibility inference.'},
});
}
module.exports={verifyHistoricalEvidence};
