'use strict';
// Private local fixture mount only: exact paths, no external requests or chain actions.
const fs=require('node:fs'),path=require('node:path'),{randomBytes}=require('node:crypto');
const {DEFAULT,CUSTOM_FIELDS,buildDraft,buildCustomDraft,importPracticeManifest,reduce}=require('./product-model.cjs'),{readEvidence}=require('./product-evidence.cjs'),view=require('./product-view.cjs');
const routes=new Set(['/','/workspace','/evidence','/guide','/product.css','/favicon.svg']);
const css=fs.readFileSync(path.join(__dirname,'product.css')),favicon=fs.readFileSync(path.join(__dirname,'favicon.svg'));
const token=()=>randomBytes(24).toString('hex'), validToken=v=>typeof v==='string'&&/^[a-f0-9]{48}$/.test(v);
function createProductHandler({walletFixture=false,liveInspector=false,secureCookies=false,recordedEvidence=null}={}){
 const sessions=new Map(), MAX=64, TTL=30*60*1000;
 function session(req,res,create){
  const now=Date.now();for(const [id,s] of sessions)if(now-s.at>=TTL)sessions.delete(id);
  const matches=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith('rcpractice='));
  const id=matches.length===1?matches[0].slice(11):'';
  if(validToken(id)&&sessions.has(id)){const s=sessions.get(id);s.at=now;return s;}
  if(!create)return null;
  if(sessions.size>=MAX)sessions.delete(sessions.keys().next().value);
  const fresh=token(),s={at:now,csrf:token(),round:buildDraft(),notice:'',failure:false};sessions.set(fresh,s);
  res.setHeader('Set-Cookie','rcpractice='+fresh+'; Path=/; HttpOnly; SameSite=Strict'+(secureCookies?'; Secure':''));
  return s;
 }
 async function body(req){
  if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']||''))throw Error('Use the workspace form.');
  const chunks=[];let len=0;for await(const x of req){len+=x.length;if(len>131072)throw Error('Form too large.');chunks.push(x);}
  const o=Object.create(null);
  for(const [k,v] of new URLSearchParams(Buffer.concat(chunks).toString('utf8'))){if(Object.hasOwn(o,k))throw Error('Duplicate field.');o[k]=v;}
  return o;
 }
 return {
  routes,
  async handle(req,res,send,origin){
   if(req.method==='GET'){
    try{
     if(req.url==='/product.css')return send(res,200,css,'text/css; charset=utf-8');
     if(req.url==='/favicon.svg')return send(res,200,favicon,'image/svg+xml; charset=utf-8');
     if(req.url==='/guide')return send(res,200,view.guide(walletFixture,liveInspector,secureCookies));
     if(req.url==='/evidence')return send(res,200,view.proof(recordedEvidence??readEvidence()));
     if(req.url==='/')return send(res,200,view.home(recordedEvidence??readEvidence(),walletFixture));
     const s=session(req,res,true),html=view.workspace(s.round,s.csrf,s.notice,s.failure);
     s.notice='';s.failure=false;return send(res,200,html);
    }catch{return send(res,503,view.shell('/evidence','Evidence unavailable','<section class="panel"><h1>Evidence not available</h1><p>The recorded projection or practice data did not pass validation. No amounts or state are shown as verified.</p><p><a href="/workspace">Open practice workspace</a></p></section>'));}
   }
   if(req.method!=='POST'||req.url!=='/workspace')return send(res,405,'Read-only page.','text/plain; charset=utf-8');
   if(req.headers.origin!==origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return send(res,403,'Use the exact RoundClose workspace origin.','text/plain; charset=utf-8');
   const s=session(req,res,false);if(!s)return send(res,403,'Open a fresh practice workspace.','text/plain; charset=utf-8');
   let f;try{f=await body(req);}catch{return send(res,400,'Invalid practice form.','text/plain; charset=utf-8');}
   if(f.csrf!==s.csrf||!validToken(f.csrf))return send(res,403,'Practice form expired. Reopen the workspace.','text/plain; charset=utf-8');
   const exact=keys=>Object.keys(f).sort().join(',')===keys.sort().join(',');
   try{
    if(f.action==='plan-custom'){
     if(!exact(['action','csrf',...CUSTOM_FIELDS])||s.round.state.funded)throw Error('The locked policy cannot be modified.');
     s.round=buildCustomDraft(Object.fromEntries(CUSTOM_FIELDS.map(k=>[k,f[k]])));
     s.notice='Draft validated. No funding or ledger action occurred.';
    }else if(f.action==='import-manifest'){
     if(!exact(['action','csrf','manifest'])||s.round.state.funded)throw Error('Start a new practice round before importing.');
     s.round=importPracticeManifest(f.manifest);
     s.notice='Manifest validated. Reopened as a new unfunded practice draft; no prior activity imported.';
    }else if(f.action==='plan'){
     if(!exact(['action','csrf',...Object.keys(DEFAULT)])||s.round.state.funded)throw Error('The locked policy cannot be modified.');
     s.round=buildDraft(Object.fromEntries(Object.keys(DEFAULT).map(k=>[k,f[k]])));
     s.notice='Draft validated. No funding or ledger action occurred.';
    }else if(f.action==='reset'){
     if(!exact(['csrf','action']))throw Error('Invalid reset.');s.round=buildDraft();s.notice='A new fictional draft is ready.';
    }else{
     const indexed=['approve','reject','claim-base','claim-tranche'].includes(f.action);
     if(!exact(indexed?['csrf','action','index']:['csrf','action'])||(indexed&&!/^(?:[0-9]|1[0-5])$/.test(f.index)))throw Error('Invalid practice action.');
     s.round=reduce(s.round,f.action,indexed?f.index:undefined);s.notice=s.round.events.at(-1).message+'. Practice only.';
    }
    s.failure=false;
   }catch(e){s.notice=e.message||'Practice action denied.';s.failure=true;}
   // Never cache or replay a mutation; a fresh token follows each POST.
   s.csrf=token();res.writeHead(303,{'Location':'/workspace','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',...(secureCookies?{'Strict-Transport-Security':'max-age=86400'}:{})});res.end();
  }
 };
}
module.exports={createProductHandler};
