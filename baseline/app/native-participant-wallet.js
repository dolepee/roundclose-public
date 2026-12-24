'use strict';

(() => {
 const panel=document.querySelector('[data-participant-wallet]'),field=document.querySelector('#account');
 if(!panel||!field)return;
 const button=panel.querySelector('button'),status=panel.querySelector('[role=status]');
 if(!button||!status)return;
 const selected=value=>typeof value==='string'&&/^G[A-Z2-7]{55}$/.test(value);
 const testnet=value=>!value?.error&&value?.network==='TESTNET'&&value.networkPassphrase==='Test SDF Network ; September 2015';
 const notes={
  checking:'Checking the wallet’s public Testnet address…',
  unavailable:'Varial is not available here. Paste the public address from any Stellar wallet instead.',
  wrongNetwork:'Select Stellar Testnet in Varial first. RoundClose did not request an address.',
  denied:'Public address access was not granted. Nothing was entered or signed.',
  changed:'The wallet account, network, or form changed during the check. The existing address was kept.',
  ready:'Varial’s selected public Testnet address is ready to check. This does not verify wallet ownership or authorize actions.',
  error:'Varial did not return a usable address. Paste the public address manually or try again.',
 };
 const show=message=>{status.textContent=notes[message];};
 let edited=0,busy=false;
 field.addEventListener('input',()=>{edited++;if(!busy)status.textContent='This public address can be checked without connecting a wallet.';});
 async function call(wallet,method,ms){
  let timer;
  try{return await Promise.race([
   Promise.resolve().then(()=>wallet[method]()),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error()),ms);}),
  ]);}
  finally{clearTimeout(timer);}
 }
 button.addEventListener('click',async()=>{
  if(busy)return;
  busy=true;button.disabled=true;show('checking');
  const revision=edited,start=field.value;
  try{
   const wallet=window.freighterApi;
   if(!['isConnected','getNetwork','requestAccess','getAddress'].every(method=>typeof wallet?.[method]==='function'))return show('unavailable');
   const connected=await call(wallet,'isConnected',4000);
   if(connected?.error||connected?.isConnected!==true)return show('unavailable');
   if(!testnet(await call(wallet,'getNetwork',5000)))return show('wrongNetwork');
   const access=await call(wallet,'requestAccess',45000);
   if(access?.error)return show('denied');
   if(!selected(access?.address))return show('error');
   const active=await call(wallet,'getAddress',5000);
   if(active?.error||active?.address!==access.address||!testnet(await call(wallet,'getNetwork',5000))||
     edited!==revision||field.value!==start||start&&start!==active.address)return show('changed');
   field.value=active.address;show('ready');
  }catch{show('error');}
  finally{busy=false;button.disabled=false;}
 });
 button.disabled=false;
})();
