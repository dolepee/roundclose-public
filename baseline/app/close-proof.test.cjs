'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,xdr,nativeToScVal}=require('@stellar/stellar-sdk');
const {planClose,verifyClose}=require('./close-proof.cjs');
const {render}=require('./view.cjs');
const g=i=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,i)),c=i=>StrKey.encodeContract(Buffer.alloc(32,i));
const sponsor=g(45),issuer=g(46),recipients=[g(47),g(48)],relay=g(49),id=c(50);
const asset=new Asset('RCUSD',issuer).contractId(Networks.TESTNET),u=10000000n;
function model(){
 return {id,roundName:'Custom',ledger:150,policy:{asset,sponsor,recipients,baseline:[6n*u,3n*u],dispute:1,
  decision_end:130,claim_end:150},bonuses:[3n*u,0n],pool:9n*u,asset:{sac:asset,issuer,code:'RCUSD'},
  receipts:[{label:'fund Custom',status:'SUCCESS',hash:'ae'.repeat(32),ledger:100}],
  state:{funded:true,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,
   tranche_paid:0,total_paid:0n,total_refunded:0n}};
}
function event(value,{round=id,payee=sponsor,token=asset,tag='RCUSD:'+issuer}={}){
 return new xdr.ContractEvent({ext:xdr.ExtensionPoint.v0(),contractId:new xdr.ContractId(StrKey.decodeContract(token)),type:xdr.ContractEventType.contract,
  body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({topics:[xdr.ScVal.scvSymbol('transfer'),new Address(round).toScVal(),
   new Address(payee).toScVal(),xdr.ScVal.scvString(tag)],data:nativeToScVal(value,{type:'i128'})}))});
}
function fake(value,{method='close',round=id,ledger=151,events=value?[event(value)]:[],status='SUCCESS',order=2,seq='201',network=Networks.TESTNET}={}){
 const tx=new TransactionBuilder(new Account(relay,seq),{fee:'1000',networkPassphrase:network,timebounds:{minTime:'0',maxTime:'1900000000'}})
  .addOperation(new Contract(round).call(method)).build();
 return {hash:Buffer.from(tx.hash()).toString('hex'),meta:{status,ledger,applicationOrder:order,envelopeXdr:tx.toXDR(),
  returnValue:nativeToScVal(value,{type:'u64'}),events:{contractEventsXdr:[events]}}};
}
test('claim cutoff is inclusive; after it a pending round refunds only the unclaimed commitment and closes',()=>{
 const m=model();m.state.base_paid=1;m.state.total_paid=6n*u;
 a.throws(()=>planClose(m),/strictly after/);
 m.ledger=151;m.assetBalance=7n*u; // hypothetical unrelated deposit is not part of committed accounting
 const plan=planClose(m);
 a.equal(plan.expectedRefund,3n*u);a.equal(plan.destination,sponsor);a.equal(plan.paid,6n*u);
 a.equal(xdr.Operation.fromXDR(plan.operationXdr,'base64').body.type,'invokeHostFunction');
 a.throws(()=>verifyClose(m,fake(3n*u)),/Closed/);
 Object.assign(m.state,{decision:['Expired'],closed:true,total_refunded:3n*u});
 const out=verifyClose(m,fake(3n*u));
 a.deepEqual([out.paid,out.refunded,out.remaining,out.closeRefund,out.priorExpiry],[6n*u,3n*u,0n,3n*u,'not-needed']);
 a.match(render(m,{verifiedAttachment:true}),/6 RCUSD paid · 3 RCUSD refunded/);
 a.throws(()=>planClose(m),/Already closed/);
});
test('zero final return is still a close; it emits no token transfer and cannot be confused with no confirmed transaction',()=>{
 const m=model();m.ledger=151;
 Object.assign(m.state,{decision:['Approved'],approvals:3,base_paid:1,tranche_paid:2,total_paid:9n*u});
 a.equal(planClose(m).expectedRefund,0n);
 m.state.closed=true;
 const zero=fake(0n);delete zero.meta.events;
 a.deepEqual([verifyClose(m,zero).closeRefund,verifyClose(m,zero).remaining],[0n,0n]);
 a.throws(()=>verifyClose(m,fake(0n,{events:[event(0n)]})),/sponsor refund/);
 a.throws(()=>verifyClose(m,fake(0n,{status:'NOT_FOUND'})),/confirmed receipt/);
});
test('prior expiry returns held 3 once, close returns only residual 6; receipt order and provenance remain explicit',()=>{
 const m=model();m.ledger=151;
 Object.assign(m.state,{decision:['Expired'],total_refunded:3n*u});
 a.equal(planClose(m).expectedRefund,6n*u);
 Object.assign(m.state,{closed:true,total_refunded:9n*u});
 const close=fake(6n*u),expiry=fake(3n*u,{method:'expire_dispute',ledger:151,order:1,seq:'200'});
 a.deepEqual([verifyClose(m,close).closeRefund,verifyClose(m,close).priorExpiry],[6n*u,'state-implied-only']);
 const exact=verifyClose(m,close,{priorExpiry:expiry});
 a.deepEqual([exact.closeRefund,exact.previouslyRefunded,exact.refunded,exact.priorExpiry],[6n*u,3n*u,9n*u,'verified-receipt']);
 a.throws(()=>verifyClose(m,close,{priorExpiry:{...expiry,meta:{...expiry.meta,applicationOrder:2}}}),/preceded close/);
 a.throws(()=>verifyClose(m,fake(7n*u)),/do not reconcile/);
});
test('close receipt refuses early, wrong action/chain/round, wrong payee/asset/amount, duplicate transfer and pending status',()=>{
 const m=model();m.ledger=151;
 Object.assign(m.state,{decision:['Expired'],base_paid:1,total_paid:6n*u,closed:true,total_refunded:3n*u});
 for(const [preset,match] of [
  [{ledger:150},/post-cutoff/],[{ledger:152},/confirmed receipt/],[{round:c(51)},/round and action/],
  [{method:'expire_dispute'},/round and action/],[{network:Networks.PUBLIC},/round and action/],
  [{events:[event(3n*u,{payee:recipients[1]})]},/sponsor refund/],
  [{events:[event(3n*u,{token:c(51)})]},/sponsor refund/],
  [{events:[event(3n*u,{tag:'RCUSD:'+g(52)})]},/sponsor refund/],
  [{events:[event(3n*u-1n)]},/sponsor refund/],[{events:[event(3n*u),event(3n*u)]},/sponsor refund/],
  [{status:'NOT_FOUND'},/confirmed receipt/],[{status:'FAILED'},/confirmed receipt/],
 ])a.throws(()=>verifyClose(m,fake(3n*u,preset)),match);
});
