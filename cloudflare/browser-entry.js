'use strict';
(function(){
const sdk=globalThis.StellarSdk, model=RC_REQUIRE('./product-model.cjs'),view=RC_REQUIRE('./product-view.cjs'),reader=RC_REQUIRE('./public-native-round-readonly.cjs'),round='CC7HYETPFLOEH7ARD46Q2CVXA6YLFHSXM4UHED53ISKCAVFBV6QSBR7Q';
const q=(s)=>document.querySelector(s),main=q('#main'), current=location.pathname.replace(/\/$/,'');
function decorate(html){return view.inspectorNav(html,false,true).replace('Private preview','Public Testnet').replace('Local practice is not a transaction.','Practice is not a transaction.');}
function swap(html){const doc=new DOMParser().parseFromString(decorate(html),'text/html');main.replaceChildren(...doc.querySelector('#main').childNodes);}
function fail(msg){const el=q('#browser-notice');if(el)el.textContent=msg;}
if(current==='/workspace'){
 let m=model.buildDraft(),notice='Browser-local practice. Refresh starts a new fictional round; save the manifest if needed.',failure=false;
 const render=()=>swap(view.workspace(m,'browser-local-no-token',notice,failure));
 function submit(e){if(!(e.target instanceof HTMLFormElement)||e.target.getAttribute('action')!=='/workspace')return;e.preventDefault();const f=Object.fromEntries(new FormData(e.target,e.submitter)),keys=Object.keys(f).sort().join(','),exact=k=>keys===k.sort().join(',');
 try{
  if(f.csrf!=='browser-local-no-token')throw Error('Invalid browser-local form.');
  if(f.action==='plan-custom'){if(!exact(['action','csrf',...model.CUSTOM_FIELDS])||m.state.funded)throw Error('The locked practice policy cannot be modified.');m=model.buildCustomDraft(Object.fromEntries(model.CUSTOM_FIELDS.map(k=>[k,f[k]])));notice='Draft validated in this browser. No funding or ledger action occurred.';}
  else if(f.action==='import-manifest'){if(!exact(['action','csrf','manifest'])||m.state.funded)throw Error('Start a new practice round before importing.');m=model.importPracticeManifest(f.manifest);notice='Manifest validated. Reopened as a new browser-local practice draft.';}
  else if(f.action==='reset'){if(!exact(['action','csrf']))throw Error('Invalid reset.');m=model.buildDraft();notice='A new fictional draft is ready.';}
  else{const indexed=['approve','reject','claim-base','claim-tranche'].includes(f.action);if(!exact(indexed?['csrf','action','index']:['csrf','action'])||(indexed&&!/^(?:[0-9]|1[0-5])$/.test(f.index)))throw Error('Invalid practice action.');m=model.reduce(m,f.action,indexed?f.index:undefined);notice=m.events.at(-1).message+'. Practice only.';}
  failure=false;
 }catch(x){notice=x.message||'Practice action denied.';failure=true;}render();
 }
 document.addEventListener('submit',submit);render();
}
if(current==='/inspect'){
 let busy=false,last=-Infinity;
 const form=q('#native-read-form'),button=q('#native-read-button'),message=q('#browser-notice'),out=q('#browser-state');
 function result(x){if(!x||x.schema!=='roundclose/read-only-state/v1'||x.network!=='Stellar Testnet'||x.receiptProvenanceVerified!==false||x.maySign!==false||x.maySend!==false||x.mayAdvance!==false)throw Error('STATE');
 const fmt=RC_REQUIRE('./product-evidence.cjs').format,box=document.createElement('section');box.className='panel proof-panel';box.setAttribute('aria-label','Observed state');
 const title=document.createElement('h2');title.textContent='Observed round state · '+x.state+(x.closed?' · Closed':' · Not closed');box.append(title);
 const p=document.createElement('p');p.textContent='Ledger '+x.ledger.toLocaleString('en-US')+' · '+x.closedAt;box.append(p);
 const dl=document.createElement('dl');dl.className='proof-stats';for(const [label,value] of [[x.funded?'Committed pool':'Planned pool (not funded)',x.committedPool],['Paid',x.paid],['Refunded',x.refunded],['Remaining',x.remaining],['Native balance',x.nativeBalance]]){const div=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value===null?'Not returned':fmt(value)+' test XLM';div.append(dt,dd);dl.append(div);}box.append(dl);
 for(const [label,value] of [['Round contract',x.round],['Matched ledger header',x.hash]]){const p=document.createElement('p'),b=document.createElement('strong'),c=document.createElement('code');p.className='contract';b.textContent=label;c.textContent=value;p.append(b,c);box.append(p);}
 const caveat=document.createElement('p');caveat.className='subtle';caveat.textContent='Provider-reported atomic state with matching canonical ledger header. Not cryptographic inclusion proof, individual receipt provenance or a permission to claim.';box.append(caveat);out.replaceChildren(box);
 }
 form.addEventListener('submit',async e=>{e.preventDefault();out.replaceChildren();message.textContent='';const input=q('#round').value;try{reader.keys(input);}catch{message.textContent='Use an exact canonical native-XLM RoundClose contract address.';return;}if(busy||performance.now()-last<30000){message.textContent='Wait 30 seconds before another manual read in this tab.';return;}busy=true;last=performance.now();button.disabled=true;message.textContent='Reading public Testnet state from the official providers…';try{const x=await reader.open(input);if(x.round!==input)throw Error('IDENTITY');result(x);message.textContent='Current provider response reconciled.';}catch{message.textContent='Round state unavailable, wrong contract, or stale/unreconciled data. No current result and no write occurred. Recorded receipt evidence remains available.';}finally{busy=false;button.disabled=false;}});
 button.disabled=false;
}
})();
