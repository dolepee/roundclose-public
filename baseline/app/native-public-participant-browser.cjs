'use strict';

const a=require('node:assert/strict');
const {publicParticipantFixture}=require('./native-public-participant-fixture.cjs');
const {startNativePublicParticipantPreview}=require('./native-participant-fixture-desk.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for browser checks');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const proof='#participant-role,#participant-funded,#participant-remaining';

async function fresh(browser,origin,width,check){
 const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 const actions=[],errors=[];
 try{
  await ctx.route('**/*',async route=>{
   const r=route.request(),u=new URL(r.url());
   actions.push({path:u.pathname,origin:u.origin,method:r.method(),hash:u.hash,search:u.search});
   return u.origin===origin?route.continue():route.abort();
  });
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  await check(page,actions);
  a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
  a.deepEqual(await ctx.cookies(),[]);a.deepEqual(errors,[]);
  a.ok(actions.every(x=>x.origin===origin&&!x.hash&&!x.search));
 }finally{await ctx.close();}
}
async function submit(page,status){
 const button=page.getByRole('button',{name:'Check fixture round and address'});
 const [response]=await Promise.all([page.waitForNavigation(),button.press('Enter')]);
 a.equal(response.status(),status);
}
async function skip(page){
 const old=page.url();
 await page.getByRole('link',{name:'Skip to participant check'}).focus();
 await page.keyboard.press('Enter');
 a.equal(await page.evaluate(()=>document.activeElement.id),'main');
 a.equal(page.url(),old);
}
async function main(){
 const browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 const official=await startNativePublicParticipantPreview();const widths=[320,390,1440];
 let ordinary=0,rehearsals=0,withheld=0,officialLoads=0,keyboardSkips=0,retries=0;
 try{
  for(const w of widths){
   const f=await publicParticipantFixture();const {server,sample,ordinary:[one,two],readCount}=f;
   try{
    await fresh(browser,server.origin,w,async(p,actions)=>{
     const before=readCount();
     a.equal((await p.goto(one.url)).status(),200);
     await p.locator('#round-share-form').waitFor({state:'visible'});
     a.equal(await p.locator('#account').inputValue(),'');
     a.equal(await p.locator(proof).count(),0);
     await skip(p);keyboardSkips++;a.equal(readCount(),before);
     a.match(await p.locator('#round-link-status').innerText(),/Shared round details loaded/);
     await p.locator('#account').fill(one.recipient);await submit(p,200);
     a.equal(p.url(),one.url);
     a.equal(await p.locator('#participant-round').innerText(),one.f.r.round);
     a.equal(await p.locator('#participant-role').innerText(),'Assigned recipient in this fixture');
     await skip(p);keyboardSkips++;
     a.equal(await p.locator('#participant-role').innerText(),'Assigned recipient in this fixture');
     a.equal(actions.filter(r=>r.method==='POST').length,1);a.equal(readCount(),before+3);
    });
    ordinary++;
    await fresh(browser,server.origin,w,async(p,actions)=>{
     const before=readCount();
     a.equal((await p.goto(server.origin)).status(),200);
     a.equal(await p.locator('#round-share-form').isVisible(),false);
     const sharedLink=new URL(two.url);sharedLink.port='65532';
     await p.getByLabel('RoundClose link').fill(sharedLink.href);
     await p.getByRole('button',{name:'Open a shared round',exact:true}).press('Enter');
     await p.locator('#round-share-form').waitFor({state:'visible'});
     const account=p.locator('#account');
     await account.evaluate(node=>{if(document.activeElement!==node)throw Error('Participant address should receive focus.');});
     a.equal(await account.inputValue(),'');a.equal(readCount(),before);
     a.match(await p.locator('#shared-round-message').innerText(),/No website was opened/);
     a.equal(new URL(p.url()).origin,server.origin);
     await account.fill(two.reviewer);await submit(p,200);
     a.equal(await p.locator('#participant-round').innerText(),two.f.r.round);
     a.equal(await p.locator('#participant-role').innerText(),'Assigned reviewer in this fixture');
     a.equal(actions.filter(r=>r.method==='POST').length,1);
    });
    ordinary++;
    await fresh(browser,server.origin,w,async(p,actions)=>{
     const before=readCount();
     a.equal((await p.goto(server.origin)).status(),200);
     await p.getByRole('link',{name:'Try a simulated rehearsal',exact:true}).press('Enter');
     await p.locator('#round-share-form').waitFor({state:'visible'});
     a.match(await p.locator('#round-link-status').innerText(),/Simulated rehearsal loaded/);
     a.equal(await p.locator('#account').inputValue(),sample.recipient);a.equal(readCount(),before);
     await submit(p,200);a.equal(await p.locator('#participant-round').innerText(),sample.f.r.round);
     a.equal(actions.filter(r=>r.method==='POST').length,1);
    });
    rehearsals++;
    await fresh(browser,server.origin,w,async(p,actions)=>{
     const before=readCount();
     a.equal((await p.goto(server.origin)).status(),200);
     const fake=new URL(one.url);fake.hostname='different.invalid';
     await p.getByLabel('RoundClose link').fill(fake.href);
     await p.getByRole('button',{name:'Open a shared round',exact:true}).press('Enter');
     await p.getByText('That is not a valid RoundClose link.',{exact:true}).waitFor();
     await skip(p);keyboardSkips++;
     a.equal(await p.locator('#round-share-form').isVisible(),false);a.equal(await p.locator(proof).count(),0);
     a.equal(readCount(),before);a.ok(actions.every(r=>r.method==='GET'));
    });
    withheld++;
    await fresh(browser,server.origin,w,async(p,actions)=>{
     const crossed=one.url.replace(one.f.r.round,two.f.r.round);
     a.equal((await p.goto(crossed)).status(),200);
     await p.locator('#round-share-form').waitFor({state:'visible'});
     await p.locator('#account').fill(one.recipient);await submit(p,422);
     a.match(await p.getByRole('alert').innerText(),/No amounts or assignment are shown/);
     a.equal(await p.locator(proof).count(),0);a.equal(actions.filter(r=>r.method==='POST').length,1);
    });
    withheld++;
    await fresh(browser,server.origin,w,async(p,actions)=>{
     a.equal((await p.goto(one.url)).status(),200);
     await p.locator('#round-share-form').waitFor({state:'visible'});
     one.f.mode('stale');
     await p.locator('#account').fill(one.recipient);await submit(p,422);
     a.equal(p.url(),one.url);
     await p.locator('#round-share-form').waitFor({state:'visible'});
     a.equal(await p.locator(proof).count(),0);
     a.match(await p.getByRole('alert').innerText(),/No amounts or assignment are shown/);
     one.f.mode('exact');
     await p.locator('#account').fill(one.recipient);await submit(p,200);
     a.equal(p.url(),one.url);a.equal(await p.locator('#participant-round').innerText(),one.f.r.round);
     a.equal(actions.filter(r=>r.method==='POST').length,2);
    });
    retries++;
   }finally{await server.close();}
   await fresh(browser,official.origin,w,async(p,actions)=>{
    a.equal((await p.goto(official.origin)).status(),200);
    a.equal(await p.getByText('Open a shared round',{exact:true}).count(),2);
    a.equal(await p.locator('#round-share-form').isVisible(),false);
    await p.getByRole('link',{name:'Try a Testnet rehearsal',exact:true}).click();
    await p.locator('#round-share-form').waitFor({state:'visible'});
    a.match(await p.locator('#account').inputValue(),/^G[A-Z2-7]{55}$/);
    a.equal(await p.locator(proof).count(),0);
    a.ok(actions.every(r=>r.method==='GET'));
   });
   officialLoads++;
  }
  console.log(JSON.stringify({chromium:browser.version(),widths,ordinary,rehearsals,withheld,officialLoads,keyboardSkips,retries,publicExposure:0,realRpc:0,walletCalls:0,ledgerWrites:0}));
 }finally{await browser.close();await official.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
