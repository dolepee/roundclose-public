'use strict';

// Product entry on loopback, synthetic ledger and in-memory test-only signer.
// Nothing mounts a wallet signing button, submission route, or actual chain.
const a=require('node:assert/strict'),{once}=require('node:events');
const {Keypair,Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {createNativeOrganizerReadiness}=require('./native-wallet-freshness.cjs');
const {createOrganizerApproval}=require('./native-wallet-approval.cjs');
const tools=process.env.ROUND_UI_TOOLS,executablePath=process.env.ROUND_UI_CHROME;
if(!tools||!executablePath)throw Error('Set ROUND_UI_TOOLS and ROUND_UI_CHROME for the isolated browser test');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));
const reject=(x,code)=>a.rejects(x,error=>error?.code===code);
async function main(){
 const b=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 let runs=0,approvals=0;
 try{
  for(const width of [320,390,1440])for(const mode of ['native-deploy-forward-once','native-deploy-forward-always']){
   const key=Keypair.random();let captured,checks=0;
   function readFor(e){
    const closedAt=Date.now();
    return async source=>{
     a.equal(source,key.publicKey());checks++;
     return {network:Networks.TESTNET,ledger:e.ledger,hash:'ee'.repeat(32),closedAt,
      source,sequence:(BigInt(e.sequence)-1n).toString()};
    };
   }
   const nativeApprovalReadiness=inputs=>{
    captured=inputs;
    return createNativeOrganizerReadiness({readFreshHead:readFor(inputs.envelope)})(inputs);
   };
   const f=fixture(mode,{native:true,sponsor:key.publicKey(),nativeApprovalReadiness}),{app,registry}=f;
   app.listen(0,'127.0.0.1');await once(app,'listening');
   const base='http://127.0.0.1:'+app.address().port;
   const c=await b.newContext({viewport:{width,height:810},serviceWorkers:'block'});let outside=0;
   try{
    await c.route('**/*',route=>{
     if(new URL(route.request().url()).origin===base)return route.continue();
     outside++;return route.abort();
    });
    const p=await c.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
    a.equal((await p.goto(base+'/organizer',{waitUntil:'domcontentloaded'})).status(),200);
    for(const [id,value] of Object.entries(registry.fields))await p.locator('#'+id).fill(value);
    const click=async name=>{const [r]=await Promise.all([p.waitForNavigation(),p.getByRole('button',{name,exact:true}).press('Space')]);return r.status();};
    a.equal(await click('Preview draft'),200);
    await p.locator('#saltHex').fill(registry.salt);
    const status=await click('Check selected phase');
    a.equal(await p.locator('#saltHex').inputValue(),registry.salt);
    a.equal(await p.locator('script').count(),0);
    a.equal(await p.getByRole('button',{name:/sign|submit/i}).count(),0);
    if(mode==='native-deploy-forward-once'){
     a.equal(status,200);a.deepEqual(f.metrics(),{chainReads:2,simulations:2,attempts:2});
     a.match(await p.locator('#organizer-approval-readiness').innerText(),/Official Testnet read at ledger 113/);
     const xdr=await p.locator('#organizer-envelope-xdr').inputValue();
     a.equal(xdr,captured.envelope.xdr);
     a.match(await p.locator('#organizer-unsigned-envelope').innerText(),/Do not sign or submit/);
     const {envelope,capStroops}=captured;
     const signer=createOrganizerApproval({readFreshHead:readFor(envelope),wallet:{
      isConnected:async()=>({isConnected:true}),
      getNetwork:async()=>({network:'TESTNET',networkPassphrase:Networks.TESTNET}),
      getAddress:async()=>({address:key.publicKey()}),
      signTransaction:async (wanted,flags)=>{
       approvals++;a.equal(wanted,xdr);a.deepEqual(flags,{networkPassphrase:Networks.TESTNET,address:key.publicKey()});
       const tx=TransactionBuilder.fromXDR(wanted,Networks.TESTNET);a.equal(tx.signatures.length,0);
       tx.sign(key);return {signerAddress:key.publicKey(),signedTxXdr:tx.toXDR()};
      },
      submitTransaction:async()=>a.fail('separate submit boundary must remain absent'),
     }});
     await reject(signer.approve(envelope,{feeCapStroops:BigInt(capStroops)}),'not-confirmed');
     const out=await signer.approve(envelope,{confirmed:true,feeCapStroops:BigInt(capStroops)});
     a.equal(out.kind,'signed-only-not-submitted');a.equal(out.hash,envelope.hash);a.equal(out.verifiedAtLedger,113);
     a.equal(checks,3);a.equal(await p.locator('#organizer-envelope-xdr').inputValue(),xdr);
    }else{
     a.equal(status,422);a.deepEqual(f.metrics(),{chainReads:3,simulations:3,attempts:3});
     a.match(await p.locator('#testnet-handoff').innerText(),/advanced during all three deployment checks/);
     a.equal(await p.locator('#organizer-envelope-xdr,#operation-plan,#organizer-approval-readiness').count(),0);
     a.equal(captured,undefined);a.equal(checks,0);
    }
    a.equal(outside,0);a.deepEqual(errors,[]);
    a.deepEqual(await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]),[width,width]);
    runs++;
   }finally{await c.close();await new Promise(resolve=>app.close(resolve));}
  }
  console.log(JSON.stringify({browser:b.version(),actualOrganizerBrowserScenarios:runs,syntheticExplicitApprovalChecks:approvals,
   widths:[320,390,1440],realWalletRequests:0,externalRpcCalls:0,submissions:0,deployed:0}));
 }finally{await b.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
