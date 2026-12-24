'use strict';

// Exercise the bundled official Varial client and real HTTP worksheet.
// The connection responder supplies disposable public fixture addresses only;
// no extension, private wallet profile, remote calls, signing or send.
const a=require('node:assert/strict');
const {once}=require('node:events');
const {Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {createApp}=require('./server.cjs');
const tools=process.env.ROUND_UI_TOOLS;
if(!tools)throw Error('Set ROUND_UI_TOOLS to a directory with playwright-core');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const executablePath=process.env.ROUND_UI_CHROME;
if(!executablePath)throw Error('Set ROUND_UI_CHROME to an installed isolated test Chromium executable');
const connect='REQUEST_CONNECTION_STATUS',network='REQUEST_NETWORK_DETAILS',access='REQUEST_ACCESS',address='REQUEST_PUBLIC_KEY';
async function main(){
  const f=fixture('',{native:true,nativeWalletSetup:true}), {app,registry:v}=f;
  const other=v.fields.reviewer1, issued=fixture().registry.asset;
  const off=createApp({localOnly:true,nativeWalletSetup:true});
  app.listen(0,'127.0.0.1');off.listen(0,'127.0.0.1');
  await Promise.all([once(app,'listening'),once(off,'listening')]);
  const base='http://127.0.0.1:'+app.address().port, defaultBase='http://127.0.0.1:'+off.address().port;
  let browser, passed=0;
  try{
    browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
    const full=[connect,network,access,address,network];
    for(const [width,height] of [[320,650],[390,844],[1440,900]]){
      for(const [id,expected,calls] of [
        ['native',/selected account was entered/,full],
        ['missing',/not available/, [connect]],
        ['mainnet',/did not request access/, [connect,network]],
        ['custom network',/did not request access/, [connect,network]],
        ['denied',/was not granted/,[connect,network,access]],
        ['malformed',/did not return a public Stellar account/,[connect,network,access]],
        ['account changed',/changed account or network/,[connect,network,access,address]],
        ['network changed',/changed account or network/,full],
        ['draft organizer mismatch',/organizer field was not changed/,full],
        ['draft asset conflict',/already uses a different test asset/,[]],
      ]){
        const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});
        const requests=[],errors=[];
        await ctx.route('**/*',route=>{
          const u=new URL(route.request().url());
          requests.push({url:u.href,origin:u.origin,method:route.request().method()});
          return [base,defaultBase].includes(u.origin)?route.continue():route.abort();
        });
        await ctx.addInitScript(({id,sponsor,other,testnet,mainnet})=>{
          globalThis.testWalletCalls=[];
          let networks=0;
          window.addEventListener('message',event=>{
            const m=event.data;
            if(event.source!==window||m?.source!=='FREIGHTER_EXTERNAL_MSG_REQUEST')return;
            globalThis.testWalletCalls.push(m.type);
            let response={};
            if(m.type==='REQUEST_CONNECTION_STATUS')response={isConnected:id!=='missing'};
            if(m.type==='REQUEST_NETWORK_DETAILS'){
              networks++;
              const name=id==='mainnet'||(id==='network changed'&&networks===2)?'PUBLIC':id==='custom network'?'CUSTOM':'TESTNET';
              response={networkDetails:{network:name,networkPassphrase:name==='PUBLIC'?mainnet:testnet}};
            }
            if(m.type==='REQUEST_ACCESS')
              response=id==='denied'?{apiError:{code:-4,message:'raw wallet error must not appear'}}:{publicKey:id==='malformed'?'not an address':sponsor};
            if(m.type==='REQUEST_PUBLIC_KEY')response={publicKey:id==='account changed'?other:sponsor};
            window.postMessage({source:'FREIGHTER_EXTERNAL_MSG_RESPONSE',messagedId:m.messageId,...response},window.location.origin);
          });
        },{id,sponsor:v.sponsor,other,testnet:Networks.TESTNET,mainnet:Networks.PUBLIC});
        const page=await ctx.newPage();
        page.on('pageerror',e=>errors.push(e.message));
        await page.goto(base+'/organizer',{waitUntil:'domcontentloaded'});
        const button=page.getByRole('button',{name:'Use my Varial Testnet account',exact:true});
        const status=page.locator('#native-wallet-status'), sponsor=page.locator('#sponsor'),asset=page.locator('#asset');
        a.equal(await button.isEnabled(),true);
        a.ok((await button.boundingBox()).height>=44);
        a.deepEqual(await page.evaluate(()=>window.testWalletCalls),[],'No wallet call before click');
        if(id==='draft organizer mismatch')await sponsor.fill(other);
        if(id==='draft asset conflict')await asset.fill(issued);
        await button.press('Space');
        await page.waitForFunction(({source,flags})=>new RegExp(source,flags).test(document.querySelector('#native-wallet-status')?.textContent),
          {source:expected.source,flags:expected.flags});
        a.doesNotMatch(await status.innerText(),/raw wallet error/);
        a.deepEqual(await page.evaluate(()=>window.testWalletCalls),calls);
        a.equal(await sponsor.inputValue(),id==='native'?v.sponsor:id==='draft organizer mismatch'?other:'');
        a.equal(await asset.inputValue(),id==='native'?v.asset:id==='draft asset conflict'?issued:'');
        a.deepEqual(await page.evaluate(()=>[window.innerWidth,document.documentElement.scrollWidth]),[width,width]);
        a.deepEqual(errors,[]);
        a.ok(requests.every(r=>r.origin===base&&r.method==='GET'));
        if(id==='native'){
          for(const [field,value] of Object.entries(v.fields))if(!['sponsor','asset'].includes(field))await page.locator('#'+field).fill(value);
          const post=async button=>{const [r]=await Promise.all([page.waitForNavigation(),button.click()]);a.equal(r.status(),200);};
          await post(page.getByRole('button',{name:'Preview draft',exact:true}));
          const save=JSON.parse(await page.locator('#planner-input').inputValue());
          a.equal(save.fields.sponsor,v.sponsor);
          a.equal(save.fields.asset,v.asset);
          a.ok(await page.getByText('Held in plan',{exact:true}).isVisible());
          await page.locator('#saltHex').fill(v.salt);
          await post(page.getByRole('button',{name:'Check selected phase',exact:true}));
          const xdr=await page.locator('#organizer-envelope-xdr').inputValue();
          const deploy=TransactionBuilder.fromXDR(xdr,Networks.TESTNET);
          a.equal(deploy.source,v.sponsor);a.equal(deploy.signatures.length,0);
          a.equal(deploy.operations[0].func.type,'hostFunctionTypeCreateContractV2');
          a.match(await page.locator('#organizer-unsigned-envelope').innerText(),/Do not sign or submit/);
          await page.locator('#handoffPhase').selectOption('fund');
          await page.locator('#deployHash').fill(v.deployHash);
          await post(page.getByRole('button',{name:'Check selected phase',exact:true}));
          const fund=TransactionBuilder.fromXDR(await page.locator('#organizer-envelope-xdr').inputValue(),Networks.TESTNET);
          a.equal(fund.source,v.sponsor);a.equal(fund.signatures.length,0);
          a.equal(Buffer.from(fund.operations[0].func.invokeContract.functionName.bytes).toString(),'fund');
          a.match(await page.locator('#organizer-unsigned-envelope').innerText(),/Do not sign or submit/);
          a.ok(requests.every(r=>r.origin===base&&['GET','POST'].includes(r.method)));
        }
        await ctx.close();passed++;
      }
    }
    const p=await browser.newPage();
    await p.goto(defaultBase+'/organizer');
    a.equal(await p.locator('.op-wallet-panel, script').count(),0);
    await p.goto(base+'/organizer?example=1');
    a.equal(await p.locator('.op-wallet-panel, script').count(),0);
    a.deepEqual(f.metrics(),{chainReads:6,simulations:6,attempts:6});
    console.log(JSON.stringify({browser:browser.version(),validAndNegativeBrowserScenarios:passed,additionalIsolationCases:2,
      viewportWidths:[320,390,1440],fixtureOnlyUnsignedPreviews:6,realWalletRequests:0,signed:0,submitted:0}));
  }finally{
    if(browser)await browser.close();
    await Promise.all([app,off].map(a=>new Promise(resolve=>a.close(resolve))));
  }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
