'use strict';

const a=require('node:assert/strict');
const {shareFixture}=require('./native-round-sharing-fixture.cjs');
const {startNativeRoundSharingDesk}=require('./native-participant-fixture-desk.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for browser checks');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const hidden='#participant-result,#participant-role,#participant-funded,#participant-remaining';

async function browserSession(browser,origin,width,check){
 const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 try{
  const requests=[],errors=[];
  await ctx.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   requests.push({method:req.method(),url,origin:req.method()==='POST'?(await req.allHeaders()).origin:null});
   if(url.origin!==origin) return route.abort();
   return route.continue();
  });
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(String(e)));
  const result=await check(page,requests);
  a.deepEqual(await ctx.cookies(),[]);
  a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
  a.deepEqual(errors,[]);a.ok(requests.every(r=>r.url.origin===origin&&!r.url.hash&&!r.url.search));
  return result;
 }finally{await ctx.close();}
}
async function keyboardSkip(page,{firstTab=false}={}){
 const url=page.url(),link=page.getByRole('link',{name:'Skip to participant check'});
 if(firstTab)await page.keyboard.press('Tab');
 else await link.focus();
 a.equal(await page.evaluate(()=>document.activeElement.id),'round-skip');
 await page.keyboard.press('Enter');
 a.equal(await page.evaluate(()=>document.activeElement.id),'main');
 a.equal(page.url(),url);
}
async function main(){
 const [one,two]=await Promise.all([shareFixture(),shareFixture()]);
 const official=await startNativeRoundSharingDesk();
 const browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 const widths=[320,390,1440];let shares=0,freshOpens=0,withheld=0,officialLanding=0,keyboardSkips=0;
 try{
  for(const w of widths){
   const links=[];
   for(const {f,desk,organizer,refs,recipient,locator} of [one,two]){
    f.mode('exact');f.calls.splice(0);
    const share=await browserSession(browser,desk.origin,w,async(p,calls)=>{
     a.equal((await p.goto(organizer)).status(),200);
     a.equal(await p.locator('#participant-share-url').count(),0);a.deepEqual(f.calls,[]);
     await p.locator('#deployReference').fill(refs.deployReference);
     await p.locator('#fundReference').fill(refs.fundReference);
     const [r]=await Promise.all([p.waitForNavigation(),p.getByRole('button',{name:'Verify current round'}).click()]);
     a.equal(r.status(),200);a.equal(await p.locator('#receipt-verified').innerText(),'Synthetic funding verified');
     const text=await p.locator('#participant-share-url').inputValue();
     a.ok(!text.includes(recipient));a.ok(!text.includes('draft'));
     a.equal(await p.locator('#participant-share-open').getAttribute('href'),text);
     a.equal(calls.filter(c=>c.method==='POST'&&c.origin===desk.origin).length,1);
     return text;
    });
    links.push(share);shares++;f.calls.splice(0);
    await browserSession(browser,desk.origin,w,async(p,calls)=>{
     a.equal((await p.goto(share)).status(),200);
     a.deepEqual(f.calls,[]);a.equal(await p.locator(hidden).count(),0);
     a.match(await p.locator('#round-link-status').innerText(),/Shared round details loaded/);
     a.equal(await p.locator('#account').inputValue(),'');a.equal(await p.locator('#deployReference,#fundReference').count(),0);
     const loadedLocator=await p.locator('#locator').inputValue();
     await keyboardSkip(p,{firstTab:true});keyboardSkips++;
     a.equal(await p.locator('#locator').inputValue(),loadedLocator);
     a.equal(await p.getByRole('button',{name:'Check fixture round and address'}).isDisabled(),false);
     a.deepEqual(f.calls,[]);
     await p.locator('#account').fill(recipient);
     const [r]=await Promise.all([p.waitForNavigation(),p.getByRole('button',{name:'Check fixture round and address'}).click()]);
     a.equal(r.status(),200);a.equal(await p.locator('#participant-role').innerText(),'Assigned recipient in this fixture');
     a.equal(await p.locator('#participant-round').innerText(),JSON.parse(locator).round);
     a.equal(await p.locator('#participant-remaining').innerText(),'0.9 fixture XLM');
     await keyboardSkip(p);keyboardSkips++;
     a.equal(await p.locator('#participant-role').innerText(),'Assigned recipient in this fixture');
     a.equal(await p.locator('#participant-round').innerText(),JSON.parse(locator).round);
     a.equal(await p.locator('#participant-remaining').innerText(),'0.9 fixture XLM');
     a.equal(calls.filter(c=>c.method==='POST'&&c.origin===desk.origin).length,1);
     await p.evaluate(()=>{window.location.hash='round-v1=invalid';});
     await p.locator('#participant-result').waitFor({state:'detached'});
     a.equal(await p.locator(hidden).count(),0);
    });
    freshOpens++;
   }
   one.f.calls.splice(0);
   await browserSession(browser,one.desk.origin,w,async(p,calls)=>{
    a.equal((await p.goto(one.desk.url+'#round-v1=invalid')).status(),200);
    a.match(await p.locator('#round-link-status').innerText(),/not valid/);
    await keyboardSkip(p,{firstTab:true});keyboardSkips++;
    a.match(await p.locator('#round-link-status').innerText(),/not valid/);
    a.equal(await p.getByRole('button',{name:'Check fixture round and address'}).isDisabled(),true);
    a.equal(await p.locator(hidden).count(),0);a.deepEqual(one.f.calls,[]);
    a.ok(calls.every(c=>c.method==='GET'));
   });
   withheld++;
   const cross=links[0].replace(JSON.parse(one.locator).round,JSON.parse(two.locator).round);
   await browserSession(browser,one.desk.origin,w,async(p,calls)=>{
    a.equal((await p.goto(cross)).status(),200);
    a.deepEqual(one.f.calls,[]);a.equal(await p.locator(hidden).count(),0);
    await p.locator('#account').fill(one.recipient);
    const [r]=await Promise.all([p.waitForNavigation(),p.getByRole('button',{name:'Check fixture round and address'}).click()]);
    a.equal(r.status(),422);a.equal(await p.locator(hidden).count(),0);
    a.match(await p.getByRole('alert').innerText(),/No amounts or assignment are shown/);
    a.equal(calls.filter(c=>c.method==='POST'&&c.origin===one.desk.origin).length,1);
   });
   withheld++;
   await browserSession(browser,official.origin,w,async(p,calls)=>{
    a.equal((await p.goto(official.origin)).status(),200);
    a.equal(await p.locator(hidden).count(),0);
    a.equal(await p.locator('#account').inputValue(),'');
    await p.getByRole('link',{name:'Try the public Testnet rehearsal'}).click();
    await p.getByText(/Public Testnet rehearsal loaded/).waitFor();
    a.match(await p.locator('#account').inputValue(),/^G[A-Z2-7]{55}$/);
    await keyboardSkip(p);keyboardSkips++;
    a.match(await p.locator('#account').inputValue(),/^G[A-Z2-7]{55}$/);
    a.equal(await p.getByRole('button',{name:'Check Testnet round and address'}).isDisabled(),false);
    a.equal(await p.locator(hidden).count(),0);
    a.ok(calls.every(c=>c.method==='GET'));
   });
   officialLanding++;
  }
  console.log(JSON.stringify({chromium:browser.version(),widths,shares,freshOpens,withheld,officialLanding,keyboardSkips,realRpc:0,walletCalls:0,ledgerWrites:0}));
 }finally{await browser.close();await Promise.all([one.desk.close(),two.desk.close(),official.close()]);}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
