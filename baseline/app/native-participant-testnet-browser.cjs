'use strict';
const a=require('node:assert/strict');
const {startNativeParticipantTestnetDesk}=require('./native-participant-fixture-desk.cjs');
const {Keypair}=require('@stellar/stellar-sdk');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for browser checks');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
async function main(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 const desk=await startNativeParticipantTestnetDesk();
 const account=Keypair.random().publicKey(),other=Keypair.random().publicKey();
 const passphrase='Test SDF Network ; September 2015';
 let scenarios=0;
 try{
  for(const width of [320,390,1440]){
   for(const mode of ['absent','selected','wrong-network','declined','account-changed','network-changed','pre-filled']){
    const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
    try{
     const requests=[],errors=[];
     await ctx.route('**/*',route=>{
      requests.push({url:new URL(route.request().url()),method:route.request().method()});
      return requests.at(-1).url.origin===desk.origin?route.continue():route.abort();
     });
     await ctx.addInitScript(({account,other,passphrase,mode})=>{
      window.calls=[];
      if(mode==='absent')return;
      let networkCalls=0;
      window.freighterApi={
       isConnected:()=>{window.calls.push('isConnected');return {isConnected:true};},
       getNetwork:()=>{window.calls.push('getNetwork');networkCalls++;
        return mode==='wrong-network'||(mode==='network-changed'&&networkCalls>1)?
         {network:'PUBLIC',networkPassphrase:'Public Global Stellar Network ; September 2015'}:{network:'TESTNET',networkPassphrase:passphrase};},
       requestAccess:()=>{window.calls.push('requestAccess');return mode==='declined'?{error:'Private provider error'}:{address:account};},
       getAddress:()=>{window.calls.push('getAddress');return {address:mode==='account-changed'?other:account};},
       signTransaction:()=>{window.calls.push('signTransaction');throw new Error();},
       signMessage:()=>{window.calls.push('signMessage');throw new Error();},
      };
     },{account,other,passphrase,mode});
     const p=await ctx.newPage();p.on('pageerror',e=>errors.push(String(e)));
     a.equal((await p.goto(desk.url)).status(),200);
     a.deepEqual(await p.evaluate(()=>window.calls),[]);
     const field=p.getByRole('textbox',{name:'Public Stellar account to check'});
     if(mode==='pre-filled')await field.fill(other);
     await p.getByRole('button',{name:'Read my Varial Testnet address'}).press('Space');
     await p.waitForFunction(()=>!document.querySelector('[data-participant-wallet] button').disabled);
     const state=await p.getByRole('status').innerText();
     const cases={
      absent:['not available',[]],selected:['ready to check',['isConnected','getNetwork','requestAccess','getAddress','getNetwork']],
      'wrong-network':['did not request',['isConnected','getNetwork']],
      declined:['not granted',['isConnected','getNetwork','requestAccess']],
      'account-changed':['changed',['isConnected','getNetwork','requestAccess','getAddress']],
      'network-changed':['changed',['isConnected','getNetwork','requestAccess','getAddress','getNetwork']],
      'pre-filled':['changed',['isConnected','getNetwork','requestAccess','getAddress','getNetwork']],
     };
     a.match(state,new RegExp(cases[mode][0]));a.doesNotMatch(state,/Private provider error/);
     a.deepEqual(await p.evaluate(()=>window.calls),cases[mode][1]);
     a.equal(await field.inputValue(),mode==='selected'?account:mode==='pre-filled'?other:'');
     a.equal(await p.locator('#participant-role').count(),0);
     a.deepEqual(await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
     a.ok(requests.every(({url,method})=>url.origin===desk.origin&&method==='GET'&&url.search===''));
     a.deepEqual(errors,[]);scenarios++;
    }finally{await ctx.close();}
   }
  }
  console.log(JSON.stringify({chromium:browser.version(),scenarios,widths:[320,390,1440],wallet:'simulated extension',externalRequests:0,signatures:0,submissions:0}));
 }finally{await browser.close();await desk.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
