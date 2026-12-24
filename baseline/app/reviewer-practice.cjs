'use strict';
const {StrKey}=require('@stellar/stellar-sdk');
const address=i=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,i));
const who=[1,2,3].map(address);
const phases=new Set(['start','reject-held','approve-held','rejected','settled']);
function practice(value='start',assigned=false){
 const phase=phases.has(value)?value:'start';
 const decision=phase==='rejected'||phase==='settled'?'Rejected':'Pending';
 const fixed=[100000000n,80000000n,70000000n,30000000n];
 const bonus=[12000000n,9600000n,8400000n,0n];
 const rejections=decision==='Rejected'?3:phase==='reject-held'?1:0;
 const approvals=phase==='approve-held'?1:0;
 const state={funded:true,decision:[decision],approvals,rejections,base_paid:7,tranche_paid:phase==='settled'?7:0,
  total_paid:phase==='settled'?280000000n:250000000n,total_refunded:0n,closed:false};
 const model={id:StrKey.encodeContract(Buffer.alloc(32,99)),asset:{issuer:address(77)},ledger:phase==='start'?101:phase==='settled'?104:102,
  policy:{reviewers:who,dispute:3,baseline:fixed,recipients:[10,11,12,13].map(address),decision_end:120,claim_end:160},
  state,bonuses:bonus,pool:280000000n,receipts:[]};
 return {model,address:phase!=='start'||assigned?who[0]:'',phase};
}
module.exports={practice};
