'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {Account,Address,Contract,Keypair,Networks,Operation,SorobanDataBuilder,StrKey,TransactionBuilder,xdr}=require('@stellar/stellar-sdk');
const {verifyHandoff,run}=require('./reviewer-handoff.cjs');

// Deliberately nonexistent synthetic contract, synthetic keys and bounds in
// 1970. The unit test clock is also 1970. No wallet, network or send client.
const clock={now:()=>1_000_000};
const reviewer=Keypair.fromRawEd25519Seed(Buffer.alloc(32,108));
const other=Keypair.fromRawEd25519Seed(Buffer.alloc(32,109));
const a=reviewer.publicKey(), b=other.publicKey();
const round=StrKey.encodeContract(Buffer.alloc(32,171));
const secondRound=StrKey.encodeContract(Buffer.alloc(32,172));
function make({choice='reject',network=Networks.TESTNET,fee='1000',maxTime='1110',
 recipient=a, extraSignature=false, wrongSigner=false, wrongHint=false, signed=true, authCount=1,
 authRound=round, extraOperation=false}={}){
 const get=(name,addr)=>new Contract(addr).call(name,new Address(recipient).toScVal());
 const func=get(choice,round).body.invokeHostFunctionOp.hostFunction;
 const authCall=get(choice,authRound).body.invokeHostFunctionOp.hostFunction.invokeContract;
 const auth=new xdr.SorobanAuthorizationEntry({
  credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
  rootInvocation:new xdr.SorobanAuthorizedInvocation({
   function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(authCall),
   subInvocations:[]
  })
 });
 const op=Operation.invokeHostFunction({func,auth:Array.from({length:authCount},()=>auth)});
 const tx=new TransactionBuilder(new Account(a,'0'),{networkPassphrase:network,
  fee,timebounds:{minTime:'0',maxTime}})
  .setSorobanData(new SorobanDataBuilder().setResourceFee(8978n).build())
  .addOperation(op);
 if(extraOperation) tx.addOperation(op);
 const ready=tx.build();
 if(signed)ready.sign(wrongSigner?other:reviewer);
 if(extraSignature)ready.sign(other);
 if(wrongHint){
  const valid=ready.signatures[0];
  ready.signatures.splice(0,1,new xdr.DecoratedSignature({hint:new xdr.SignatureHint(Buffer.alloc(4,0)),signature:valid.signature}));
 }
 const hash=Buffer.from(TransactionBuilder.fromXDR(ready.toXDR(),Networks.TESTNET).hash()).toString('hex');
 return {args:{round,reviewer:a,choice,hash},envelope:ready.toXDR()};
}
const check=({args,envelope})=>verifyHandoff(envelope,args,clock);

test('exact synthetic Testnet approve and reject both match without network or wallet access',()=>{
 for(const choice of ['reject','approve']){
  const f=make({choice}), out=check(f);
  assert.equal(out.decision,choice);
  assert.equal(out.hash,f.args.hash);
  assert.equal(out.reviewer,a);
  assert.equal(out.round,round);
  assert.equal(out.maxTestFeeStroops,'9978');
  assert.equal(out.expiresAtUtc,'1970-01-01T00:18:30.000Z');
  assert.doesNotMatch(JSON.stringify(out),new RegExp(f.envelope.slice(0,28)));
  assert.match(out.result,/Nothing was sent/);
  assert.match(out.limitation,/does not confirm current round state/);
 }
});
test('independently pinned fingerprint, round, reviewer and named choice cannot be replaced by the envelope',()=>{
 const f=make();
 for(const change of [{hash:'fe'.repeat(32)},{round:secondRound},{reviewer:b},{choice:'approve'}]){
  assert.throws(()=>verifyHandoff(f.envelope,{...f.args,...change},clock),/Mismatch/);
 }
});
test('unsigned, Mainnet, different argument or signer, and alternate operations are refused even given a fresh hash',()=>{
 for(const variant of [{signed:false},{network:Networks.PUBLIC},{wrongSigner:true},{wrongHint:true},{extraSignature:true},{recipient:b},{extraOperation:true}]){
  assert.throws(()=>check(make(variant)),/Mismatch/);
 }
});
test('extra/misdirected auth, over-cap fee or timebounds are refused despite exact Testnet signature and hash',()=>{
 for(const variant of [{authCount:0},{authCount:2},{authRound:secondRound}]){
  assert.throws(()=>check(make(variant)),/Unexpected authorization/);
 }
 assert.throws(()=>check(make({fee:'16023'})),/fee/);
 assert.throws(()=>check(make({maxTime:'1000'})),/expired/);
 assert.throws(()=>check(make({maxTime:'1182'})),/short signing window/);
});
test('CLI input is bounded and avoids expecting an interactive credential paste',async()=>{
 const f=make(), {round, reviewer, choice, hash}=f.args, args=[round,reviewer,choice,hash];
 assert.equal((await run(args,Readable.from([f.envelope+'\r\n']),clock)).hash,hash);
 // The actual clock (not test override) must reject the deliberately expired fixture.
 await assert.rejects(()=>run(args,Readable.from([f.envelope]),{}),/expired/);
 await assert.rejects(()=>run(args,{isTTY:true}),/Usage/);
 await assert.rejects(()=>run(args,Readable.from(['A'.repeat(10000)]),clock),/bounded/);
 await assert.rejects(()=>run(args,Readable.from([f.envelope+'\n'+f.envelope]),clock),/bounded/);
 await assert.rejects(()=>run(args,Readable.from(['S'+'Z'.repeat(55)]),clock),/Mismatch|bounded/);
});
