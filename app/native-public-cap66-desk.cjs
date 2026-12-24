'use strict';
// Held public read-only paired proof and assignment renderer. No private journal,
// wallet, credentials, writer, sender, or public mount. Separate from public V1.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {Networks,StrKey}=require('@stellar/stellar-sdk');
const {parsePublicCap66Locator}=require('./native-cap66-public-deployment.cjs');
const {createHeldOfficialPublicCap66Projection}=require('./native-public-cap66-reader.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {createPublicReadGate,PublicReadGateError}=require('./native-public-read-gate.cjs');
const {canonicalParticipantOrigin}=require('./native-round-share-link.cjs');
const ENABLE_HELD_PUBLIC_CAP66_WEB=false;
const ENABLE_HELD_RECORDED_EXHIBIT=false;
const ENABLE_HELD_CLOSED_PUBLIC_SNAPSHOT_PREVIEW=false;
const KNOWN_LOCATOR=Object.freeze({schema:'roundclose/public-cap66-native-receipts/v1',
 round:'CBDZTTTNPIRMOZMV3SQ4YTCXMCPVC5QKBPMUYIM4LTQL3VAMBVCPITOT',
 deploy:Object.freeze({outerHash:'078ccfbedbaadb17ea4c3d6d660fb48d48d3deff8864901ae0625b67d752e19d',innerHash:'06b21c7f66bd2fe02ea9a6a7726bc196ca9645d7f3c881847c88cfdb5cbb4004',ledger:6385686}),
 fund:Object.freeze({hash:'ed84c74765ff0974d2f5321dc7a852473a17aefb57b9200dae096cd1d9a5743e',ledger:6386079})});
const PARTICIPANT='/participant/paired-testnet',PROOF='/proof',RECORDED='/proof/recorded-timeout';
const recordedLink='<p class="provenance"><a href="'+RECORDED+'">Open recorded Dec 22 timeout evidence</a> (historical example, no live verification; no held approval or payout proved).</p>';
function recordedExhibit(){
 const b=fs.readFileSync(path.join(__dirname,'recorded-timeout-exhibit.html'));
 const hash=require('node:crypto').createHash;
 if(hash('sha256').update(b).digest('hex')!=='7e7b0a768ae8199712f6aa15f31b603e1a918f151d35339ae7bdbf82ce57e7bd')fail();
 const [m,...more]=[...b.toString('utf8').matchAll(/<style>([\s\S]*?)<\/style>/g)];
 if(!m||more.length)fail();
 return {bytes:b,csp:"default-src 'none'; style-src 'sha256-"+hash('sha256').update(m[1]).digest('base64')+"'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"};
}
// Preserve original recorded evidence bytes; the unified private product
// renders a presentation-only derivative with explicit same-origin return navigation.
function recordedExhibitWithProductNavigation(value){
 const marker='<nav class="nav" aria-label="Evidence navigation">';
 const replacement=marker+'<a href="/">Home</a><a href="/evidence">Back to evidence</a>';
 const html=value.bytes.toString('utf8');
 if(html.split(marker).length!==2)fail();
 const bytes=Buffer.from(html.replace(marker,replacement),'utf8');
 if(require('node:crypto').createHash('sha256').update(bytes).digest('hex')!=='1e184785f795db4b27ff6948a7689387f1d00ea4316e23ca472860499eea116f')fail();
 return {bytes,csp:value.csp};
}
const css=fs.readFileSync(path.join(__dirname,'native-public-cap66.css'));
const H=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),U=x=>Number.isSafeInteger(x)&&x>0&&x<=0xffffffff;
const money=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x);
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const fail=()=>{throw Error('Public paired state does not verify.');};
const amount=s=>{const v=BigInt(s),whole=v/10000000n,frac=String(v%10000000n).padStart(7,'0').replace(/0+$/,'');return String(whole)+(frac?'.'+frac:'');};
const headers={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff'};
const stageLabel=(v)=>v.decision==='Approved'?'Approved by two reviewers':v.decision==='Rejected'?'Rejected by two reviewers':(v.decisionWindowEnded||v.decision==='Expired')?'Decision window ended without an approval decision':'Awaiting the reviewer decision';
function checkResult(v,loc,fixture){
 if(!v||v.fixture!==fixture||v.kind!==(fixture?'public-cap66-paired-synthetic-fixture':'public-cap66-paired-testnet-state')||v.network!==Networks.TESTNET||
 v.round!==loc.round||v.asset!==NATIVE_TESTNET_XLM.sac||v.currentStateVerified!==true||v.writesEnabled!==false||v.funded!==true||v.individualSettlementReceiptsVerified!==false||
 v.deploy?.outerHash!==loc.deploy.outerHash||v.deploy.innerHash!==loc.deploy.innerHash||v.deploy.ledger!==loc.deploy.ledger||!StrKey.isValidEd25519PublicKey(v.deploy.feePayer)||!StrKey.isValidEd25519PublicKey(v.source)||
 v.fund?.hash!==loc.fund.hash||v.fund.ledger!==loc.fund.ledger||!U(v.deploy.applicationOrder)||!U(v.fund.applicationOrder)||!money(v.deploy.feeChargedStroops)||
 !U(v.ledger)||v.ledger<v.fund.ledger||!H(v.ledgerHash)||!H(v.wasmHash)||!U(v.claimEnd)||!U(v.decisionEnd)||v.decisionEnd>=v.claimEnd||
 typeof v.closed!=='boolean'||v.decisionWindowEnded!==(v.ledger>v.decisionEnd)||v.claimWindowEnded!==(v.ledger>v.claimEnd)||
 !['Pending','Approved','Rejected','Expired'].includes(v.decision)||!Number.isInteger(v.approvals)||!Number.isInteger(v.rejections)||v.approvals<0||v.rejections<0||v.approvals+v.rejections>3||
 ![v.totals?.fundedStroops,v.totals?.paidStroops,v.totals?.refundedStroops,v.totals?.remainingStroops].every(money)||
 BigInt(v.totals.fundedStroops)<=0n||BigInt(v.totals.fundedStroops)!==BigInt(v.totals.paidStroops)+BigInt(v.totals.refundedStroops)+BigInt(v.totals.remainingStroops)||
 (v.closed&&v.totals.remainingStroops!=='0'))fail();
 if(v.specificClear){
  const c=v.specificClear;
  if(c.verified!==true||!H(c.hash)||!U(c.ledger)||!U(c.applicationOrder)||!StrKey.isValidEd25519PublicKey(c.actor)||!money(c.amountStroops)||!money(c.feeChargedStroops)||c.ledger>v.claimEnd||c.ledger>v.ledger||c.ledger<v.fund.ledger||(c.ledger===v.fund.ledger&&c.applicationOrder<=v.fund.applicationOrder)||BigInt(c.amountStroops)<=0n||BigInt(c.amountStroops)>BigInt(v.totals.paidStroops))fail();
  if(!fixture){const terms=require('./native-public-cap66-settlement.cjs').LIVE;if(c.hash!==terms.clear.hash||c.actor!==terms.clear.actor||c.amountStroops!==terms.clear.amount||c.ledger!==terms.clear.ledger||c.applicationOrder!==terms.clear.order||c.feeChargedStroops!==terms.clear.fee)fail();}
 }
 if(v.specificClose){
  const c=v.specificClose,k=v.specificClear;
  if(c.verified!==true||!k||!H(c.hash)||!U(c.ledger)||!U(c.applicationOrder)||c.actor!==v.source||
    !money(c.amountStroops)||!money(c.feeChargedStroops)||!money(c.feeMaxStroops)||BigInt(c.feeChargedStroops)>BigInt(c.feeMaxStroops)||
    !v.closed||c.ledger<=v.claimEnd||c.ledger>v.ledger||c.ledger<k.ledger||(c.ledger===k.ledger&&c.applicationOrder<=k.applicationOrder)||
    c.amountStroops!==v.totals.refundedStroops||k.amountStroops!==v.totals.paidStroops||v.totals.remainingStroops!=='0'||v.approvals!==0||v.rejections!==0)fail();
  if(!fixture){const t=require('./native-public-cap66-settlement.cjs').LIVE.close;if(c.hash!==t.hash||c.actor!==t.actor||c.ledger!==t.ledger||c.applicationOrder!==t.order||c.amountStroops!==t.amount||c.feeChargedStroops!==t.fee||c.feeMaxStroops!==t.feeMax)fail();}
 }
 if(loc.participant){
  const a=v.assignment;
  if(!a||a.address!==loc.participant||!['recipient-clear','recipient-held','reviewer','sponsor','unassigned'].includes(a.role))fail();
  if(a.role.startsWith('recipient-')&&(!money(a.baselineStroops)||!money(a.claimableFromState)||typeof a.baseRecordedPaid!=='boolean'||typeof a.trancheRecordedPaid!=='boolean'||a.individualTransferReceiptVerified!==Boolean(v.specificClear&&v.specificClear.actor===a.address)))fail();
  if(a.role==='reviewer'&&(typeof a.recordedApproval!=='boolean'||typeof a.recordedRejection!=='boolean'||a.individualVoteReceiptVerified!==false))fail();
 }else if(v.assignment!==undefined)fail();
 return v;
}
const logo='<svg viewBox="0 0 44 44" width="38" height="38" aria-hidden="true"><rect width="44" height="44" rx="12" fill="#16332b"/><path d="M12 12h15a7 7 0 0 1 0 14h-3l7 7h-7l-7-7v7h-5V12m5 5v4h10a2 2 0 0 0 0-4Z" fill="#e8f3ea"/><circle cx="31" cy="32" r="4" fill="#d7e948"/></svg>';
const heroDiagram='<svg class="hero-diagram" viewBox="0 0 520 300" role="img" aria-labelledby="svg-title svg-desc"><title id="svg-title">One funded round, two distinct grant paths</title><desc id="svg-desc">A clear grant can be claimed; a held grant follows the reviewer decision, and unclaimed funds can return on close.</desc><defs><pattern id="grid" width="28" height="28" patternUnits="userSpaceOnUse"><path d="M0 28V0H28" fill="none" stroke="#335347" stroke-width=".65"/></pattern></defs><rect width="520" height="300" rx="20" fill="#16332b"/><rect x="10" y="10" width="500" height="280" rx="16" fill="url(#grid)"/><path d="M87 150H165Q183 150 183 132V82Q183 64 201 64H330M183 150v51Q183 219 201 219H330" fill="none" stroke="#819d8d" stroke-width="2.5" stroke-dasharray="3 7"/><circle cx="87" cy="150" r="41" fill="#d7e948"/><circle cx="87" cy="150" r="31" stroke="#16332b" stroke-width="1" fill="none"/><path d="M70 150h34M87 133v34" stroke="#16332b" stroke-width="3" stroke-linecap="round"/><rect x="324" y="28" width="170" height="82" rx="12" fill="#e8f3ea"/><rect x="324" y="183" width="170" height="82" rx="12" fill="#f1ddbb"/><circle cx="346" cy="50" r="5" fill="#25895b"/><circle cx="346" cy="205" r="5" fill="#a47118"/><g font-family="system-ui,sans-serif" fill="#16332b"><text x="360" y="56" font-size="14" font-weight="700">Clear grant</text><text x="340" y="84" font-size="13">Claim window</text><text x="360" y="211" font-size="14" font-weight="700">Held grant</text><text x="340" y="239" font-size="13">Reviewer decision</text></g><text x="43" y="214" fill="#e8f3ea" font-size="13" font-family="system-ui,sans-serif">Funded round</text></svg>';
function shell(route,fixture,title,body){
 const nav=(href,name)=>'<a href="'+href+'"'+(route===href?' aria-current="page"':'')+'>'+name+'</a>';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+' | RoundClose</title><meta name="description" content="Read-only paired receipt and public grant assignment evidence on Stellar Testnet."><link rel="stylesheet" href="/native-public-cap66.css"></head><body><a class="skip" href="#main">Skip to content</a><header class="site-header"><div class="header-inner"><a class="brand" href="/" aria-label="RoundClose home">'+logo+'<span>RoundClose</span></a><nav aria-label="Main navigation">'+nav('/','Home')+nav(PARTICIPANT,'Participant')+nav(PROOF,'Proof')+'</nav><span class="mode"><span class="mode-dot"></span>'+(fixture?'Synthetic fixture':'Stellar Testnet')+'</span></div></header><main id="main" class="wrap">'+body+'</main><footer class="wrap site-footer"><span>RoundClose · Read-only grant round verification</span><span>'+(fixture?'Offline fixture. No live chain evidence.':'No wallet connection. No signatures or transactions.')+'</span><a href="/">Home</a></footer></body></html>';
}
const provenance=fixture=>'<p class="provenance">'+(fixture?'Synthetic fixture. Amounts and outcomes are illustrative, not live Testnet proof.':'Read-only Testnet. The evidence is verified on request; no wallet identity, signature or transaction action is performed.')+'</p>';
function home(fixture,recorded=false){
 return shell('/',fixture,'Verify a grant round','<section class="hero"><div><p class="eyebrow">A transparent grant round</p><h1>Funding is only the beginning.</h1><p class="lead">RoundClose connects a funded Stellar round to its current grant state, so recipients and reviewers can understand what happened without connecting a wallet.</p><div class="actions"><a class="button primary" href="'+PARTICIPANT+'">Check an assignment</a><a class="button secondary" href="'+PROOF+'">Inspect paired proof</a></div>'+provenance(fixture)+(recorded?recordedLink:'')+'</div><div class="hero-art">'+heroDiagram+'<p>One committed pool. Clear claims and a held tranche follow different rules.</p></div></section><section class="explain"><div><p class="eyebrow">How to verify</p><h2>Two receipts. One current state.</h2><p>RoundClose checks the fee-bump deployment and its embedded inner transaction, the ordinary funding receipt, then the matching on-chain round state.</p></div><ol><li><strong>Deployment</strong><span>Exact contract and policy, linked to the historical fee-bump receipt.</span></li><li><strong>Funding</strong><span>Exact sponsor funding and native XLM transfer, in verified ledger order.</span></li><li><strong>Current round</strong><span>Decision, cutoffs, aggregate paid, returned and remaining amounts.</span></li></ol></section><section class="path-note"><div><h2>A held grant has a decision window</h2><p>Two distinct approvals can unlock a held tranche. Two rejections may route that amount to eligible clear grants under the committed policy. If the decision window expires without a decision, the held grant is not unlocked. Unclaimed funds remain in the round until valid close and refund.</p></div><p><strong>Important:</strong> a current state bit is not an individual receipt. Only a separately verified individual receipt can establish a specific payout, vote or refund.</p></section>');
}
const input=(name,label,value,extra='')=>'<label for="'+name+'">'+label+'<input id="'+name+'" name="'+name+'" value="'+esc(value??'')+'" required autocomplete="off" spellcheck="false" '+extra+'></label>';
function form(route,loc,fixture,account=''){
 const isParticipant=route===PARTICIPANT;
 return '<form class="check-form" method="post" action="'+route+'" autocomplete="off"><div class="section-title"><h2>Round references</h2><p>Use public on-chain IDs only. No keys, signed envelopes or private records.</p></div><fieldset><legend>Contract</legend>'+input('round','Round contract ID',loc.round,'maxlength="56" minlength="56"')+'</fieldset><fieldset><legend>Paired deployment</legend>'+input('outerHash','Outer fee-bump transaction hash',loc.deploy.outerHash,'maxlength="64" minlength="64"')+input('innerHash','Embedded deployment transaction hash',loc.deploy.innerHash,'maxlength="64" minlength="64"')+input('deployLedger','Deployment ledger',loc.deploy.ledger,'inputmode="numeric" maxlength="10"')+'</fieldset><fieldset><legend>Funding receipt</legend>'+input('fundHash','Funding transaction hash',loc.fund.hash,'maxlength="64" minlength="64"')+input('fundLedger','Funding ledger',loc.fund.ledger,'inputmode="numeric" maxlength="10"')+'</fieldset>'+(isParticipant?'<fieldset><legend>Assignment address</legend>'+input('participant','Public Stellar G address',account,'maxlength="56" minlength="56"')+'<p class="help">Paste an address from any Stellar wallet. This does not verify ownership.</p></fieldset>':'')+'<button class="button primary" type="submit">'+(isParticipant?'Check assignment and evidence':'Verify paired receipts and state')+'</button>'+provenance(fixture)+'</form>';
}
function receipt(label,hash,ledger,fixture){
 const href='https://horizon-testnet.stellar.org/transactions/'+esc(hash);
 return '<li><div><span class="eyebrow">'+label+'</span><code>'+esc(hash)+'</code></div><div class="receipt-meta">'+(ledger?'<span>Ledger '+esc(ledger)+'</span>':'<span>Embedded transaction</span>')+(fixture||!ledger?'':'<a href="'+href+'" target="_blank" rel="noopener noreferrer">Open Testnet receipt (new tab)</a>')+'</div></li>';
}
function allocation(v,fixture){
 const t=v.totals,total=BigInt(t.fundedStroops),values=[t.paidStroops,t.refundedStroops,t.remainingStroops],labels=['Recorded paid','Recorded refunded','Remaining'],colors=['#386e54','#c49a43','#dce5da'];
 let start=0n;const bars=values.map((value,i)=>{const width=BigInt(value)*400n/total,offset=start;start+=width;return width===0n?'':'<rect x="'+offset+'" y="0" width="'+width+'" height="24" fill="'+colors[i]+'"/>';}).join('');
 return '<section class="allocation"><div class="section-title"><h2>Whole-round accounting</h2><p>'+esc(amount(t.fundedStroops))+' '+(fixture?'fixture XLM':'test XLM')+' funded</p></div><svg class="allocation-bar" viewBox="0 0 400 24" preserveAspectRatio="none" role="img" aria-label="Recorded paid '+esc(amount(t.paidStroops))+', refunded '+esc(amount(t.refundedStroops))+', remaining '+esc(amount(t.remainingStroops))+' XLM"><rect width="400" height="24" rx="4" fill="#dce5da"/>'+bars+'</svg><dl class="metrics">'+values.map((value,i)=>'<div><dt><span class="metric-swatch s'+i+'"></span>'+labels[i]+'</dt><dd>'+esc(amount(value))+' <small>XLM</small></dd></div>').join('')+'</dl><p class="help">Aggregate contract accounting, not a wallet balance or verified individual settlement receipt.</p></section>';
}
function assignment(a,fixture){
 if(!a)return '';
 const names={'recipient-clear':'Assigned recipient · clear grant','recipient-held':'Assigned recipient · held grant',reviewer:'Assigned reviewer',sponsor:'Round sponsor',unassigned:'No recipient or reviewer assignment'};
 let info='';
 if(a.role.startsWith('recipient-'))info='<dl class="metrics assignment-metrics"><div><dt>Committed baseline</dt><dd>'+esc(amount(a.baselineStroops))+' <small>XLM</small></dd></div><div><dt>Claimable from current state</dt><dd>'+esc(amount(a.claimableFromState))+' <small>XLM</small></dd></div></dl><p>Recorded base paid: <strong>'+(a.baseRecordedPaid?'Yes':'No')+'</strong>. Recorded tranche paid: <strong>'+(a.trancheRecordedPaid?'Yes':'No')+'</strong>.</p><p class="help">'+(a.individualTransferReceiptVerified?'Specific Clear transfer receipt independently verified.':'Individual transfer receipt not verified.')+' An address check does not prove wallet ownership.</p>';
 else if(a.role==='reviewer')info='<p>Recorded approval: <strong>'+(a.recordedApproval?'Yes':'No')+'</strong>. Recorded rejection: <strong>'+(a.recordedRejection?'Yes':'No')+'</strong>.</p><p class="help">Individual vote receipt not verified. No voting action is available here.</p>';
 else info='<p class="help">This result describes the public address assignment only.</p>';
 return '<section class="assignment"><p class="eyebrow">Public address result</p><h2>'+names[a.role]+'</h2><code>'+esc(a.address)+'</code>'+info+'</section>';
}
function result(v,fixture){
 const expired=(v.decision==='Pending'||v.decision==='Expired')&&v.decisionWindowEnded;
 return '<section id="result" class="result" aria-labelledby="result-title"><div class="result-head"><div><p class="eyebrow">'+(fixture?'Illustrative paired verification':'Paired receipts and current state verified')+'</p><h2 id="result-title">'+stageLabel(v)+'</h2><p>'+ (expired?'The held tranche was not unlocked by reviewer approval.':v.decision==='Approved'?'The contract state records the approval decision.':v.decision==='Rejected'?'The contract state records the rejection decision.':'The decision window remains open.')+' '+(v.closed?'The round is recorded closed.':v.claimWindowEnded?'The claim window has ended; the round is not recorded closed.':'The claim window has not ended; the round is not recorded closed.')+'</p></div><span class="state '+(expired?'timeout':'')+'">'+(v.closed?'Closed':'Open')+'</span></div>'+provenance(fixture)+assignment(v.assignment,fixture)+allocation(v,fixture)+'<section class="receipt-panel"><div class="section-title"><h2>Exact paired evidence</h2><p>Pinned state ledger <strong id="verified-ledger">'+esc(v.ledger)+'</strong></p></div><dl class="cutoffs"><div><dt>Recorded approvals</dt><dd>'+esc(v.approvals)+'/2</dd></div><div><dt>Recorded rejections</dt><dd>'+esc(v.rejections)+'</dd></div><div><dt>Decision cutoff</dt><dd>'+esc(v.decisionEnd)+'</dd></div><div><dt>Claim cutoff</dt><dd>'+esc(v.claimEnd)+'</dd></div></dl><ul class="receipt-list">'+receipt('Outer fee-bump deployment',v.deploy.outerHash,v.deploy.ledger,fixture)+receipt('Embedded deployment hash',v.deploy.innerHash,null,fixture)+receipt('Ordinary funding receipt',v.fund.hash,v.fund.ledger,fixture)+(v.specificClear?receipt('Independently verified clear grant: '+amount(v.specificClear.amountStroops)+' XLM to '+v.specificClear.actor,v.specificClear.hash,v.specificClear.ledger,fixture):'')+(v.specificClose?receipt('Independently verified sponsor refund: '+amount(v.specificClose.amountStroops)+' XLM to '+v.specificClose.actor,v.specificClose.hash,v.specificClose.ledger,fixture):'')+'</ul><details><summary>View exact round and state identifiers</summary><dl class="identifiers"><dt>Round contract</dt><dd><code>'+esc(v.round)+'</code></dd><dt>Fee payer</dt><dd><code>'+esc(v.deploy.feePayer)+'</code></dd><dt>Organizer</dt><dd><code>'+esc(v.source)+'</code></dd><dt>Pinned ledger hash</dt><dd><code>'+esc(v.ledgerHash)+'</code></dd><dt>Verified code hash</dt><dd><code>'+esc(v.wasmHash)+'</code></dd></dl></details><p class="help">Deployment and funding are independently checked. Only specific settlement receipts shown here are independently verified. Other payout, vote and close receipts are not inferred from state.</p></section></section>';
}
function page(route,fixture,loc,{value,error,account,snapshotOnly=false,recorded=false}={}){
 const title=route===PARTICIPANT?'Check your assignment':'Verify the round evidence';
 return shell(route,fixture,title,'<section class="page-intro"><div><p class="eyebrow">'+(route===PARTICIPANT?'Participant checker':'Public evidence')+'</p><h1>'+title+'</h1><p class="lead">'+(route===PARTICIPANT?'Check a public address against the exact funded round. No sign-in or wallet connection.':'Verify the deployment, funding and current round state against the matching ledger.')+'</p></div><a class="back" href="/">Back to Home</a></section>'+(error?'<section role="alert" class="error"><h2>Evidence not verified</h2><p>'+esc(error)+'</p><p>No assignment, balance or state is shown.</p></section>':'')+(snapshotOnly?'<p class="provenance" role="status">Private one-time verification snapshot. Additional live checks are disabled here. Use the normal public checker separately when released.</p>':'')+(recorded&&route===PROOF?recordedLink:'')+(value?result(value,fixture):'')+(snapshotOnly?'':form(route,loc,fixture,account)));
}
const MAX_BODY=1800;
async function readInput(req,route){
 const limit=Number(req.headers['content-length']);if(Number.isFinite(limit)&&limit>MAX_BODY)throw RangeError();
 const parts=[];let n=0;for await(const bytes of req.iterator({destroyOnReturn:false})){n+=bytes.length;if(n>MAX_BODY)throw RangeError();parts.push(bytes);}
 const pairs=new URLSearchParams(Buffer.concat(parts).toString('utf8')),keys=['round','outerHash','innerHash','deployLedger','fundHash','fundLedger',...(route===PARTICIPANT?['participant']:[])];
 if([...pairs.keys()].length!==keys.length||!keys.every(k=>pairs.getAll(k).length===1))fail();
 const u=k=>{const s=pairs.get(k);if(!/^[1-9]\d{0,9}$/.test(s))fail();return Number(s);};
 return parsePublicCap66Locator(JSON.stringify({schema:KNOWN_LOCATOR.schema,round:pairs.get('round'),deploy:{outerHash:pairs.get('outerHash'),innerHash:pairs.get('innerHash'),ledger:u('deployLedger')},fund:{hash:pairs.get('fundHash'),ledger:u('fundLedger')},...(route===PARTICIPANT?{participant:pairs.get('participant')}:{})}));
}
async function startDesk(reader,{fixture,sample,port=0,participantPublicOrigin,legacyReader,legacySample,snapshotValue,recordedFixture=false,productFixture=false,walletFixture=false}={}){
 const defaultLocator=parsePublicCap66Locator(JSON.stringify(sample)),publicOrigin=participantPublicOrigin===undefined?undefined:canonicalParticipantOrigin(participantPublicOrigin);
 if((!snapshotValue&&(!reader||typeof reader.project!=='function'))||Object.hasOwn(defaultLocator,'participant'))fail();
 const recorded=!snapshotValue&&((fixture&&recordedFixture===true)||(!fixture&&ENABLE_HELD_RECORDED_EXHIBIT))?recordedExhibit():null;
 const snapshot=snapshotValue?checkResult(snapshotValue,defaultLocator,fixture):null;
 const gate=createPublicReadGate(),send=(res,status,body,type='text/html; charset=utf-8')=>{res.writeHead(status,{...headers,'Content-Type':type});res.end(body);};
 const {mountPublicV1Official,mountPublicV1Fixture}=require('./native-participant-fixture-desk.cjs');
 const options={originFor:()=>publicOrigin??'http://127.0.0.1:'+server.address().port,participantPublicOrigin,publicGate:gate};
 const wallet=fixture&&productFixture===true&&walletFixture===true&&!snapshotValue?require('../baseline/app/native-generic-server.cjs').createSyntheticGenericMount():null;
 const product=fixture&&productFixture===true&&!snapshotValue?require('./product-handler.cjs').createProductHandler({walletFixture:!!wallet}):null;
 const legacy=fixture?(legacyReader?await mountPublicV1Fixture({...options,reader:legacyReader,sample:legacySample}):null):await mountPublicV1Official(options);
 const server=http.createServer({requestTimeout:6000,headersTimeout:4000,connectionsCheckingInterval:1000},async(req,res)=>{
  const origin=publicOrigin??'http://127.0.0.1:'+server.address().port;
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(origin).host)return send(res,421,'Use the configured RoundClose origin.','text/plain; charset=utf-8');
  if(typeof req.url!=='string'||req.url.includes('?')||req.url.includes('#')||!req.url.startsWith('/')||req.url.startsWith('//'))return send(res,400,'Use the same-origin RoundClose form.','text/plain; charset=utf-8');
  const route=req.url;
  if(snapshot&&req.method!=='GET')return send(res,405,'This private one-time verification snapshot does not perform further live checks.','text/plain; charset=utf-8');
  if(wallet&&(['/native-action','/native-generic.css','/native-generic-wallet.js','/varial-sdk.js'].includes(route)||route.startsWith('/api/')))return wallet.handle(req,res,origin);
  if(product&&product.routes.has(route))return product.handle(req,res,send,origin);
  if(legacy&&['/participant/native-testnet','/style.css','/operator.css','/native-round-share.js'].includes(route))return legacy.handle(req,res);
  if(recorded&&route===RECORDED){
   if(req.method!=='GET')return send(res,405,'Recorded evidence is read-only.','text/plain; charset=utf-8');
   const exhibit=product?recordedExhibitWithProductNavigation(recorded):recorded;
   res.writeHead(200,{...headers,'Content-Security-Policy':exhibit.csp,'Referrer-Policy':'no-referrer','Content-Type':'text/html; charset=utf-8'});return res.end(exhibit.bytes);
  }
  if(req.method==='GET'&&route==='/')return send(res,200,home(fixture,!!recorded));
  if(req.method==='GET'&&route==='/native-public-cap66.css')return send(res,200,css,'text/css; charset=utf-8');
  if(![PROOF,PARTICIPANT].includes(route))return send(res,404,'Page not found.','text/plain; charset=utf-8');
  if(req.method==='GET')return send(res,200,page(route,fixture,defaultLocator,snapshot?{snapshotOnly:true,...(route===PROOF?{value:snapshot}:{})}:{recorded:!!recorded}));
  if(req.method!=='POST')return send(res,405,'Use the public verification form.','text/plain; charset=utf-8');
  if(req.headers.origin!==origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return send(res,403,'Use the same-origin form.','text/plain; charset=utf-8');
  if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??''))return send(res,415,'Use the public verification form.','text/plain; charset=utf-8');
  let loc;
  try{loc=await readInput(req,route);}catch(e){if(e instanceof RangeError){res.setHeader('Connection','close');return send(res,413,'Round check too large.','text/plain; charset=utf-8');}return send(res,400,page(route,fixture,defaultLocator,{error:'Enter the exact public contract, receipt hashes, ledger positions and, for an assignment, a valid public G address.'}));}
  try{const v=await gate(()=>reader.project(JSON.stringify(loc)));const value=checkResult(v,loc,fixture);return send(res,200,page(route,fixture,loc,{value,account:loc.participant,recorded:!!recorded}));}
  catch(e){if(e instanceof PublicReadGateError){res.setHeader('Retry-After',String(e.retryAfter));return send(res,e.status,page(route,fixture,loc,{error:'The read is busy or unavailable. Try checking again shortly.',account:loc.participant,recorded:!!recorded}));}
   return send(res,422,page(route,fixture,loc,{error:'The exact paired receipts and fresh round state could not both be verified. Check the public references or try again later.',account:loc.participant,recorded:!!recorded}));}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 const origin=publicOrigin??'http://127.0.0.1:'+server.address().port;
 return Object.freeze({origin,loopbackOrigin:'http://127.0.0.1:'+server.address().port,close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))});
}
function startPublicCap66FixtureDesk({reader,sample,port,legacyReader,legacySample,recordedFixture=false,productFixture=false,walletFixture=false}={}){return startDesk(reader,{sample,port,legacyReader,legacySample,fixture:true,recordedFixture,productFixture,walletFixture});}
function startHeldOfficialPublicCap66Desk({port,participantPublicOrigin}={}){
 if(!ENABLE_HELD_PUBLIC_CAP66_WEB)fail();
 return startDesk(createHeldOfficialPublicCap66Projection(),{fixture:false,sample:KNOWN_LOCATOR,port,participantPublicOrigin});
}
async function startHeldOfficialClosedPublicSnapshotPreview(){
 // Not included in this participant-only product package. Retained private one-shot runner is separate.
 fail();
}
function startPublicCap66FixtureSnapshotDesk({sample,value,legacyReader,legacySample}={}){
 // Synthetic-only display test, never an official verification substitute.
 if(value?.fixture!==true)fail();
 return startDesk(null,{fixture:true,sample,snapshotValue:value,legacyReader,legacySample});
}
module.exports={startHeldOfficialClosedPublicSnapshotPreview,startPublicCap66FixtureSnapshotDesk,KNOWN_LOCATOR,startPublicCap66FixtureDesk,startHeldOfficialPublicCap66Desk,checkResult};
