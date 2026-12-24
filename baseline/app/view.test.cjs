'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {render}=require('./view.cjs');
const {practice}=require('./reviewer-practice.cjs');
const base=[500000,500000,500000,498793,454800,449183,428566,406386,246461,185016,164525,149264,141469,131288,128684,115565].map(x=>BigInt(x)*100n);
function fixture(){
 return {id:'TEST-ONLY',roundName:'A',ledger:72,pool:500000000n,bonuses:[0n,0n,0n,120700n,2230665n,2203115n,2101994n,1993208n,1208821n,907451n,806948n,732097n,0n,643930n,631158n,566813n],asset:{issuer:'TEST-ISSUER'},
  receipts:[],policy:{decision_end:80,claim_end:100,dispute:12,baseline:base,recipients:base.map((_,i)=>'TEST-RECIPIENT-'+i)},
  state:{funded:true,decision:['Pending'],approvals:0,rejections:0,total_refunded:0n,total_paid:485853100n,
   base_paid:61439,tranche_paid:0,closed:false}};
}
test('read-only dashboard renders all 15 fixed rows, facing one disputed grant',()=>{
 const x=render(fixture());
 assert.match(x, /15 cleared teams paid\./);
 assert.match(x, /48\.58531 <small>RCUSD/);
 assert.match(x, /1\.41469 <small>RCUSD/);
 assert.equal((x.match(/scope="row"/g)||[]).length,15);
 assert.match(x, /test-only RCUSD|Test-only RCUSD/);
 assert.match(x, /not USDC/);
 assert.doesNotMatch(x, /<script|<form/);
});
test('unfunded pool is planned and zero is reported in escrow',()=>{
 const v=practice('start',true).model;Object.assign(v.state,{funded:false,base_paid:0,total_paid:0n});
 const page=render(v);
 assert.match(page,/Round awaiting funding/);
 assert.match(page,/>0 RCUSD in escrow</);
 assert.match(page,/Planned funding: 28 RCUSD/);
 assert.doesNotMatch(page,/28 RCUSD in escrow|Claimable|could collect/);
});
test('closed rejected round separates 1.2 actually paid and 1.8 actually refunded',()=>{
 const v=practice('rejected',true).model; Object.assign(v.state,{closed:true,tranche_paid:1,total_paid:262000000n,total_refunded:18000000n});v.ledger=161;
 const page=render(v);assert.match(page,/1\.2 RCUSD redistributed; 1\.8 RCUSD refunded to the sponsor at close/);
 assert.match(page,/>0 RCUSD in escrow</);assert.match(page,/26\.2 RCUSD paid · 1\.8 RCUSD refunded/);
 assert.doesNotMatch(page,/3 RCUSD redistributed|claimable/i);
 v.state.total_refunded=17000000n;
 assert.throws(()=>render(v),/accounting could not be verified/);
});
test('claim cutoff is inclusive, with approved and rejected uncollected amounts not reported as claimable or paid after it',()=>{
 const a=practice('start',true).model;Object.assign(a.state,{decision:['Approved'],approvals:3});a.ledger=a.policy.claim_end;
 assert.match(render(a),/The original recipient can collect this award/);
 a.ledger++;
 assert.doesNotMatch(render(a),/original recipient can collect|RCUSD was refunded/);
 assert.match(render(a),/claim cutoff passed/);
 Object.assign(a.state,{closed:true,total_refunded:30000000n});
 assert.match(render(a),/3 RCUSD was refunded to the sponsor at close/);
 assert.doesNotMatch(render(a),/original recipient can collect|No payment has been recorded/);
 Object.assign(a.state,{total_paid:280000000n,tranche_paid:8,total_refunded:0n});
 assert.match(render(a),/3 RCUSD was paid to the original recipient/);
 const r=practice('rejected',true).model;r.ledger=r.policy.claim_end;
 assert.match(render(r),/remains claimable/);
 r.ledger++;assert.match(render(r),/remained unclaimed at the claim cutoff/);
 assert.doesNotMatch(render(r),/claimable|refunded to the sponsor at close/i);
});
test('closed partial disputed refund excludes refunds from any unpaid fixed awards',()=>{
 const v=practice('rejected',true).model; v.ledger=161;
 Object.assign(v.state,{closed:true,base_paid:3,tranche_paid:1,total_paid:192000000n,total_refunded:88000000n});
 const page=render(v);
 assert.match(page,/1\.2 RCUSD redistributed; 1\.8 RCUSD refunded to the sponsor at close/);
 assert.match(page,/19\.2 RCUSD paid · 8\.8 RCUSD refunded/);
});
test('future addresses are display text not markup',()=>{
 const v=fixture();v.policy.recipients[0]='ABCD" onmouseover="<HIDDEN>';
 const x=render(v);
 assert.match(x,/ABCD&quot; onmouseover=&quot;&lt;HIDDEN&gt;/);
 assert.doesNotMatch(x,/onmouseover="/);
});
test('only well-formed successful proof receipt links and positive integer ledgers are displayed',()=>{
 const v=fixture();
 const valid={status:'SUCCESS',hash:'a'.repeat(64),ledger:71,label:'fund A'};
 v.receipts=[valid,{...valid,ledger:'unknown ledger',label:'Unverified fictional receipt'},
  {...valid,hash:'not-a-transaction',label:'Invalid hash'},{...valid,status:'FAILED',label:'Failed receipt'},
  {...valid,ledger:0,label:'Invalid ledger'}];
 const page=render(v);
 assert.match(page,new RegExp('transactions/'+valid.hash));
 assert.match(page,/>Archived funding receipt<\/a><span>71<\/span>/);
 assert.doesNotMatch(page,/Unverified fictional receipt|unknown ledger|Invalid hash|Failed receipt|Invalid ledger/);
 assert.equal((page.match(/horizon-testnet\.stellar\.org\/transactions\//g)||[]).length,1);
});
