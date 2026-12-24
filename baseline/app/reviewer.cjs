'use strict';

const {StrKey}=require('@stellar/stellar-sdk');
const {navigation,isCustomReviewPath}=require('./navigation.cjs');
const {accounting}=require('./round-accounting.cjs');
const h=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=v=>{
 const units=BigInt(v); const fraction=(units%10000000n).toString().padStart(7,'0').replace(/0+$/,'');
 return (units/10000000n).toString()+(fraction?'.'+fraction:'');
};
const num=v=>Number(v).toLocaleString('en-US');
const short=id=>id.slice(0,8)+'…'+id.slice(-6);
const account=v=>typeof v==='string'&&/^G[A-Z2-7]{55}$/.test(v)&&StrKey.isValidEd25519PublicKey(v);
const ballot=v=>v==='approve'||v==='reject';
const bit=(mask,row)=>Boolean(mask&(1<<row));
const count=mask=>[0,1,2].filter(i=>bit(mask,i)).length;

function reviewerCase(model,address=''){
 const {policy:p,state:s,bonuses,id,ledger,asset}=model;
 if(!p||!s||!Array.isArray(p.reviewers)||p.reviewers.length!==3||new Set(p.reviewers).size!==3||!p.reviewers.every(account)) throw Error('Review policy is not available');
 const index=Number(p.dispute), decision=Array.isArray(s.decision)?s.decision[0]:s.decision;
 const end=Number(p.decision_end), claimEnd=Number(p.claim_end), readLedger=Number(ledger);
 const approve=Number(s.approvals), reject=Number(s.rejections), tranche=Number(s.tranche_paid), fixed=Number(s.base_paid);
 const statuses=['Pending','Approved','Rejected','Expired'];
 const bounded=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
 const length=p.recipients?.length;
 if(!statuses.includes(decision)||!bounded(length,2,16)||!bounded(index,0,length-1)||p.baseline?.length!==length||bonuses?.length!==length||
    !bounded(readLedger,1,4294967295)||!bounded(end,1,4294967295)||!bounded(claimEnd,end+1,4294967295)||
    !bounded(approve,0,7)||!bounded(reject,0,7)||(approve&reject)||!bounded(tranche,0,2**length-1)||!bounded(fixed,0,2**length-1)) throw Error('Review state is incomplete');
 if((decision==='Approved')!==(count(approve)===2)||(decision==='Rejected')!==(count(reject)===2)||
    (['Pending','Expired'].includes(decision)&&tranche!==0)||(decision==='Approved'&&Boolean(tranche&~(1<<index)))||
    (decision==='Rejected'&&bit(tranche,index))||bit(fixed,index)) throw Error('Review and payout records disagree');
 const shape=accounting(model);
 const baselines=shape.base, disputed=shape.held, tranchePaid=shape.paidTranche, trancheRefunded=shape.refundedTranche;
 const fixedPaid=shape.paid-tranchePaid;
 const position=account(address)?p.reviewers.indexOf(address):-1;
 const assigned=position!==-1;
 const voted=assigned?(bit(approve,position)?'approve':bit(reject,position)?'reject':null):null;
 const reviewerOpen=Boolean(s.funded&&!s.closed&&decision==='Pending'&&readLedger<=end);
 const state=!s.funded?'unfunded': decision==='Expired'?'refunded':
 (decision==='Approved'||decision==='Rejected')&&tranchePaid===disputed?'settled':
 Boolean(s.closed)?'closed':!shape.claimable?'claim-window-ended':decision==='Approved'?'approved':decision==='Rejected'?'rejected':
 readLedger>end?'window-ended':'held';
 return {id,asset,ledger:readLedger,end,claimEnd,index,disputed,fixedPaid,tranchePaid,trancheRefunded,remaining:disputed-tranchePaid-trancheRefunded,claimable:shape.claimable,decision,state,address,position,assigned,voted,
  allowed:assigned&&reviewerOpen&&!voted,reviewerOpen,approvals:count(approve),rejections:count(reject),cleared:length-1,
  paidRows:baselines.filter((_,i)=>bit(fixed,i)).length, recipient:p.recipients[index]};
}

function statusCopy(c){
 switch(c.state){
 case 'unfunded': return ['Awaiting sponsor funding','No money is held yet. Review opens once the committed pool is funded.'];
 case 'held': return ['Disputed award still held','Two reviewers must agree. A single vote does not move any money.'];
 case 'window-ended': return ['Review window ended','No more votes can be cast. The disputed amount stays held until the fixed sponsor refund runs.'];
 case 'claim-window-ended':return ['Claim window ended','No further claims are available. Unclaimed funds remain until the round is closed and returned to the sponsor.'];
 case 'approved':return ['Approved, payment not yet sent','The disputed recipient may collect the original award. The decision itself did not pay them.'];
 case 'rejected':return ['Rejected, redistribution in progress','Only the disputed amount can go to the cleared teams. Their fixed awards do not change.'];
 case 'settled':return c.decision==='Approved'?['Disputed award paid','The original recipient received the approved amount.']:['Disputed award redistributed','The cleared teams received the disputed amount as separate bonus payments.'];
 case 'refunded':return ['Disputed award refunded','The review ended without agreement. The disputed amount returned to the fixed sponsor address.'];
 default:return ['Claim window closed','The unclaimed portion returned to the fixed sponsor address. No additional claims are available.'];
 }
}

const titleFor=choice=>choice==='approve'?'Approve this award':'Reject this award';
const pastVote=choice=>choice==='approve'?'Approval':'Rejection';
const consequence=choice=>choice==='approve'?'If two reviewers approve, only the original recipient can collect this award.':'If two reviewers reject, only this award is shared among the cleared teams under the round’s locked policy.';
const explorer=(kind,value)=>'https://stellar.expert/explorer/testnet/'+kind+'/'+h(value);
const hidden=(name,value)=>'<input type="hidden" name="'+h(name)+'" value="'+h(value)+'">';

function page(title,body,{sample=false,customReviewPath}={}){
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+h(title)+' | RoundClose</title><link rel="stylesheet" href="/style.css"></head><body class="review-body"><a class="skip-link" href="#review-main">Skip to content</a><header class="review-header round-app-header"><a class="brand" href="/" aria-label="RoundClose payout board"><span class="mark" aria-hidden="true">R</span>RoundClose</a>'+navigation('reviewer',{customReviewPath})+'<span class="network">'+(sample?'Practice · no wallet':'Stellar Testnet')+'</span></header><main class="review-main" id="review-main">'+body+'</main><footer><span>RoundClose</span><span>'+(sample?'Simulated example. No ledger activity.':'Test assets only. Not USDC.')+'</span></footer></body></html>';
}

function renderReview(model,{address='',sample=false,phase='start',ballotProof=null,receipt=null,receiptHash='',expectedHash='',error='',errorField='',localOnly=false,customReviewPath}={}){
 const c=reviewerCase(model,address);
 const [statusTitle,statusDesc]=statusCopy(c);
 const custom=!sample&&isCustomReviewPath(customReviewPath)?customReviewPath:undefined;
 const route=sample?'/review/practice':custom||'/review';
 const heading=ballotProof?'Review your vote':c.assigned?'Review one disputed award':'Open your assigned dispute';
 const lead=ballotProof?'Check what you intend to authorize. This page never signs or sends a vote.':
  c.claimable?'Decide only the disputed award. The other teams can collect their fixed grants without waiting.':
  'Review the disputed award and its recorded status below.';
 const alert=error?'<div class="review-alert" role="alert" id="review-error">'+h(error)+'</div>':'';
 const pText=sample?'Practice scenario · no real transactions':'Reviewer desk · Testnet';
 const marker=c.state==='held'||c.state==='window-ended'?money(c.disputed)+' RCUSD still held':c.state==='approved'||c.state==='rejected'?money(c.remaining)+' RCUSD still to be collected':c.state==='settled'?money(c.tranchePaid)+' RCUSD paid from the disputed award':
 c.state==='claim-window-ended'?money(c.remaining)+' RCUSD remains unclaimed from the disputed award':
 c.state==='closed'?money(c.tranchePaid)+' RCUSD paid from the disputed award · '+money(c.trancheRefunded)+' RCUSD refunded to the sponsor':'';
 const status='<aside class="review-summary" aria-label="Current award status"><p class="review-kicker">CURRENT AWARD STATUS</p><h2>'+h(statusTitle)+'</h2><p>'+h(statusDesc)+'</p>'+(marker?'<p class="review-amount-marker">'+h(marker)+'</p>':'')+'<dl class="review-tally"><div><dt>Approve</dt><dd>'+c.approvals+'</dd></div><div><dt>Reject</dt><dd>'+c.rejections+'</dd></div></dl><p class="review-ledger">'+(sample?'Example ledger ':'Read at ledger ')+num(c.ledger)+' · Voting through '+num(c.end)+'</p></aside>';
 const caseInfo='<section class="review-case" aria-labelledby="case-label"><p class="review-kicker" id="case-label">ONE DISPUTED AWARD</p><p class="review-amount">'+money(c.disputed)+' <span>RCUSD</span></p><p>Recipient '+String(c.index+1).padStart(2,'0')+' · '+c.cleared+' cleared teams keep their fixed awards.</p><p class="review-protected">'+c.paidRows+' of '+c.cleared+' cleared payments recorded · '+money(c.fixedPaid)+' RCUSD in fixed payments</p></section>';
 const select=c.assigned?'':sample?'<form method="get" action="'+route+'"><button class="review-button" type="submit" name="case" value="assigned">Open the sample dispute</button></form>':
  '<form method="post" action="'+route+'/assignment" class="review-form"><label for="reviewer">Your assigned public wallet address</label><p class="review-help" id="address-help">Use the address your organizer assigned for this round. Opening a case does not authorize a vote. Never enter a secret key or recovery phrase.</p><input id="reviewer" name="reviewer" type="text" required maxlength="56" spellcheck="false" autocomplete="off" autocapitalize="characters" aria-describedby="address-help'+(errorField==='reviewer'?' review-error':'')+'"'+(errorField==='reviewer'?' aria-invalid="true"':'')+' placeholder="G…" value="'+h(account(address)?address:'')+'"><button class="review-button" type="submit">Open assigned dispute</button></form>';
 const choices=c.allowed&&!ballotProof&&!receipt?'<form class="review-form" method="post" action="'+route+'/prepare">'+hidden('reviewer',c.address)+hidden('round',c.id)+'<fieldset><legend>Your decision</legend><label class="review-choice"><input type="radio" name="vote" value="approve" required><span><strong>Approve this award</strong><small>'+h(consequence('approve'))+'</small></span></label><label class="review-choice"><input type="radio" name="vote" value="reject" required><span><strong>Reject this award</strong><small>'+h(consequence('reject'))+'</small></span></label></fieldset><button type="submit" class="review-button">Review exact vote</button></form>':'';
 const identity=c.assigned?'<p class="review-assignment">Assigned reviewer '+(c.position+1)+' <code title="'+h(c.address)+'">'+h(short(c.address))+'</code></p>':'';
 const noAction=c.assigned&&!c.allowed&&!ballotProof?'<p class="review-notice">'+h(c.voted?pastVote(c.voted)+(sample?' shown for this practice wallet. No vote was actually recorded.':' already recorded for this wallet. It cannot vote again.'):'No vote can be prepared in the current round state.')+'</p>':'';
 let exact='';
 if(ballotProof){
  const b=ballotProof;
  exact='<section class="review-exact" aria-labelledby="exact-title"><p class="review-kicker">'+(sample?'PRACTICE DECISION':'READY FOR YOUR WALLET REVIEW')+'</p><h2 id="exact-title">'+h(titleFor(b.choice))+'</h2><p>'+h(consequence(b.choice))+'</p><dl><div><dt>Network</dt><dd>Stellar Testnet</dd></div><div><dt>Amount under review</dt><dd>'+money(c.disputed)+' RCUSD</dd></div><div><dt>Wallet action</dt><dd><code>'+h(b.choice)+'(Address)</code></dd></div><div><dt>Reviewer wallet</dt><dd><code>'+h(c.address)+'</code></dd></div><div><dt>Round contract</dt><dd><code>'+h(c.id)+'</code></dd></div>'+
   (sample?'':'<div><dt>Vote fingerprint</dt><dd><code>'+h(b.hash)+'</code></dd></div><div><dt>Valid until (UTC)</dt><dd>'+h(b.expires.replace('T',' ').replace('.000Z',''))+'</dd></div><div><dt>Maximum fee</dt><dd>'+money(b.fee)+' test XLM</dd></div>')+'</dl>'+
   (sample?'<form method="get" action="/review/practice"><button type="submit" class="review-button" name="phase" value="'+h(b.choice)+'-held">Preview the result of one vote</button></form><p class="review-help">This creates no wallet request and records no vote.</p>':
   '<section class="review-handoff" aria-labelledby="wallet-steps"><h3 id="wallet-steps">Review in your Testnet wallet</h3><ol><li><strong>Open your wallet separately.</strong> Select Stellar Testnet and paste only the unsigned request below. Keep automatic submission off.</li><li><strong>Check the request before signing.</strong> Match the named action, reviewer wallet, round contract, fee and expiry above. If the wallet does not show enough to check the action, a value differs, or a warning is unclear, cancel. Do not sign from this page alone.</li><li><strong>Keep the fingerprint.</strong> Give the signed request privately to your organizer’s authorized submitter. They must independently match the exact fingerprint and reviewer signature before sending. Return here to check the receipt. Do not paste a signed request or secret into RoundClose.</li></ol><details class="review-export"><summary>Get the unsigned wallet request</summary><label for="unsigned-ballot">Unsigned transaction</label><textarea readonly id="unsigned-ballot" rows="4" spellcheck="false">'+h(b.unsigned)+'</textarea><p><a href="https://albedo.link/playground?section=tx" target="_blank" rel="noopener noreferrer">Open Albedo (external wallet) <span aria-hidden="true">↗</span></a> <span class="review-help">Select Testnet yourself. RoundClose sends nothing to the wallet.</span></p><p class="review-help">In Albedo, use <strong>Show extended transaction info</strong> to check the expiry and copy the full transaction hash for comparison with the fingerprint above.</p></details></section>')+
   '<form method="'+(sample?'get':'post')+'" action="'+(sample?route:route+'/assignment')+'">'+(sample?'<button class="review-text-button" type="submit" name="case" value="assigned">Choose a different decision</button>':hidden('reviewer',c.address)+'<button class="review-text-button" type="submit">Reopen this case</button>')+'</form></section>';
 }
 const result=receipt?'<div class="review-receipt-result" role="status"><h3>'+h(receipt.title)+'</h3><p>'+h(receipt.detail)+'</p>'+(receipt.status==='confirmed'?'<p><a href="'+explorer('tx',receipt.hash)+'" rel="noreferrer">Verify the Testnet receipt <span aria-hidden="true">↗</span></a></p>':'')+'</div>':'';
 const expected=ballotProof?.hash||expectedHash;
 const lookup=sample?'':c.assigned?'<section class="review-receipts" aria-labelledby="receipt-title"><h2 id="receipt-title">Check a submitted vote</h2><p>'+ (expected?'After your authorized submitter sends this vote, check the exact transaction below.':'Have the Testnet transaction hash? Check that it recorded a vote for this wallet and this dispute.')+'</p>'+result+
  '<form method="post" action="'+route+'/receipt" class="review-form">'+hidden('reviewer',c.address)+hidden('round',c.id)+(expected?hidden('expected_hash',expected):'')+'<label for="receipt">Testnet transaction hash</label><input id="receipt" name="hash" type="text" required pattern="[0-9A-Fa-f]{64}" maxlength="64" spellcheck="false" autocomplete="off" value="'+h(expected||receiptHash)+'"'+(expected?' readonly':'')+(errorField==='receipt'?' aria-invalid="true" aria-describedby="review-error"':'')+'><button type="submit" class="review-button review-secondary">Check receipt</button></form></section>':'';
 const scenarios=sample&&phase!=='start'?'<section class="review-scenarios"><h2>What happens after a vote?</h2><p>In this practice scenario you can inspect each outcome without signing or moving money.</p><nav aria-label="Example settlement states"><a href="/review/practice?phase=reject-held">One vote · still held</a><a href="/review/practice?phase=rejected">Two rejects · transfer pending</a><a href="/review/practice?phase=settled">Redistribution complete</a></nav></section>':'';
 const foot=sample?(localOnly?'<a href="/">Back to the practice payout board</a>':'<a href="/review">Return to the Testnet reviewer desk</a>'):'<a href="/review/practice">Try a sample dispute without a wallet</a>';
 return page(heading,'<p class="review-kicker">'+h(pText)+'</p><h1>'+h(heading)+'</h1><p class="review-intro">'+h(lead)+'</p>'+alert+'<div class="review-layout"><div class="review-primary">'+caseInfo+identity+select+choices+noAction+exact+'</div>'+status+'</div>'+lookup+scenarios+'<div class="review-end">'+foot+(!sample?'<a href="'+explorer('contract',c.id)+'" rel="noreferrer">View round on Stellar Testnet</a>':'')+'</div>',{sample,customReviewPath:custom});
}

function renderReviewUnavailable(sampleLink=true){
 return page('Round state unavailable','<p class="review-kicker">Reviewer desk · Testnet</p><h1>Round state unavailable</h1><p class="review-intro">Stellar Testnet could not confirm the current state. No vote was prepared or sent.</p><div class="review-end"><a href="/review">Check again</a>'+(sampleLink?'<a href="/review/practice">Try a sample dispute without a wallet</a>':'')+'</div>');
}

function renderCustomReviewUnavailable(customReviewPath){
 return page('Custom round unavailable','<p class="review-kicker">Custom reviewer desk · Testnet</p><h1>Custom round unavailable</h1><p class="review-intro">This local link expired or RoundClose could not recheck both receipts and current state. No other round was opened. No vote was prepared or sent.</p><div class="review-end"><a href="/organizer#testnet-handoff">Reopen the saved organizer handoff and check both receipts again</a></div>',{customReviewPath});
}
module.exports={reviewerCase,statusCopy,renderReview,renderReviewUnavailable,renderCustomReviewUnavailable,account,ballot};
