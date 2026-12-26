'use strict';
// A no-wallet local lifecycle model. Planning and accounting use the original
// validated project functions; the contract, not this practice, is authoritative.
const {sample,inspectDraft,plannerInput,reopenDraft,DRAFT_LIMIT}=require('./operator-model.cjs');
const {accounting}=require('./round-accounting.cjs');
const {randomBytes,createHash}=require('node:crypto');
const copy=x=>structuredClone(x), bit=i=>1<<i, has=(mask,i)=>Boolean(mask&bit(i)),
      count=n=>n.toString(2).replace(/0/g,'').length;
const addresses=sample.csv.split('\n').slice(1,4).map(row=>row.split(',')[1]);
const DEFAULT=Object.freeze({title:'Builder awards',cap:'700',a:'600',b:'100',c:'200',held:'2'});
const names=['Studio North','Open Workshop','Field Lab'];
const error=msg=>{throw new Error(msg)};
const CUSTOM_FIELDS=Object.freeze(Object.keys(sample));
const MANIFEST_SCHEMA='roundclose/practice-manifest/v1';
const MANIFEST_SCOPE='LOCAL PRACTICE ONLY - NO FUNDING SIGNING OR ONCHAIN AUTHORITY';
const exactKeys=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function buildCustomDraft(fields){
 if(!exactKeys(fields,CUSTOM_FIELDS)||CUSTOM_FIELDS.some(k=>typeof fields[k]!=='string'))error('Use all exact planning fields.');
 const checked=inspectDraft(fields);
 if(!checked.preview)error(checked.errors.map(x=>x.message).join(' '));
 const q=checked.preview;
 // Practice must be able to represent the first ledger strictly after close.
 if(q.policy.claim_end===4294967295)error('Claim cutoff must leave at least one later practice ledger.');
 const s={id:randomBytes(16).toString('hex'),draft:checked.data,fields:checked.data,title:q.title,
   policy:q.policy,state:{funded:false,decision:'Pending',approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n,closed:false,tranche_expired:false},
   grants:q.grants.map(g=>({name:g.name,address:g.address})),bonuses:q.grants.map(x=>x.bonus),pool:q.total,ledger:Number(checked.data.now),events:[]};
 accounting(s);return s;
}
function exportPracticeManifest(m){
 const draft=plannerInput(m.fields);
 if(!draft||digest(inspectDraft(draft.fields).preview.policy)!==digest(m.policy))error('Practice plan integrity unavailable.');
 return {schema:MANIFEST_SCHEMA,scope:MANIFEST_SCOPE,policySha256:digest(m.policy),draftSha256:digest(draft),draft};
}
// Import exact saved JSON (whitespace outside strings may differ). Comparing
// compact source with reserialization rejects duplicate or hidden fields and
// alternate escaped spellings instead of silently normalizing them.
function compactSource(raw){
 let out='',quoted=false,escape=false;
 for(const ch of raw){
  if(quoted){out+=ch;if(escape)escape=false;else if(ch==='\\')escape=true;else if(ch==='"')quoted=false;}
  else if(ch==='"'){out+=ch;quoted=true;}else if(!/^[\x20\t\r\n]$/.test(ch))out+=ch;
 }
 return out;
}
function importPracticeManifest(raw){
 const fail=()=>error('Invalid practice manifest. Paste the exact saved RoundClose manifest, not wallet or transaction data.');
 if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>DRAFT_LIMIT+1024)fail();
 let m;try{m=JSON.parse(raw);}catch{fail();}
 if(compactSource(raw)!==JSON.stringify(m)||!exactKeys(m,['schema','scope','policySha256','draftSha256','draft'])||m.schema!==MANIFEST_SCHEMA||m.scope!==MANIFEST_SCOPE||typeof m.policySha256!=='string'||! /^[a-f0-9]{64}$/.test(m.policySha256)||! /^[a-f0-9]{64}$/.test(m.draftSha256)||digest(m.draft)!==m.draftSha256)fail();
 const reopened=reopenDraft(JSON.stringify(m.draft));
 if(!reopened.preview||digest(reopened.preview.policy)!==m.policySha256)fail();
 return buildCustomDraft(reopened.data);
}
function buildDraft(fields=DEFAULT){
 const f={}; for(const k of Object.keys(DEFAULT)){if(typeof fields[k]!=='string'||fields[k].length>80)error('Enter valid draft fields.');f[k]=fields[k].trim();}
 if(!['0','1','2'].includes(f.held))error('Hold exactly one award.');
 const csv=['name,address,amount,lane',...['a','b','c'].map((k,i)=>[names[i],addresses[i],f[k],String(i)===f.held?'hold':'clear'].join(','))].join('\n');
 return buildCustomDraft({...sample,title:f.title,cap:f.cap,csv,now:'100',decision:'110',claim:'120'});
}
function reduce(source,action,index){
 const m=copy(source),p=m.policy,s=m.state;
 const i=index===undefined?-1:Number(index);
 const validRow=Number.isInteger(i)&&i>=0&&i<p.baseline.length;
 const row=validRow?m.grants[i].name:'';
 const before=accounting(m);
 const event=(message,amount=0n)=>m.events.push({ledger:m.ledger,action,message,amount});
 if(!s.funded&&action!=='fund')error('Fund the committed practice round first.');
 if(s.closed)error('This round is closed. Start a new practice round.');
 if(action==='fund'){
  if(s.funded||m.ledger>p.decision_end)error('The practice round is already funded or past the funding window.');
  s.funded=true;event('Sponsor locked the exact pool',m.pool);
 }else if(action==='claim-base'){
  if(!validRow||i===p.dispute||has(s.base_paid,i)||!before.claimable)error('This clear award is not claimable.');
  s.base_paid|=bit(i);let a=BigInt(p.baseline[i]);s.total_paid+=a;event(row+' collected the clear award',a);
 }else if(action==='approve'||action==='reject'){
  if(!Number.isInteger(i)||i<0||i>2||has(s.approvals|s.rejections,i)||!before.pending||m.ledger>p.decision_end)error('That reviewer cannot cast this vote.');
  const key=action==='approve'?'approvals':'rejections';s[key]|=bit(i);
  event('Reviewer '+String.fromCharCode(65+i)+' voted '+action);
  if(count(s[key])===2){s.decision=action==='approve'?'Approved':'Rejected';event('Two matching votes: '+s.decision+' (no payment yet)');}
 }else if(action==='claim-tranche'){
  const amount=validRow&&before.claimable&&!has(s.tranche_paid,i)?before.approved&&i===p.dispute?before.held:before.rejected&&i!==p.dispute?before.bonus[i]:0n:0n;
  if(amount<=0n)error('That held or bonus payment is not claimable.');
  s.tranche_paid|=bit(i);s.total_paid+=amount;event(row+' collected '+(before.approved?'the held award':'the precommitted bonus'),amount);
 }else if(action==='decision-passed'||action==='claim-passed'){
  const next=(action==='decision-passed'?p.decision_end:p.claim_end)+1;
  if(m.ledger>=next)error('The practice clock has already reached this cutoff.');
  m.ledger=next;event(action==='decision-passed'?'Practice clock passed review cutoff':'Practice clock passed claim cutoff');
 }else if(action==='expire'){
  if(!before.pending||m.ledger<=p.decision_end)error('The unresolved held award can return only after the decision cutoff.');
  s.decision='Expired';s.tranche_expired=true;s.total_refunded=before.held;event('Unresolved held award returned to sponsor',before.held);
 }else if(action==='close'){
  if(m.ledger<=p.claim_end)error('Close is unavailable until the claim cutoff.');
  if(before.pending){s.decision='Expired';s.tranche_expired=true;}
  s.closed=true;s.total_refunded+=before.remaining;event('Closed: remaining committed funds returned to sponsor',before.remaining);
 }else error('Unknown practice action.');
 accounting(m);return m;
}
module.exports={DEFAULT,names,CUSTOM_FIELDS,buildDraft,buildCustomDraft,exportPracticeManifest,importPracticeManifest,reduce,accounting,has,count};
