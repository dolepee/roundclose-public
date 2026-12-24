'use strict';
// Actual worksheet, checked phase and controlled approval with zero outside HTTP.
const a=require('node:assert/strict');
const {once}=require('node:events');
const {Keypair,Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {createNativeOrganizerReadiness}=require('./native-wallet-freshness.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for isolated browser tests');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
async function main(){
 const key=Keypair.random(),other=Keypair.random().publicKey();
 let scenario,reads=[],closedAt,checked,signs=0,lastSigned='',resolveRead,releaseRead;
 const head=(envelope,i=0)=>{
  if(i===0){closedAt=Date.now();checked=envelope;}
  else reads.push(i);
  const expired=i===1&&scenario==='stale',seq=i===2&&scenario==='post-sequence';
  return {source:envelope.source,network:Networks.TESTNET,closedAt,
   ledger:expired?envelope.expiresBeforeLedger:envelope.ledger,hash:(expired?'24':'63').repeat(32),
   sequence:seq?envelope.sequence:String(BigInt(envelope.sequence)-1n)};
 };
 const readiness=p=>createNativeOrganizerReadiness({readFreshHead:()=>head(p.envelope)})(p);
 const {app,registry:r}=fixture('',{native:true,sponsor:key.publicKey(),nativeApprovalReadiness:readiness,
  nativeApprovalQa:{readFreshHead:async({envelope,readIndex})=>{
   const result=head(envelope,readIndex);
   if(scenario==='edited-during-read'&&readIndex===1)
    await new Promise(resolve=>{releaseRead=resolve;resolveRead();});
   return result;
  }}});
 app.listen(0,'127.0.0.1');await once(app,'listening');
 const base='http://127.0.0.1:'+app.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
  let n=0;
  for(const width of [320,390,1440]){
   for(const [kind,phase,expected,expectedReads,expectedSigns] of [
    ['deploy','deploy','signed-only-not-submitted',[1,2],1],['fund','fund','signed-only-not-submitted',[1,2],1],
    ['rejected','deploy','declined',[1],1],['wrong-account','deploy','not-requested',[],0],
    ['switched-account','deploy','wallet-account',[],0],['stale','deploy','ledger-unverified',[1],0],
    ['post-sequence','fund','ledger-unverified',[1,2],1],['edited-draft','deploy','draft-changed',[],0],
    ['edited-during-prompt','deploy','draft-changed',[1],1],['edited-during-read','deploy','draft-changed',[1],0],['missing-fixture','deploy','not-requested',[],0],
   ]){
    scenario=kind;reads=[];signs=0;lastSigned='';
    const ctx=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
    try{
     const requests=[],errors=[];
     let resolveSign,releaseSign;
     const signEntered=new Promise(resolve=>{resolveSign=resolve;});
     const readEntered=new Promise(resolve=>{resolveRead=resolve;});
     await ctx.route('**/*',route=>{
      const req=route.request(),u=new URL(req.url());
      requests.push([u.origin,u.pathname,req.method(),u.pathname==='/organizer/native-qa-read'?req.postData():null]);
      return u.origin===base?route.continue():route.abort();
     });
     await ctx.exposeBinding('signOnlyFixture',async(_frame,unsigned,options)=>{
      signs++;
      a.equal(unsigned,checked.xdr);a.deepEqual(options,{networkPassphrase:Networks.TESTNET,address:r.sponsor});
      if(kind==='rejected')return {error:'synthetic-sensitive-response'};
      if(kind==='edited-during-prompt')await new Promise(resolve=>{releaseSign=resolve;resolveSign();});
      const tx=TransactionBuilder.fromXDR(unsigned,Networks.TESTNET);
      tx.sign(key);lastSigned=tx.toXDR();
      return {signerAddress:r.sponsor,signedTxXdr:lastSigned};
     });
     await ctx.addInitScript(({organizer,other,testnet,kind})=>{
      window.approvalCalls=[];
      window.addressOverride='';
      window.freighterApi={signTransaction:()=>{throw Error('Real extension path must never run');}};
      if(kind==='missing-fixture')return;
      window.RoundCloseSyntheticOrganizerWallet=Object.freeze({
       kind:'roundclose-test-wallet',
       isConnected:()=>{approvalCalls.push('connection');return {isConnected:true};},
       getNetwork:()=>{approvalCalls.push('network');return {network:'TESTNET',networkPassphrase:testnet};},
       getAddress:()=>{approvalCalls.push('address');return {address:window.addressOverride||(kind==='wrong-account'?other:organizer)};},
       signTransaction:(...args)=>{approvalCalls.push('request-signature');return window.signOnlyFixture(...args);},
      });
     },{organizer:r.sponsor,other,testnet:Networks.TESTNET,kind});
     const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
     const press=async name=>{
      const [response]=await Promise.all([page.waitForNavigation(),page.getByRole('button',{name,exact:true}).press('Space')]);
      a.equal(response.status(),200);
     };
     await page.goto(base+'/organizer',{waitUntil:'load'});
     a.equal(await page.locator('#sponsor').inputValue(),'');
     a.equal(await page.locator('[data-approval-session]').count(),0);
     a.deepEqual(await page.evaluate(()=>window.approvalCalls),[]);
     for(const [k,v] of Object.entries(r.fields))await page.locator('#'+k).fill(v);
     await press('Preview draft');
     a.equal(await page.locator('[data-approval-session]').count(),0);
     await page.locator('#saltHex').fill(r.salt);await page.locator('#handoffPhase').selectOption(phase);
     if(phase==='fund')await page.locator('#deployHash').fill(r.deployHash);
     await press('Check selected phase');
     const root=page.locator('[data-approval-session]');
     a.match(await page.locator('#organizer-approval-readiness').innerText(),/Synthetic Testnet fixture/);
     if(phase==='fund'){
      a.match(await page.locator('#testnet-handoff').innerText(),/Checked simulated deployment reference/);
      a.equal(await page.locator('#testnet-handoff a[href^="https:"]').count(),0);
     }
     a.match(await root.innerText(),/Isolated Stellar Testnet fixture/);
     const values=await root.innerText();
     for(const term of [r.sponsor,r.round,checked.hash,checked.expires,String(checked.expiresBeforeLedger),phase==='deploy'?'Deploy round':'Fund round','0.9 test XLM'])
      a.ok(values.includes(term),'visible exact '+term);
     a.ok(values.includes((Number(checked.feeStroops)/1e7).toString()+' test XLM'));
     a.deepEqual(await page.evaluate(()=>window.approvalCalls),[]);
     const connect=root.getByRole('button',{name:'Connect synthetic Testnet wallet'});
     const terms=root.getByRole('checkbox');
     const request=root.getByRole('button',{name:'Request fixture wallet signature'});
     const connection=root.locator('[data-approval-connection]');
     a.equal(await terms.isDisabled(),true);a.equal(await request.isDisabled(),true);
     await connect.evaluate(el=>el.click());
     a.deepEqual(await page.evaluate(()=>window.approvalCalls),[]);
     await connect.press('Space');
     await page.waitForFunction(()=>!/^(Not connected|Checking)/.test(document.querySelector('[data-approval-connection]').textContent));
     if(kind==='wrong-account'||kind==='missing-fixture'){
      a.match(await connection.innerText(),/Could not confirm|No synthetic wallet/);
      a.equal(await terms.isDisabled(),true);a.equal(await request.isDisabled(),true);
     }else{
      a.match(await connection.innerText(),/connected. No signature/);
      a.equal(await terms.isEnabled(),true);
      await terms.press('Space');a.equal(signs,0);
      await request.evaluate(el=>el.click());a.equal(signs,0);
      if(kind==='switched-account')await page.evaluate(k=>{window.addressOverride=k;},other);
      if(kind==='edited-draft'){await page.locator('#title').fill('Changed before click');a.equal(await request.isDisabled(),true);}
      else{
       await request.press('Space');
       if(kind==='edited-during-prompt'||kind==='edited-during-read'){
        const signing=kind==='edited-during-prompt';
        let wait;
        try{await Promise.race([signing?signEntered:readEntered,
         new Promise((_,reject)=>{wait=setTimeout(()=>reject(Error('Synthetic pending check was not reached')),6000);})]);}
        finally{clearTimeout(wait);}
        await page.locator('#title').fill('Changed while waiting');
        (signing?releaseSign:releaseRead)();
       }
      }
     }
     await page.waitForFunction(v=>document.querySelector('[data-approval-session]').dataset.approvalResult===v,expected,{timeout:6000});
     if(kind==='edited-during-prompt'||kind==='edited-during-read')await page.waitForFunction(()=>!document.querySelector('[data-approval-session]').hasAttribute('aria-busy'));
     const approval=await root.locator('#fixture-approval-state').innerText();
     if(expected==='signed-only-not-submitted')a.match(approval,/Test signature verified.*not submitted/);
     else a.doesNotMatch(approval,/signature verified/);
     a.equal(await root.locator('#fixture-submission-state').innerText(),'Not submitted. No receipt and no funds moved.');
     a.equal(await root.getByRole('button',{name:/send|submit|broadcast/i}).count(),0);
     a.equal(await root.locator('form').count(),0);
     a.doesNotMatch(await page.content(),/synthetic-sensitive-response/);
     if(lastSigned){
      a.ok(!(await page.content()).includes(lastSigned));
      a.ok((await page.evaluate(()=>Object.keys(localStorage).length+Object.keys(sessionStorage).length))===0);
     }
     a.deepEqual(await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
     a.deepEqual(errors,[]);
     a.deepEqual(reads,expectedReads,kind);a.equal(signs,expectedSigns,kind);
     a.ok(requests.every(([origin,p,m,data])=>origin===base&&
      (m==='GET'||m==='POST'&&['/organizer/preview','/organizer/chain','/organizer/native-qa-read'].includes(p))&&
      (data===null||/^session=[a-f0-9]{48}$/.test(data))));
     n++;
    }finally{await ctx.close();}
   }
  }
  console.log(JSON.stringify({chromium:browser.version(),actualOrganizerApprovalQaCases:n,widths:[320,390,1440],
   externalRequests:0,realWalletCalls:0,liveSignatures:0,submissions:0}));
 }finally{
  if(browser)await browser.close();await new Promise(resolve=>app.close(resolve));
 }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
