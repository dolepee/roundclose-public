'use strict';

// Actual cold browsers and an isolated loopback HTTPS ingress. The throwaway
// synthetic certificate is used only here; no system trust is changed.
const a=require('node:assert/strict');
const {once}=require('node:events');
const {mkdtempSync,readFileSync,rmSync}=require('node:fs');
const {createServer}=require('node:https');
const {request}=require('node:http');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {publicParticipantFixture}=require('./native-public-participant-fixture.cjs');
const {verifiedReferences}=require('./native-round-sharing-fixture.cjs');
const {publicShareUrl}=require('./native-round-share-link.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for isolated browser checks');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const close=server=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
const forms='/organizer/native-current-round';

async function tlsFixture(){
 const dir=mkdtempSync(join(tmpdir(),'roundclose-https-fixture.'));
 const key=join(dir,'test-key.pem'),cert=join(dir,'test-cert.pem');
 let front,fixture;
 try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
   '-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  let backend;
  front=createServer({key:readFileSync(key),cert:readFileSync(cert)},(req,res)=>{
   if(!backend){res.writeHead(503);return res.end();}
   // Fixed own loopback target, independent of request Host or URL authority.
   const up=request({hostname:'127.0.0.1',port:backend,path:req.url,method:req.method,headers:req.headers},out=>{
    res.writeHead(out.statusCode,out.headers);out.pipe(res);
   });
   up.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
   req.pipe(up);
  });
  const origin='https://127.0.0.1:'+await listen(front);
  fixture=await publicParticipantFixture({participantPublicOrigin:origin});
  backend=Number(new URL(fixture.server.loopbackOrigin).port);
  return {origin,...fixture,async close(){await close(front);await fixture.server.close();rmSync(dir,{recursive:true,force:true});}};
 }catch(error){
  if(front?.listening)await close(front);
  if(fixture)await fixture.server.close();
  rmSync(dir,{recursive:true,force:true});
  throw error;
 }
}
async function session(browser,origin,width,check){
 const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',ignoreHTTPSErrors:origin.startsWith('https:')});
 const requests=[],errors=[];
 try{
  await ctx.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());requests.push({origin:u.origin,path:u.pathname,method:req.method(),hash:u.hash,query:u.search});
   return u.origin===origin?route.continue():route.abort();
  });
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  const result=await check(page,requests);
  a.deepEqual(await ctx.cookies(),[]);a.deepEqual(errors,[]);
  a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
  a.ok(requests.every(x=>x.origin===origin&&!x.hash&&!x.query));
  return result;
 }finally{await ctx.close();}
}
async function main(){
 const widths=[320,390,1440];
 const browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 let issued=0,opened=0,negative=0,keyboard=0;
 try{
  for(const width of widths){
   const f=await tlsFixture();
   try{
    const [one,two]=f.ordinary;
    const shared=[];
    for(const [i,fixture] of f.ordinary.entries()){
     const refs=await verifiedReferences(fixture.f);
     const app=fixture.f.app({participantPublicOrigin:f.origin});
     const privateOrigin='http://127.0.0.1:'+await listen(app);
     try{
      const direct=await session(browser,privateOrigin,width,async(page,requests)=>{
       a.equal((await page.goto(privateOrigin+forms)).status(),200);
       a.equal(await page.locator('#participant-share-url').count(),0);
       await page.locator('#deployReference').fill(refs.deployReference);
       await page.locator('#fundReference').fill(refs.fundReference);
       const [reply]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Verify current round'}).press('Enter')]);
       a.equal(reply.status(),200);
       a.equal(await page.locator('#receipt-verified').innerText(),'Synthetic funding verified');
       const link=await page.locator('#participant-share-url').inputValue();
       a.equal(link,publicShareUrl(fixture.locator,true,f.origin));
       a.equal(await page.locator('#participant-share-open').getAttribute('href'),link);
       a.ok(!link.includes(fixture.recipient)&&!link.includes(fixture.reviewer));
       a.equal(requests.filter(x=>x.method==='POST').length,1);
       return link;
      });
      shared.push(direct);issued++;
      const before=f.readCount();
      await session(browser,f.origin,width,async(page,requests)=>{
       a.equal((await page.goto(direct)).status(),200);
       a.equal(page.url(),direct);a.equal(f.readCount(),before);
       a.equal(await page.locator('#account').inputValue(),'');
       a.equal(await page.locator('#participant-role,#participant-funded').count(),0);
       await page.getByRole('link',{name:'Skip to participant check'}).focus();await page.keyboard.press('Enter');
       a.equal(await page.evaluate(()=>document.activeElement.id),'main');a.equal(page.url(),direct);keyboard++;
       await page.locator('#account').fill(i?fixture.reviewer:fixture.recipient);
       const [receipt]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Check fixture round and address'}).press('Enter')]);
       a.equal(receipt.status(),200);a.equal(page.url(),direct);
       a.equal(await page.locator('#participant-round').innerText(),fixture.f.r.round);
       a.equal(await page.locator('#participant-role').innerText(),i?'Assigned reviewer in this fixture':'Assigned recipient in this fixture');
       a.equal(await page.locator('#participant-funded').innerText(),'0.9 fixture XLM');
       a.equal(requests.filter(x=>x.method==='POST').length,1);a.equal(f.readCount(),before+3);
      });
      opened++;
     }finally{await close(app);}
    }
    a.notEqual(shared[0],shared[1]);
    await session(browser,f.origin,width,async(page)=>{
     const before=f.readCount();
     for(const path of ['/organizer',forms,'/participant-wallet.js','/payout/prepare'])
      a.equal((await page.goto(f.origin+path)).status(),404);
     a.equal(f.readCount(),before);
     a.equal((await page.goto(f.origin)).status(),200);
     const wrongOrigin=new URL(shared[0]);wrongOrigin.hostname='different.invalid';
     await page.getByLabel('RoundClose link').fill(wrongOrigin.href);
     await page.getByRole('button',{name:'Open a shared round',exact:true}).press('Enter');
     await page.getByText('That is not a valid RoundClose link.',{exact:true}).waitFor();
     a.equal(await page.locator('#round-share-form').isVisible(),false);
     a.equal(f.readCount(),before);
     const cross=shared[0].replace(one.f.r.round,two.f.r.round);
     await page.goto(cross); // Fragment-only navigation does not have an HTTP response.
     a.equal(page.url(),cross);
     await page.locator('#round-share-form').waitFor({state:'visible'});
     await page.locator('#account').fill(one.recipient);
     const [noProof]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Check fixture round and address'}).press('Enter')]);
     a.equal(noProof.status(),422);
     a.match(await page.getByRole('alert').innerText(),/No amounts or assignment are shown/);
     a.equal(await page.locator('#participant-role,#participant-funded').count(),0);
    });
    negative++;
   }finally{await f.close();}
  }
  console.log(JSON.stringify({chromium:browser.version(),widths,issued,opened,negative,keyboard,localTLSOnly:true,realRpc:0,walletCalls:0,ledgerWrites:0,publicExposure:0}));
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
