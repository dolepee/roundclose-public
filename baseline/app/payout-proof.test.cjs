'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {Account,Address,Asset,Contract,Networks,StrKey,TransactionBuilder,xdr,nativeToScVal}=require('@stellar/stellar-sdk');
const {payoutOperation,checkPayoutReceipt}=require('./payout-proof.cjs');
const {render}=require('./view.cjs');
const g=i=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,i));
const c=i=>StrKey.encodeContract(Buffer.alloc(32,i));
const sponsor=g(15),issuer=g(16),payee=g(17),disputed=g(18),relay=g(19),round=c(20);
const token=new Asset('RCUSD',issuer).contractId(Networks.TESTNET);
const exact='RCUSD:'+issuer;
const unit=10000000n;
const fresh=()=>({
 id:round,roundName:'Custom',ledger:120,
 policy:{asset:token,sponsor,recipients:[payee,disputed],baseline:[6n*unit,3n*unit],dispute:1,decision_end:130,claim_end:150},
 state:{funded:true,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n},
 bonuses:[3n*unit,0n],pool:9n*unit,
 asset:{code:'RCUSD',issuer,sac:token},receipts:[{label:'fund Custom',status:'SUCCESS',hash:'ab'.repeat(32),ledger:112}],
});
function event({from=round,to=payee,amount=6n*unit,id=token,assetName=exact}={}){
 return new xdr.ContractEvent({
  ext:xdr.ExtensionPoint.v0(),contractId:new xdr.ContractId(StrKey.decodeContract(id)),
  type:xdr.ContractEventType.contract,body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({
   topics:[xdr.ScVal.scvSymbol('transfer'),new Address(from).toScVal(),new Address(to).toScVal(),xdr.ScVal.scvString(assetName)],
   data:nativeToScVal(amount,{type:'i128'}),
  })),
 });
}
function fake({method='claim_base',slot=0,id=round,ledger=121,status='SUCCESS',network=Networks.TESTNET,
 amount=6n*unit,events=[event()],seq='100',extra=false}={}){
 const con=new Contract(id);
 const op=con.call(method,...(slot===null?[]:[xdr.ScVal.scvU32(slot)]));
 const b=new TransactionBuilder(new Account(relay,seq),{fee:'1000',networkPassphrase:network}).setTimeout(60).addOperation(op);
 if(extra)b.addOperation(con.call('inspect'));
 const tx=b.build();
 // No signing. Synthetic RPC SUCCESS is never represented as a live response.
 return {
  hash:Buffer.from(tx.hash()).toString('hex'),
  meta:{status,ledger,envelopeXdr:tx.toXDR(),returnValue:nativeToScVal(amount,{type:'u64'}),events:{contractEventsXdr:[events]}},
 };
}
const verify=(m,f,method='claim_base',i=0)=>checkPayoutReceipt(m,method,i,f.hash,f.meta);

test('fixed award before votes, same-round review, then bonus or original award and full reconciliation',()=>{
 const m=fresh();
 a.throws(()=>payoutOperation(m,'claim_base',1),/no exact/);
 a.throws(()=>payoutOperation(m,'claim_tranche',1),/no exact/);
 const op=payoutOperation(m,'claim_base',0);
 a.equal(op.status,'unsigned-operation-only');a.equal(op.destination,payee);a.equal(op.amount,6n*unit);
 a.equal(xdr.Operation.fromXDR(op.operationXdr,'base64').body.type,'invokeHostFunction');
 a.match(render(m,{verifiedAttachment:true}),/0 of 1 fixed payments sent/);
 const base=fake();
 a.throws(()=>verify({...m,ledger:121},base),/accounting do not agree/);
 m.ledger=121;m.state.base_paid=1;m.state.total_paid=6n*unit;
 const checked=verify(m,base);
 a.equal(checked.remaining,3n*unit);
 a.equal(m.state.approvals|m.state.rejections,0);
 a.match(render(m,{verifiedAttachment:true}),/6 RCUSD paid · 0 RCUSD refunded/);
 a.throws(()=>payoutOperation(m,'claim_base',0),/does not allow/);
 m.state.rejections=1;m.ledger=122;
 a.throws(()=>payoutOperation(m,'claim_tranche',0),/no exact/);
 m.state.rejections=3;m.state.decision=['Rejected'];m.ledger=123;
 a.equal(payoutOperation(m,'claim_tranche',0).destination,payee);
 a.throws(()=>payoutOperation(m,'claim_tranche',1),/no exact/);
 const bonus=fake({method:'claim_tranche',ledger:124,events:[event({amount:3n*unit})],amount:3n*unit,seq:'101'});
 m.ledger=124;m.state.tranche_paid=1;m.state.total_paid=9n*unit;
 const totals=verify(m,bonus,'claim_tranche',0);
 a.deepEqual([totals.paid,totals.refunded,totals.remaining],[9n*unit,0n,0n]);
 a.match(render(m,{verifiedAttachment:true}),/9 RCUSD paid · 0 RCUSD refunded/);
 const approved=fresh();
 approved.state.approvals=3;approved.state.decision=['Approved'];approved.ledger=123;
 a.equal(payoutOperation(approved,'claim_tranche',1).destination,disputed);
 a.throws(()=>payoutOperation(approved,'claim_tranche',0),/no exact/);
});

test('timeout returns only the held tranche to the sponsor; cleared fixed claims proceed until cutoff',()=>{
 const m=fresh();
 m.ledger=130;
 a.throws(()=>payoutOperation(m,'expire_dispute'),/does not allow/);
 m.ledger=131;
 const p=payoutOperation(m,'expire_dispute');
 a.equal(p.destination,sponsor);a.equal(p.amount,3n*unit);
 const expiry=fake({method:'expire_dispute',slot:null,ledger:132,amount:3n*unit,events:[event({to:sponsor,amount:3n*unit})]});
 m.ledger=132;m.state.decision=['Expired'];m.state.total_refunded=3n*unit;
 const refund=checkPayoutReceipt(m,'expire_dispute',undefined,expiry.hash,expiry.meta);
 a.deepEqual([refund.paid,refund.refunded,refund.remaining],[0n,3n*unit,6n*unit]);
 a.equal(payoutOperation(m,'claim_base',0).amount,6n*unit);
 m.ledger=150;a.equal(payoutOperation(m,'claim_base',0).status,'unsigned-operation-only');
 const wait=fresh();
 wait.ledger=150;
 a.equal(payoutOperation(wait,'expire_dispute').status,'unsigned-operation-only');
 wait.ledger=151;
 a.throws(()=>payoutOperation(wait,'expire_dispute'),/does not allow/);

 m.ledger=151;a.throws(()=>payoutOperation(m,'claim_base',0),/does not allow/);
 const fixed=fake({ledger:150,seq:'101'});
 m.state.base_paid=1;m.state.total_paid=6n*unit;
 a.deepEqual(Object.values((( {paid,refunded,remaining} )=>({paid,refunded,remaining}))(verify(m,fixed))),[6n*unit,3n*unit,0n]);
 a.match(render(m,{verifiedAttachment:true}),/6 RCUSD paid · 3 RCUSD refunded/);
});

test('refuse different round, mainnet, batch, wrong row, wrong recipient, wrong token, amount, and absent or stale receipts',()=>{
 const m=fresh();
 m.ledger=124;m.state.base_paid=1;m.state.total_paid=6n*unit;
 const cases=[
  [{id:c(21)},/action or round/],[{network:Networks.PUBLIC},/action or round/],[{extra:true},/action or round/],
  [{slot:1},/action or round/],[{events:[event({to:sponsor})]},/fixed asset/],
  [{events:[event({id:c(21)})]},/fixed asset/],[{events:[event({assetName:'RCUSD:'+g(21)})]},/fixed asset/],
  [{events:[event({amount:6n*unit-1n})]},/fixed asset/],[{events:[event(),event()]},/fixed asset/],
  [{amount:1n},/fixed asset/],[{events:[]},/fixed asset/],[{ledger:125},/not confirmed/],
  [{ledger:111},/not confirmed/],[{status:'NOT_FOUND'},/not confirmed/],[{status:'FAILED'},/not confirmed/],
 ];
 for(const [params,expected] of cases)a.throws(()=>verify(m,fake(params)),expected);
 a.throws(()=>payoutOperation({...m,asset:{...m.asset,sac:c(23)}},'claim_base',0),/funded Testnet round/);
});
