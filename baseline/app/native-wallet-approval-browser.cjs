'use strict';

// Inert signing test host, never mounted by app/server.cjs. Use the actual
// pinned Stellar and Varial browser bundles with an in-memory synthetic wallet.
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createServer}=require('node:http'),{once}=require('node:events');
const {Keypair,Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const tools=process.env.ROUND_UI_TOOLS, executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for the isolated browser tests');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const shared={
 './organizer-asset.cjs':fs.readFileSync(path.join(__dirname,'organizer-asset.cjs'),'utf8'),
 './organizer-testnet-identity.cjs':fs.readFileSync(path.join(__dirname,'organizer-testnet-identity.cjs'),'utf8'),
 './native-wallet-approval.cjs':fs.readFileSync(path.join(__dirname,'native-wallet-approval.cjs'),'utf8'),
 './native-organizer-approval-control.cjs':fs.readFileSync(path.join(__dirname,'native-organizer-approval-control.cjs'),'utf8'),
};
const modules=Object.entries(shared).map(([name,body])=>JSON.stringify(name)+':function(require,module,exports){\n'+body+'\n}').join(',\n');
const glue=`'use strict';
(() => {
 const factories={${modules}}, evaluated={};
 function load(name){
  if(name==='@stellar/stellar-sdk')return window.StellarSdk;
  if(evaluated[name])return evaluated[name].exports;
  const module={exports:{}};evaluated[name]=module;
  factories[name](load,module,module.exports);return module.exports;
 }
 const data=window.approvalFixture,view=load('./native-organizer-approval-control.cjs');
 document.getElementById('approval-fixture').innerHTML=view.renderOrganizerApprovalControl(data.tx);
 const root=document.querySelector('[data-organizer-approval-fixture]');
 let reads=0;
 const control=load('./native-wallet-approval.cjs').createOrganizerApproval({
  wallet:window.freighterApi,clock:()=>data.now,
  readFreshHead:async source=>{
   reads++;const expired=(data.kind==='stale after'&&reads===2)||data.kind==='stale before';
   return {network:data.testnet,ledger:expired?data.tx.expiresBeforeLedger:data.tx.ledger,
    source,sequence:data.kind==='sequence changed'&&reads===2?'77':(BigInt(data.tx.sequence)-1n).toString(),closedAt:data.now,hash:(expired?'56':'67').repeat(32)};
  },
 });
 view.wireOrganizerApprovalControl({root,envelope:data.tx,feeCapStroops:40000000n,approval:control});
})();
`;
const stellar=path.join(path.dirname(require.resolve('@stellar/stellar-sdk')),'../../dist/stellar-sdk.min.js');
const assets={
 '/stellar.js':()=>fs.readFileSync(stellar),
 '/varial.js':()=>fs.readFileSync(require.resolve('@stellar/varial-sdk')),
 '/approval-test.js':()=>glue,
 '/approval-test.css':()=>':root{color:#191c1d;background:#fbfaf7;font:16px/1.45 system-ui}body{margin:0}main{max-width:44rem;margin:1rem auto;padding:0 1rem;overflow-wrap:anywhere}dt{font-weight:700}dd{margin:0 0 .6rem}button{min-height:44px;padding:.45rem .8rem}label{display:flex;align-items:center;gap:.45rem;min-height:44px}input{min-width:1.2rem;min-height:1.2rem}button:focus-visible,input:focus-visible{outline:3px solid #385ba6;outline-offset:3px}',
};
async function main(){
 const key=Keypair.random(), wrong=Keypair.random(),f=fixture('',{native:true,sponsor:key.publicKey()});
 const deploy=(await f.run('deploy')).unsignedEnvelope,fund=(await f.run('fund')).unsignedEnvelope;
 const sign=e=>{const t=TransactionBuilder.fromXDR(e.xdr,Networks.TESTNET);t.sign(key);return t.toXDR();};
 const deploySigned=sign(deploy),fundSigned=sign(fund);
 const app=createServer((q,s)=>{
  s.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
  s.setHeader('X-Content-Type-Options','nosniff');
  if(q.method!=='GET'||!['/',...Object.keys(assets)].includes(q.url)){s.writeHead(404);return s.end();}
  if(q.url==='/'){
   s.setHeader('Content-Type','text/html; charset=utf-8');
   return s.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Isolated approval fixture</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/approval-test.css">'+
    '<script defer src="/stellar.js"></script><script defer src="/varial.js"></script><script defer src="/approval-test.js"></script>'+
    '<main id="approval-fixture"></main></html>');
  }
  s.setHeader('Content-Type',q.url.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8');s.end(assets[q.url]());
 }).listen(0,'127.0.0.1');
 try{
  await once(app,'listening');const base='http://127.0.0.1:'+app.address().port;
  const browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
  try{
   let n=0;const conn='REQUEST_CONNECTION_STATUS', net='REQUEST_NETWORK_DETAILS', pub='REQUEST_PUBLIC_KEY', sign='SUBMIT_TRANSACTION';
   const full=[conn,net,pub,sign,net,pub];
   for(const width of [320,390,1440]){
    for(const [kind,tx,walletXdr,result,expected,mt] of [
     ['deploy',deploy,deploySigned,'signed-only-not-submitted',full,1],
     ['fund',fund,fundSigned,'signed-only-not-submitted',full,1],
     ['declined',fund,fundSigned,'declined',[conn,net,pub,sign],1],
     ['wrong network',fund,fundSigned,'wallet-network',[conn,net],0],
     ['wrong account',fund,fundSigned,'wallet-account',[conn,net,pub],0],
     ['different signed action',fund,deploySigned,'wallet-response',[conn,net,pub,sign],1],
     ['stale before',fund,fundSigned,'expired',[conn,net,pub],0],
     ['stale after',fund,fundSigned,'expired',full,1],
     ['sequence changed',fund,fundSigned,'account-sequence',full,1],
    ]){
     const ctx=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
     const requests=[],errors=[];
     await ctx.route('**/*',r=>{
      const url=new URL(r.request().url());requests.push([url.origin,r.request().method()]);
      return url.origin===base&&r.request().method()==='GET'?r.continue():r.abort();
     });
     await ctx.addInitScript(data=>{
      window.approvalFixture=data;window.fixtureCalls=[];window.checkedSignFields=0;
      window.addEventListener('message',event=>{
       const r=event.data;
       if(event.source!==window||r?.source!=='FREIGHTER_EXTERNAL_MSG_REQUEST')return;
       window.fixtureCalls.push(r.type);
       let response={};
       if(r.type==='REQUEST_CONNECTION_STATUS')response={isConnected:true};
       if(r.type==='REQUEST_NETWORK_DETAILS')response={networkDetails:data.kind==='wrong network'?
        {network:'PUBLIC',networkPassphrase:data.mainnet}:{network:'TESTNET',networkPassphrase:data.testnet}};
       if(r.type==='REQUEST_PUBLIC_KEY')response={publicKey:data.kind==='wrong account'?data.other:data.tx.source};
       if(r.type==='SUBMIT_TRANSACTION'){
        // Legacy message name in Varial's SDK. This fixture returns a local
        // signature only; neither the browser nor server can make a chain call.
        if(r.transactionXdr===data.tx.xdr&&r.networkPassphrase===data.testnet&&r.accountToSign===data.tx.source)window.checkedSignFields++;
        response=data.kind==='declined'?{apiError:{code:-4,message:'untrusted responder error'}}:
         {signedTransaction:data.walletXdr,signerAddress:data.tx.source};
       }
       window.postMessage({source:'FREIGHTER_EXTERNAL_MSG_RESPONSE',messagedId:r.messageId,...response},window.location.origin);
      });
     },{kind,tx,walletXdr,testnet:Networks.TESTNET,mainnet:Networks.PUBLIC,other:wrong.publicKey(),now:Math.floor(Date.now()/1000)*1000});
     const page=await ctx.newPage(); page.on('pageerror',e=>errors.push(e.message));
     await page.goto(base,{waitUntil:'domcontentloaded'});
     a.deepEqual(await page.evaluate(()=>window.fixtureCalls),[]);
     const button=page.getByRole('button',{name:'Request fixture wallet signature'});
     const check=page.getByRole('checkbox',{name:/I checked the organizer/});
     a.equal(await button.isDisabled(),true);
     a.ok((await button.boundingBox()).height>=44);
     a.match(await page.locator('#fixture-submission-state').innerText(),/^Not submitted/);
     await check.press('Space');
     a.equal(await check.isChecked(),true);
     a.equal(await button.isEnabled(),true);
     a.deepEqual(await page.evaluate(()=>window.fixtureCalls),[],'confirming displayed terms is not wallet approval');
     await button.evaluate(el=>el.click());
     a.deepEqual(await page.evaluate(()=>window.fixtureCalls),[],'synthetic click may not request Wallet approval');
     await button.press('Space');
     await page.waitForFunction(v=>document.querySelector('[data-organizer-approval-fixture]')?.dataset.approvalResult===v,result,{timeout:6000});
     const approvalState=await page.locator('#fixture-approval-state').innerText();
     if(result==='signed-only-not-submitted')a.match(approvalState,/Test signature verified.*not submitted/);
     else a.doesNotMatch(approvalState,/Test signature verified/);
     a.match(await page.locator('#fixture-submission-state').innerText(),/^Not submitted\. No receipt and no funds moved\.$/);
     a.equal(await button.isDisabled(),true);
     a.equal(await page.getByRole('button',{name:/submit|broadcast|send/i}).count(),0);
     a.ok((await page.locator('main').innerText()).includes(tx.hash));
     a.ok(!(await page.locator('main').innerText()).includes(walletXdr),'never display signed XDR');
     a.deepEqual(await page.evaluate(()=>window.fixtureCalls),expected);
     a.equal(await page.evaluate(()=>window.checkedSignFields),mt);
     a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
     a.deepEqual(errors,[]);
     a.ok(requests.length>=4&&requests.every(x=>x[0]===base&&x[1]==='GET'));
     a.doesNotMatch(await page.locator('main').innerText(),/untrusted responder error/);
     await ctx.close();n++;
    }
   }
   console.log(JSON.stringify({chromium:browser.version(),isolatedApprovalScenarios:n,viewportWidths:[320,390,1440],realWalletRequests:0,onChainWrites:0,signedBytesSubmitted:0}));
  }finally{await browser.close();}
 }finally{await new Promise(resolve=>app.close(resolve));}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
