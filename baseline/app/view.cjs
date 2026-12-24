'use strict';
const {navigation,isCustomReviewPath}=require('./navigation.cjs');
const {accounting}=require('./round-accounting.cjs');
const h=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sum=l=>l.reduce((a,b)=>a+BigInt(b),0n);
const amount=u=>{
 const v=BigInt(u),w=v/10000000n,f=String(v%10000000n).padStart(7,'0').replace(/0+$/,'');
 return w.toString()+(f?'.'+f:'');
};
const has=(mask,i)=>Boolean(mask&(1<<i));
const short=id=>id.slice(0,7)+'…'+id.slice(-6);
const count=bits=>Number(bits).toString(2).replace(/0/g,'').length;
function render(m,{example=false,verifiedAttachment=false,organizerResume,organizerSalt,customReviewPath}={}){
 const reviewPath=verifiedAttachment&&!example&&isCustomReviewPath(customReviewPath)?customReviewPath:undefined;
 const {id,policy:p,state:s,asset,ledger,receipts}=m;
 const {base,bonus,contested,pending,approved,rejected,expired,total,held,paid,refunded,paidTranche,refundedTranche,remaining,claimable}=accounting(m);
 const cleared=base.length-1,basePaid=count(s.base_paid);
 const beforeDecision=ledger<=p.decision_end;
 const money=n=>amount(n)+' RCUSD';
 const holds=!s.funded?'Awaiting sponsor funding. No part of this award is held yet.':
  pending?(beforeDecision?'Only this award waits for review.':'The review cutoff passed. The award stays held until the fixed refund runs.'):
  expired?money(refundedTranche)+' of the disputed award was refunded to the sponsor.':
  approved?(paidTranche?money(paidTranche)+' was paid to the original recipient.':s.closed?money(refundedTranche)+' was refunded to the sponsor at close.':claimable?'The original recipient can collect this award. No payment has been recorded.':'The claim cutoff passed. No payment has been recorded.'):
  s.closed?money(paidTranche)+' redistributed; '+money(refundedTranche)+' refunded to the sponsor at close.':
  paidTranche===held?money(paidTranche)+' of the disputed award was redistributed.':
  money(paidTranche)+' redistributed so far; '+money(held-paidTranche)+(claimable?' remains claimable.':' remained unclaimed at the claim cutoff.');
 const mid=example?'Example ledger '+Number(ledger).toLocaleString('en-US'):'Latest read: ledger '+Number(ledger).toLocaleString('en-US');
 const headline=!s.funded?'Round awaiting funding.':basePaid===cleared?cleared+' cleared teams paid.':basePaid+' of '+cleared+' cleared teams paid.';
 const tag=!s.funded?'Not funded':rejected?(s.closed?'Rejected, closed':'Rejected'):approved?(s.closed?'Approved, closed':'Approved'):expired?'Refunded':beforeDecision?'Under review':'Review window ended';
 const lead=!s.funded?'These are planned allocations. No distribution can begin until the sponsor funds the round.':
  s.closed?'The claim window is closed. The board separates payments from refunds.':
  pending&&claimable?'One grant is disputed. The others can collect without waiting.':
  rejected?'Reviewers rejected one disputed grant. The fixed allocations did not change.':holds;
 const eligible=base.map((_,i)=>i).filter(i=>i!==contested);
 const byStatus=eligible.map(i=>{
   const allotted=base[i],fix=has(s.base_paid,i),extra=rejected?bonus[i]:0n,bonusPaid=has(s.tranche_paid,i);
   const uncollected=s.closed?'Returned to sponsor':claimable?'Claimable':s.funded?'Claim window ended':'Awaiting funding';
   return '<tr><th scope="row" title="'+h(p.recipients[i])+'">Recipient '+String(i+1).padStart(2,'0')+'<small>'+h(short(p.recipients[i]))+'</small></th><td>'+amount(allotted)+'</td><td>'+(extra>0n?amount(extra)+(bonusPaid?' <small>paid</small>':' <small>'+h(uncollected)+'</small>'):'<small>None</small>')+'</td><td><span class="badge '+(fix?'paid':'available')+'">'+(fix?'Paid':h(uncollected))+'</span></td></tr>';
 }).join('');
 const roundName=typeof m.roundName==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(m.roundName)?m.roundName:'';
 const receiptPrefix=roundName+' fixed payout ';
 const proof=(!example&&roundName&&Array.isArray(receipts)?receipts:[]).flatMap(x=>{
  if(x?.status!=='SUCCESS'||typeof x.hash!=='string'||!/^[a-f0-9]{64}$/i.test(x.hash)||
     !Number.isInteger(x.ledger)||x.ledger<1||x.ledger>ledger||typeof x.label!=='string')return [];
  let label;
  if(x.label==='fund '+roundName){
   if(!s.funded)return [];
   label=verifiedAttachment?'Independently checked funding receipt':'Archived funding receipt';
  }else if(verifiedAttachment&&s.funded&&x.label==='deploy '+roundName){
   label='Independently checked deployment receipt';
  }else{
   if(!x.label.startsWith(receiptPrefix))return [];
   const raw=x.label.slice(receiptPrefix.length);
   if(!/^(0|[1-9][0-9]?)$/.test(raw))return [];
   const slot=Number(raw);
   if(slot>=base.length||slot===contested||!has(s.base_paid,slot))return [];
   label='Archived fixed payment · Recipient '+String(slot+1).padStart(2,'0');
  }
  const link='<a href="https://horizon-testnet.stellar.org/transactions/'+h(x.hash)+'">'+h(label)+'</a>';
  return ['<li>'+(verifiedAttachment?'<div>'+link+'<code>'+h(x.hash)+'</code></div>':link)+'<span>'+(verifiedAttachment?'Ledger ':'')+h(x.ledger)+'</span></li>'];
 }).join('');
 const resume=verifiedAttachment?'<section class="proof attachment-resume"><h2>Save or return to this custom round</h2>'+
  '<p>This is a one-time checked snapshot. Default payout board opens a different view; refreshing or leaving does not keep this custom board open. Reopen your organizer handoff and choose step 3 to verify both receipts again.</p>'+
  (reviewPath?'<p><a href="'+reviewPath+'">Review this exact round</a>. This link works only in this running local preview for up to one hour. It rechecks both receipts and current round state. It never signs or sends a vote.</p>':'')+
  (reviewPath?'<p><a href="'+reviewPath.replace('/review/round/','/payouts/round/')+'">Open payouts for this exact round</a>. Preview an unsigned request or verify an existing receipt.</p>':'')+
  (typeof organizerSalt==='string'&&/^[a-f0-9]{64}$/.test(organizerSalt)?'<p>Exact deploy salt: <code>'+h(organizerSalt)+'</code></p>':'')+
  (typeof organizerResume==='string'&&organizerResume?
   '<form method="post" action="/organizer/reopen#testnet-handoff"><textarea name="savedDraft" hidden>'+h(organizerResume)+'</textarea>'+
   '<button type="submit">Return to this organizer handoff</button></form><details open><summary>Keep a private copy of the handoff</summary>'+
   '<label for="attached-handoff">Copy this JSON before leaving. Reopen it in the Organizer worksheet. It contains draft labels and public receipt references, not prior verification or wallet credentials.</label>'+
   '<textarea id="attached-handoff" readonly rows="7" spellcheck="false">'+h(organizerResume)+'</textarea></details>':
   '<p><a href="/organizer#draft-result">Open the organizer worksheet</a> to paste your saved draft or handoff.</p>')+'</section>':'';
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RoundClose – Stellar testnet case</title><link rel="stylesheet" href="/style.css"><body><header class="round-app-header"><a class="brand" href="/" aria-label="RoundClose home"><span class="mark" aria-hidden="true">R</span>RoundClose</a>'+navigation('board',{customBoard:verifiedAttachment,customReviewPath:reviewPath})+(example?'<span class="network">Practice round</span>':'<a class="network" href="https://stellar.expert/explorer/testnet/contract/'+h(id)+'">Stellar testnet <span aria-hidden="true">↗</span></a>')+'</header><main>'+(example?'<p class="round-sample-label">Fictional practice board. Paid and held labels describe the example, not actual transactions.</p>':'')+'<div class="eyebrow"><span>GRANT ROUND 01</span> · '+h(mid)+'</div><h1>'+h(headline)+'</h1><p class="lead">'+h(lead)+'</p><div class="overview"><section class="cleared"><div class="metric-label"><span class="dot"></span> Cleared allocations</div><strong>'+amount(sum(eligible.map(i=>base[i])))+' <small>RCUSD</small></strong><p>'+basePaid+' of '+cleared+' fixed payments sent.</p></section><section class="dispute"><div class="metric-label"><span class="dot"></span> '+h(tag)+' · Original award for recipient '+String(contested+1).padStart(2,'0')+'</div><strong>'+amount(held)+' <small>RCUSD</small></strong><p>'+h(holds)+'</p></section></div><section class="subrow"><div><b>'+h(count(s.approvals)+count(s.rejections))+' reviewer votes recorded</b><br>Two matching votes decide this grant. The vote itself does not pay anyone.</div><div><b>'+amount(remaining)+' RCUSD in escrow</b><br>'+(s.funded?h(money(paid)+' paid · '+money(refunded)+' refunded'):'Planned funding: '+h(money(total)))+'<br>Decision cutoff: ledger '+p.decision_end.toLocaleString('en-US')+'.</div></section><section class="recipients"><div class="section-head"><h2>Cleared recipients</h2><p>Review does not reduce any of these fixed amounts.</p></div><div class="tableframe"><table><thead><tr><th scope="col">Recipient</th><th scope="col">Fixed award</th><th scope="col">Extra after review</th><th scope="col">Fixed award status</th></tr></thead><tbody>'+byStatus+'</tbody></table></div></section>'+(example?'<section class="proof"><h2>Try the two roles</h2><p>The worksheet prepares a separate draft. In reviewer practice, inspect what happens after one vote and after two matching votes.</p><p><a href="/organizer">Prepare a draft round</a> · <a href="/review/practice">Try reviewer practice</a></p></section>':'<section class="proof"><h2>'+ (verifiedAttachment?'Checked deployment and funding receipts':'Archived receipt references') +'</h2><p>'+ (verifiedAttachment?'This is a snapshot of current Testnet contract state. Deployment and funding receipts were independently matched to the exact draft. These receipts do not certify any payouts.':'The board reads current contract state directly. Transaction links below come from a saved evidence file, not an independent live receipt check.') +' Test-only RCUSD has no value and is not USDC. This board does not request a wallet connection or payment.</p><dl><dt>Round contract</dt><dd><code>'+h(id)+'</code></dd><dt>Exact asset issuer</dt><dd><code>'+h(asset.issuer)+'</code></dd><dt>Claim cutoff</dt><dd>Ledger '+p.claim_end.toLocaleString('en-US')+'</dd></dl>'+(proof?'<ul'+(verifiedAttachment?' class="checked-receipts"':'')+'>'+proof+'</ul>':'<p>No matching receipt references for this state.</p>')+'</section>')+resume+'</main><footer><span>RoundClose</span><span>'+(example?'Fictional practice, no ledger activity':'Read-only private preview')+'</span></footer></body></html>';
}
function renderUnavailable(){
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payout board unavailable | RoundClose</title><link rel="stylesheet" href="/style.css"><body><header class="round-app-header"><a class="brand" href="/">RoundClose</a>'+navigation('board')+'</header><main><h1>Payout board unavailable</h1><p class="lead">The current round accounting could not be verified. Payments, refunds and escrow are not shown as confirmed.</p><p><a href="/review/practice">Try the fictional reviewer practice</a></p></main></body></html>';
}
module.exports={render,renderUnavailable};
