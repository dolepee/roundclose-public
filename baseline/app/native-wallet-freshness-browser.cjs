'use strict';

// Synthetic read-only account status through the actual organizer HTTP entry.
const a=require('node:assert/strict');
const {once}=require('node:events');
const {Networks}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {createNativeOrganizerReadiness}=require('./native-wallet-freshness.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for the isolated browser test');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
async function main(){
 let mode='ready', reads=0;
 const read=async p=>createNativeOrganizerReadiness({
  readFreshHead:async source=>{
   reads++;
   if(mode==='unavailable')throw Error('opaque provider detail');
   return {source,network:Networks.TESTNET,ledger:p.envelope.ledger,hash:'ac'.repeat(32),closedAt:Date.now(),
    sequence:mode==='changed'?p.envelope.sequence:String(BigInt(p.envelope.sequence)-1n)};
  },
 })(p);
 const f=fixture('',{native:true,nativeApprovalReadiness:read}),{app,registry:r}=f;
 app.listen(0,'127.0.0.1');await once(app,'listening');
 const base='http://127.0.0.1:'+app.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
  let n=0;
  for(const width of [320,390,1440]){
   const ctx=await browser.newContext({viewport:{width,height:820},serviceWorkers:'block'});
   let outside=0;
   await ctx.route('**/*',route=>{
    if(new URL(route.request().url()).origin===base)return route.continue();
    outside++;return route.abort();
   });
   const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   const click=async name=>{
    const [res]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name,exact:true}).press('Space')]);
    return res.status();
   };
   for(const [scenario,phase,status] of [['ready','deploy',200],['ready','fund',200],['changed','deploy',422],['unavailable','fund',422]]){
    mode=scenario;
    await page.goto(base+'/organizer',{waitUntil:'domcontentloaded'});
    for(const [k,v] of Object.entries(r.fields))await page.locator('#'+k).fill(v);
    a.equal(await click('Preview draft'),200);
    a.equal(await page.locator('#organizer-approval-readiness').count(),0,'draft preview never claims current readiness');
    await page.locator('#saltHex').fill(r.salt);
    await page.locator('#handoffPhase').selectOption(phase);
    if(phase==='fund')await page.locator('#deployHash').fill(r.deployHash);
    a.equal(await click('Check selected phase'),status);
    const card=page.locator('#organizer-approval-readiness');
    const rendered=await card.innerText();
    if(scenario==='ready'){
      a.match(rendered,/Organizer sequence checked/);a.match(rendered,/Official Testnet read at ledger 112/);
      a.match(rendered,/not approval/);
      a.match(await page.locator('#organizer-unsigned-envelope').innerText(),/Do not sign or submit/);
    }else{
      a.match(rendered,/Organizer sequence not verified/);
      a.match(rendered,scenario==='changed'?/transaction sequence changed/:/fresh organizer account could not be verified/);
      a.doesNotMatch(rendered,/opaque provider detail/);
      a.equal(await page.locator('#organizer-envelope-xdr,#operation-plan').count(),0);
      a.match(await card.getByRole('alert').innerText(),/sequence changed|could not be verified/);
    }
    a.equal(await page.getByRole('button',{name:/sign|submit/i}).count(),0);
    a.equal(await page.locator('script').count(),0);
    a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
    a.equal(outside,0);n++;
   }
   a.deepEqual(errors,[]);await ctx.close();
  }
  a.equal(reads,12);
  console.log(JSON.stringify({browser:browser.version(),actualOrganizerBrowserCases:n,widths:[320,390,1440],fixtureOnlyAccounts:reads,
    officialRpcCalls:0,walletRequests:0,signed:0,submitted:0}));
 }finally{
  if(browser)await browser.close();
  await new Promise(resolve=>app.close(resolve));
 }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
