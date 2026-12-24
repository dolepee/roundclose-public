'use strict';
const a=require('node:assert/strict');
const {once}=require('node:events');
const {Keypair,Networks}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {NATIVE_RECOVERY_ROUTE}=require('./native-organizer-recovery-desk.cjs');
const {metadata,syntheticOrganizerReceipt}=require('./native-organizer-recovery-fixture.cjs');
const tools=process.env.ROUND_UI_TOOLS, executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for offline browser tests');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const CAP=40_000_000n;
const close=app=>new Promise(r=>app.close(r));
async function start(app){app.listen(0,'127.0.0.1');await once(app,'listening');return 'http://127.0.0.1:'+app.address().port;}
async function main(){
 const key=Keypair.random(),stored=new Map(),calls=[];
 let kind;
 const config={fixture:true,deployFeeCap:CAP,reader:{
  getNetwork:async()=>{calls.push('network');return {passphrase:Networks.TESTNET};},
  getTransaction:async h=>{
   calls.push(h);
   const v=stored.get(h);a.ok(v,'never look up another hash');
   const e=v.envelope;
   const absent={txHash:h,status:'NOT_FOUND',oldestLedger:e.ledger-1,latestLedger:e.ledger+1};
   if(kind==='pending')return absent;
   if(kind==='history')return {...absent,oldestLedger:e.ledger+1};
   if(kind==='offline')throw Error('opaque-provider-content');
   if(kind==='failed')return syntheticOrganizerReceipt(e,key,{status:'FAILED',...metadata(e,{failed:true})});
   return syntheticOrganizerReceipt(e,key);
  },sendTransaction:()=>a.fail('writes are not supported'),
 }};
 const plan=fixture('',{native:true,sponsor:key.publicKey(),nativeOrganizerRecovery:config});
 const widths=[320,390,1440],saved={};
 let browser,reopened,initial=true;
 try{
  const origin=await start(plan.app);
  browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
  const press=async(page,name,n=200)=>{
   const [res]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name,exact:true}).press('Space')]);
   a.equal(res.status(),n);
  };
  const withPage=async(base,width,fn)=>{
   const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
   try{
    const seen=[],errors=[];
    await ctx.route('**/*',route=>{
     const req=route.request(),u=new URL(req.url());
     seen.push([u.origin,u.pathname,req.method()]);
     return u.origin===base?route.continue():route.abort();
    });
    const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
    await fn(page);
    a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
    a.deepEqual(errors,[]);
    a.ok(seen.every(([actual,p,m])=>actual===base&&(m==='GET'||m==='POST'&&['/organizer/preview','/organizer/chain',NATIVE_RECOVERY_ROUTE].includes(p))));
   }finally{await ctx.close();}
  };
  for(const width of widths){
   saved[width]={};
   for(const phase of ['deploy','fund']){
    await withPage(origin,width,async page=>{
     await page.goto(origin+'/organizer');
     a.equal(await page.locator('#sponsor').inputValue(),'');
     a.equal(await page.locator('#native-recovery-checkpoint').count(),0);
     for(const [k,v] of Object.entries(plan.registry.fields))await page.locator('#'+k).fill(v);
     await press(page,'Preview draft');
     a.equal(await page.locator('#native-recovery-checkpoint').count(),0);
     await page.locator('#saltHex').fill(plan.registry.salt);await page.locator('#handoffPhase').selectOption(phase);
     if(phase==='fund')await page.locator('#deployHash').fill(plan.registry.deployHash);
     await press(page,'Check selected phase');
     await page.getByText('Save the unsigned receipt recovery checkpoint',{exact:true}).press('Space');
     const field=page.locator('#native-recovery-checkpoint');
     const raw=await field.inputValue(),x=JSON.parse(raw);
     a.equal(x.envelope.phase,phase);a.equal(x.envelope.source,plan.registry.sponsor);
     a.equal(x.expectedHash,x.envelope.hash);a.equal(await field.getAttribute('readonly'),'');
     a.equal(await page.getByRole('link',{name:'Open read-only receipt recovery'}).count(),1);
     saved[width][phase]=raw;stored.set(x.expectedHash,x);
    });
   }
  }
  a.deepEqual(calls,[],'generating a checkpoint and viewing it does not look up a receipt');
  await close(plan.app);initial=false;
  // A distinct application on a new port, with no saved server or browser state.
  reopened=fixture('',{native:true,sponsor:key.publicKey(),nativeOrganizerRecovery:config}).app;
  const recoveryOrigin=await start(reopened);
  let count=0;
  for(const width of widths){
   for(const [mode,phase,status,title,state] of [
    ['pending','deploy',200,/No receipt found for this hash/,'receipt-not-found'],
    ['success','fund',200,/Exact synthetic transaction confirmed/,'receipt-confirmed'],
    ['failed','deploy',200,/Exact transaction failed/,'receipt-failed'],
    ['history','fund',200,/Available history is incomplete/,'receipt-retention-incomplete'],
    ['offline','deploy',503,/Receipt source unavailable/,null],
    ['invalid','fund',400,/Checkpoint not verified/,null],
   ]){
    kind=mode;calls.splice(0);
    const raw=saved[width][phase],x=JSON.parse(raw);
    await withPage(recoveryOrigin,width,async page=>{
     await page.goto(recoveryOrigin+'/organizer');
     await page.getByRole('link',{name:'Recover an original organizer receipt'}).press('Enter');
     await page.waitForURL(recoveryOrigin+NATIVE_RECOVERY_ROUTE);
     a.deepEqual(calls,[],'opening recovery does not look up a receipt');
     const box=page.getByRole('textbox',{name:'Saved unsigned recovery checkpoint'});
     a.equal(await box.inputValue(),'');
     await box.fill(mode==='invalid'?JSON.stringify({...x,expectedHash:'6b'.repeat(32)}):raw);
     await press(page,'Check original transaction receipt',status);
     a.match(await page.locator('h2').first().innerText(),title);
     a.match(await page.locator('#recovery-fixture').innerText(),/synthetic/);
     a.equal(await page.locator('script').count(),0);
     a.equal(await page.getByRole('button',{name:/sign|send|submit|replace/i}).count(),0);
     a.doesNotMatch(await page.content(),/opaque-provider-content|Round funded|Payout completed|transaction submitted by RoundClose/);
     if(state){
      a.equal(await page.locator('#recovery-result').getAttribute('data-receipt-state'),state);
      a.match(await page.locator('#recovery-result').innerText(),new RegExp(x.expectedHash));
     }else a.equal(await page.locator('#recovery-result').count(),0);
     a.deepEqual(calls,mode==='invalid'?[]:['network',x.expectedHash]);
     if(mode==='pending'||mode==='offline'){
      const recheck=page.getByRole('button',{name:'Check this same hash again'});
      a.equal(await recheck.count(),1);
      const same=JSON.parse(await page.locator('input[name=checkpoint]').inputValue());
      a.equal(same.expectedHash,x.expectedHash);
      kind='success';
      await press(page,'Check this same hash again');
      a.match(await page.locator('#recovery-status').innerText(),/Exact synthetic transaction confirmed/);
      a.deepEqual(calls,['network',x.expectedHash,'network',x.expectedHash]);
     }else a.equal(await page.getByRole('button',{name:'Check this same hash again'}).count(),0);
    });count++;
   }
  }
  console.log(JSON.stringify({chromium:browser.version(),viewportWidths:widths,exactCheckpointPrep:6,
   restartedOrganizerRecoveryScenarios:count,explicitSameHashRechecks:6,externalRequests:0,
   realRPC:0,realWalletCalls:0,submissions:0}));
 }finally{
  if(browser)await browser.close();
  if(reopened)await close(reopened);
  if(initial)await close(plan.app);
 }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
