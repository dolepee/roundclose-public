'use strict';
(()=>{
 const $=id=>document.getElementById(id),root=$('main');if(!root)return;
 const cfg=JSON.parse(root.dataset.config),fd=cfg.fixture;
 let account=null,quote=null,signed=null,busy=false,failedHash=null;
 const set=(id,text)=>{$(id).textContent=text;};
 const fail=m=>{throw Error(m)};
 const fmt=v=>{const n=BigInt(v),frac=String(n%10000000n).padStart(7,'0').replace(/0+$/,'');return String(n/10000000n)+(frac?'.'+frac:'')+' test XLM';};
 const capUnits=id=>{const v=$(id).value.trim();if(!/^(0|[1-9][0-9]{0,4})(?:\.[0-9]{1,7})?$/.test(v))fail('Enter a positive fee cap in test XLM.');const [w,f='']=v.split('.');const n=BigInt(w)*10000000n+BigInt(f.padEnd(7,'0'));if(n<=0n)fail('Fee cap must be positive.');return String(n);};
 async function api(name,data){const r=await fetch('/api/'+name,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','X-RoundClose-CSRF':cfg.csrf},body:JSON.stringify(data)});if(!r.ok)fail('Exact request did not verify. Check the wallet, current round or original hash.');return r.json();}
 const mockWallet={
  isConnected:async()=>({isConnected:true}),
  getNetwork:()=>api('fixture-wallet',{action:'network'}),
  requestAccess:()=>api('fixture-wallet',{action:'select',index:Number($('fixture-account').value)}),
  getAddress:()=>api('fixture-wallet',{action:'account'}),
  signMessage:async(message,opt)=>{const r=await api('fixture-wallet',{action:'login',message,address:opt.address});return {signedMessage:r.signature,signerAddress:r.signerAddress};},
  signTransaction:(x,opt)=>{if(opt.address!==account||opt.networkPassphrase!==cfg.passphrase||!quote)fail('Wrong selected account.');return api('fixture-wallet',{action:'sign',hash:quote.hash,unsignedXdr:x});}
 };
 const wallet=()=>fd&&!cfg.sdkFixture?mockWallet:window.freighterApi;
 const exactNet=n=>!n?.error&&n.network==='TESTNET'&&n.networkPassphrase===cfg.passphrase;
 const pub=a=>typeof a==='string'&&/^G[A-Z2-7]{55}$/.test(a);
 function signature64(value){
  if(typeof value==='string'&&/^[0-9a-fA-F]{128}$/.test(value))return btoa(String.fromCharCode(...value.match(/../g).map(x=>parseInt(x,16))));
  if(typeof value==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(value)&&atob(value).length===64)return value;
  if(value instanceof Uint8Array&&value.length===64)return btoa(String.fromCharCode(...value));
  fail('Wallet message signature encoding unavailable.');
 }
 async function inviteLocator(){
  const raw=$('locator').value.trim(),r=await api('invite',{locator:raw});
  if(typeof r.locator!=='string'||typeof r.invite!=='string')fail('Malformed invitation.');
  $('locator').value=r.locator;return r;
 }
 $('copy-invite').onclick=async()=>{if(busy)return;busy=true;try{await active();const r=await inviteLocator();
  $('invite-link').hidden=false;$('invite-link').value=r.invite;
  try{await navigator.clipboard.writeText(r.invite);set('invite-status','Invitation copied. Anyone with the link can open the round and verify their own wallet assignment.');}
  catch{$('invite-link').focus();$('invite-link').select();set('invite-status','Invitation ready. Copy the selected link.');}
 }catch{set('invite-status','Invitation not copied. Open the verified funded round first.');}finally{busy=false;}};
 if(location.hash.startsWith('#round-v1=')){$('locator').value=location.origin+location.pathname+location.hash;$('organizer').hidden=true;set('invite-status','Invitation opened. Connect your wallet, then check your assignment.');}
 async function active(){
  const w=wallet();if(['isConnected','getNetwork','getAddress','signTransaction'].some(k=>typeof w?.[k]!=='function'))fail('Wallet unavailable.');
  if(!(await w.isConnected()).isConnected||!exactNet(await w.getNetwork()))fail('Select exact Stellar Testnet.');
  const a=await w.getAddress();if(a?.error||!pub(a.address)||a.address!==account)fail('Selected wallet changed. Reopen assignment.');
  return w;
 }
 function invalidate(){
  signed=null;quote=null;failedHash=null;$('prepare-successor').hidden=true;$('review-controls').hidden=true;
  $('review-confirm').checked=false;$('send-confirm').checked=false;
  $('send-confirm').disabled=true;$('sign-action').disabled=true;$('send-action').disabled=true;
  set('action-summary','Prepare an exact action to inspect it here.');set('sign-status','No signature requested.');set('send-status','Nothing submitted.');
 }
 function resetSigned(){signed=null;$('send-action').disabled=true;$('send-confirm').disabled=true;$('send-confirm').checked=false;}
 function summary(q){
  const t=q.terms,div=$('action-summary');div.replaceChildren();
  const head=document.createElement('h3');head.textContent=t.method.replaceAll('_',' ');div.append(head);
  const rows=[
   ['Source',q.source],['Contract',q.round],['Role',t.role],['Method',t.method],
   ['Fixed destination',t.destination||'No transfer'],['Movement',fmt(t.amountStroops)],['Maximum fee',fmt(q.feeCapStroops)],
   ['Quoted fee',fmt(q.feeStroops)],['Ledger range',q.ledger+' through before '+q.expiresBeforeLedger],
   ['Time expiry',q.expires],['Transaction hash',q.hash],['Immutable policy',t.policyDigest]
  ];
  for(const [name,value] of rows){const p=document.createElement('p'),b=document.createElement('strong'),c=document.createElement('code');b.textContent=name;c.textContent=value;p.append(b,c);div.append(p);}
 }
 async function prepare(kind,request){
  if(busy)return;busy=true;invalidate();
  try{await active();const q=await api(kind,request);if(q.source!==account||q.fixture!==fd)fail('Wrong quote scope.');quote=q;summary(q);$('review-controls').hidden=false;set('sign-status','Review the exact terms. No wallet signature requested.');$('review').scrollIntoView({block:'start'});}
  catch{set('action-summary','Unsigned quote did not verify. Nothing signed or sent.');}
  finally{busy=false;}
 }
 function renderAssignment(r,loc){
  const labels={approve:'approval vote',reject:'rejection vote',claim_base:'clear award claim',claim_tranche:r.status==='Approved'?'held award claim':'bonus claim',expire_dispute:'unresolved award return',close:'close and refund'};
  $('assignment-actions').replaceChildren();
  const when=n=>n<r.ledger?'past cutoff ledger '+n:'cutoff ledger '+n;
  set('assignment',r.role+' · '+r.status+' · '+(fd?'fixture':'Testnet')+' ledger '+r.ledger+' · funded '+fmt(r.funded)+' · collected '+fmt(r.paid)+' · returned '+fmt(r.refunded)+' · remaining '+fmt(r.remaining)+' · Review '+when(r.decisionEnd)+' · Claim '+when(r.claimEnd)+(r.actions.length?'':' · This wallet has no available action at this ledger.'));
  for(const t of r.actions){const b=document.createElement('button');b.className='button secondary';b.type='button';b.dataset.method=t.method;b.textContent='Prepare '+labels[t.method];b.addEventListener('click',()=>{try{prepare('prepare-role',{locator:loc,method:t.method,feeCapStroops:capUnits('role-cap')});}catch{set('assignment','Enter a valid positive maximum fee.');}});$('assignment-actions').append(b);}
 }
 async function openRound(){
  if(busy)return;busy=true;invalidate();$('assignment-actions').replaceChildren();
  try{
   await active();const {locator:loc}=await inviteLocator(),r=await api('open-round',{locator:loc});
   renderAssignment(r,loc);
  }catch{set('assignment','Exact current round or wallet could not be verified. No assignment shown.');}
  finally{busy=false;}
 }
 $('connect-wallet').addEventListener('click',async e=>{
  if(!e.isTrusted||busy)return;busy=true;invalidate();$('assignment-actions').replaceChildren();set('assignment','No current round verified.');
  try{
   const w=wallet();if(!w||typeof w.requestAccess!=='function'||typeof w.signMessage!=='function'||!exactNet(await w.getNetwork()))fail('Wrong wallet network.');
   if(cfg.sdkFixture)await api('fixture-wallet',{action:'select',index:Number($('fixture-account').value)});
   const result=await w.requestAccess();if(result.error||!pub(result.address))fail('Wallet access declined.');
   account=result.address;await active();
   const challenge=await api('wallet-challenge',{address:account,networkPassphrase:cfg.passphrase});
   if(challenge.address!==account||typeof challenge.message!=='string'||challenge.expires<=Date.now())fail('Invalid login challenge.');
   set('wallet-status','Verify ownership with the login-only wallet message. No transaction or transfer authorized.');
   const proof=await w.signMessage(challenge.message,{address:account,networkPassphrase:cfg.passphrase});
   if(proof?.error||proof?.signerAddress!==account)fail('Wallet login declined or changed.');
   await active();const r=await api('wallet-verify',{signerAddress:account,signature:signature64(proof.signedMessage)});
   if(r.address!==account)fail('Wrong wallet login.');
   if(!fd){$('plan-now').value=String(r.ledger);$('plan-decision').value=String(r.ledger+1200);$('plan-claim').value=String(r.ledger+2400);}
   set('wallet-address',account);set('wallet-status',(fd?'Synthetic':'Testnet')+' public account connected and ownership verified. No transaction requested.');
  }catch{account=null;set('wallet-address','');set('wallet-status','No confirmed exact Testnet wallet.');}
  finally{busy=false;}
 });
 for(const id of ['draft','salt','deploy-hash','organizer-cap','locator','role-cap'])$(id).addEventListener('input',()=>{if(quote)invalidate();if(id==='locator'||id==='role-cap')$('assignment-actions').replaceChildren();});
 if(fd)$('fixture-account').addEventListener('change',()=>{invalidate();account=null;set('wallet-address','');set('wallet-status','Selected wallet changed. Read the new public account.');$('assignment-actions').replaceChildren();});
 function org(phase){
  let d;try{d=JSON.parse($('draft').value);}catch{set('action-summary','Use the validated draft JSON.');return;}
  try{prepare('prepare-organizer',{phase,draft:d,saltHex:$('salt').value.trim(),deployHash:phase==='fund'?$('deploy-hash').value.trim():'',feeCapStroops:capUnits('organizer-cap')});}catch{set('action-summary','Enter a valid positive maximum fee.');}
 }
 $('validate-plan').onclick=async()=>{
  if(busy)return;busy=true;invalidate();
  try{await active();const fields=Object.fromEntries(['title','cap','now','decision','claim','reviewer1','reviewer2','reviewer3','csv'].map(k=>[k,$('plan-'+k).value.trim()]));
   const plan=await api('plan',fields);$('draft').value=JSON.stringify(plan.draft);$('plan-now').value=plan.draft.fields.now;$('salt').value=plan.saltHex;$('deploy-hash').value='';set('plan-status','Validated native grant policy. Pool '+fmt(plan.poolStroops)+'. Not funded or deployed.');
  }catch{set('plan-status','Policy not valid for the selected sponsor and current planning ledger. No draft changed.');}finally{busy=false;}
 };
 $('export-draft').onclick=e=>{
  if(!e.isTrusted||busy)return;
  try{const draft=JSON.parse($('draft').value),salt=$('salt').value,deployHash=$('deploy-hash').value,locator=$('locator').value;
   if(draft.schema!=='roundclose/organizer-draft/v1'||!/^([a-f0-9]{64})$/.test(salt)||deployHash&&!/^[a-f0-9]{64}$/.test(deployHash))fail('Validate draft first.');
   const data=JSON.stringify({schema:'roundclose/draft-resume/v1',draft,salt,deployHash,locator});
   if(data.length>40000||/secretKey|seedPhrase|signedTxXdr|S[A-Z2-7]{55}/.test(data))fail('Sensitive or invalid draft.');
   const url=URL.createObjectURL(new Blob([data],{type:'application/json'})),anchor=document.createElement('a');anchor.href=url;anchor.download='roundclose-draft.json';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);set('draft-transfer-status','Draft exported. No keys or signed transactions included.');
  }catch{set('draft-transfer-status','Validate a public grant draft first. Nothing exported.');}
 };
 $('import-draft').onchange=async e=>{
  if(busy)return;const file=e.target.files?.[0];if(!file)return;busy=true;invalidate();
  try{if(file.size>40000)fail('Large file.');const text=await file.text(),d=JSON.parse(text);
   if(/secretKey|seedPhrase|signedTxXdr|S[A-Z2-7]{55}/.test(text)||Object.keys(d).sort().join(',')!=='deployHash,draft,locator,salt,schema'||d.schema!=='roundclose/draft-resume/v1'||d.draft?.schema!=='roundclose/organizer-draft/v1'||!d.draft?.fields||!/^[a-f0-9]{64}$/.test(d.salt)||typeof d.deployHash!=='string'||d.deployHash&&!/^[a-f0-9]{64}$/.test(d.deployHash)||typeof d.locator!=='string'||d.locator.length>1200)fail('Invalid draft.');
   $('draft').value=JSON.stringify(d.draft);$('salt').value=d.salt;$('deploy-hash').value=d.deployHash;$('locator').value=d.locator;
   for(const key of ['title','cap','now','decision','claim','reviewer1','reviewer2','reviewer3','csv'])if(typeof d.draft.fields[key]==='string')$('plan-'+key).value=d.draft.fields[key];
   set('draft-transfer-status','Saved references loaded, not verified. The exact wallet and current Testnet must verify before any new review.');
  }catch{set('draft-transfer-status','Could not load that public draft. No wallet request or transaction.');}finally{e.target.value='';busy=false;}
 };
 $('prepare-deploy').onclick=()=>org('deploy');$('prepare-fund').onclick=()=>org('fund');$('open-round').onclick=openRound;
 $('review-confirm').onchange=()=>{$('sign-action').disabled=!quote||!$('review-confirm').checked||busy;};
 $('sign-action').addEventListener('click',async e=>{
  if(!e.isTrusted||busy||!quote||!$('review-confirm').checked)return;
  busy=true;$('sign-action').disabled=true;const q=quote;resetSigned();
  try{
   const w=await active(),r=await api('authorize-sign',{hash:q.hash,confirmed:true});
   if(quote!==q||r.quoteHash!==q.hash||r.source!==account||r.unsignedXdr!==q.xdr)fail('Reviewed quote changed.');
   const result=await w.signTransaction(r.unsignedXdr,{address:account,networkPassphrase:cfg.passphrase});
   if(quote!==q||result?.error||result.signerAddress!==account||typeof result.signedTxXdr!=='string')fail('Wallet did not approve exact action.');
   await active();
   const status=await api('verify-signature',{hash:q.hash,response:{signerAddress:result.signerAddress,signedTxXdr:result.signedTxXdr}});
   if(status.status!=='signed-only-not-submitted'||status.hash!==q.hash||quote!==q)fail('Exact signature could not be verified.');
   signed={signerAddress:result.signerAddress,signedTxXdr:result.signedTxXdr};$('send-confirm').disabled=false;set('sign-status','Exact signature verified. Not submitted. Separately authorize Send.');
  }catch{resetSigned();set('sign-status','Wallet approval could not be verified, or quote expired. Nothing was sent.');}
  finally{busy=false;}
 });
 $('send-confirm').onchange=()=>{$('send-action').disabled=!signed||!$('send-confirm').checked||busy;};
 $('send-action').addEventListener('click',async e=>{
  if(!e.isTrusted||busy||!quote||!signed||!$('send-confirm').checked)return;
  busy=true;$('send-action').disabled=true;$('send-confirm').disabled=true;const q=quote,s=signed;resetSigned();
  $('recover-hash').value=q.hash;
  try{
   await active();
   const r=await api('send',{hash:q.hash,response:s,confirmed:true});
   if(r.hash!==q.hash||r.status!=='dispatch-attempted')fail('Unknown send response.');
   set('sign-status','Exact signature was verified; signing and submission were separate.');set('send-status','Dispatch attempted: '+r.reported+'. Not a receipt. Check the original hash only.');
  }catch{set('send-status','The outcome is unavailable or exact action refused. Check the original hash; do not retry or replace.');}
  finally{busy=false;set('receipt-result','Original hash retained. Check exact receipt.');}
 });
 $('recover-action').addEventListener('click',async()=>{
  if(busy)return;busy=true;failedHash=null;$('prepare-successor').hidden=true;
  try{
   const hash=$('recover-hash').value.trim(),r=await api('recover',{hash});if(r.hash!==hash)fail('Wrong receipt.');

   if(r.status==='receipt-confirmed'&&r.phase==='deploy')$('deploy-hash').value=r.hash;
   if(r.status==='receipt-confirmed'&&r.locator){$('locator').value=r.locator;set('invite-status','Verified funding. Copy the invitation link for reviewers and recipients.');}
   if(r.status==='receipt-confirmed'&&quote?.hash===hash)set('send-status','Exact original receipt confirmed. No replacement.');
   if(r.currentRoundVerified&&$('locator').value.trim()&&account){try{const l=$('locator').value.trim(),current=await api('open-round',{locator:l});renderAssignment(current,l);}catch{set('assignment','Receipt confirmed separately; current assignment unavailable. Reopen the round.');$('assignment-actions').replaceChildren();}}
   failedHash=r.status==='receipt-failed'&&r.replacementAllowed===true?hash:null;$('prepare-successor').hidden=!failedHash||!account;
   set('receipt-result',(fd?'Synthetic receipt result: ':'Testnet receipt result: ')+r.status+(r.ledger?' · ledger '+r.ledger:'')+(r.decision?' · '+r.decision:'')+(failedHash?'. Exact finalized failure. A new review may be prepared only if the action remains unconsumed.':'. No replacement permitted.'));
  }catch{set('receipt-result','No exact confirmed receipt available. Keep the original hash.');}
  finally{busy=false;}
 });
 $('prepare-successor').onclick=async e=>{
  if(!e.isTrusted||busy||!failedHash)return;const prior=failedHash;busy=true;invalidate();
  try{await active();const q=await api('prepare-successor',{hash:prior,confirmed:true});if(q.source!==account||q.predecessor!==prior||q.fixture!==fd)fail('Wrong successor.');
   quote=q;summary(q);$('review-controls').hidden=false;set('sign-status','Fresh attempt prepared after exact failed receipt. New wallet review and separate Send are required.');$('review').scrollIntoView({block:'start'});
  }catch{set('action-summary','A new eligible action could not be verified. Original hash retained; no transaction requested.');}finally{busy=false;}
 };
 if(fd)for(const [id,cutoff] of [['advance-review','review'],['advance-claim','claim']])$(id).onclick=async()=>{if(busy)return;busy=true;invalidate();
  try{const r=await api('fixture-advance',{cutoff});set('assignment','Synthetic clock moved to '+r.ledger+'. Recheck assignment.');$('assignment-actions').replaceChildren();}
  catch{set('assignment','Synthetic clock did not move.');}finally{busy=false;}};
 addEventListener('pagehide',()=>{signed=null;quote=null;});
})();
