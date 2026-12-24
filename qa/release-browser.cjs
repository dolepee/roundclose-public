'use strict';
const assert=require('node:assert/strict');const cp=require('node:child_process');
const {chromium}=require(process.env.ROUND_UI_TOOLS);const {PUBLIC_SAMPLE,pathFor}=require('../app/native-round-share-link.cjs');
const {recipient,unknown,legacyLocator}=require('../app/native-public-release-fixture.cjs');
const {createHeldOfficialPublicCap66Projection}=require('../app/native-public-cap66-reader.cjs');
const {startHeldOfficialPublicCap66Desk}=require('../app/native-public-cap66-desk.cjs');
const start=async(file,args)=>{const p=cp.spawn(process.execPath,['--require','./qa/Loopback-Only.cjs',file,...args],{stdio:['ignore','pipe','pipe'],env:{PATH:process.env.PATH,HOME:process.env.HOME}});const origin=await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('Local entrypoint timeout')),5000);let data='';p.stdout.on('data',s=>{data+=s;const m=data.match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(t);res(m[0]);}});p.on('exit',n=>{clearTimeout(t);rej(Error('Local listener exited: '+n))});});return {origin,close:()=>p.kill()};};
(async()=>{assert.throws(()=>createHeldOfficialPublicCap66Projection());assert.throws(()=>startHeldOfficialPublicCap66Desk());
 const held=cp.spawnSync(process.execPath,['app/native-public-release.cjs'],{encoding:'utf8'});assert.equal(held.status,71);assert.equal(held.stdout,'');
 let fixture;const old=await start('app/native-public-participant-preview.cjs',[]);
 let browser;try{browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.ROUND_UI_CHROME,args:['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']});
 for(const width of [320,390,1440]){fixture?.close();fixture=await start('app/native-public-release.cjs',['--fixture']);const c=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});let off=0;await c.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==fixture.origin&&u.origin!==old.origin){off++;return r.abort();}return r.continue();});const p=await c.newPage();
 await p.goto(fixture.origin);await p.getByRole('heading',{name:'Funding is only the beginning.'}).waitFor();assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await p.getByRole('link',{name:'Check an assignment'}).click();await p.locator('#participant').fill(recipient);await p.getByRole('button',{name:'Check assignment and evidence'}).click();await p.getByRole('heading',{name:'Assigned recipient · clear grant'}).waitFor();assert.match(await p.locator('#result').innerText(),/Decision window ended without an approval decision/);assert.match(await p.locator('#result').innerText(),/Individual transfer receipt not verified/);
 await p.locator('#participant').fill(unknown);await p.getByRole('button',{name:'Check assignment and evidence'}).click();await p.getByRole('heading',{name:'No recipient or reviewer assignment'}).waitFor();
 await p.locator('#fundHash').fill('9'.repeat(64));await p.getByRole('button',{name:'Check assignment and evidence'}).click();await p.getByRole('heading',{name:'Evidence not verified'}).waitFor();assert.equal(await p.locator('#result').count(),0);assert.match(await p.locator('[role=alert]').innerText(),/No assignment, balance or state is shown/);
 await p.getByRole('link',{name:'Back to Home'}).click();await p.getByRole('link',{name:'Inspect paired proof'}).click();await p.getByRole('button',{name:'Verify paired receipts and state'}).click();await p.locator('#result').waitFor();await p.getByRole('link',{name:'Open recorded Dec 22 timeout evidence'}).click();assert.match(await p.locator('body').innerText(),/No live verification/);assert.equal(await p.locator('a[href^="https://horizon-testnet.stellar.org/transactions/"]').count(),4);
 const path=pathFor(legacyLocator,true).replace('/participant/native-fixture','/participant/native-testnet');await p.goto(fixture.origin+path);await p.locator('#round-share-form').waitFor();assert.equal(await p.locator('#locator').inputValue(),path.split('#round-v1=')[1]);assert.equal(await p.locator('#round-share-form').getAttribute('action'),path);
 // Original exact live legacy form: no POST/receipt/network; exact old sample fragment retained.
 await p.goto(old.origin+PUBLIC_SAMPLE.path);await p.locator('#round-share-form').waitFor();assert.equal(await p.locator('#locator').inputValue(),PUBLIC_SAMPLE.path.split('#round-v1=')[1]);assert.equal(await p.locator('#round-share-form').getAttribute('action'),PUBLIC_SAMPLE.path);
 assert.equal(off,0);await c.close();console.log(`${width}: signed-out home, assignment/unassigned/fail-closed, proof, historical link, exact legacy fixture and original live-link GET only; external requests ${off}`);
 }
 for(const path of ['/organizer','/review','/payouts','/private-cap66','/native-organizer-approval.js','/participant-wallet.js'])assert.equal((await fetch(fixture.origin+path)).status,404);
 console.log('Production entry held; no private routes; zero chain/signing calls.');
 }finally{await browser?.close();fixture?.close();old.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
