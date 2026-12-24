'use strict';

const {createOfficialNativeSettlementReader,nativeSettlementBinding,NativeAttachError,NATIVE_SETTLEMENT_LIMIT}=require('./native-round-read.cjs');
const {checkedSettlementView}=require('./native-settlement-display.cjs');
const {tokens}=require('./operator-model.cjs');
const NATIVE_LIVE_ROUTE='/organizer/native-live-settlement';
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const amount=x=>esc(tokens(BigInt(x)))+' test XLM';
const invalid=[400,'Paste the saved native Testnet settlement packet with the original draft, deploy and funding receipts, and settlement references.'];
const unverified=[422,'The saved settlement history did not fully reconcile with current Stellar Testnet state.'];
const unavailable=[503,'Official Stellar Testnet evidence is unavailable. Check the same packet again later.'];
const failures=new Map([
 ['invalid-settlement-packet',invalid],
 ['receipt-not-found',[422,'The saved deployment or funding receipt was not found on Stellar Testnet.']],
 ['settlement-receipt-not-found',[422,'A saved settlement receipt was not found on Stellar Testnet.']],
 ['receipt-outside-retention',[422,'The saved deployment or funding receipt is outside the available Testnet history.']],
 ['settlement-receipt-outside-retention',[422,'A saved settlement receipt is outside the available Testnet history.']],
 ['state-incomplete',[422,'A fresh pinned round state could not be confirmed.']],
 ['ledger-drift',[422,'Stellar Testnet moved forward during verification. Check the same packet again.']],
 ['wrong-network',[422,'The evidence did not verify on Stellar Testnet.']],
 ['rpc-unavailable',unavailable],['settlement-rpc-unavailable',unavailable],
]);

const receiptLink=(x)=>'<a href="https://horizon-testnet.stellar.org/transactions/'+esc(x.hash)+'"><code>'+esc(x.hash)+'</code></a> · ledger '+x.ledger;
function row(r,decision){
 const title=r.method==='claim_base'?'Cleared award paid':
  r.method==='claim_tranche'?decision==='Approved'?'Disputed award paid':'Redistributed payout':
  r.method==='expire_dispute'?'Dispute timeout refund':r.stroops==='0'?'Closed without a transfer':'Final close refund';
 return '<li><h4>'+title+(r.index===null?'':' · row '+(r.index+1))+'</h4><dl class="native-receipt-details">'+
  '<dt>Movement</dt><dd>'+(r.stroops==='0'?'No transfer':amount(r.stroops))+'</dd>'+
  (r.stroops==='0'?'':'<dt>Destination</dt><dd><code>'+esc(r.destination)+'</code></dd>')+
  '<dt>Testnet receipt</dt><dd>'+receiptLink(r)+' · order '+r.order+'</dd></dl></li>';
}
function render({checked,bound,error}={}){
 const summary=checked?'<section class="op-notice native-receipt-summary" aria-labelledby="settlement-verified" role="status">'+
  '<h2 id="settlement-verified">Live Testnet settlement reconciled</h2>'+
  '<p id="round-status"><strong>'+(checked.closed?'Closed':'Open')+'</strong> · verified at Testnet ledger '+checked.ledger+'</p>'+
  '<dl class="op-lanes">'+[['Funded','funded'],['Paid','paid'],['Refunded','refunded'],['Remaining committed','remaining']].map(([name,key])=>
    '<div><dt>'+name+'</dt><dd id="summary-'+key+'">'+amount(checked.totals[key])+'</dd></div>').join('')+'</dl>'+
  '<p>These are amounts recorded by this round, not wallet balances.</p>'+
  '<dl class="native-receipt-details"><dt>Round</dt><dd><code>'+esc(checked.round)+'</code></dd>'+
  '<dt>Deployment receipt</dt><dd>'+receiptLink(bound.deploy)+'</dd><dt>Funding receipt</dt><dd>'+receiptLink(bound.fund)+'</dd></dl>'+
  '<p id="decision-summary"><strong>Recorded decision: '+esc(checked.decision)+'.</strong> Read from the pinned ledger. This screen does not verify individual vote receipts or their order.</p>'+
  (checked.held===null?'':'<p id="held-summary"><strong>'+amount(checked.held)+' is held for the disputed award.</strong> The remaining amount can also include unpaid cleared awards.</p>')+
  '<h3>Reconciled Testnet receipts</h3>'+
  (checked.receipts.length?'<ol id="settlement-receipts">'+checked.receipts.map(r=>row(r,checked.decision)).join('')+'</ol>':'<p>No settlement transfers are recorded for this round yet.</p>')+
  '</section>':'';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Live Testnet settlement receipts | RoundClose</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/operator.css"></head>'+
  '<body class="operator native-receipt-view"><a class="op-skip" href="#main">Skip to settlement receipts</a><header class="round-app-header">'+
  '<a class="brand" href="/organizer" aria-label="RoundClose organizer"><span class="mark" aria-hidden="true">R</span>RoundClose</a><span class="network">Stellar Testnet · read only</span></header>'+
  '<main id="main"><h1>Native Testnet settlement receipts</h1><p class="lead">Check a saved round against current Stellar Testnet data. See which awards were paid, held, or refunded.</p>'+
  '<p>No wallet, signatures, payouts, or close actions are available here.</p>'+
  (error?'<section id="receipt-error" class="op-errors" role="alert"><h2>Settlement not verified</h2><p>'+esc(error)+'</p><p>No totals or payment history are shown.</p></section>':'')+
  summary+'<form class="op-form" method="post" action="'+NATIVE_LIVE_ROUTE+'"><label for="savedSettlementPacket">Saved native Testnet settlement packet</label>'+
  '<p id="settlement-help">Paste the original native receipt packet and its settlement references as JSON. Do not paste keys, signatures, or wallet XDR. The packet is checked afresh and is not stored or shown back to you.</p>'+
  '<textarea id="savedSettlementPacket" name="savedSettlementPacket" rows="6" required maxlength="'+NATIVE_SETTLEMENT_LIMIT+
  '" autocomplete="off" spellcheck="false" aria-describedby="settlement-help'+(error?' receipt-error':'')+'"'+(error?' aria-invalid="true"':'')+'></textarea>'+
  '<button type="submit">Check live Testnet receipts</button></form><p><a href="/organizer">Return to the organizer worksheet</a>.</p></main></body></html>';
}

function createNativeSettlementLiveDesk(){
 const reader=createOfficialNativeSettlementReader();
 let checking=false;
 const failure=([status,error])=>({status,body:render({error})});
 return {
  form:()=>({status:200,body:render()}),
  invalid:()=>failure(invalid),
  async check(raw){
   if(checking)return failure([429,'A receipt check is already running. Check the same packet again once it completes.']);
   checking=true;
   try{
    const bound=nativeSettlementBinding(raw);
    const checked=checkedSettlementView(bound,await reader.reconcile(raw),'native-settlement-live-adapter');
    return {status:200,body:render({bound,checked})};
   }catch(error){
    return failure(error instanceof NativeAttachError?failures.get(error.code)??unverified:unverified);
   }finally{checking=false;}
  },
 };
}
module.exports={NATIVE_LIVE_ROUTE,createNativeSettlementLiveDesk};
