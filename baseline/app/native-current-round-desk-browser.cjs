'use strict';
const a=require('node:assert/strict');
const {once}=require('node:events');
const {currentRoundFixture}=require('./native-current-round-fixture.cjs');
const {NATIVE_RECOVERY_ROUTE}=require('./native-organizer-recovery-desk.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE}=require('./native-current-round-desk.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for offline browser tests');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
async function start(app){app.listen(0,'127.0.0.1');await once(app,'listening');return 'http://127.0.0.1:'+app.address().port;}
const close=app=>new Promise(resolve=>app.close(resolve));
const widths=[320,390,1440];
async function main(){
 const f=await currentRoundFixture(),app=f.app();
 let browser,reopened,opening=true;
 const exported={};
 try{
  const base=await start(app);
  browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
  const press=async(page,name,status)=>{
   const [res]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name,exact:true}).press('Space')]);
   a.equal(res.status(),status);
  };
  const checkPage=async(origin,width,action)=>{
   const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
   try{
    const requests=[],errors=[];
    await ctx.route('**/*',route=>{
     const url=new URL(route.request().url());requests.push([url.origin,url.pathname,route.request().method()]);
     return url.origin===origin?route.continue():route.abort();
    });
    const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
    await action(page);
    a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
    a.deepEqual(errors,[]);
    a.ok(requests.every(([o,p,m])=>o===origin&&(m==='GET'||m==='POST'&&[NATIVE_RECOVERY_ROUTE,NATIVE_CURRENT_ROUND_ROUTE].includes(p))));
   }finally{await ctx.close();}
  };
  for(const width of widths){
   exported[width]={};
   for(const phase of ['deploy','fund']){
    await checkPage(base,width,async page=>{
     await page.goto(base+'/organizer');
     await page.getByRole('link',{name:'Recover an original organizer receipt'}).press('Enter');
     await page.waitForURL(base+NATIVE_RECOVERY_ROUTE);
     const box=page.getByRole('textbox',{name:'Saved unsigned recovery checkpoint'});
     await box.fill(f.checkpoints[phase]);
     await press(page,'Check original transaction receipt',200);
     a.match(await page.locator('#recovery-status').innerText(),/Exact synthetic transaction confirmed/);
     a.equal(await page.locator('#native-funded,#native-remaining').count(),0);
     const which=phase==='deploy'?'deploy':'funding';
     await page.getByText('Save the verified '+which+' reference',{exact:true}).press('Space');
     const raw=await page.locator('#current-round-reference').inputValue();
     const ref=JSON.parse(raw);
     a.equal(ref.phase,phase);a.equal(ref.round,f.r.round);a.equal(ref.receipt.hash,f.expected[phase]);
     a.doesNotMatch(raw,/Xdr|xdr|signature/);
     exported[width][phase]=raw;
     const before=f.calls.length;
     await page.getByRole('link',{name:'Verify the current funded round'}).press('Enter');
     await page.waitForURL(base+NATIVE_CURRENT_ROUND_ROUTE);
     a.equal(f.calls.length,before,'following the current-round link does not perform any read');
    });
   }
  }
  await close(app);opening=false;
  reopened=f.app();
  const origin=await start(reopened);
  let count=0;
  for(const width of widths){
   for(const [mode,status,copy,expected,remaining] of [
    ['exact',200,/Synthetic funding verified/,'verify','0.9'],
    ['advanced',200,/Synthetic funding verified/,'verify','0.3'],
    ['closed',200,/Synthetic funding verified/,'verify','0'],
    ['missing',422,/not found on Stellar Testnet/,'missing'],
    ['stale',422,/could not be confirmed on one fresh ledger/,'stale'],
    ['unfunded',422,/state did not match/,'unfunded'],
    ['policy',422,/state did not match/,'policy'],
    ['accounting',422,/state did not match/,'accounting'],
    ['swap',400,/Use distinct deploy and funding references/,'invalid'],
   ]){
    f.mode(mode);f.calls.splice(0);f.sims.splice(0);f.inspections.splice(0);
    await checkPage(origin,width,async page=>{
     await page.goto(origin+'/organizer');
     await page.getByRole('link',{name:'Verify the current funded round'}).press('Enter');
     await page.waitForURL(origin+NATIVE_CURRENT_ROUND_ROUTE);
     a.deepEqual(f.calls,[]);
     const [d,q]=mode==='swap'?['fund','deploy']:['deploy','fund'];
     await page.getByRole('textbox',{name:'Verified deploy reference'}).fill(exported[width][d]);
     await page.getByRole('textbox',{name:'Verified funding reference'}).fill(exported[width][q]);
     await press(page,'Verify current round',status);
     a.match(await page.locator('#main').innerText(),copy);
     a.match(await page.locator('#current-round-fixture').innerText(),/synthetic/);
     a.equal(await page.locator('script, a[href^="/payouts"], a[href^="/review/round"]').count(),0);
     a.equal(await page.getByRole('button',{name:/send|replace|approve|payout|sign/i}).count(),0);
     if(expected==='verify'){
      a.equal(await page.locator('#native-funded').innerText(),'0.9 fixture XLM');
      a.equal(await page.locator('#native-remaining').innerText(),remaining+' fixture XLM');
      a.equal(f.sims[0],mode==='closed'?200:mode==='advanced'?122:121);
     }else a.equal(await page.locator('#native-funded,#native-remaining').count(),0);
     a.deepEqual(f.calls,mode==='swap'?[]:[['pair','network'],['pair',f.expected.deploy],['pair',f.expected.fund]]);
    });
    count++;
   }
  }
  console.log(JSON.stringify({chromium:browser.version(),widths,confirmedReferenceHandoffs:6,
   freshCurrentRoundBrowserScenarios:count,realRPC:0,realWallet:0,onChainWrites:0}));
 }finally{
  if(browser)await browser.close();
  if(reopened)await close(reopened);
  if(opening)await close(app);
 }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
