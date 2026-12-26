'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {readEvidence}=require('../app/product-evidence.cjs');
const {start}=require('../app/native-public-release-fixture.cjs');
const {spawnSync}=require('node:child_process');
test('raw actual historical receipt evidence is recomputed and bound to the original public projection',()=>{
 const {recent,history,unsignedSimulation}=readEvidence();
 a.equal(unsignedSimulation.signatureCount,0);a.equal(unsignedSimulation.estimatedFeeStroops,'3533193');a.equal(unsignedSimulation.retired,true);a.equal(unsignedSimulation.currentPublicStateVerified,false);a.equal(unsignedSimulation.transactionReceiptVerified,false);a.equal(unsignedSimulation.heldPayoutVerified,false);
 a.equal(history.checks.length,11);
 a.equal(history.round,recent.round);a.equal(history.deploy.hash,recent.deploy.hash);a.equal(history.fund.hash,recent.fund.hash);
 a.equal(history.historicalLedger,6404760);a.equal(history.paidStroops,'0');a.equal(history.refundedStroops,'0');a.equal(history.remainingCommitted,'9000000');
 a.equal(recent.verifiedVotes.length,0);a.equal(recent.verifiedHeldClaim,null);a.equal(recent.settlementNotYetVerified,true);
 a.match(history.scope,/Historical public receipt verification only/);
});
test('altered raw receipt or observed storage does not render evidence',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rc-real-history-test-'));
 try{
  const base=path.join(root,'evidence');fs.cpSync(path.join(__dirname,'..','evidence'),base,{recursive:true});
  for(const f of ['deployment-observed.json','funding-observed.json','storage-observed.json']){
   const target=path.join(base,'ordinary-xdr',f),original=fs.readFileSync(target);
   fs.writeFileSync(target,Buffer.concat([original,Buffer.from(' ')]));
   a.throws(()=>readEvidence(base));fs.writeFileSync(target,original);
  }
  const p=path.join(base,'ordinary.json'),orig=fs.readFileSync(p),v=JSON.parse(orig);
  const policy=JSON.parse(fs.readFileSync(path.join(base,'ordinary-xdr','storage-observed.json'))).policy;
  const votes=policy.reviewers.slice(0,2).map((actor,i)=>({round:v.round,role:['Reviewer A','Reviewer B'][i],action:'approve',publicActor:actor,independentlyVerified:true,hash:String(i+1).repeat(64),ledger:v.verificationLedger+1+i,applicationOrder:1}));
  const claim={round:v.round,action:'claim_tranche',publicRecipient:policy.recipients[policy.dispute],independentlyVerified:true,hash:'3'.repeat(64),ledger:v.verificationLedger+3,applicationOrder:1,amountStroops:'2000000'};
  const forged={...v,verifiedVotes:votes,reviewerVoteReceiptsVerified:true,verifiedHeldClaim:claim,heldPayoutReceiptVerified:true,verificationLedger:v.verificationLedger+3};
  // Generic shape validator accepts a plausible future projection; actual frozen
  // source read must reject it unless new independent raw evidence is pinned.
  a.equal(require('../app/product-evidence.cjs').validateOrdinary(forged).verifiedHeldClaim.amountStroops,'2000000');
  for(const edited of [forged,{...v,deploy:{...v.deploy,feeStroops:'0'}},{...v,deploy:{...v.deploy,applicationOrder:98},fund:{...v.fund,applicationOrder:99}},{...v,verificationLedger:v.verificationLedger+1}]){
   fs.writeFileSync(p,JSON.stringify(edited));a.throws(()=>readEvidence(base));
  }
  fs.writeFileSync(p,orig);
  const old=path.join(base,'timeout.json'),originalOld=fs.readFileSync(old),legacy=JSON.parse(originalOld);
  legacy.recordedReceipts[0].applicationOrder+=1;
  fs.writeFileSync(old,JSON.stringify(legacy));a.throws(()=>readEvidence(base));
  fs.writeFileSync(old,originalOld);a.equal(readEvidence(base).history.checks.length,11);
  const u=path.join(base,'unsigned-simulation-note.json'),originalU=fs.readFileSync(u),observed=JSON.parse(originalU);
  for(const edited of [{...observed,signatureCount:1},{...observed,deployed:true},{...observed,heldPayoutVerified:true},{...observed,feePaid:true},{...observed,currentPublicStateVerified:true},{...observed,estimatedFeeStroops:'1'},{...observed,unsignedEnvelopeHash:'0'.repeat(64)},{...observed,transportCertified:true}]){fs.writeFileSync(u,JSON.stringify(edited));a.throws(()=>readEvidence(base));}
  fs.writeFileSync(u,originalU);a.equal(readEvidence(base).unsignedSimulation.retired,true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('integrated only on existing local product evidence page; no new product link or public mount',async()=>{
 const s=await start({productFixture:true});
 try{
 const r=await fetch(s.origin+'/evidence'), b=await r.text();
 a.equal(r.status,200);a.match(b,/Cryptographically checked funding record/);a.match(b,/At the exact funding ledger 6,404,760, not a current account reading/);
 a.match(b,/Native XLM transfer committed by receipt metadata/);a.match(b,/does not recheck the network, establish present reviewer eligibility, or prove a held payout/);
 a.equal((b.match(/href="https:\/\/horizon-testnet.stellar.org\/transactions\//g)||[]).length,13);
 a.equal((b.match(/No verified receipt in this exhibit yet/g)||[]).length,3);
 a.ok(b.indexOf('Closed and reconciled.')<b.indexOf('Funding verified.')&&b.indexOf('Funding verified.')<b.indexOf('Simulated, not deployed.'));
 a.match(b,/Simulated, not deployed/);a.match(b,/0.3533193 XLM/);a.match(b,/Unsigned envelope hash \(not a transaction receipt\)/);a.match(b,/No fee was paid, no contract was deployed, and no held award was paid/);a.match(b,/did not complete the fresh public-state check/);
 a.equal((await fetch(s.origin+'/evidence/unsigned-simulation-note.json')).status,404);
 a.equal((await fetch(s.origin+'/evidence',{method:'POST'})).status,405);
 a.equal((await fetch(s.origin+'/evidence/ordinary-xdr/funding-observed.json')).status,404);
 a.equal((await fetch(s.origin+'/proof/recorded-ordinary')).status,404);
 a.match(await(await fetch(s.origin+'/')).text(),/Everyone else can collect/);
 }finally{await s.close();}
 const held=spawnSync(process.execPath,['app/native-public-release.cjs'],{encoding:'utf8'});a.equal(held.status,71);a.equal(held.stdout,'');
});
test('unified proof presentation has Home and Evidence return paths; immutable original bytes preserved',async()=>{
 const crypto=require('node:crypto');
 const original=fs.readFileSync(path.join(__dirname,'..','app','recorded-timeout-exhibit.html'),'utf8');
 a.equal(crypto.createHash('sha256').update(original).digest('hex'),'7e7b0a768ae8199712f6aa15f31b603e1a918f151d35339ae7bdbf82ce57e7bd');
 const s=await start({productFixture:true});
 try{
  const r=await fetch(s.origin+'/proof/recorded-timeout'),derived=await r.text();a.equal(r.status,200);
  const marker='<nav class="nav" aria-label="Evidence navigation">';
  a.equal(derived,original.replace(marker,marker+'<a href="/">Home</a><a href="/evidence">Back to evidence</a>'));
  a.equal(crypto.createHash('sha256').update(derived).digest('hex'),'1e184785f795db4b27ff6948a7689387f1d00ea4316e23ca472860499eea116f');
  a.match(derived,/<a href="\/">Home<\/a><a href="\/evidence">Back to evidence<\/a>/);
  a.equal((await fetch(s.origin+'/')).status,200);a.equal((await fetch(s.origin+'/evidence')).status,200);
  a.equal((await fetch(s.origin+'/proof/recorded-timeout',{method:'POST'})).status,405);
 }finally{await s.close();}
});

test('completed approved round uses exact seven receipts and final zero balance',async()=>{
 const e=readEvidence().sbr7q;a.equal(e.receipts.length,7);a.equal(e.closeReceipt,e.receipts[6].hash);a.equal(e.state.closed,true);a.equal(e.state.funded,'9000000');a.equal(e.state.paid,'8000000');a.equal(e.state.refunded,'1000000');a.equal(e.state.remaining,'0');a.equal(e.state.nativeBalance,'0');a.equal(e.state.approvalCount,2);
 const s=await start({productFixture:true});try{const html=await(await fetch(s.origin+'/evidence')).text();a.match(html,/Clear and held awards paid/);a.match(html,/Closed and fully reconciled/);a.doesNotMatch(html,/Final refund not yet verified/);a.match(html,/6,448,351/);a.match(html,/0.8 test XLM paid, 0.1 returned to the fixed sponsor, 0 remaining and native balance zero/);for(const r of e.receipts)a.ok(html.includes(r.hash));a.equal((await fetch(s.origin+'/evidence/sbr7q/held.json')).status,404);const home=await(await fetch(s.origin+'/')).text();a.match(home,/0.8 test XLM paid across clear and held awards/);a.doesNotMatch(home,/A held award payout is not yet verified/);}finally{await s.close();}
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rc-sbr7q-mutations-'));try{
  const base=path.join(root,'evidence');fs.cpSync(path.join(__dirname,'..','evidence'),base,{recursive:true});const dir=path.join(base,'sbr7q');
  for(const name of ['index','close-public-card','final-state-derived',...e.receipts.map(r=>r.stage)]){const f=path.join(dir,name+'.json'),b=fs.readFileSync(f);fs.appendFileSync(f,' ');a.throws(()=>readEvidence(base));fs.writeFileSync(f,b);}
  const f=path.join(dir,'index.json'),b=fs.readFileSync(f),v=JSON.parse(b);v.state.closed=false;v.state.refunded='0';v.state.remaining='1000000';fs.writeFileSync(f,JSON.stringify(v));a.throws(()=>readEvidence(base));fs.writeFileSync(f,b);a.equal(readEvidence(base).sbr7q.state.closed,true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
