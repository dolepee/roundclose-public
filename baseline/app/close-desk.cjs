'use strict';
const replace={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const h=value=>String(value??'').replace(/[&<>"']/g,c=>replace[c]);
const money=x=>{
 const n=BigInt(x),fractional=String(n%10000000n).padStart(7,'0').replace(/0+$/,'');
 return String(n/10000000n)+(fractional?'.'+fractional:'');
};
function renderCloseCard(m,a,path,{closeProof,closeReceipt,closeHashes}={}){
 const ready=!m.state.closed&&m.ledger>m.policy.claim_end;
 const description=m.state.closed?'The contract records this round as closed. Verify its separate close receipt below.':
  !ready?'Closing is available only after claim cutoff ledger '+m.policy.claim_end.toLocaleString('en-US')+'. Recipients can still claim through that ledger.':
  'Closing returns only the outstanding commitment to the locked sponsor. '+(a.pending?'The unresolved dispute becomes expired. ':'')+
  (a.remaining?'No additional funds are included.':'With no commitment remaining, the close records the round as closed without moving any RCUSD.');
 const prepare=ready?'<p>Expected final refund: <strong>'+money(a.remaining)+' test RCUSD</strong> → <code>'+h(m.policy.sponsor)+'</code></p>'+
  '<form method="post" action="'+path+'/close-prepare"><label for="close-source">Non-sponsor public Testnet relay address</label> '+
  '<input id="close-source" name="source" type="text" maxlength="56" required> <button class="payout-preview" type="submit">Preview unsigned final close</button></form>':'';
 const hash=x=>/^[a-f0-9]{64}$/.test(x??'')?x:'';
 const earlier=String(closeHashes?.earlier??'').slice(0,64), earlierIssue=closeHashes?.earlierIssue;
 const recent=hash(closeHashes?.close)||earlier;
 const check=ready||m.state.closed?'<details id="close-receipt-form"'+(recent?' open':'')+'><summary>Check a final close receipt</summary><form method="post" action="'+path+'/close-receipt">'+
  '<label for="close-hash">Final close transaction hash</label> <input id="close-hash" name="hash" type="text" maxlength="64" value="'+h(hash(closeHashes?.close))+'" required> '+
  '<label for="close-expiry-hash">Earlier dispute refund hash (optional)</label> <input id="close-expiry-hash" name="expiry_hash" type="text" maxlength="64" value="'+h(earlier)+'"'+
  (earlierIssue?' aria-invalid="true" aria-describedby="close-earlier-issue"><span id="close-earlier-issue">'+h(earlierIssue)+'</span> ':'> ')+
  '<button class="payout-preview" type="submit">Verify final close receipt</button></form></details>':'';
 const preview=closeProof?'<div id="unsigned-close-result"><h3>Unsigned final close only</h3>'+
  '<p>Final refund '+money(closeProof.expectedRefund)+' test RCUSD to <code>'+h(closeProof.destination)+'</code>.</p>'+
  '<p>Source <code>'+h(closeProof.source)+'</code> · fee '+money(closeProof.fee)+' test XLM · expires '+h(closeProof.expires)+'</p>'+
  '<p>Nothing was signed or sent. Use a trusted Stellar Testnet wallet tool only if you can review the exact action, source and fee.</p>'+
  '<label for="close-envelope">Unsigned final-close Testnet envelope</label><textarea id="close-envelope" readonly spellcheck="false" rows="5">'+h(closeProof.unsigned)+'</textarea>'+
  '<p>Prepared hash: <code>'+h(closeProof.hash)+'</code></p></div>':'';
 const verified=closeReceipt?'<div id="close-receipt-result"><h3>Exact final close receipt verified</h3>'+
  '<p>Final refund: '+money(closeReceipt.closeRefund)+' test RCUSD. '+
  (closeReceipt.closeRefund?'Destination: <code>'+h(closeReceipt.destination)+'</code>.':'No token transfer was needed.')+'</p>'+
  '<p>Earlier refund: '+money(closeReceipt.previouslyRefunded)+' test RCUSD'+
  (closeReceipt.priorExpiry==='verified-receipt'?' (separate receipt verified)':closeReceipt.priorExpiry==='state-implied-only'?' (from checked contract state; separate receipt not checked)':'')+'.</p>'+
  '<p>'+money(closeReceipt.paid)+' paid · '+money(closeReceipt.refunded)+' total refunded · '+money(closeReceipt.remaining)+' remaining.</p>'+
  '<p><a href="https://horizon-testnet.stellar.org/transactions/'+h(closeReceipt.closeHash)+'">View final close receipt on Stellar Testnet</a></p></div>':'';
 return '<section class="proof" id="close-desk"><h2>Final close</h2><p>'+h(description)+'</p>'+prepare+check+preview+verified+'</section>';
}
module.exports={renderCloseCard};
