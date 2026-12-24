'use strict';

// Receipt references are public routing data, not an attestation or a login.
// A participant's account is never copied into the share URL.
(()=>{
 const form=document.getElementById('round-share-form');
 if(!form)return;
 const locator=document.getElementById('locator'),account=document.getElementById('account');
 const status=document.getElementById('round-link-status'),alt=document.getElementById('round-manual-link');
 const sample=document.getElementById('round-rehearsal');
 const submit=form.querySelector('[type="submit"]');
 const sampleAddress=form.getAttribute('data-sample-address');
 const publicEntry=form.hasAttribute('data-public-entry');
 const mode=form.getAttribute('data-link-mode');
 const formRoute=form.getAttribute('action');
 const starter=account.value;
 const main=document.getElementById('main');
 document.getElementById('round-skip')?.addEventListener('click',event=>{
  if(!main)return;
  // The fragment stores the round. Move focus and scroll without consuming it.
  event.preventDefault();
  main.focus({preventScroll:true});
  main.scrollIntoView({block:'start'});
 });
 const fragment=/^#round-v1=(live|fixture)\.(C[A-Z2-7]{55})\.([a-f0-9]{64})\.([1-9]\d{0,9})\.([a-f0-9]{64})\.([1-9]\d{0,9})$/;
 function valid(hash){
  const match=fragment.exec(hash);
  return match&&match[1]===mode&&match[3]!==match[5]&&Number(match[4])<=Number(match[6])&&Number(match[6])<=0xffffffff;
 }
 function hydrate(){
  const hash=window.location.hash;
  locator.value='';locator.readOnly=false;
  if(publicEntry){form.hidden=true;form.setAttribute('action',formRoute);}
  submit.disabled=false;alt.hidden=true;
  if(account.value===sampleAddress)account.value=starter===sampleAddress?'':starter;
  if(!hash){
   status.textContent=publicEntry?'Open the rehearsal or a shared round link to check an assignment.':
    'Open a shared link or paste the public locator below.';
   return;
  }
  if(!valid(hash)){
   status.textContent=publicEntry?'This round link is not valid. Open a different RoundClose link.':
    'This round link is not valid. Open a different link or use the manual check.';
   submit.disabled=true;alt.hidden=false;
   return;
  }
  locator.value=hash.slice('#round-v1='.length);locator.readOnly=true;
  if(publicEntry){
   form.hidden=false;
   // Keep the selected round when a browser form navigation fails or succeeds.
   // The URL fragment remains browser-only, even on a same-origin form POST.
   form.setAttribute('action',formRoute+hash);
  }
  const isSample=sample?.hash===hash;
  if(isSample)account.value=sampleAddress;
  status.textContent=isSample?(mode==='live'?'Public Testnet rehearsal loaded. Verify it to see the actual result.':
   'Simulated rehearsal loaded. Verify it to see the fixture result.'):
   'Shared round details loaded. Enter a public address to verify the round and its assignment.';
 }
 let focusAccount=false;
 const linkForm=document.getElementById('open-round-link');
 const linkField=document.getElementById('shared-round-url');
 const linkMessage=document.getElementById('shared-round-message');
 function clearPrevious(){
  document.getElementById('participant-result')?.remove();
  document.getElementById('participant-error')?.remove();
 }
 linkForm?.addEventListener('submit',event=>{
  event.preventDefault();
  let hash;
  try{
   const pasted=linkField.value.trim();
   if(!pasted)throw Error();
   const input=new URL(pasted,window.location.href);
   const localOrganizer=!form.hasAttribute('data-strict-link-origin')&&input.protocol==='http:'&&input.hostname==='127.0.0.1';
   if(input.username||input.password||input.search||!(input.origin===window.location.origin||localOrganizer)||
      input.pathname!==formRoute||!valid(input.hash))throw Error();
   hash=input.hash;
  }catch{}
  linkField.value='';clearPrevious();
  if(!hash){
   linkMessage.textContent='That is not a valid RoundClose link.';
   const invalid='#round-v1=invalid';
   if(window.location.hash===invalid)hydrate();else window.location.hash=invalid;
   linkField.focus();return;
  }
  linkMessage.textContent='Round reference loaded locally. No website was opened.';
  // Navigate only within this document, never to the pasted origin.
  if(window.location.hash===hash){hydrate();account.focus();}
  else {focusAccount=true;window.location.hash=hash;}
 });
 hydrate();
 window.addEventListener('hashchange',()=>{
  // Hide a previously verified result immediately on link changes. Never
  // place a success from an earlier check next to a different incoming link.
  clearPrevious();hydrate();
  if(focusAccount){focusAccount=false;if(!form.hidden)account.focus();}
 });
})();
