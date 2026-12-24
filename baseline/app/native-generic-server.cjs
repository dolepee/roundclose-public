'use strict';
// Explicitly local fixture launcher. Production action route remains dormant.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os'),{randomBytes}=require('node:crypto');
const {Networks,StrKey}=require('@stellar/stellar-sdk');
const {createWalletAuth}=require('./native-generic-auth.cjs');
const {compactFor,locatorFromCompact}=require('./native-round-share-link.cjs');
const {createGenericActionService}=require('./native-generic-service.cjs');
const {createHeldOfficialGenericService,createHeldOfficialGenericAdapters}=require('./native-generic-official.cjs');
const {inspectDraft,plannerInput}=require('./operator-model.cjs');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const ENABLE_OFFICIAL_GENERIC_MOUNT=false,OFFICIAL_MOUNT=Symbol('reviewed-official-mount');
const {checkContext,roleTerms}=require('./native-generic-action.cjs'),{accounting}=require('./round-accounting.cjs');
const h=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const token=()=>randomBytes(24).toString('hex'),H=/^[a-f0-9]{64}$/,S=/^[a-f0-9]{48}$/;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fail=m=>{throw Error(m)};
const logo='<svg viewBox="0 0 44 44" width="36" height="36" aria-hidden="true"><rect width="44" height="44" rx="12" fill="#16332b"/><path d="M12 12h15a7 7 0 0 1 0 14h-3l7 7h-7l-7-7v7h-5V12m5 5v4h10a2 2 0 0 0 0-4Z" fill="#e8f3ea"/><circle cx="31" cy="32" r="4" fill="#d7e948"/></svg>';
function planFields(config){
 const f=config.draft?.fields??{};
 const fields=[['title','Round name','text'],['cap','Award cap (test XLM)','decimal'],['now','Planning ledger','numeric'],['decision','Review cutoff ledger','numeric'],['claim','Claim cutoff ledger','numeric'],['reviewer1','Reviewer A public G address','text'],['reviewer2','Reviewer B public G address','text'],['reviewer3','Reviewer C public G address','text']];
 return '<details id="new-draft"'+(config.fixture?'':' open')+'><summary>Plan or validate a grant policy</summary><p class="subtle">Use only public addresses. The selected wallet sets the sponsor; one CSV row is held and the others are clear. The native policy validator checks exact totals, cap, collisions and cutoff order.</p>'+fields.map(([k,label,mode])=>'<label for="plan-'+k+'">'+label+'</label><input id="plan-'+k+'" value="'+h(f[k]??'')+'" inputmode="'+mode+'" maxlength="'+(k.startsWith('reviewer')?56:80)+'" autocomplete="off" spellcheck="false">').join('')+
 '<label for="plan-csv">Grant CSV (name,address,amount,lane)</label><textarea id="plan-csv" rows="7" maxlength="8192" spellcheck="false">'+h(f.csv??'name,address,amount,lane')+'</textarea><button id="validate-plan" class="button secondary">Validate policy and create draft</button><p id="plan-status" class="native-status" role="status">No policy changes are automatic. A new draft does not deploy or fund.</p></details>';
}
function render(config){
 const packed=h(JSON.stringify(config)),fixture=config.fixture;
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RoundClose native wallet actions</title><link rel="stylesheet" href="/native-generic.css"><script defer src="/varial-sdk.js"></script><script defer src="/native-generic-wallet.js"></script></head><body><a class="skip" href="#main">Skip to content</a><header class="header"><div class="frame top"><a class="brand" href="/">'+logo+'<span>RoundClose<span class="brand-small">Native grant actions</span></span></a><nav aria-label="Main navigation"><a href="#organizer">Organizer</a><a href="#participant">Participant</a><a href="#review">Review and send</a><a href="#recovery">Recover</a></nav><span class="env"><span></span>'+(fixture?'Synthetic QA':'Private Testnet')+'</span></div></header><main id="main" class="frame" data-config="'+packed+'"><section class="pagehead"><div><p class="eyebrow">Generic native XLM workflow</p><h1>Act on your assigned round.</h1><p>Review the exact transaction in your selected wallet, then separately authorize one submission. Recover the original hash if the outcome is unclear.</p></div></section><div class="notice"><strong>'+(fixture?'Offline fixture only.':'Private Testnet action candidate.')+'</strong><span>'+(fixture?'Generated synthetic wallets, simulated network and synthetic receipts. The official Testnet action adapter is held. No real keys, funds, chain requests or actual wallet prompts.':'Never paste seeds or private keys. The selected wallet owns signing. Only fixed Stellar Testnet is supported.')+'</span></div><div class="native-grid native-form"><div><section class="panel" id="wallet"><div class="panel-head"><div><p class="eyebrow">01 / Wallet</p><h2>Connect and verify wallet ownership</h2></div></div>'+(fixture?'<label for="fixture-account">Synthetic account</label><select id="fixture-account">'+config.accounts.map((a,i)=>'<option value="'+i+'">'+h(a.label)+'</option>').join('')+'</select>':'')+'<button id="connect-wallet" class="button secondary">Connect wallet (login message only)</button><p id="wallet-status" class="native-status" role="status">No wallet connected. No transaction requested.</p><code id="wallet-address"></code></section><section class="panel" id="organizer"><p class="eyebrow">02 / Organizer</p><h2>Prepare native XLM round</h2><p class="subtle">Use the entered organizer draft from the RoundClose worksheet and its exact deployment salt. Wallet source must match the sponsor. Deployment and funding are separate actions.</p>'+planFields(config)+'<details id="advanced-draft"><summary>Advanced draft and recovery references</summary><div class="actions"><button type="button" class="button secondary" id="export-draft">Export draft and receipt references</button><label class="button secondary" for="import-draft">Import saved draft</label></div><input type="file" accept="application/json,.json" id="import-draft"><p id="draft-transfer-status" class="native-status" role="status"></p><label for="draft">Validated draft JSON</label><textarea id="draft" rows="5" maxlength="32768" spellcheck="false">'+h(fixture?JSON.stringify(config.draft):'')+'</textarea><label for="salt">Deployment salt (keep unchanged)</label><input id="salt" maxlength="64" value="'+h(fixture?config.salt:'')+'" autocomplete="off"><label for="deploy-hash">Verified deployment hash for funding</label><input maxlength="64" id="deploy-hash" autocomplete="off"></details><label for="organizer-cap">Maximum fee (test XLM)</label><input id="organizer-cap" inputmode="numeric" value="4" maxlength="14"><div class="actions"><button class="button primary" id="prepare-deploy">Prepare deployment</button><button class="button secondary" id="prepare-fund">Prepare funding</button></div><p class="subtle">Funding will produce a portable locator only after exact deployment and funding receipts and native current state verify.</p></section><section class="panel" id="participant"><p class="eyebrow">03 / Participant</p><h2>Reopen a funded round</h2><label for="locator">Invitation link or public round locator</label><textarea id="locator" rows="4" maxlength="1200" spellcheck="false"></textarea><button class="button secondary" id="copy-invite">Copy invitation link</button><p id="invite-status" class="subtle" role="status"></p><input id="invite-link" readonly hidden aria-label="Verified invitation link"><button class="button primary" id="open-round">Check my assignment</button><div id="assignment" class="native-status" role="status">No current round verified.</div><label for="role-cap">Maximum role action fee (test XLM)</label><input id="role-cap" inputmode="numeric" value="0.1" maxlength="14"><div id="assignment-actions"></div>'+(fixture?'<hr><p class="subtle">Synthetic fixture clock only. No Testnet ledger changes.</p><div class="actions"><button class="button secondary" id="advance-review">Pass review cutoff</button><button class="button secondary" id="advance-claim">Pass claim cutoff</button></div>':'')+'</section></div><div><section class="panel" id="review"><p class="eyebrow">04 / Exact action review</p><h2>Sign separately from Send</h2><p class="subtle">Nothing is sent by preparing or signing. Every exact unsigned action commits to one wallet, method, round, amount, fee cap and expiry.</p><div id="action-summary" class="native-status" role="status">Prepare an exact action to inspect it here.</div><div id="review-controls" hidden><label class="confirm"><input type="checkbox" id="review-confirm"> I reviewed the exact action and request its wallet signature.</label><button class="button primary" id="sign-action" disabled>Request wallet signature</button><p class="native-status" id="sign-status" role="status">No signature requested.</p><label class="confirm"><input type="checkbox" id="send-confirm" disabled> I authorize submission of this exact signed action once.</label><button class="button primary" id="send-action" disabled>Submit exact action once</button><p class="native-status" id="send-status" role="status">Nothing submitted.</p></div></section><section class="panel" id="recovery"><p class="eyebrow">05 / Receipt recovery</p><h2>Recover the original hash</h2><p class="subtle">A pending response is not proof. Check the exact original transaction hash; a missing or ambiguous receipt never permits a replacement. An exact finalized failed receipt can qualify a separately reviewed successor.</p><label for="recover-hash">Original transaction hash</label><input id="recover-hash" maxlength="64" spellcheck="false" autocomplete="off"><button class="button secondary" id="recover-action">Check exact receipt</button><div id="receipt-result" class="native-status" role="status">No receipt checked.</div><button id="prepare-successor" class="button secondary" hidden>Review a fresh attempt after verified failure</button></section><section class="panel"><p class="eyebrow">Journal boundary</p><h2>Submit once, then recover.</h2><p class="subtle">The private durable journal reserves the semantic action before the transport call, across reloads and service restarts. Nothing is auto-retried. Signed bytes remain only in browser/transport memory, never in the journal. This product binds to the exact ordinary native Testnet round and actor, including separate sponsor, reviewer and recipient wallets.</p></section></div></div><p id="global-status" class="native-status" role="status"></p></main><footer class="frame footer"><span>RoundClose · Native ordinary wallet candidate</span><span>'+(fixture?'Synthetic QA only; not actual Testnet proof.':'Independent public release review required.')+'</span></footer></body></html>';
}
function createDesk({fixture=true,service,adapters,synthetic,permit,sdkFixture=false}={}){
 if(!service||!adapters||(fixture?!synthetic:permit!==OFFICIAL_MOUNT||!ENABLE_OFFICIAL_GENERIC_MOUNT))throw TypeError('Explicit synthetic desk only; official action mount held.');
 const sessions=new Map();let activeRequests=0,globalWindow=0,globalCount=0;const config=s=>({fixture,sdkFixture,csrf:s.csrf,accounts:fixture?synthetic.labels:[],draft:fixture?synthetic.draft:null,salt:fixture?synthetic.salt:'',passphrase:Networks.TESTNET});
 const varial=fs.readFileSync(require.resolve('@stellar/varial-sdk'));
 const css=fs.readFileSync(path.join(__dirname,'native-generic.css')),js=fs.readFileSync(path.join(__dirname,'native-generic-wallet.js'));
 const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
 function getSession(req,res,origin,make=false){
  const now=Date.now();for(const [id,s] of sessions)if(!s.busy&&now-s.at>1_800_000)sessions.delete(id);
  const cookies=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(x=>x.startsWith('rcwallet='));
  const id=cookies.length===1?cookies[0].slice(9):'';
  if(S.test(id)&&sessions.has(id)){const s=sessions.get(id);s.at=now;return s;}
  if(!make)return null;
  if(sessions.size>=64)return null;
  const key=token(),s={at:now,csrf:token(),selected:null,authorized:null,pending:null,auth:createWalletAuth({origin,sessionId:key}),busy:false,window:now,count:0};sessions.set(key,s);res.setHeader('Set-Cookie','rcwallet='+key+'; Path=/; HttpOnly; SameSite=Strict');return s;
 }
 const handle=async(req,res,origin)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(origin).host)return json(res,421,{error:'Exact loopback origin required.'});
  if(req.method==='GET'&&['/','/native-action'].includes(req.url)){
   const s=getSession(req,res,origin,true);if(!s)return json(res,429,{error:'Private desk session limit reached. Reopen later.'});res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(render(config(s)));
  }
  if(req.method==='GET'&&['/native-generic.css','/native-generic-wallet.js','/varial-sdk.js'].includes(req.url)){
   res.writeHead(200,{'Content-Type':req.url.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8'});return res.end(req.url.endsWith('.css')?css:req.url==='/varial-sdk.js'?varial:js);
  }
  if(req.method!=='POST'||!req.url.startsWith('/api/'))return json(res,404,{error:'Page unavailable.'});
  if(req.headers.origin!==origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,403,{error:'Exact same-origin JSON action required.'});
  const s=getSession(req,res,origin,false);if(!s||req.headers['x-roundclose-csrf']!==s.csrf)return json(res,403,{error:'Reopen the private wallet desk.'});
  const at=Date.now();if(at-s.window>=60000){s.window=at;s.count=0;}if(at-globalWindow>=60000){globalWindow=at;globalCount=0;}
  if(s.busy||activeRequests>=8||s.count>=(fixture?240:120)||globalCount>=(fixture?960:480))return json(res,429,{error:'Wait for the current request or session limit.'});
  s.busy=true;s.count++;globalCount++;activeRequests++;
  let input;
  try{let len=0,parts=[];for await(const c of req){len+=c.length;if(len>64000)fail('Request too large.');parts.push(c);}input=JSON.parse(Buffer.concat(parts).toString('utf8'));}
  catch{s.busy=false;activeRequests--;return json(res,400,{error:'Invalid action request.'});}
  const selected=()=>{const a=synthetic?.labels?.[s.selected]?.address;if(!StrKey.isValidEd25519PublicKey(a))fail('Select synthetic account.');return a;};
  const wallet=()=>{const source=s.auth.identity();if(fixture&&source!==selected())fail('Synthetic selection changed.');return source;};
  const owned=(id)=>{if(!H.test(id??''))fail('Original action hash required.');const r=service.get(id).raw;if(r.source!==wallet())fail('Selected wallet differs from the reviewed action.');return r;};
  try{
   let out;
   switch(req.url){
    case '/api/wallet-challenge':{
     if(!exact(input,['address','networkPassphrase'])||input.networkPassphrase!==Networks.TESTNET||!StrKey.isValidEd25519PublicKey(input.address)||fixture&&input.address!==selected())fail('Explicit public Testnet address required.');
     s.authorized=null;s.pending=s.auth.issue(input);out=s.pending;break;
    }
    case '/api/wallet-verify':{
     s.pending=null;const authenticated=s.auth.complete(input);
     try{const head=await adapters.readHead(authenticated.address);if(head?.network!==Networks.TESTNET||head.source!==wallet())fail('Active Testnet account not verified.');out={address:wallet(),ledger:head.ledger,expires:authenticated.expires};}catch(e){s.auth.clear();throw e;}break;
    }
    case '/api/wallet-account':fail('An address alone does not authenticate a wallet.');
    case '/api/fixture-wallet':{
     if(!fixture)fail('Fixture wallet unavailable.');
     if(input.action==='select'&&exact(input,['action','index'])&&Number.isInteger(input.index)&&synthetic.labels[input.index]){
      s.selected=input.index;s.authorized=null;s.pending=null;s.auth.clear();out={address:selected()};break;
     }
     if(input.action==='network'&&exact(input,['action'])){out={network:'TESTNET',networkPassphrase:Networks.TESTNET};break;}
     if(input.action==='account'&&exact(input,['action'])){out={address:selected()};break;}
     if(input.action==='login'&&exact(input,['action','message','address'])){
      if(s.pending?.message!==input.message||selected()!==input.address)fail('Wrong exact synthetic login challenge.');
      out=synthetic.signMessage(input.address,input.message);break;
     }
     if(input.action==='sign'&&exact(input,['action','hash','unsignedXdr'])){
      const r=owned(input.hash);if(s.authorized!==r.hash||input.unsignedXdr!==r.xdr)fail('No exact synthetic wallet review was authorized.');
      out=synthetic.sign(r.source,r.xdr);break;
     }
     fail('Synthetic wallet request not recognized.');
    }
    case '/api/plan':{
     const keys=['title','cap','now','decision','claim','reviewer1','reviewer2','reviewer3','csv'];
     if(!exact(input,keys)||keys.some(k=>typeof input[k]!=='string'))fail('Enter exact policy fields.');
     const source=wallet(),head=await adapters.readHead(source);
     if(head?.network!==Networks.TESTNET||head.source!==source||(!fixture&&(!/^[1-9][0-9]{0,9}$/.test(input.now)||Number(input.now)>head.ledger)))fail('Planning ledger must match current Testnet read.');
     const fields={...input,...(fixture?{}:{now:String(head.ledger)}),sponsor:source,asset:NATIVE_TESTNET_XLM.sac},checked=inspectDraft(fields);
     if(!checked.preview)fail('Draft policy invalid.');
     const draft=plannerInput(checked.data);
     out={draft,saltHex:fixture?synthetic.salt:randomBytes(32).toString('hex'),poolStroops:checked.preview.total.toString(),policy:checked.preview.policy};
     break;
    }
    case '/api/prepare-organizer':
     if(!exact(input,['phase','draft','saltHex','deployHash','feeCapStroops'])||input.draft?.fields?.sponsor!==wallet())fail('Selected wallet must be the exact sponsor.');
     out=await service.prepare(input);break;
    case '/api/invite':{
     if(!exact(input,['locator']))fail('Exact public locator required.');wallet();
     let l=input.locator;if(typeof l!=='string')fail('Invalid invitation.');
     if(!l.startsWith('{')){
      const u=new URL(l,origin);if(u.origin!==origin||u.pathname!=='/native-action'||u.search||!u.hash.startsWith('#round-v1='))fail('Only exact same-product invitation accepted.');
      l=locatorFromCompact(u.hash.slice(10),fixture);
     }
     out={locator:l,invite:origin+'/native-action#round-v1='+compactFor(l,fixture)};break;
    }
    case '/api/open-round':{
     if(!exact(input,['locator']))fail('Use a public round locator.');
     const a=wallet(),m=checkContext(await (adapters.readJoinedAction?adapters.readJoinedAction(input.locator,a):adapters.readAction(input.locator)),input.locator,fixture),p=m.policy,tot=accounting(m);
     const role=p.sponsor===a?'Sponsor':p.reviewers.includes(a)?'Reviewer '+String(p.reviewers.indexOf(a)+1):p.recipients.includes(a)?'Recipient '+String(p.recipients.indexOf(a)+1):'Unassigned';
     const actions=[];for(const method of ['approve','reject','claim_base','claim_tranche','expire_dispute','close'])try{const {terms}=roleTerms(m,a,method);actions.push({method,amountStroops:terms.amountStroops,destination:terms.destination});}catch{}
     out={role,round:m.id,ledger:m.ledger,status:tot.status,closed:m.state.closed,actions,funded:tot.total.toString(),paid:tot.paid.toString(),refunded:tot.refunded.toString(),remaining:tot.remaining.toString(),decisionEnd:p.decision_end,claimEnd:p.claim_end};break;
    }
    case '/api/prepare-role':
     if(!exact(input,['locator','method','feeCapStroops']))fail('Exact role request required.');
     out=await service.prepare({...input,source:wallet()});break;
    case '/api/prepare-successor':
     if(!exact(input,['hash','confirmed']))fail('Exact failed hash required.');owned(input.hash);
     out=await service.prepareSuccessor(input.hash,input.confirmed);break;
    case '/api/authorize-sign':
     if(!exact(input,['hash','confirmed']))fail('Exact review required.');owned(input.hash);
     out=await service.authorizeSign(input.hash,input.confirmed);s.authorized=input.hash;break;
    case '/api/verify-signature':
     if(!exact(input,['hash','response'])||!exact(input.response,['signerAddress','signedTxXdr']))fail('Exact signature response required.');owned(input.hash);if(s.authorized!==input.hash)fail('This session did not request the exact wallet review.');
     out=await service.acceptSignature(input.hash,input.response);break;
    case '/api/send':
     if(!exact(input,['hash','response','confirmed'])||!exact(input.response,['signerAddress','signedTxXdr']))fail('Exact send request required.');owned(input.hash);if(s.authorized!==input.hash)fail('This session did not request the exact wallet review.');
     s.authorized=null;out=await service.send(input.hash,input.response,input.confirmed);break;
    case '/api/recover':
     if(!exact(input,['hash'])||!H.test(input.hash??''))fail('Use the original transaction hash.');out=await service.recover(input.hash);break;
    case '/api/fixture-advance':
     if(!fixture)fail('Fixture clock unavailable.');
     if(!exact(input,['cutoff'])||!['review','claim'].includes(input.cutoff))fail('Synthetic cutoff required.');
     synthetic.advance(Number(input.cutoff==='review'?synthetic.draft.fields.decision:synthetic.draft.fields.claim)+1);out={ledger:synthetic.ledger()};break;
    default:return json(res,404,{error:'Unknown exact action route.'});
   }
   return json(res,200,out);
  }catch(e){
   // Do not reflect arbitrary provider/SDK or wallet content.
   return json(res,422,{error:'The exact wallet action or receipt did not verify. Reopen the current wallet/round or recover the original hash. Nothing new is automatically sent.'});
  }finally{s.busy=false;activeRequests--;}
 };
 const app=http.createServer({requestTimeout:10000,headersTimeout:4000},(req,res)=>handle(req,res,'http://127.0.0.1:'+app.address().port));
 Object.defineProperty(app,'handle',{value:handle});
 return app;
}
function createSyntheticGenericMount({sdkFixture=false}={}){
 const {createGenericFixture}=require('./native-generic-fixture.cjs'),synthetic=createGenericFixture();
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'roundclose-generic-fixture-'));fs.chmodSync(dir,0o700);
 const service=createGenericActionService({fixture:true,dir,adapters:synthetic.adapters});
 return createDesk({fixture:true,service,adapters:synthetic.adapters,synthetic,sdkFixture});
}
if(require.main===module){
 if(process.argv.length!==3||!['--fixture','--sdk-fixture'].includes(process.argv[2])){console.error('Official generic action mount held. No server started.');process.exitCode=71;}
 else{
  require('../Loopback-Only.cjs');
  const app=createSyntheticGenericMount({sdkFixture:process.argv[2]==='--sdk-fixture'});
  app.listen(0,'127.0.0.1',()=>console.log('RoundClose generic wallet fixture: http://127.0.0.1:'+app.address().port));
 }
}
function startHeldOfficialDesk(dir){
 if(!ENABLE_OFFICIAL_GENERIC_MOUNT)throw Error('Official generic action mount held.');
 const adapters=createHeldOfficialGenericAdapters(),service=createGenericActionService({fixture:false,dir,adapters});
 return createDesk({fixture:false,service,adapters,permit:OFFICIAL_MOUNT});
}
module.exports={createDesk,startHeldOfficialDesk,createSyntheticGenericMount};
