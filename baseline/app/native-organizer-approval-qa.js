'use strict';

// Appended inside the QA-only loader. There is no fallback to an extension or
// window.freighterApi; the isolated browser harness injects this exact adapter.
{
 const root=document.querySelector('[data-approval-session]');
 if(root){
  const {Networks}=load('@stellar/stellar-sdk');
  const {wireOrganizerApprovalControl}=load('./native-organizer-approval-control.cjs');
  const {createOrganizerApproval,OrganizerApprovalError}=load('./native-wallet-approval.cjs');
  const {session,capStroops,envelope:raw}=JSON.parse(root.dataset.approvalSession);
  const envelope=Object.freeze(raw);
  const verify=document.querySelector('#organizer-worksheet');
  const phase=document.querySelector('.op-chain-form');
  const snapshot=()=>JSON.stringify([Array.from(new FormData(verify)),Array.from(new FormData(phase))]);
  const initial=snapshot();
  const connect=root.querySelector('[data-approval-connect]');
  const connection=root.querySelector('[data-approval-connection]');
  let connected=false, pending=false, invalid=false, controller;
  const exact=()=>!invalid&&snapshot()===initial;
  const stop=()=>{
   invalid=true;connected=false;connect.disabled=true;
   connection.textContent='Draft changed. This connection no longer applies to the approval.';
   ui.invalidate();
  };
  const ui=wireOrganizerApprovalControl({root,envelope,feeCapStroops:BigInt(capStroops),
   stillExact:exact,enabled:()=>connected,approval:{approve:(...args)=>controller.approve(...args)}});
  for(const form of [verify,phase]){
   form.addEventListener('input',()=>{if(!exact())stop();});
   form.addEventListener('change',()=>{if(!exact())stop();});
  }
  addEventListener('pagehide',stop,{once:true});
  connect.addEventListener('click',async event=>{
   if(!event.isTrusted||connected||pending)return;
   if(!exact())return stop();
   const wallet=globalThis.RoundCloseSyntheticOrganizerWallet;
   if(wallet?.kind!=='roundclose-test-wallet'||['isConnected','getNetwork','getAddress','signTransaction'].some(k=>typeof wallet[k]!=='function')){
    connection.textContent='No synthetic wallet fixture is available. No real wallet was contacted.';
    return;
   }
   pending=true;connect.disabled=true;
   connection.textContent='Checking the synthetic Testnet wallet…';
   let timer;
   try{
    const selection=await Promise.race([Promise.all([wallet.isConnected(),wallet.getNetwork(),wallet.getAddress()]),
     new Promise((_,reject)=>{timer=setTimeout(reject,3000);})]);
    if(!exact())return stop();
    const [available,network,account]=selection;
    if(available?.error||available?.isConnected!==true||network?.error||network?.network!=='TESTNET'||
       network.networkPassphrase!==Networks.TESTNET||account?.error||account?.address!==envelope.source)
     throw Error();
    const activeWallet={
     isConnected:()=>wallet.isConnected(),getNetwork:()=>wallet.getNetwork(),getAddress:()=>wallet.getAddress(),
     signTransaction:(...args)=>{
      if(!exact())throw new OrganizerApprovalError('draft-changed','The current worksheet no longer matches this approval.');
      return wallet.signTransaction(...args);
     },
    };
    controller=createOrganizerApproval({wallet:activeWallet,readFreshHead:async source=>{
     if(!exact()||source!==envelope.source)throw Error();
     const response=await fetch('/organizer/native-qa-read',{method:'POST',redirect:'error',
      body:new URLSearchParams({session}),cache:'no-store',credentials:'same-origin'});
     if(!exact()||!response.ok)throw Error();
     const observed=await response.json();
     if(!exact())throw Error();
     return observed;
    }});
    connected=true;
    connection.textContent='Synthetic Testnet wallet connected. No signature was requested.';
   }catch{
    if(!invalid)connection.textContent='Could not confirm this exact synthetic Testnet organizer. No signature was requested.';
   }finally{
    clearTimeout(timer);pending=false;connect.disabled=connected||invalid;ui.update();
   }
  });
  connect.disabled=false;
 }
}
