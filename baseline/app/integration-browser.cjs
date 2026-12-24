'use strict';

// Use a separate installed Chromium in headless mode and a disposable browser context.
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {createApp}=require('./server.cjs');
const {practice}=require('./reviewer-practice.cjs');
const tools=process.env.ROUND_UI_TOOLS, executablePath=process.env.ROUND_UI_BROWSER_EXECUTABLE;
if(!tools||!executablePath) throw Error('Set ROUND_UI_TOOLS and ROUND_UI_BROWSER_EXECUTABLE for isolated local browser QA');
const {chromium}=require(require.resolve('playwright-core',{paths:[tools]}));

async function run(){
 let reads=0,attemptedLive=0;
 const app=createApp({localOnly:true,readModel:async()=>{reads++;throw Error('Unexpected RPC');},
  prepare:async()=>{attemptedLive++;throw Error('Unexpected live preparation');},
  receipt:async()=>{attemptedLive++;throw Error('Unexpected live receipt check');}});
 app.listen(0,'127.0.0.1');
 await once(app,'listening');
 const base='http://127.0.0.1:'+app.address().port;
 let caseModel;
 const product=createApp({readModel:async()=>caseModel,prepare:async()=>{attemptedLive++;throw Error('Unexpected signing prep');}});
 product.listen(0,'127.0.0.1');
 await once(product,'listening');
 const productBase='http://127.0.0.1:'+product.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-component-update','--disable-sync']});
  const summary=[];
  for(const [width,height] of [[1440,900],[390,844]]){
   const context=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});
   const outbound=[],errors=[];
   await context.route('**/*',route=>{
    const url=route.request().url();
    if([base,productBase].some(host=>url.startsWith(host+'/')))return route.continue();
    outbound.push(url);return route.abort();
   });
   const page=await context.newPage();page.setDefaultTimeout(12000);
   page.on('pageerror',error=>errors.push(error.message));
   const heading=name=>page.getByRole('heading',{name,exact:true});
   const nav=()=>page.getByRole('navigation',{name:'RoundClose',exact:true});
   const goto=async (name)=>{
    await nav().getByRole('link',{name,exact:true}).click();
    await page.waitForLoadState('domcontentloaded');
    assert.equal(await nav().getByRole('link',{name,exact:true}).getAttribute('aria-current'),'page');
   };
   const fit=async()=>{
    assert.equal(await page.locator('h1').count(),1);
    assert.equal(await page.locator('script').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'no horizontal page overflow');
   };
   assert.equal((await page.goto(base+'/')).status(),200);
   await page.getByText(/Fictional practice board/).waitFor(); await fit();
   await goto('Organizer worksheet');
   await heading('Prepare a grant round').waitFor(); await fit();
   await page.getByRole('link',{name:'Load fictional round'}).click();
   await page.getByText(/Fictional data loaded/).waitFor();
   const [preview]=await Promise.all([page.waitForResponse(r=>r.url()===base+'/organizer/preview'),
    page.getByRole('button',{name:'Preview draft'}).click()]);
   assert.equal(preview.status(),200,(await page.getByRole('alert').allTextContents()).join(' ')||'sample preview status');
   await heading('River District Repair Fund').waitFor(); await fit();
   await page.getByText('No payment evidence in a draft.').waitFor();
   const planner=page.locator('#planner-input');
   assert.equal(await planner.getAttribute('readonly'),'');
   const planned=JSON.parse(await planner.inputValue());
   assert.equal(planned.schema,'roundclose/organizer-draft/v1');
   assert.equal(planned.provenance,'fictional-example');
   assert.match(planned.fields.csv,/Weekend Fix Club/);
   await goto('Organizer worksheet');
   await page.locator('.op-reopen > summary').click();
   await page.locator('#savedDraft').fill(JSON.stringify(planned));
   const [reopened]=await Promise.all([page.waitForResponse(r=>r.url()===base+'/organizer/reopen'),
    page.getByRole('button',{name:'Reopen draft',exact:true}).click()]);
   assert.equal(reopened.status(),200);
   await heading('River District Repair Fund').waitFor(); await fit();
   await page.getByText(/Draft reopened. These are proposed allocations/).waitFor();
   assert.deepEqual(JSON.parse(await planner.inputValue()),planned);
   assert.equal(await page.locator('#savedDraft').inputValue(),'');

   const csv=page.getByRole('textbox',{name:'Paste CSV rows'});
   await csv.fill((await csv.inputValue()).replace(',hold',',paid'));
   await page.getByRole('button',{name:'Preview draft'}).click();
   await heading('Fix these items before previewing').waitFor();
   assert.equal(await csv.getAttribute('aria-invalid'),'true');
   assert.equal(await page.locator('#planner-input').count(),0); await fit();
   await goto('Reviewer desk');
   await heading('Open your assigned dispute').waitFor(); await fit();
   await page.getByRole('button',{name:'Open the sample dispute'}).click();
   await page.getByRole('radio',{name:/^Reject this award/}).check();
   await page.getByRole('button',{name:'Review exact vote'}).click();
   await heading('Reject this award').waitFor(); await fit();
   assert.equal(await page.getByText('Get the unsigned wallet request').count(),0);
   await page.getByRole('button',{name:'Preview the result of one vote'}).click();
   await heading('Disputed award still held').waitFor();
   await page.getByRole('link',{name:'Two rejects · transfer pending'}).click();
   await heading('Rejected, redistribution in progress').waitFor();
   await page.getByRole('link',{name:'Redistribution complete'}).click();
   await heading('Disputed award redistributed').waitFor(); await fit();
   await goto('Payout board');
   await page.getByText(/Fictional practice board/).waitFor(); await fit();
   caseModel=practice('start',true).model;
   Object.assign(caseModel.state,{funded:false,base_paid:0,total_paid:0n});
   assert.equal((await page.goto(productBase+'/')).status(),200);
   await heading('Round awaiting funding.').waitFor();
   await page.getByText('0 RCUSD in escrow',{exact:true}).waitFor();await fit();
   caseModel=practice('rejected',true).model;caseModel.ledger=161;
   Object.assign(caseModel.state,{closed:true,tranche_paid:1,total_paid:262000000n,total_refunded:18000000n});
   await page.reload();
   await page.getByText('1.2 RCUSD redistributed; 1.8 RCUSD refunded to the sponsor at close.',{exact:true}).waitFor();await fit();
   caseModel=practice('start',true).model;caseModel.ledger=161;
   Object.assign(caseModel.state,{decision:['Approved'],approvals:3});
   assert.equal((await page.goto(productBase+'/review')).status(),200);
   await heading('Claim window ended').waitFor();await fit();
   assert.equal(await page.getByText('3 RCUSD still to be collected',{exact:true}).count(),0);
   assert.deepEqual(outbound,[]);assert.deepEqual(errors,[]);
   summary.push({viewport:width+'x'+height,organizerImport:true,organizerReopen:true,invalidDraftBlocked:true,reviewerPractice:true,roundTripNavigation:true,unfundedZeroEscrow:true,refundAccounting:true,endedClaimWindow:true,overflow:false});
   await context.close();
  }
  assert.deepEqual([reads,attemptedLive],[0,0]);
  console.log(JSON.stringify({browser:browser.version(),checks:summary,ledgerRequests:reads,liveActions:attemptedLive},null,2));
 }finally{
  if(browser)await browser.close();
  await Promise.all([app,product].map(server=>new Promise(done=>server.close(done))));
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
