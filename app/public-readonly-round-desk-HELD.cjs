'use strict';
// Separate local read-only desk; never mount this on synthetic/offline or action server.
const ENABLE_MOUNT=false;
const http=require('node:http'),{randomBytes}=require('node:crypto'),{StrKey}=require('@stellar/stellar-sdk'),reader=require('./public-native-round-readonly-HELD.cjs');
const {format}=require('./product-evidence.cjs'),esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const token=()=>randomBytes(24).toString('hex');
function page({csrf,state,error,fixture}){
 const result=state?'<section aria-label="Observed state"><h2>Observed round state</h2><p>At ledger '+esc(state.ledger)+' · '+esc(state.closedAt)+' · '+esc(state.state)+(state.closed?' · Closed':' · Not closed')+'</p><dl>'+[['Committed pool',state.committedPool],['Paid',state.paid],['Refunded',state.refunded],['Remaining committed',state.remaining],['Native balance returned',state.nativeBalance]].map(([k,v])=>'<dt>'+k+'</dt><dd>'+ (v===null?'Not returned; absence is not historical zero':esc(format(v))+' test XLM')+'</dd>').join('')+'</dl><p>Round <code>'+esc(state.round)+'</code></p><p>Matched header <code>'+esc(state.hash)+'</code></p></section>':'';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Inspect live Testnet round | RoundClose</title></head><body><main><h1>Inspect live Testnet round</h1><p>'+(fixture?'Synthetic/retained-fixture interface test only; no fresh network state.':'One public read of the pinned RoundClose contract code on Stellar Testnet, using documented Gateway and official Horizon.')+'</p><p>Provider-reported atomic state and matching canonical ledger header; not cryptographic inclusion proof or receipt provenance. No wallet, keys, signing, transaction or Send. Use a public contract address only.</p><form method="post" action="/inspect" autocomplete="off"><label for="round">Round contract address</label><input id="round" name="round" required minlength="56" maxlength="56" pattern="C[A-Z2-7]{55}"><input type="hidden" name="csrf" value="'+csrf+'"><button type="submit">Read round state</button></form>'+(error?'<p role="alert">'+esc(error)+'</p>':'')+result+'</main></body></html>';
}
function desk({read,fixture,clock=Date.now}){
 const sessions=new Map();let busy=false,last=-Infinity;
 const s=http.createServer({requestTimeout:5000,headersTimeout:3000},async(req,res)=>{
  const origin='http://127.0.0.1:'+s.address().port;
  const send=(code,body)=>{res.writeHead(code,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});res.end(body);};
  if(req.headers.host!==origin.slice(7))return send(403,'Local host only.');
  const now=clock();for(const [k,v] of sessions)if(now-v.at>300000)sessions.delete(k);
  const cookies=(req.headers.cookie||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('rcinspect='));
  if(req.method==='GET'&&req.url==='/'){if(sessions.size>=32)sessions.delete(sessions.keys().next().value);const id=token(),csrf=token();sessions.set(id,{csrf,at:now});res.setHeader('Set-Cookie','rcinspect='+id+'; Path=/; HttpOnly; SameSite=Strict');return send(200,page({csrf,fixture}));}
  if(req.method!=='POST'||req.url!=='/inspect')return send(405,'Only exact read form supported.');
  if(req.headers.origin!==origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')||cookies.length!==1)return send(403,'Invalid origin.');
  const id=cookies[0].slice(10),session=sessions.get(id);if(!session)return send(403,'Open the read form again.');
  if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']||''))return send(400,'Form required.');
  let bytes=0,parts=[];try{for await(const b of req){bytes+=b.length;if(bytes>512){return send(413,'Form too large.');}parts.push(b);}}catch{return send(400,'Invalid form.');}
  const entries=[...new URLSearchParams(Buffer.concat(parts).toString('utf8'))],data=Object.fromEntries(entries);
  if(entries.length!==2||!Object.hasOwn(data,'round')||!Object.hasOwn(data,'csrf')||data.csrf!==session.csrf||!StrKey.isValidContract(data.round))return send(400,'Use exact canonical public contract address.');
  const next=token();session.csrf=next;if(busy||clock()-last<30000)return send(429,page({csrf:next,fixture,error:'One public read at a time; wait 30 seconds before another manual check.'}));
  busy=true;last=clock();try{const state=await read(data.round);if(state.round!==data.round||state.receiptProvenanceVerified!==false||state.maySign!==false||state.maySend!==false||state.mayAdvance!==false)throw Error('INVALID_RESULT');return send(200,page({csrf:next,state,fixture}));}catch{return send(503,page({csrf:next,fixture,error:'Round state unavailable, wrong contract, or stale/unreconciled data. No current result; no write occurred.'}));}finally{busy=false;}
 });
 return new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',()=>resolve({origin:'http://127.0.0.1:'+s.address().port,close:()=>new Promise(r=>s.close(r))}));});
}
function startHeld(){if(!ENABLE_MOUNT)throw Error('Read-only desk held for review; no server opened.');return desk({read:reader.open,fixture:false});}
function startFixture({read,clock}={}){if(typeof read!=='function')throw Error('Explicit fixture read required.');return desk({read,fixture:true,clock});}
if(require.main===module)Promise.resolve().then(startHeld).then(x=>console.log(x.origin),()=>{console.error('Read-only desk held.');process.exitCode=71;});
module.exports={startHeld,startFixture};
