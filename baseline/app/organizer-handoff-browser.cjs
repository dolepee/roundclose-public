'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {Account,Asset,Contract,Networks,StrKey,TransactionBuilder,xdr}=require('@stellar/stellar-sdk');
const {createApp}=require('./server.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {inspectDraft}=require('./operator-model.cjs');
const {TESTED_WASM}=require('./organizer-testnet-plan.cjs');
const {chromium}=require(require.resolve('playwright-core',{paths:[process.env.ROUND_UI_TOOLS]}));
const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const issuer=g(29),sponsor=g(30),reviewers=[g(31),g(32),g(33)],recipients=[g(34),g(35),g(36)];
const asset=new Asset('RCUSD',issuer).contractId(Networks.TESTNET);
const fields={title:'A different civic fund',asset,sponsor,cap:'10',now:'100',decision:'160',claim:'200',
 reviewer1:reviewers[0],reviewer2:reviewers[1],reviewer3:reviewers[2],
 csv:'name,address,amount,lane\nSynthetic Tool Room,'+recipients[0]+',2.50,clear\nSynthetic Garden,'+recipients[1]+',1.25,hold\nSynthetic Library,'+recipients[2]+',3.25,clear'};
let calls=0,attachedReads=0,fixture;
function fakeReceipt(operation,seq,ledger){
 const tx=new TransactionBuilder(new Account(sponsor,String(seq)),{fee:'100',networkPassphrase:Networks.TESTNET})
  .setTimeout(60).addOperation(operation).build();
 return {hash:Buffer.from(tx.hash()).toString('hex'),envelopeXdr:tx.toXDR(),ledger,status:'SUCCESS'};
}
function preparedAttach(plan){
 const p=inspectDraft(fields).preview;
 const deploy=fakeReceipt(xdr.Operation.fromXDR(plan.operationXdr,'base64'),10,104);
 const fund=fakeReceipt(new Contract(plan.round).call('fund'),11,105);
 return {deploy,fund,model:{id:plan.round,network:Networks.TESTNET,wasmHash:TESTED_WASM,ledger:106,policy:p.policy,pool:String(p.total),
  bonuses:p.grants.map(g=>g.bonus),asset:{sac:asset,issuer,code:'RCUSD'},
  state:{funded:true,closed:false,decision:['Pending'],approvals:0,rejections:0,base_paid:0,tranche_paid:0,total_paid:0n,total_refunded:0n}}};
}
const executeChain=o=>organizerRound(o,{readSnapshot:async p=>{
 calls++;
 return {network:Networks.TESTNET,ledger:105,maxTtl:150000,asset:{contract:asset,issuer,decimals:7,canonical:true},
  code:{hash:TESTED_WASM,available:true},accounts:Object.fromEntries([sponsor,...reviewers,...recipients].map(a=>[a,
   {active:true,assetAuthorized:true,feeReady:true,assetBalance:'120000000',receiveHeadroom:'120000000'}])),
  feePolicy:{estimateStroops:'32857938',capStroops:'40000000',estimateXlm:'3.2857938',capXlm:'4'},
  deploymentSlot:{salt:p.saltHex,source:sponsor,contract:p.round,available:true}};
 },readReceipt:async hash=>[fixture?.deploy,fixture?.fund].find(r=>r?.hash===hash)??{status:'NOT_FOUND'},
 readFundedRound:async ({round,sponsor:source})=>{
  attachedReads++;
  assert.equal(round,fixture?.model.id);assert.equal(source,sponsor);return fixture.model;
 }});
async function run(){
 const app=createApp({localOnly:true,organizerChain:executeChain});
 app.listen(0,'127.0.0.1');await once(app,'listening');
 const base='http://127.0.0.1:'+app.address().port;
 const browser=await chromium.launch({headless:true,executablePath:process.env.ROUND_UI_BROWSER_EXECUTABLE,args:['--disable-background-networking','--disable-component-update','--disable-sync']});
 try{
  for(const [width,height] of [[1440,900],[390,844]]){
   const context=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});
   const outbound=[];
   await context.route('**/*',route=>{
    if(route.request().url().startsWith(base+'/'))return route.continue();
    outbound.push(route.request().url());return route.abort();
   });
   const page=await context.newPage();
   try {
    fixture=null;
    await page.goto(base+'/organizer?example=1');
    await page.getByRole('button',{name:'Preview draft'}).click();
    await page.getByText('No payment evidence in a draft.').waitFor();
    assert.equal(await page.getByText('Testnet organizer handoff',{exact:true}).count(),0);
    for(const [id,value] of Object.entries(fields))await page.locator('#'+id).fill(value);
    await page.getByRole('button',{name:'Preview draft'}).click();
    await page.getByRole('heading',{name:fields.title,exact:true}).waitFor();
    const chain=page.locator('#testnet-handoff');
    await chain.waitFor();
    assert.equal(await chain.locator('[name=savedDraft]').isVisible(),false);
    await chain.getByLabel('Testnet RCUSD issuer public G address').fill(issuer);
    await chain.getByLabel('Exact deploy salt, 64 lowercase hexadecimal characters').fill('19'.repeat(32));
    await chain.getByRole('button',{name:'Check selected phase'}).click();
    const plan=JSON.parse(await chain.getByLabel('Copy unsigned operation and exact checked terms').inputValue());
    assert.equal(plan.poolBaseUnits,'70000000');
    assert.match(plan.limitation,/No transaction envelope/);
    assert.equal(plan.feePolicy.estimateStroops,'32857938');
    await chain.getByText(/Projected network fee: 3\.2857938 test XLM.*not payment approval/).waitFor();
    assert.equal(await chain.locator('[name=deployFeeCap]').count(),0);
    await chain.getByLabel('Choose one phase').selectOption('attach');
    assert.equal(await chain.locator('#assetIssuer').inputValue(),issuer);
    assert.equal(await chain.locator('#saltHex').inputValue(),'19'.repeat(32));
    await chain.locator('#deployHash').fill('d1'.repeat(32));
    await chain.locator('#fundHash').fill('f1'.repeat(32));
    await chain.getByRole('button',{name:'Check selected phase'}).click();
    await chain.getByRole('alert').getByText('The exact Testnet receipt is not confirmed.').waitFor();
    assert.equal(await chain.locator('#handoffPhase').inputValue(),'attach');
    assert.equal(await chain.locator('#deployHash').inputValue(),'d1'.repeat(32));
    assert.equal(await chain.locator('#fundHash').inputValue(),'f1'.repeat(32));
    assert.equal(await page.getByRole('heading',{name:'Checked deployment and funding receipts',exact:true}).count(),0);
    fixture=preparedAttach(plan);
    await chain.locator('#deployHash').fill(fixture.deploy.hash);
    await chain.locator('#fundHash').fill(fixture.fund.hash);
    await chain.getByRole('button',{name:'Check selected phase'}).click();
    await page.getByRole('heading',{name:'Checked deployment and funding receipts',exact:true}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Independently checked deployment receipt'}).getAttribute('href'),
      'https://horizon-testnet.stellar.org/transactions/'+fixture.deploy.hash);
    assert.equal(await page.getByRole('link',{name:'Independently checked funding receipt'}).getAttribute('href'),
      'https://horizon-testnet.stellar.org/transactions/'+fixture.fund.hash);
    assert.equal(await page.getByRole('link',{name:'Default payout board',exact:true}).getAttribute('href'),'/');
    await page.getByText(/0 RCUSD paid/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'custom board fits viewport');
    const beforeRestore=attachedReads;
    await page.getByRole('button',{name:'Return to this organizer handoff'}).click();
    await page.getByText(/Organizer handoff reopened/).waitFor();
    assert.equal(await chain.locator('#handoffPhase').inputValue(),'attach');
    assert.equal(await chain.locator('#deployHash').inputValue(),fixture.deploy.hash);
    assert.equal(await chain.locator('#fundHash').inputValue(),fixture.fund.hash);
    assert.equal(attachedReads,beforeRestore,'reopening must not query mock evidence');
    assert.equal(await page.getByRole('heading',{name:'Checked deployment and funding receipts',exact:true}).count(),0);
    await page.getByRole('link',{name:'Payout board',exact:true}).click();
    await page.getByText(/Fictional practice board/).waitFor();
    assert.deepEqual(outbound,[]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    console.log(width+'x'+height+': fictional refusal, exact draft, checked synthetic receipts, board round-trip, no overflow or outbound requests');
   }finally{await context.close();}
  }
  assert.equal(calls,2);assert.equal(attachedReads,2);
 }finally{await browser.close();app.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
