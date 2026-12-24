'use strict';

// Optional Chromium check; use pinned cloud-only tooling, not production dependencies.
const assert=require('node:assert/strict');
const {once}=require('node:events');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createApp}=require('./server.cjs');
const {practice}=require('./reviewer-practice.cjs');
const tools=process.env.ROUND_UI_TOOLS;
if(!tools)throw Error('Set ROUND_UI_TOOLS to the directory containing the private browser test dependencies');
const query=async name=>(await import(pathToFileURL(require.resolve(name,{paths:[tools]})).href)).default;

async function main(){
 const {chromium}=await query('playwright-core'), headless=await query('@sparticuz/chromium');
 const ready=practice('start',true), held=practice('reject-held'), hash='ab'.repeat(32);
 const app=createApp({readModel:async()=>ready.model,
  prepare:async(_,address,choice)=>{assert.equal(address,ready.address);return {choice,hash,fee:9978n,unsigned:'Browser test – no signable transaction',expires:'2026-12-18T12:00:00.000Z'};},
  receipt:async(_,address,wanted)=>{assert.equal(address,ready.address);assert.equal(wanted,hash);return {model:held.model,receipt:{status:'confirmed',hash,title:'Rejection vote recorded',detail:'The fixture recorded this vote. A vote is not a payment.'}};}
 }).listen(0,'127.0.0.1');
 if(!app.listening)await once(app,'listening');
 const host='http://127.0.0.1:'+app.address().port;
 const executablePath=await headless.executablePath();
 const args=headless.args.filter(a=>!['--allow-running-insecure-content','--disable-web-security','--enable-unsafe-swiftshader'].includes(a));
 const results=[];let version='';
 try{
  for(const size of [[1366,900],[390,844]]){
   // This cloud headless build uses one Chromium process; launch separately per viewport.
   const browser=await chromium.launch({executablePath,args,headless:true}); version=browser.version();
   try{
   const ctx=await browser.newContext({viewport:{width:size[0],height:size[1]},serviceWorkers:'block'});
   await ctx.route('**/*',route=>route.request().url().startsWith(host+'/')?route.continue():route.abort());
   const p=await ctx.newPage(),errors=[];p.setDefaultTimeout(12000);
   p.on('pageerror',e=>errors.push(e.message));
   const h=(name)=>p.getByRole('heading',{name,exact:true});
   const button=(name)=>p.getByRole('button',{name,exact:true});
   const click=async locator=>{await locator.click();await p.waitForLoadState('domcontentloaded');};
   const clean=async()=>{
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'no horizontal scroll');
    assert.equal(await p.locator('h1').count(),1,'single page heading');
    assert.equal(await p.locator('script').count(),0,'no external signer or auto submit');
   };
   assert.equal((await p.goto(host+'/')).status(),200,'the ordinary payout board must load');
   await click(p.getByRole('link',{name:'Reviewer desk',exact:true}));
   await h('Open your assigned dispute').waitFor(); await clean();
   assert.ok((await button('Open assigned dispute').boundingBox()).height>=44);
   await p.getByLabel('Your assigned public wallet address').fill('G'+'A'.repeat(55));
   const [wrong]=await Promise.all([p.waitForResponse(r=>r.url()===host+'/review/assignment'),click(button('Open assigned dispute'))]);
   assert.equal(wrong.status(),400,'invalid address POST status');
   const invalidText=await p.locator('body').innerText();
   assert.match(invalidText,/Enter a public Stellar wallet address assigned to this dispute./,'invalid address shows an actionable alert');
   assert.equal(await p.getByRole('alert').count(),1,'address error has one announced alert');
   assert.equal(await p.getByLabel('Your assigned public wallet address').getAttribute('aria-invalid'),'true');
   await p.getByLabel('Your assigned public wallet address').fill(ready.address);
   await click(button('Open assigned dispute'));
   await h('Review one disputed award').waitFor();
   const decision=p.getByRole('radio',{name:/^Reject this award/});
   await decision.focus(); await p.keyboard.press('Space');assert.equal(await decision.isChecked(),true,'keyboard selection');
   await click(button('Review exact vote'));
   await h('Review your vote').waitFor(); await h('Reject this award').waitFor(); await clean();
   await p.getByText('reject(Address)',{exact:true}).waitFor();
   const handoff=p.getByRole('region',{name:'Review in your Testnet wallet'});
   await handoff.getByText(/Keep automatic submission off/).waitFor();
   await handoff.getByText(/or a warning is unclear, cancel/).waitFor();
   await handoff.getByText(/match the exact fingerprint and reviewer signature/).waitFor();

   assert.equal(await p.getByLabel('Testnet transaction hash').inputValue(),hash);
   assert.equal(await p.getByLabel('Testnet transaction hash').getAttribute('readonly'),'');
   await p.getByText('Get the unsigned wallet request',{exact:true}).click();
   assert.equal(await p.getByLabel('Unsigned transaction').inputValue(),'Browser test – no signable transaction');
   const external=handoff.getByRole('link',{name:/Open Albedo \(external wallet\)/});
   assert.equal(await external.getAttribute('href'),'https://albedo.link/playground?section=tx');
   assert.equal(await external.getAttribute('rel'),'noopener noreferrer');
   await handoff.getByText('Show extended transaction info',{exact:true}).waitFor();

   if(process.env.ROUND_UI_SCREENSHOTS)await p.screenshot({path:path.join(process.env.ROUND_UI_SCREENSHOTS,'review-'+size[0]+'.png'),fullPage:true});
   await click(button('Check receipt'));
   await h('Rejection vote recorded').waitFor(); await h('Disputed award still held').waitFor(); await clean();
   assert.equal(await button('Review exact vote').count(),0,'receipt does not offer a duplicate');
   await click(p.getByRole('link',{name:'Try a sample dispute without a wallet',exact:true}));
   await click(button('Open the sample dispute'));
   await p.getByRole('radio',{name:/^Reject this award/}).check();
   await click(button('Review exact vote')); await h('Reject this award').waitFor();
   assert.equal(await p.getByText('Get the unsigned wallet request',{exact:true}).count(),0,'practice exports nothing');
   assert.equal(await p.getByRole('region',{name:'Review in your Testnet wallet'}).count(),0,'practice has no live handoff');
   assert.equal(await p.getByRole('link',{name:/Open Albedo/}).count(),0);

   await click(button('Preview the result of one vote'));
   await h('Disputed award still held').waitFor();
   await click(p.getByRole('link',{name:'Two rejects · transfer pending',exact:true}));
   await h('Rejected, redistribution in progress').waitFor();
   await click(p.getByRole('link',{name:'Redistribution complete',exact:true}));
   await h('Disputed award redistributed').waitFor(); await clean();
   assert.deepEqual(errors,[]);
   results.push({viewport:size.join('x'),normalEntry:true,wrongAccount:true,keyboardVote:true,exactReceipt:true,practiceHeldThenSettled:true,overflow:false});
   }finally{await browser.close();}
  }
  console.log(JSON.stringify({browser:version,checks:results,actualSignatures:0,actualSubmissions:0},null,2));
 }finally{await new Promise(resolve=>app.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
