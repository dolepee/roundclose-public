'use strict';

// Separate from the RCUSD attachment board: no review/payout context, saved
// receipt data, redirects to external sites, wallet actions or write methods.
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {nativeReceiptBinding,NativeAttachError}=require('./native-round-read.cjs');
const {liveParticipantLocator,createNativeParticipantFixtureLocator}=require('./native-participant-locator.cjs');
const {localShareUrl,canonicalParticipantOrigin,publicShareUrl,PARTICIPANT_PATH,FIXTURE_PATH}=require('./native-round-share-link.cjs');
const {DRAFT_LIMIT,tokens}=require('./operator-model.cjs');

const LIMIT=DRAFT_LIMIT+1024;
const MAX_AMOUNT=(1n<<63n)-1n;
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const uint32=n=>Number.isSafeInteger(n)&&n>=1&&n<=0xffffffff;
const stroops=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(value)&&BigInt(value)<=MAX_AMOUNT;
const invalidText='Paste the original native Testnet receipt packet with the draft, exact asset and salt, and two public receipt references. Do not paste a secret key, signature or wallet XDR.';
const failures=Object.freeze({
 'invalid-packet':[400,invalidText],
 'receipt-not-found':[422,'A saved receipt was not found on Stellar Testnet.'],
 'receipt-outside-retention':[422,'A saved receipt is outside the available Testnet history.'],
 'receipt-failed':[422,'One of the recorded transactions failed on Stellar Testnet.'],
 'receipt-incomplete':[422,'A saved receipt or its required Testnet record is incomplete.'],
 'state-incomplete':[422,'The current native round state could not be confirmed on one fresh ledger.'],
 'ledger-drift':[422,'Stellar Testnet advanced during verification. Start a new receipt check.'],
 'proof-mismatch':[422,'The saved native receipts and current round state did not match.'],
 'wrong-network':[422,'The evidence did not verify on Stellar Testnet.'],
 'rpc-unavailable':[503,'Official Stellar Testnet evidence is unavailable. Check again later.'],
});
const fallback=[422,'The exact native receipt evidence could not be verified.'];

function checkedView(bound,result){
 const p=result?.funding;
 if(result?.kind!=='native-funding-read-only'||p?.round!==bound.round||p.source!==bound.source||
    !Object.entries(NATIVE_TESTNET_XLM).every(([key,v])=>p.asset?.[key]===v)||
    p.deploy?.hash!==bound.deploy.hash||p.deploy.ledger!==bound.deploy.ledger||
    p.fund?.hash!==bound.fund.hash||p.fund.ledger!==bound.fund.ledger||
    !uint32(p.currentLedger)||p.currentLedger<bound.fund.ledger||
    p.fundedStroops!==bound.pool||!stroops(p.fundedStroops)||!stroops(p.remainingCommittedStroops)||
    BigInt(p.remainingCommittedStroops)>BigInt(p.fundedStroops))
  throw Error('No exact display model.');
 return p;
}

function render({checked,error,fixture=false,paired,locator,shareUrl,sharing,publicShare}={}){
 const ledgerLabel=fixture?'Fixture ledger':'Testnet ledger',unit=fixture?'fixture XLM':'test XLM';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Native Testnet receipt check | RoundClose</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/operator.css"></head>'+
  '<body class="operator native-receipt-view"><a class="op-skip" href="#main">Skip to receipt check</a><header class="round-app-header">'+
  '<a class="brand" href="'+(sharing?(fixture?FIXTURE_PATH:PARTICIPANT_PATH):'/organizer')+'"><span class="mark" aria-hidden="true">R</span>RoundClose</a><span class="network">'+(fixture?'Synthetic Testnet fixture':'Stellar Testnet / read only')+'</span></header>'+
  '<main id="main"><h1>Reopen a native Testnet XLM round</h1><p class="lead">Check the saved deployment and funding receipts against the current round. This local view does not open the payout board.</p>'+
  (fixture?'<p id="current-round-fixture">Isolated fixture. This page uses synthetic receipts and current state, not live Stellar Testnet.</p>':'')+
  (error?'<section class="op-errors" role="alert" aria-labelledby="receipt-unverified"><h2 id="receipt-unverified">Funding not verified</h2>'+
    '<p>'+escape(error)+'</p><p>No funded status or balance is shown. Nothing was signed or submitted.</p></section>':'')+
  (checked?'<section class="op-notice native-receipt-summary" role="status" aria-labelledby="receipt-verified"><h2 id="receipt-verified">'+(fixture?'Synthetic funding verified':'Native funding verified')+'</h2>'+
   '<p>'+ledgerLabel+' <strong>'+escape(checked.currentLedger)+'</strong> matched both saved receipts, the immutable policy and the contract’s grant accounting.</p>'+
   '<dl class="op-lanes"><div><dt>Funded pool</dt><dd id="native-funded">'+escape(tokens(BigInt(checked.fundedStroops)))+' '+unit+'</dd></div>'+
   '<div><dt>Remaining committed funds</dt><dd id="native-remaining">'+escape(tokens(BigInt(checked.remainingCommittedStroops)))+' '+unit+'</dd></div></dl>'+
   '<p>Remaining funds are the pool less payouts and refunds recorded by the round. This is not a wallet or token contract balance, and it does not verify individual payouts.</p>'+
   '<dl class="native-receipt-details"><dt>Organizer</dt><dd><code>'+escape(checked.source)+'</code></dd><dt>Round</dt><dd><code>'+escape(checked.round)+'</code></dd>'+
   '<dt>Deployment receipt</dt><dd><code>'+escape(checked.deploy.hash)+'</code> · ledger '+escape(checked.deploy.ledger)+'</dd>'+
   '<dt>Funding receipt</dt><dd><code>'+escape(checked.fund.hash)+'</code> · ledger '+escape(checked.fund.ledger)+'</dd></dl></section>':'')+
  (shareUrl?'<section class="op-notice" aria-labelledby="participant-share-heading"><h2 id="participant-share-heading">'+
   (fixture?'Share a simulated round':'Share this round with participants')+'</h2>'+
   '<p>The link contains the round and two public receipt references only. It does not include your draft, recipient list, amounts, or credentials. '+
   (publicShare?'It opens the configured read-only participant address. Your organizer desk stays private.':
    'This local link works on this computer while the local desk is open.')+'</p>'+
   '<label for="participant-share-url">Participant link</label><textarea id="participant-share-url" readonly rows="4" spellcheck="false">'+escape(shareUrl)+'</textarea>'+
   '<p><a id="participant-share-open" href="'+escape(shareUrl)+'">Open the participant view</a></p></section>':'')+
  (locator?'<details class="op-notice"><summary>Share the Testnet participant locator</summary><label for="participant-locator">Copy this locator for another browser running the Testnet participant desk. It includes only public ledger references, not your draft, recipients, or keys.</label><textarea id="participant-locator" readonly rows="4" spellcheck="false">'+escape(locator)+'</textarea></details>':'')+
  (paired?'<form method="post" action="'+escape(paired.action)+'" class="op-form">'+
   '<p id="phase-reference-help">Paste the two saved phase references from receipt recovery. Keep them private because they include your draft and recipient names. RoundClose checks both against one '+(fixture?'synthetic fixture ledger':'current Testnet ledger')+' before showing amounts. Do not paste signatures, wallet XDR or private keys.</p>'+
   '<label for="deployReference">Verified deploy reference</label><textarea id="deployReference" name="deployReference" rows="4" required maxlength="'+paired.limit+'" autocomplete="off" spellcheck="false" aria-describedby="phase-reference-help"></textarea>'+
   '<label for="fundReference">Verified funding reference</label><textarea id="fundReference" name="fundReference" rows="4" required maxlength="'+paired.limit+'" autocomplete="off" spellcheck="false" aria-describedby="phase-reference-help"></textarea>'+
   '<button type="submit">Verify current round</button></form>':
   '<form method="post" action="/organizer/native-reopen" class="op-form"><label for="savedNativeReceipts">Saved native receipt packet JSON</label>'+
  '<p id="native-receipt-help">Paste only the saved receipt packet, not a signing request or secret key. Its references are checked afresh each time. This page does not save or reprint the packet.</p>'+
  '<textarea id="savedNativeReceipts" name="savedNativeReceipts" rows="7" required maxlength="'+LIMIT+'" autocomplete="off" spellcheck="false" aria-describedby="native-receipt-help"></textarea>'+
  '<button type="submit">Check saved receipts</button></form>')+
  '<p>No signing, payout, close or ledger writes are available here. '+(sharing?
   '<a href="'+(fixture?FIXTURE_PATH:PARTICIPANT_PATH)+'">Return to the participant view</a>':
   '<a href="/organizer">Return to the draft worksheet</a>')+'.</p></main></body></html>';
}
function createNativeOrganizerReopen(read,{fixture=false,paired,participantShareOrigin,participantPublicOrigin}={}){
 const publicOrigin=participantPublicOrigin===undefined?undefined:canonicalParticipantOrigin(participantPublicOrigin);
 const view=attrs=>render({...attrs,fixture,paired,sharing:Boolean(participantShareOrigin),publicShare:Boolean(publicOrigin)});
 const failure=([status,error])=>({status,body:view({error})});
 return {
  form:()=>({status:200,body:view()}),
  invalid:()=>failure(paired?[400,'Use distinct deploy and funding references for the same native Testnet round and grant policy. No evidence was read.']:failures['invalid-packet']),
  async check(raw){
   try{
    const expected=nativeReceiptBinding(raw);
    const data=await read(raw),checked=checkedView(expected,data);
    const locator=!fixture&&paired?liveParticipantLocator(raw,data):undefined;
    const shareLocator=paired&&(publicOrigin||participantShareOrigin)?(fixture?
     await createNativeParticipantFixtureLocator({readFunding:async()=>data})(raw):locator):undefined;
    const shareUrl=!shareLocator?undefined:publicOrigin?publicShareUrl(shareLocator,fixture,publicOrigin):
     localShareUrl(shareLocator,fixture,participantShareOrigin);
    return {status:200,body:view({checked,locator,shareUrl})};
   }catch(error){
    const known=error instanceof NativeAttachError&&Object.hasOwn(failures,error.code);
    return failure(known?failures[error.code]:fallback);
   }
  },
 };
}
module.exports={createNativeOrganizerReopen};
