'use strict';
const a=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Keypair,Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {createGenericFixture}=require('./native-generic-fixture.cjs');
const {createGenericActionService}=require('./native-generic-service.cjs');
const {createHeldOfficialGenericService}=require('./native-generic-official.cjs');
const {createHeldOfficialNativeActionReader}=require('./native-round-read.cjs');
const {accounting}=require('./round-accounting.cjs');
const make=()=>{
 const f=createGenericFixture(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'roundclose-generic-test-'));fs.chmodSync(dir,0o700);
 const fresh=()=>createGenericActionService({fixture:true,dir,adapters:f.adapters});
 const s=fresh();return {f,dir,s,fresh};
};
const org=(f,phase,deployHash)=>({phase,draft:f.draft,saltHex:f.salt,feeCapStroops:phase==='deploy'?'40000000':'1000000',...(deployHash?{deployHash}:{})});
const role=(locator,source,method)=>({locator,source,method,feeCapStroops:'1000000'});
async function sign(s,f,p){await s.authorizeSign(p.hash,true);const sig=f.sign(p.source,p.xdr);a.equal((await s.acceptSignature(p.hash,sig)).status,'signed-only-not-submitted');return sig;}
async function run(s,f,q){
 const p=await s.prepare(q),before=f.metrics().dispatches;
 const sig=await sign(s,f,p);a.equal(f.metrics().dispatches,before);
 const sent=await s.send(p.hash,sig,true);a.equal(sent.status,'dispatch-attempted');a.equal(f.metrics().dispatches,before+1);
 const receipt=await s.recover(p.hash);a.equal(receipt.status,'receipt-confirmed');a.equal(receipt.hash,p.hash);return {p,receipt};
}
async function funded(t){
 const {s,f}=t,d=await run(s,f,org(f,'deploy')),result=await run(s,f,org(f,'fund',d.p.hash));a.equal(result.receipt.currentRoundVerified,true);return result.receipt.locator;
}
test('official generic action reader and service stay hard off',()=>{
 a.throws(()=>createHeldOfficialNativeActionReader());a.throws(()=>createHeldOfficialGenericService('/tmp/never-opened'));
});
test('generic full lifecycle: two organizer actions, clear, two votes, held, close; all exact seven offline receipts',async()=>{
 const t=make(),{s,f,dir}=t,loc=await funded(t);
 a.equal(accounting(f.state()).paid,0n);
 await run(s,f,role(loc,f.recipients[0],'claim_base'));a.equal(accounting(f.state()).paid,6000000n);
 await run(s,f,role(loc,f.reviewers[0],'approve'));a.equal(accounting(f.state()).status,'Pending');a.equal(accounting(f.state()).paid,6000000n);
 await run(s,f,role(loc,f.reviewers[1],'approve'));a.equal(accounting(f.state()).status,'Approved');a.equal(accounting(f.state()).paid,6000000n);
 await run(s,f,role(loc,f.recipients[1],'claim_tranche'));a.equal(accounting(f.state()).paid,8000000n);
 f.advance(361);const closed=await run(s,f,role(loc,f.recipients[0],'close'));a.equal(closed.p.terms.role,'relay');a.equal(closed.p.terms.destination,f.sponsor);a.equal(accounting(f.state()).remaining,0n);a.equal(accounting(f.state()).refunded,1000000n);
 a.equal(f.metrics().dispatches,7);const files=fs.readdirSync(dir);
 for(const file of files){const raw=fs.readFileSync(path.join(dir,file),'utf8');a.doesNotMatch(raw,/"signedTxXdr"|"signedXdr"|"secretKey"|S[A-Z2-7]{55}/);if(file.endsWith('.quote.json'))a.equal(TransactionBuilder.fromXDR(JSON.parse(raw).value.xdr,Networks.TESTNET).signatures.length,0);}
});
test('no sign or send without separate exact consent, wrong body/actor/network refused, no dispatch before Send',async()=>{
 const {s,f}=make(),p=await s.prepare(org(f,'deploy'));
 await a.rejects(s.authorizeSign(p.hash,false));await a.rejects(s.send(p.hash,{},true));
 await s.authorizeSign(p.hash,true);
 const good=f.sign(p.source,p.xdr),bad=TransactionBuilder.fromXDR(p.xdr,Networks.PUBLIC);bad.sign(Keypair.random());
 await a.rejects(s.acceptSignature(p.hash,{signerAddress:p.source,signedTxXdr:bad.toXDR()}));
 await a.rejects(s.acceptSignature(p.hash,{signerAddress:f.reviewers[0],signedTxXdr:good.signedTxXdr}));
 await a.rejects(s.acceptSignature(p.hash,{signerAddress:p.source,signedTxXdr:p.xdr}));
 await s.acceptSignature(p.hash,good);await a.rejects(s.send(p.hash,good,false));a.equal(f.metrics().dispatches,0);
 await a.rejects(s.authorizeSign(p.hash,true));await a.rejects(s.acceptSignature(p.hash,good));
});
test('same-semantic concurrent send and restart: one mock dispatch, original receipt recovery only',async()=>{
 const {s,f,fresh}=make(),p=await s.prepare(org(f,'deploy')),sig=await sign(s,f,p);
 f.setMode('throw-after');const duplicate=await Promise.allSettled([s.send(p.hash,sig,true),fresh().send(p.hash,sig,true)]);
 a.equal(duplicate.filter(r=>r.status==='fulfilled').length,1);a.equal(f.metrics().dispatches,1);
 a.equal(duplicate.find(r=>r.status==='fulfilled').value.reported,'UNKNOWN');
 f.setMode('normal');const recovered=await fresh().recover(p.hash);a.equal(recovered.status,'receipt-confirmed');
 await a.rejects(fresh().send(p.hash,sig,true));a.equal(f.metrics().dispatches,1);
});
test('ambiguous transport before commit, missing/pruned receipt, no automatic retry or new semantic action',async()=>{
 const t=make(),{f,s,fresh}=t,loc=await funded(t);
 const q=role(loc,f.recipients[0],'claim_base'),p=await s.prepare(q),sig=await sign(s,f,p);
 f.setMode('throw-before');const out=await s.send(p.hash,sig,true);a.equal(out.reported,'UNKNOWN');
 a.equal((await fresh().recover(p.hash)).status,'receipt-not-found');
 f.advance(f.ledger()+1);f.setMode('pruned');a.equal((await fresh().recover(p.hash)).status,'receipt-retention-incomplete');
 f.setMode('normal');await a.rejects(fresh().prepare(q));await a.rejects(s.send(p.hash,sig,true));
 a.equal(f.metrics().dispatches,3); // two organizer fixture sends and one ambiguous attempted role send
});
test('role restrictions, duplicate vote, wrong round/provenance, early claim and close all fail closed',async()=>{
 const t=make(),{f,s}=t,loc=await funded(t);
 for(const q of [role(loc,f.reviewers[0],'claim_base'),role(loc,f.sponsor,'approve'),role(loc,f.recipients[1],'claim_tranche'),role(loc,f.sponsor,'close'),role(loc,f.recipients[0],'expire_dispute'),role(JSON.stringify({...JSON.parse(loc),provenance:'stellar-testnet-receipt'}),f.reviewers[0],'approve'),role(JSON.stringify({...JSON.parse(loc),round:f.draft.fields.asset}),f.reviewers[0],'approve')])await a.rejects(s.prepare(q));
 await run(s,f,role(loc,f.reviewers[0],'approve'));await a.rejects(s.prepare(role(loc,f.reviewers[0],'reject')));
 a.equal(f.metrics().dispatches,3);
});
test('malformed extra fields and credential-like draft inputs are refused before journal',async()=>{
 const {s,f,dir}=make();
 await a.rejects(s.prepare({...org(f,'deploy'),draft:{...f.draft,extra:'not allowed'}}));
 await a.rejects(s.prepare({...org(f,'deploy'),draft:{...f.draft,fields:{...f.draft.fields,title:'S'+'A'.repeat(55)}}}));
 a.equal(fs.readdirSync(dir).length,0);
});
test('role expiry, wrong simulation ledger/return/auth all refuse without dispatch',async()=>{
 const t=make(),{f,s}=t,loc=await funded(t),q=role(loc,f.recipients[0],'claim_base');
 for(const mode of ['sim-drift','bad-return','extra-auth']){f.setMode(mode);await a.rejects(s.prepare(q));}
 f.setMode('normal');f.queueHeads({hash:'ab'.repeat(32)});await a.rejects(s.prepare(q));const p=await s.prepare(q);await s.authorizeSign(p.hash,true);const sig=f.sign(p.source,p.xdr);
 f.advance(p.expiresBeforeLedger);await a.rejects(s.acceptSignature(p.hash,sig));a.equal(f.metrics().dispatches,2);
});
test('rejection bonus path and timeout path each reconcile exact synthetic receipts',async()=>{
 const t=make(),{f,s}=t,loc=await funded(t);
 await run(s,f,role(loc,f.reviewers[0],'reject'));await run(s,f,role(loc,f.reviewers[2],'reject'));
 a.equal(accounting(f.state()).status,'Rejected');await a.rejects(s.prepare(role(loc,f.recipients[1],'claim_tranche')));
 for(const i of [0,2]){await run(s,f,role(loc,f.recipients[i],'claim_base'));await run(s,f,role(loc,f.recipients[i],'claim_tranche'));}
 a.equal(accounting(f.state()).paid,9000000n);f.advance(361);await run(s,f,role(loc,f.sponsor,'close'));a.equal(accounting(f.state()).refunded,0n);
 const t2=make(),g=t2.f,loc2=await funded(t2);await run(t2.s,g,role(loc2,g.reviewers[0],'approve'));await run(t2.s,g,role(loc2,g.reviewers[1],'reject'));
 g.advance(241);const expired=await run(t2.s,g,role(loc2,g.reviewers[2],'expire_dispute'));a.equal(expired.p.terms.destination,g.sponsor);a.equal(accounting(g.state()).refunded,2000000n);
 await run(t2.s,g,role(loc2,g.recipients[0],'claim_base'));await run(t2.s,g,role(loc2,g.recipients[2],'claim_base'));
 g.advance(361);await run(t2.s,g,role(loc2,g.sponsor,'close'));a.equal(accounting(g.state()).remaining,0n);
});
test('tampered receipt not promoted; exact preserved original can be rechecked',async()=>{
 const t=make(),{f,s}=t,loc=await funded(t),{p}=await run(s,f,role(loc,f.recipients[0],'claim_base'));
 for(const edit of [r=>{r.txHash='a'.repeat(64)},r=>{r.envelopeXdr='AAAA'},r=>{r.resultMetaXdr='AAAA'},r=>{r.createdAt='99999999999'},r=>{r.feeBump=true}]){f.setReceiptEdit(edit);a.equal((await s.recover(p.hash)).status,'receipt-unreconciled');}
 f.setReceiptEdit(null);a.equal((await s.recover(p.hash)).status,'receipt-confirmed');a.equal(f.metrics().dispatches,3);
});
