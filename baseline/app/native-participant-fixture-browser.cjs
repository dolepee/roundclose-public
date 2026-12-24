'use strict';
const a=require('node:assert/strict');
const {Keypair}=require('@stellar/stellar-sdk');
const {participantFixture}=require('./native-participant-flow-fixture.cjs');
const {startNativeParticipantFixtureDesk,NATIVE_PARTICIPANT_FIXTURE_ROUTE}=require('./native-participant-fixture-desk.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for offline browser tests');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const widths=[320,390,1440];

async function main(){
 const {locator,f,reviewer,recipient}=await participantFixture(),unassigned=Keypair.random().publicKey();
 const first=await startNativeParticipantFixtureDesk(f.participantReader);
 const desk=await startNativeParticipantFixtureDesk(f.participantReader);
 await first.close(); // Use a separate local server instance with no desk state.
 const browser=await chromium.launch({headless:true,executablePath,
  args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 let scenarios=0;
 try{
  for(const width of widths){
   for(const [mode,account,status,assignment,remaining] of [
    ['exact',reviewer,200,'Assigned reviewer in this fixture','0.9'],
    ['advanced',recipient,200,'Assigned recipient in this fixture','0.3'],
    ['closed',unassigned,200,'No reviewer or recipient assignment in this fixture','0'],
    ['missing',reviewer,422],['pruned',reviewer,422],['stale',recipient,422],
    ['unfunded',reviewer,422],['policy',reviewer,422],['accounting',recipient,422],
    ['invalid',reviewer,400],
   ]){
    f.mode(mode);f.calls.splice(0);f.sims.splice(0);
    const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
    try{
     const req=[],errors=[];
     await ctx.route('**/*',route=>{
      const url=new URL(route.request().url()),m=route.request().method();
      req.push({url,m});
      return url.origin===desk.origin?route.continue():route.abort();
     });
     const page=await ctx.newPage();
     page.on('pageerror',e=>errors.push(e.message));
     a.equal((await page.goto(desk.origin)).status(),200);
     await page.waitForURL(desk.url);
     a.match(await page.locator('#participant-limit').innerText(),/not live Testnet evidence/);
     a.deepEqual(f.calls,[]);
     const raw=mode==='invalid'?JSON.stringify({...JSON.parse(locator),role:'reviewer'}):locator;
     await page.getByRole('textbox',{name:'Synthetic participant locator',exact:true}).fill(raw);
     await page.getByRole('textbox',{name:'Public Stellar account to check',exact:true}).fill(account);
     const [response]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Check fixture round and address',exact:true}).press('Space')]);
     a.equal(response.status(),status);
     a.equal(page.url(),desk.url);
     if(assignment){
      a.equal(await page.locator('#participant-role').innerText(),assignment);
      a.equal(await page.locator('#participant-address').innerText(),account);
      a.equal(await page.locator('#participant-funded').innerText(),'0.9 fixture XLM');
      a.equal(await page.locator('#participant-remaining').innerText(),remaining+' fixture XLM');
      a.equal(await page.locator('#participant-ledger').innerText(),String(mode==='closed'?200:mode==='advanced'?122:121));
     }else{
      a.match(await page.getByRole('alert').innerText(),/Round not verified/);
      a.equal(await page.locator('#participant-role,#participant-address,#participant-funded,#participant-remaining').count(),0);
     }
     const rendered=await page.locator('#main').innerText();
     for(const v of [f.r.fields.title,'Cleared team','Disputed team',f.expected.deploy,f.expected.fund,f.r.fields.reviewer2])
      a.equal(rendered.includes(v),false);
     a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
     a.equal(await page.locator('script').count(),0);
     a.equal(await page.getByRole('button').count(),1);
     a.equal(await page.getByRole('textbox',{name:'Synthetic participant locator',exact:true}).inputValue(),'');
     a.equal(await page.getByRole('textbox',{name:'Public Stellar account to check',exact:true}).inputValue(),'');
     a.deepEqual(f.calls,mode==='invalid'?[]:[['pair','network'],['pair',f.expected.deploy],['pair',f.expected.fund]]);
     const readCount=f.calls.length;
     await Promise.all([page.waitForNavigation(),page.getByRole('link',{name:'RoundClose participant check'}).press('Enter')]);
     a.equal(page.url(),desk.url);a.equal(await page.locator('#participant-role').count(),0);a.equal(f.calls.length,readCount);
     a.deepEqual(errors,[]);
     a.equal(req.filter(r=>r.m==='POST').length,1);
     a.ok(req.every(({url,m})=>url.origin===desk.origin&&url.search===''&&
      (m==='GET'||m==='POST'&&url.pathname===NATIVE_PARTICIPANT_FIXTURE_ROUTE)));
     scenarios++;
    } finally{await ctx.close();}
   }
  }
  console.log(JSON.stringify({chromium:browser.version(),widths,scenarios,externalRequests:0,realRpc:0,wallets:0,writes:0}));
 }finally{await browser.close();await desk.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
