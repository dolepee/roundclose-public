'use strict';

// Explicit, separate offline fixture server. Neither the normal operator nor
// the public/integrated app imports it or offers this route. No wallet/API calls
// or receipt generation are implemented here.
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {checkedSettlementView}=require('./native-settlement-display.cjs');
const {tokens}=require('./operator-model.cjs');
const {NativeAttachError,nativeSettlementBinding,NATIVE_SETTLEMENT_LIMIT,isNativeSettlementFixtureReader}=require('./native-round-read.cjs');
const ROUTE='/organizer/native-settlement';
const LIMIT=NATIVE_SETTLEMENT_LIMIT;
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const amount=x=>esc(tokens(BigInt(x)))+' fixture XLM';
const headers={
 'Cache-Control':'no-store',
 'Content-Security-Policy':"default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
 // Match normal organizer form navigation. A policy of no-referrer makes Chromium send Origin: null on this same-origin POST.
 'Referrer-Policy':'same-origin',
 'X-Content-Type-Options':'nosniff',
};
const invalid=[400,'Paste the saved offline receipt packet with exact settlement references, not a signing request, wallet XDR or key.'];
const unknown=[422,'The offline receipt evidence did not fully reconcile. No settlement result is shown.'];
const failures=new Map([
 ['invalid-settlement-packet',invalid],
 ['receipt-not-found',[422,'The saved fixture deployment or funding receipt was not found.']],
 ['settlement-receipt-not-found',[422,'A saved settlement receipt was missing from this fixture.']],
 ['receipt-outside-retention',[422,'A fixture deployment or funding receipt was outside the retained history.']],
 ['settlement-receipt-outside-retention',[422,'A settlement receipt was outside the retained fixture history.']],
 ['state-incomplete',[422,'A fresh pinned fixture state could not be confirmed.']],
 ['ledger-drift',[422,'The fixture did not agree on one fresh pinned ledger.']],
]);


function row(r,decision){
 const name=r.method==='claim_base'?'Cleared payout':
  r.method==='claim_tranche'?decision==='Approved'?'Disputed award paid':'Redistributed payout':
  r.method==='expire_dispute'?'Dispute timeout refund':r.stroops==='0'?'Close recorded without a transfer':'Final close refund';
 const movement=r.stroops==='0'?'No transfer':amount(r.stroops);
 return '<li><h4>'+name+(r.index===null?'':' · Row '+(r.index+1))+'</h4><dl class="native-receipt-details">'+
  '<dt>Movement</dt><dd>'+movement+'</dd>'+
  (r.stroops==='0'?'':'<dt>Destination</dt><dd><code>'+esc(r.destination)+'</code></dd>')+
  '<dt>Fixture receipt</dt><dd><code>'+esc(r.hash)+'</code><br>Ledger '+r.ledger+' · order '+r.order+'</dd></dl></li>';
}

function render({checked,error}={}){
 const totals=checked?.totals;
 const stats=checked?'<dl class="op-lanes">'+[
  ['Funded','funded'],['Paid','paid'],['Refunded','refunded'],['Remaining','remaining'],
 ].map(([label,key])=>'<div><dt>'+label+'</dt><dd id="summary-'+key+'">'+amount(totals[key])+'</dd></div>').join('')+'</dl>':'';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Offline settlement receipts | RoundClose</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/operator.css"></head>'+
  '<body class="operator native-receipt-view"><a class="op-skip" href="#main">Skip to settlement receipts</a><header class="round-app-header">'+
  '<a class="brand" href="'+ROUTE+'" aria-label="RoundClose settlement receipts"><span class="mark" aria-hidden="true">R</span>RoundClose</a><span class="network">Offline fixture / read only</span></header>'+
  '<main id="main"><h1>Settlement receipts</h1><p class="lead">Use a saved offline native XLM fixture packet to check which grants were paid, held, or refunded.</p>'+
  '<p><strong>This is offline fixture evidence, not a live Testnet result.</strong> No wallet, signatures, payout or close actions are available here.</p>'+
  (error?'<section class="op-errors" id="receipt-error" role="alert"><h2>Settlement not verified</h2><p>'+esc(error)+
   '</p><p>No totals, held amounts, or receipt history are shown.</p></section>':'')+
  (checked?'<section class="op-notice native-receipt-summary" aria-labelledby="settlement-verified"><h2 id="settlement-verified">Fixture settlement reconciled</h2>'+
   '<p id="round-status"><strong>'+(checked.closed?'Closed':'Open')+'</strong> · pinned fixture ledger '+checked.ledger+'</p>'+
   '<dl class="native-receipt-details"><dt>Round</dt><dd><code>'+esc(checked.round)+'</code></dd></dl>'+stats+
   '<p>These are recorded grant amounts, not wallet balances.</p>'+
   '<p id="decision-summary"><strong>Recorded decision: '+esc(checked.decision)+'.</strong> From the pinned fixture state. Individual vote receipts and vote order were not verified.</p>'+
   (checked.held===null?'':'<p id="held-summary"><strong>'+amount(checked.held)+' remains held for the disputed award.</strong> Other unpaid grants can be part of the remaining total.</p>')+
   '<h3>Reconciled fixture receipts</h3>'+
   (checked.receipts.length?'<ol id="settlement-receipts">'+checked.receipts.map(r=>row(r,checked.decision)).join('')+'</ol>':'<p>No settlement transfers are recorded on this fixture yet.</p>')+
   '</section>':'')+
  '<form class="op-form" method="post" action="'+ROUTE+'"><label for="savedSettlementPacket">Saved offline fixture receipt packet</label>'+
  '<p id="settlement-help">Use only the saved fixture packet and its public receipt references. The packet is not stored or shown back to you.</p>'+
  '<textarea id="savedSettlementPacket" name="savedSettlementPacket" rows="6" required maxlength="'+LIMIT+
  '" autocomplete="off" spellcheck="false" aria-describedby="settlement-help'+(error?' receipt-error':'')+'"'+
  (error?' aria-invalid="true"':'')+'></textarea>'+
  '<button type="submit">Check fixture receipts</button></form></main></body></html>';
}

function send(res,status,body,type='text/html; charset=utf-8'){
 res.writeHead(status,{...headers,'Content-Type':type});res.end(body);
}
async function readPacket(req){
 const parts=[];let bytes=0;
 for await(const part of req){
  bytes+=part.length;
  if(bytes<=LIMIT*3+64)parts.push(part);
 }
 if(bytes>LIMIT*3+64)throw Error();
 const list=[...new URLSearchParams(Buffer.concat(parts).toString('utf8'))];
 if(list.length!==1||list[0][0]!=='savedSettlementPacket')throw Error();
 return list[0][1];
}

async function startNativeSettlementFixtureDesk(reader,{port=0}={}){
 if(!isNativeSettlementFixtureReader(reader))throw new TypeError('An explicit offline settlement fixture reader is required.');
 // Serve only the two fixed stylesheets; never mount the normal worksheet.
 const styles=new Map(['style.css','operator.css'].map(name=>['/'+name,fs.readFileSync(path.join(__dirname,name))]));
 const server=http.createServer({requestTimeout:6000},async(req,res)=>{
  const origin='http://127.0.0.1:'+server.address().port;
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==origin.slice(7))
   return send(res,421,'Use the loopback-only fixture desk.','text/plain; charset=utf-8');
  let url;
  try{url=new URL(req.url,origin);}catch{return send(res,400,'Invalid fixture path.','text/plain; charset=utf-8');}
  if(url.origin!==origin)return send(res,400,'Invalid fixture origin.','text/plain; charset=utf-8');
  if(req.method==='GET'&&url.pathname==='/'){
   res.writeHead(302,{...headers,Location:ROUTE});return res.end();
  }
  if(req.method==='GET'&&styles.has(url.pathname))return send(res,200,styles.get(url.pathname),'text/css; charset=utf-8');
  if(url.pathname!==ROUTE)return send(res,404,'Not found in the offline fixture desk.','text/plain; charset=utf-8');
  if(req.method==='GET')return send(res,200,render());
  if(req.method!=='POST')return send(res,405,'Use the local fixture form.','text/plain; charset=utf-8');
  if(req.headers.origin!==origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
   return send(res,403,'Use the same-origin offline fixture form.','text/plain; charset=utf-8');
  if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??''))
   return send(res,415,'Use the saved offline fixture packet form.','text/plain; charset=utf-8');
  let raw;
  try{raw=await readPacket(req);}catch{return send(res,invalid[0],render({error:invalid[1]}));}
  try{
   const bound=nativeSettlementBinding(raw),checked=checkedSettlementView(bound,await reader.reconcile(raw),'native-settlement-fixture-adapter');
   return send(res,200,render({checked}));
  }catch(error){
   const [status,message]=error instanceof NativeAttachError?failures.get(error.code)??unknown:unknown;
   return send(res,status,render({error:message}));
  }
 });
 await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});
 });
 const origin='http://127.0.0.1:'+server.address().port;
 return {origin,url:origin+ROUTE,close:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
module.exports={startNativeSettlementFixtureDesk};
