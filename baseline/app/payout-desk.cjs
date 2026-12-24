'use strict';
const {accounting}=require('./round-accounting.cjs');
const {payoutOperation}=require('./payout-proof.cjs');
const {renderCloseCard}=require('./close-desk.cjs');
const replace={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const h=value=>String(value??'').replace(/[&<>"']/g,c=>replace[c]);
const money=x=>{
 const n=BigInt(x), fractional=String(n%10000000n).padStart(7,'0').replace(/0+$/,'');
 return String(n/10000000n)+(fractional?'.'+fractional:'');
};
const title=(method,i)=>method==='expire_dispute'?'Unresolved award refund':
 (method==='claim_base'?'Fixed payment':'Payment from the disputed award')+' · Recipient '+(i+1);
function choices(m){
 const a=accounting(m),rows=[];
 const push=(method,index,amount)=>rows.push({method,index,amount});
 for(let i=0;i<a.base.length;i++){
  if(i!==a.contested)push('claim_base',i,a.base[i]);
  if(a.approved&&i===a.contested)push('claim_tranche',i,a.held);
  if(a.rejected&&i!==a.contested&&a.bonus[i])push('claim_tranche',i,a.bonus[i]);
 }
 if(a.expired||a.pending&&m.ledger>m.policy.decision_end&&m.ledger<=m.policy.claim_end)push('expire_dispute',undefined,a.held);
 return rows;
}
function parseChoice(method,index){
 if(method==='expire_dispute'&&index==='')return {method,index:undefined};
 if(!['claim_base','claim_tranche'].includes(method)||!/^(0|[1-9]|1[0-5])$/.test(index??''))
  throw Error('Choose a payment or refund shown for this round');
 return {method,index:Number(index)};
}
function renderPayout(m,path,{notice,proof,checked,closeProof,closeReceipt,closeHashes}={}){
 const a=accounting(m), safePath=/^\/payouts\/round\/[a-f0-9]{32}$/.test(path)?path:undefined;
 if(!safePath)throw Error('No exact payout desk');
 const common=(x)=>'<input type="hidden" name="method" value="'+h(x.method)+'">'+
  '<input type="hidden" name="index" value="'+h(x.index)+'">';
 const rows=choices(m).map((x,i)=>{
  const historicalExpiry=x.method==='expire_dispute'&&m.state.closed;
  if(historicalExpiry&&closeReceipt?.priorExpiry==='not-needed')return '';
  const label=historicalExpiry?'Check a separate earlier expiry receipt':title(x.method,x.index);
  const destination=x.method==='expire_dispute'?m.policy.sponsor:m.policy.recipients[x.index];
  let plan;try{plan=payoutOperation(m,x.method,x.index);}catch{}
  return '<section class="proof"><h2>'+h(label)+'</h2>'+
   (historicalExpiry?'<p>Closed status alone does not prove a separate expiry transfer. Verify this only if you have the earlier expiry transaction hash.</p>':
    '<p>'+money(x.amount)+' test RCUSD → <code>'+h(destination)+'</code></p>')+
   (plan?'<form method="post" action="'+safePath+'/prepare">'+common(x)+'<label for="payout-source-'+i+'">Recipient or relay public Testnet address</label> '+
   '<input id="payout-source-'+i+'" name="source" type="text" maxlength="56" required> <button class="payout-preview" type="submit">Preview unsigned payment or refund</button></form>':'<p>Not available to prepare in this state.</p>')+
   '<details><summary>Check an existing receipt</summary><form method="post" action="'+safePath+'/receipt">'+common(x)+
   '<label for="payout-hash-'+i+'">Testnet transaction hash</label> <input id="payout-hash-'+i+'" name="hash" type="text" maxlength="64" required>'+
   ' <button type="submit">Verify receipt</button></form></details></section>';
 }).join('');
 const link='<a href="/review/round/'+safePath.split('/').at(-1)+'">Review this exact round</a>';
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><title>Custom round payouts | RoundClose</title><body><main>'+
  '<p><a href="/organizer">Organizer worksheet</a> · '+link+'</p><h1>Custom round payouts</h1><p>Stellar Testnet only. RCUSD has no real value. This page does not connect to a wallet, sign or send. Any later signing and submission are separate.</p>'+
  '<p class="payout-contract-id">Round <code>'+h(m.id)+'</code> · ledger '+h(m.ledger)+'</p>'+
  '<p>Decision: <strong>'+h(a.status)+'</strong>. A vote is not a payment.</p>'+
  (a.pending?'<p>'+money(a.held)+' test RCUSD stays held for recipient '+(a.contested+1)+' while cleared awards stay separate.</p>':'' )+
  '<p id="round-totals">'+money(a.total)+' funded · '+money(a.paid)+' paid · '+money(a.refunded)+' refunded · '+money(a.remaining)+' remaining (test RCUSD)</p>'+
  (notice?'<p role="status">'+h(notice)+'</p>':'')+
  (proof?'<section class="proof" id="unsigned-result"><h2>Unsigned transaction only</h2><p>'+h(title(proof.method,proof.index))+': '+money(proof.amount)+' test RCUSD → <code>'+h(proof.destination)+'</code></p>'+
   '<p>Source <code>'+h(proof.source)+'</code> · fee '+money(proof.fee)+' test XLM · expires '+h(proof.expires)+'</p>'+
   '<p>Only use an independently trusted Stellar Testnet wallet tool that can display the exact action, source and fee. Never paste a recovery phrase or secret key. Nothing was sent.</p>'+
   '<label for="payout-envelope">Unsigned Testnet envelope</label><textarea id="payout-envelope" rows="5" readonly spellcheck="false">'+h(proof.unsigned)+'</textarea><p>Prepared transaction hash: <code>'+h(proof.hash)+'</code></p></section>':'')+
  (checked?'<section class="proof" id="receipt-result"><h2>Exact payout or refund receipt verified</h2><p>'+h(checked.method==='expire_dispute'?'Verified dispute expiry refund':title(checked.method,checked.index))+': '+money(checked.amount)+' test RCUSD → <code>'+h(checked.destination)+'</code></p>'+
   '<p><a href="https://horizon-testnet.stellar.org/transactions/'+h(checked.hash)+'">View Testnet receipt</a> · ledger '+h(checked.ledger)+'</p></section>':'')+
  (m.ledger>m.policy.claim_end?renderCloseCard(m,a,safePath,{closeProof,closeReceipt,closeHashes})+rows:
   rows+renderCloseCard(m,a,safePath,{closeProof,closeReceipt,closeHashes}))+'<p>The totals show current contract accounting, not a promise of funds outside this round.</p></main></body></html>';
}
const unavailable=()=> '<!doctype html><html lang="en"><meta charset="utf-8"><title>Custom payouts unavailable | RoundClose</title><body><main><h1>Custom payouts unavailable</h1><p>This exact funded round could not be rechecked. No payout prepared and no default round substituted.</p><a href="/organizer">Reopen the saved organizer handoff</a></main></body></html>';
module.exports={parseChoice,renderPayout,unavailable};
