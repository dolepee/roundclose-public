'use strict';

const sum=l=>l.reduce((a,b)=>a+BigInt(b),0n);
const has=(mask,i)=>Boolean(mask&(1<<i));
const count=bits=>Number(bits).toString(2).replace(/0/g,'').length;

function accounting(m){
 const {policy:p,state:s,bonuses,pool,ledger}=m;
 const invalid=()=>{throw Error('Round accounting could not be verified');};
 const units=x=>{
  if(!(typeof x==='bigint'||(typeof x==='string'&&/^\d{1,20}$/.test(x))))invalid();
  const n=BigInt(x);
  if(n<0n||n>18446744073709551615n)invalid();
  return n;
 };
 const integer=(x,lo,hi)=>Number.isInteger(x)&&x>=lo&&x<=hi;
 const status=Array.isArray(s?.decision)?s.decision[0]:s?.decision;
 const length=p?.baseline?.length, contested=p?.dispute, limit=2**length-1;
 if(!integer(length,2,16)||!integer(contested,0,length-1)||p.recipients?.length!==length||bonuses?.length!==length||
    !integer(ledger,1,4294967295)||!integer(p.decision_end,1,4294967295)||!integer(p.claim_end,p.decision_end+1,4294967295)||
    !['Pending','Approved','Rejected','Expired'].includes(status)||
    typeof s.funded!=='boolean'||typeof s.closed!=='boolean'||
    !integer(s.base_paid,0,limit)||!integer(s.tranche_paid,0,limit)||
    !integer(s.approvals,0,7)||!integer(s.rejections,0,7)||count(s.approvals)>2||count(s.rejections)>2||
    (s.approvals&s.rejections)||has(s.base_paid,contested))invalid();
 const base=p.baseline.map(units), bonus=bonuses.map(units);
 const total=units(pool), paid=units(s.total_paid), refunded=units(s.total_refunded), held=base[contested];
 const pending=status==='Pending', approved=status==='Approved', rejected=status==='Rejected', expired=status==='Expired';
 if(base.some(x=>x===0n)||sum(base)!==total||bonus[contested]!==0n||sum(bonus)!==held||
    approved!==(count(s.approvals)===2)||rejected!==(count(s.rejections)===2)||
    ((pending||expired)&&s.tranche_paid!==0)||(approved&&(s.tranche_paid&~(1<<contested)))||
    (rejected&&(has(s.tranche_paid,contested)||bonus.some((x,i)=>x===0n&&has(s.tranche_paid,i))))||
    (!s.funded&&(!pending||s.closed||s.base_paid||s.approvals||s.rejections||refunded!==0n))||
    (s.closed&&(pending||ledger<=p.claim_end||paid+refunded!==total))||(expired&&ledger<=p.decision_end)||(!s.closed&&refunded!==(expired?held:0n))||
    paid+refunded>total)invalid();
 const paidBase=base.reduce((n,x,i)=>n+(has(s.base_paid,i)?x:0n),0n);
 const paidTranche=approved?(has(s.tranche_paid,contested)?held:0n):
  rejected?bonus.reduce((n,x,i)=>n+(has(s.tranche_paid,i)?x:0n),0n):0n;
 if(paid!==paidBase+paidTranche||paidTranche>held)invalid();
 const refundedTranche=s.closed?refunded-(total-held-paidBase):expired?refunded:0n;
 if(refundedTranche<0n||paidTranche+refundedTranche>held||
    (s.closed&&paidTranche+refundedTranche!==held))invalid();
 return {base,bonus,contested,status,pending,approved,rejected,expired,total,paid,refunded,held,paidTranche,refundedTranche,
  remaining:s.funded?total-paid-refunded:0n,claimable:s.funded&&!s.closed&&ledger<=p.claim_end};
}
module.exports={accounting};
