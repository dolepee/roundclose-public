'use strict';
const a=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Keypair,Networks,TransactionBuilder,xdr,Address}=require('@stellar/stellar-sdk');
const {createWalletAuth}=require('./native-generic-auth.cjs');
const {createGenericFixture,encodedReceipt}=require('./native-generic-fixture.cjs');
const {createGenericActionService}=require('./native-generic-service.cjs');
const {createSyntheticGenericMount}=require('./native-generic-server.cjs');
const {exactIntent}=require('./native-wallet-approval.cjs');
const {projectAccount,budgetHead}=require('./native-generic-budget.cjs');
const {createHash}=require('node:crypto');
const mk=()=>{const f=createGenericFixture(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'roundclose-hardening-'));return {f,dir,fresh:()=>createGenericActionService({fixture:true,dir,adapters:f.adapters})};};
const org=(f,phase,deployHash)=>({phase,draft:f.draft,saltHex:f.salt,feeCapStroops:phase==='deploy'?'40000000':'1000000',...(deployHash?{deployHash}:{})});
const role=(locator,source,method)=>({locator,source,method,feeCapStroops:'1000000'});
async function sig(s,f,p){await s.authorizeSign(p.hash,true);const v=f.sign(p.source,p.xdr);await s.acceptSignature(p.hash,v);return v;}
async function execute(s,f,q){const p=await s.prepare(q),v=await sig(s,f,p);await s.send(p.hash,v,true);return {p,r:await s.recover(p.hash),v};}
async function funded(s,f){const d=await execute(s,f,org(f,'deploy'));return (await execute(s,f,org(f,'fund',d.p.hash))).r.locator;}
test('SEP-53 challenge binds origin, session, network, account, nonce and time and consumes attempted proof',()=>{
 const k=Keypair.random(),other=Keypair.random(),clock={now:1000000000000};
 const m=(id,port='1234')=>createWalletAuth({origin:'http://127.0.0.1:'+port,sessionId:id.repeat(48),clock:()=>clock.now});
 const auth=m('a'),otherSession=m('b'),req={address:k.publicKey(),networkPassphrase:Networks.TESTNET};
 a.throws(()=>auth.identity());a.throws(()=>auth.issue({...req,networkPassphrase:Networks.PUBLIC}));
 const p=auth.issue(req),p2=otherSession.issue(req);a.notEqual(p.message,p2.message);a.notEqual(m('a','4321').issue(req).message,p.message);
 const proof=(p,key=k)=>({signerAddress:key.publicKey(),signature:Buffer.from(key.signMessage(p.message)).toString('base64')});
 a.throws(()=>otherSession.complete(proof(p)));a.throws(()=>otherSession.complete(proof(p2)));a.throws(()=>auth.complete(proof(p,other)));a.throws(()=>auth.complete(proof(p)));
 const next=auth.issue(req);a.notEqual(next.message,p.message);a.equal(auth.complete(proof(next)).address,k.publicKey());a.equal(auth.identity(),k.publicKey());
 a.throws(()=>auth.complete(proof(next)));a.throws(()=>auth.identity());
 const exp=auth.issue(req);clock.now=exp.expires;a.throws(()=>auth.complete(proof(exp)));
 const valid=auth.issue(req),verified=auth.complete(proof(valid));clock.now=verified.expires;a.throws(()=>auth.identity());
});
test('actual exact SDK is served only in explicit loopback fixture mount; address claims cannot prepare, reserve or send',async()=>{
 const app=createSyntheticGenericMount({sdkFixture:true});await new Promise(r=>app.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+app.address().port;
 try{
  const g=await fetch(origin+'/native-action'),html=await g.text(),raw=html.match(/data-config="([^"]+)"/)[1],cfg=JSON.parse(raw.replaceAll('&quot;','"').replaceAll('&amp;','&').replaceAll('&#39;',"'"));
  a.match(html,/\/varial-sdk\.js/);a.equal(cfg.sdkFixture,true);
  a.deepEqual(Buffer.from(await (await fetch(origin+'/varial-sdk.js')).arrayBuffer()),fs.readFileSync(require.resolve('@stellar/varial-sdk')));
  const cookie=g.headers.get('set-cookie').split(';')[0],rpc=async(name,obj)=>fetch(origin+'/api/'+name,{method:'POST',headers:{origin,cookie,'Content-Type':'application/json','X-RoundClose-CSRF':cfg.csrf},body:JSON.stringify(obj)});
  const source=cfg.accounts[0].address,req={phase:'deploy',draft:cfg.draft,saltHex:cfg.salt,deployHash:'',feeCapStroops:'40000000'};
  a.equal((await rpc('wallet-account',{address:source,networkPassphrase:Networks.TESTNET})).status,422);
  a.equal((await rpc('prepare-organizer',req)).status,422);
  a.equal((await rpc('fixture-wallet',{action:'select',index:0})).status,200);
  const challenge=await (await rpc('wallet-challenge',{address:source,networkPassphrase:Networks.TESTNET})).json();
  a.equal((await rpc('prepare-organizer',req)).status,422);
  const attacker=Keypair.random();
  a.equal((await rpc('wallet-verify',{signerAddress:source,signature:Buffer.from(attacker.signMessage(challenge.message)).toString('base64')})).status,422);
  a.equal((await rpc('prepare-organizer',req)).status,422);
  const c=await(await rpc('wallet-challenge',{address:source,networkPassphrase:Networks.TESTNET})).json(),valid=await(await rpc('fixture-wallet',{action:'login',message:c.message,address:source})).json();
  a.equal((await rpc('wallet-verify',valid)).status,200);
  const quote=await (await rpc('prepare-organizer',req)).json();a.match(quote.hash,/^[a-f0-9]{64}$/);
  a.equal((await rpc('send',{hash:quote.hash,response:{},confirmed:true})).status,422);
  a.equal((await rpc('fixture-wallet',{action:'select',index:1})).status,200);
  a.equal((await rpc('authorize-sign',{hash:quote.hash,confirmed:true})).status,422);
 }finally{await new Promise(r=>app.close(r));}
});
test('long generic native organizer lease is independent and old strict validator remains 10-ledger only',async()=>{
 const {f,fresh}=mk(),s=fresh(),p=await s.prepare(org(f,'deploy'));
 a.equal(p.expiresBeforeLedger-p.ledger,120);a.ok(Date.parse(p.expires)-Date.now()>580000);
 a.throws(()=>exactIntent(p,40000000n));a.equal(exactIntent(p,40000000n,{genericNativeLease:true}).hash,p.hash);
});
test('same-ledger reserve verification refuses insufficient fee before quote and changed fee budget before review/send',async()=>{
 const {f,fresh}=mk(),s=fresh(),locator=await funded(s,f),req=role(locator,f.reviewers[0],'approve');
 f.queueHeads({spendableStroops:'0'});await a.rejects(s.prepare(req));a.equal(f.metrics().dispatches,2);
 const p=await s.prepare(req);f.queueHeads({spendableStroops:'0'});await a.rejects(s.authorizeSign(p.hash,true));
 const v=await sig(s,f,p);f.queueHeads({spendableStroops:'0'});await a.rejects(s.send(p.hash,v,true));a.equal(f.metrics().dispatches,2);
});
test('confirmed FAILED receipt permits only explicit fresh eligible successor with new sequence and one semantic slot, original preserved',async()=>{
 const {f,fresh,dir}=mk(),s=fresh(),locator=await funded(s,f),req=role(locator,f.reviewers[0],'approve'),p=await s.prepare(req),v=await sig(s,f,p);
 f.setMode('finalized-failed');await s.send(p.hash,v,true);const result=await s.recover(p.hash);a.equal(result.status,'receipt-failed');a.equal(result.replacementAllowed,true);a.equal(f.state().state.approvals,0);
 f.setMode('normal');await a.rejects(s.prepare(req));await a.rejects(s.prepareSuccessor(p.hash,false));
 const next=await s.prepareSuccessor(p.hash,true);a.equal(next.predecessor,p.hash);a.notEqual(next.hash,p.hash);a.ok(BigInt(next.sequence)>BigInt(p.sequence));a.equal(next.terms.semantic,p.terms.semantic);
 const signature=await sig(s,f,next),race=await Promise.allSettled([s.send(next.hash,signature,true),fresh().send(next.hash,signature,true)]);a.equal(race.filter(x=>x.status==='fulfilled').length,1);
 a.equal(f.metrics().dispatches,4);a.equal((await fresh().recover(next.hash)).status,'receipt-confirmed');a.equal((await fresh().recover(p.hash)).status,'receipt-failed');
 a.equal((await fresh().recover(p.hash)).replacementAllowed,false);await a.rejects(fresh().prepareSuccessor(p.hash,true));await a.rejects(s.prepare(req));
 a.equal(fs.readdirSync(dir).filter(x=>x.endsWith('.failure.json')).length,1);
});
test('pruned, absent or malformed failure cannot create successor; failed but consumed semantic remains blocked',async()=>{
 const {f,fresh}=mk(),s=fresh(),locator=await funded(s,f),req=role(locator,f.recipients[0],'claim_base'),p=await s.prepare(req),v=await sig(s,f,p);
 f.setMode('finalized-failed');await s.send(p.hash,v,true);
 f.setMode('hide-receipt');await a.rejects(s.prepareSuccessor(p.hash,true));f.setMode('pruned');await a.rejects(s.prepareSuccessor(p.hash,true));
 f.setMode('normal');
 for(const mutation of [r=>{r.resultXdr='AAAA';},r=>{r.resultMetaXdr='AAAA';r.returnValue='AAAA';},r=>{r.returnValue=xdr.ScVal.scvU64(1n).toXDR('base64');}]){
  f.setReceiptEdit(mutation);await a.rejects(s.prepareSuccessor(p.hash,true));a.equal((await s.recover(p.hash)).status,'receipt-unreconciled');
 }
 f.setReceiptEdit(null);
 // A separate external actor fixture sends the same claim successfully.
 const external=fresh(); // separate product journal would stop, use raw adapter only on isolated fixture
 const q=await require('./native-generic-action.cjs').createNativeActionEngine({fixture:true,...f.adapters}).quoteRole(req);await f.adapters.submit(f.sign(q.source,q.xdr).signedTxXdr);
 await a.rejects(external.prepareSuccessor(p.hash,true));a.equal(f.metrics().dispatches,4);
});
test('joined path contains exact sponsor/actor sequence and canonical budget, no serial read or inspector for role quoting',async()=>{
 const {f,fresh}=mk(),s=fresh(),locator=await funded(s,f),a0=f.metrics().inspectionCount;
 const joined=await f.adapters.readJoinedAction(locator,f.reviewers[0]);
 a.equal(joined.head.ledger,joined.snapshot.ledger);a.equal(joined.head.hash,joined.snapshot.ledgerHash);a.ok(BigInt(joined.head.spendableStroops)>0n);
 await s.prepare(role(locator,f.reviewers[0],'approve'));a.equal(f.metrics().inspectionCount,a0);
 f.queueHeads({hash:'f'.repeat(64)});await a.rejects(s.prepare(role(locator,f.reviewers[0],'approve')));
});
test('canonical FAILED meta accepts exact CAP-67 native fee/refund only, rejects committed operation and wrong fee or recipient',()=>{
 const f=createGenericFixture(),source=f.sponsor,other=f.recipients[0],round=f.round,{verifiedFailedMeta}=require('./native-generic-failed-meta.cjs');
 const token=new xdr.ContractId(require('@stellar/stellar-sdk').StrKey.decodeContract(require('./organizer-asset.cjs').NATIVE_TESTNET_SAC));
 const event=(stage,amount,address=source,topic='fee')=>new xdr.TransactionEvent({stage,event:new xdr.ContractEvent({ext:xdr.ExtensionPoint.v0(),contractId:token,type:xdr.ContractEventType.contract,body:xdr.ContractEventBody.v0(new xdr.ContractEventV0({topics:[xdr.ScVal.scvSymbol(topic),new Address(address).toScVal()],data:require('@stellar/stellar-sdk').nativeToScVal(amount,{type:'i128'})}))})});
 const stage=xdr.TransactionEventStage;
 const charge=event(stage.transactionEventStageBeforeAllTxs,1000n),refund=event(stage.transactionEventStageAfterAllTxs,-300n);
 const meta=(events=[],operations=[],rv=null)=>({resultMetaXdr:xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({ext:xdr.ExtensionPoint.v0(),txChangesBefore:[],operations,txChangesAfter:[],sorobanMeta:new xdr.SorobanTransactionMetaV2({ext:xdr.SorobanTransactionMetaExt.v0(),returnValue:rv}),events,diagnosticEvents:[]})).toXDR('base64')});
 a.match(verifiedFailedMeta(meta([charge,refund]),source,700n),/^[a-f0-9]{64}$/);
 for(const r of [meta([charge]),meta([refund,charge]),meta([charge,event(stage.transactionEventStageAfterAllTxs,-300n,other)]),meta([charge,event(stage.transactionEventStageAfterAllTxs,-300n,source,'transfer')]),meta([],[],xdr.ScVal.scvU64(1n)),meta([],[new xdr.OperationMetaV2({ext:xdr.ExtensionPoint.v0(),changes:[],events:[charge.event]})])])a.throws(()=>verifiedFailedMeta(r,source,700n));
});
test('organizer failed deploy cannot reserve successor on malformed metadata; genuine failed and new untouched deploy can qualify',async()=>{
 const {f,fresh}=mk(),s=fresh(),p=await s.prepare(org(f,'deploy')),v=await sig(s,f,p);
 f.setMode('finalized-failed');await s.send(p.hash,v,true);f.setMode('normal');
 for(const mutate of [r=>{r.resultMetaXdr='AAAA';},r=>{r.returnValue='AAAA';}]){
  f.setReceiptEdit(mutate);await a.rejects(s.prepareSuccessor(p.hash,true));a.equal((await s.recover(p.hash)).status,'receipt-unreconciled');
 }
 f.setReceiptEdit(null);const proof=await s.recover(p.hash);a.equal(proof.status,'receipt-failed');a.match(proof.metaDigest,/^[a-f0-9]{64}$/);
 const next=await s.prepareSuccessor(p.hash,true);a.equal(next.predecessor,p.hash);a.ok(BigInt(next.sequence)>BigInt(p.sequence));
});
