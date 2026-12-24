'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const {rpc,Networks,TransactionBuilder,Contract,Asset,scValToNative}=require('@stellar/stellar-sdk');
const {render,renderUnavailable}=require('./view.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {createOfficialOrganizerReader}=require('./organizer-round-reader.cjs');
const {deployFeeCapFromSetting}=require('./organizer-readiness.cjs');
const {createOperatorHandler,isNativeWalletAsset}=require('./operator-server.cjs');
const {NATIVE_LIVE_ROUTE}=require('./native-settlement-live-desk.cjs');
const {NATIVE_RECOVERY_ROUTE,createOfficialOrganizerRecoveryOptions}=require('./native-organizer-recovery-desk.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE}=require('./native-current-round-desk.cjs');
const {renderReview,renderReviewUnavailable,renderCustomReviewUnavailable,account,ballot}=require('./reviewer.cjs');
const {practice}=require('./reviewer-practice.cjs');
const {preparePayout,checkPayoutReceipt}=require('./payout-proof.cjs');
const {prepareClose,verifyClose}=require('./close-proof.cjs');
const {parseChoice,renderPayout,unavailable:payoutUnavailable}=require('./payout-desk.cjs');
const {prepareBallot,readBallotReceipt,ReviewError}=require('./reviewer-wallet.cjs');
const file=path.resolve(__dirname,'../evidence',process.env.ROUND_PROOF_FILE||'issued-gate-01.json');
const target=process.env.ROUND_KEY||'A';
const port=Number(process.env.PORT||8721);
const api=new rpc.Server('https://soroban-testnet.stellar.org',{timeout:13000});
const css=['style.css','reviewer-style.css','navigation.css'].map(name=>fs.readFileSync(path.join(__dirname,name),'utf8')).join('\n');
let recent;
async function model({fresh=false}={}){
 if(!fresh&&recent&&Date.now()-recent.at<4000)return recent.data;
 const proof=JSON.parse(fs.readFileSync(file));
 if(proof.network!==Networks.TESTNET)throw new Error('Testnet proof only');
 if(proof.asset?.code!=='RCUSD'||new Asset(proof.asset.code,proof.asset.issuer).contractId(Networks.TESTNET)!==proof.asset.sac)throw new Error('Unrecognized Testnet fixture asset');
 const r=proof.rounds[target];if(!r)throw new Error('Round not available');
 const sources=[proof.recipients[0],proof.recipients[1],proof.transactions.find(x=>x.label==='deploy '+target)?.source].filter(Boolean);
 let result,last;
 for(const source of sources) {
  try{
   const read=await api.getAccount(source);
   const tx=new TransactionBuilder(read,{fee:'1000',networkPassphrase:Networks.TESTNET}).setTimeout(30)
    .addOperation(new Contract(r.id).call('inspect')).build();
   result=await api.simulateTransaction(tx);
   if(rpc.Api.isSimulationSuccess(result))break;
   last=new Error('Read simulation rejected: '+result.error);
  }catch(e){last=e;}
 }
 if(!result || !rpc.Api.isSimulationSuccess(result))throw last||new Error('Public testnet read failed');
 const [policy,state,bonuses,pool]=scValToNative(result.result.retval);
 if(policy.asset!==proof.asset.sac)throw new Error('Issued-asset identity mismatch');
 const data={id:r.id,roundName:target,policy,state,bonuses,pool,asset:proof.asset,ledger:result.latestLedger,
  receipts:proof.transactions.filter(x=>x.status==='SUCCESS' && (x.label==='fund '+target || x.label.startsWith(target+' fixed payout '))).slice(0,4)};
 recent={at:Date.now(),data};return data;
}

const postPaths=new Set(['/review/assignment','/review/prepare','/review/receipt','/review/practice/prepare']);
const CUSTOM_REVIEW=/^\/review\/round\/([a-f0-9]{32})(?:\/(assignment|prepare|receipt))?$/;
const CUSTOM_PAYOUT=/^\/payouts\/round\/([a-f0-9]{32})(?:\/(prepare|receipt|close-prepare|close-receipt))?$/;
const REVIEW_FIELDS=new Set(['reviewer','round','vote','hash','expected_hash']);
const PAYOUT_FIELDS=new Set(['method','index','source','hash']);
const CLOSE_PREPARE_FIELDS=new Set(['source']);
const CLOSE_RECEIPT_FIELDS=new Set(['hash','expiry_hash']);
const CUSTOM_REVIEW_TTL=60*60*1000, MAX_CUSTOM_REVIEWS=32;
class BadForm extends Error{}
async function form(req,allowed=REVIEW_FIELDS){
 if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||''))throw new BadForm();
 if(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')throw new BadForm();
 if(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host)throw new BadForm();
 if(Number(req.headers['content-length'])>4096)throw new BadForm();
 let body='',size=0;
 for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>4096)throw new BadForm();body+=chunk;}
 const parsed=new URLSearchParams(body), fields=Object.create(null);
 for(const [key,value] of parsed){
  if(!allowed.has(key)||Object.hasOwn(fields,key))throw new BadForm();
  fields[key]=value.trim();
 }
 return fields;
}

function createApp({readModel=model,prepare=(m,a,v)=>prepareBallot(api,m,a,v),receipt=(read,a,h)=>readBallotReceipt(api,read,a,h),localOnly=false,organizerChain,settlementApi=api,nativeSettlement=false,nativeWalletSetup=false,nativeApprovalReadiness,nativeApprovalQa,nativeOrganizerRecovery,participantPublicOrigin}={}){
 const recovery=typeof organizerChain==='function'&&Boolean(nativeOrganizerRecovery?.fixture)===localOnly?nativeOrganizerRecovery:undefined;
 const qa=localOnly&&typeof organizerChain==='function'&&typeof nativeApprovalReadiness==='function'?nativeApprovalQa:undefined;
 // Expiring, process-local handle only. Never let the browser supply the verification proof to a reviewer route.
 const contexts=new Map();
 const register=typeof organizerChain==='function'&&!localOnly?(proof,result)=>{
  const stamp=Date.now();
  for(const [key,value] of contexts)if(value.until<=stamp)contexts.delete(key);
  if(contexts.size>=MAX_CUSTOM_REVIEWS)contexts.delete(contexts.keys().next().value);
  const key=randomBytes(16).toString('hex');
  contexts.set(key,{proof,round:result.id,sponsor:result.policy.sponsor,asset:result.asset.sac,until:stamp+CUSTOM_REVIEW_TTL});
  return '/review/round/'+key;
 }:undefined;
 const organizer=createOperatorHandler({integrated:true,executeChain:organizerChain,registerVerifiedReview:register,nativeSettlement:!localOnly&&nativeSettlement===true, nativeWalletSetup:!localOnly&&nativeWalletSetup===true,nativeApprovalReadiness:localOnly&&!qa?undefined:nativeApprovalReadiness,nativeApprovalQa:qa,nativeOrganizerRecovery:recovery,participantPublicOrigin});
 return http.createServer(async(req,res)=>{
  const html=(status,body)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end(body);};
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  // Same-origin forms keep their Origin; external wallet/explorer sites get no referrer.
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  const u=new URL(req.url,'http://localhost');
  if(isNativeWalletAsset(u.pathname)||['/organizer','/organizer/guide','/organizer/preview','/organizer/reopen','/organizer/chain','/organizer/native-qa-approval.js','/organizer/native-qa-stellar.js','/organizer/native-qa-read',NATIVE_LIVE_ROUTE,NATIVE_RECOVERY_ROUTE,NATIVE_CURRENT_ROUND_ROUTE,'/operator.css'].includes(u.pathname))return organizer(req,res);
  if(req.method==='GET'&&u.pathname==='/style.css'){res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'});return res.end(css);}
  if(u.pathname==='/'&&req.method==='GET'){
   if(localOnly)return html(200,render(practice('reject-held').model,{example:true}));
   try{return html(200,render(await readModel()));}catch{return html(502,renderUnavailable());}
  }
  if(u.pathname==='/review/practice'&&req.method==='GET'){
   const p=practice(u.searchParams.get('phase'),u.searchParams.get('case')==='assigned');
   return html(200,renderReview(p.model,{...p,sample:true,localOnly}));
  }
  const payout=CUSTOM_PAYOUT.exec(u.pathname);
  const custom=CUSTOM_REVIEW.exec(u.pathname);
  const customPath=custom?'/review/round/'+custom[1]:undefined;
  const contextKey=(payout||custom)?.[1];
  const context=contexts.get(contextKey);
  const route=custom?.[2]?'/review/'+custom[2]:u.pathname;
  if(contextKey&&(localOnly||!context||context.until<=Date.now())){
   if(context)contexts.delete(contextKey);
   return html(localOnly?403:404,payout?payoutUnavailable():renderCustomReviewUnavailable(customPath));
  }
  const readCustom=async()=>{
   if(contexts.get(contextKey)!==context||context.until<=Date.now())throw Error('Custom context expired');
   const checked=await organizerChain(context.proof);
   if(checked.id!==context.round||checked.policy?.sponsor!==context.sponsor||
    checked.asset?.sac!==context.asset||checked.state?.funded!==true)throw Error('Custom round changed');
   return checked;
  };
  if(payout){
   const path='/payouts/round/'+contextKey,action=payout[2];
   if((action&&req.method!=='POST')||(!action&&req.method!=='GET'))return html(405,payoutUnavailable());
   let view,closeHashes;
   try {
    view=await readCustom();
    if(!action)return html(200,renderPayout(view,path));
    if(action==='close-prepare'){
     const f=await form(req,CLOSE_PREPARE_FIELDS);
     if(!f.source)throw new BadForm();
     const closeProof=await prepareClose(settlementApi,view,f.source);
     if(contexts.get(contextKey)!==context||context.until<=Date.now())return html(404,payoutUnavailable());
     return html(200,renderPayout(view,path,{closeProof}));
    }
    if(action==='close-receipt'){
     const f=await form(req,CLOSE_RECEIPT_FIELDS);
     const hash=(f.hash||'').toLowerCase(), earlierInput=f.expiry_hash||'';
     const earlier=earlierInput.toLowerCase(), isHash=x=>/^[a-f0-9]{64}$/.test(x);
     const earlierIssue=!earlier?'':!isHash(earlier)?'Enter 64 hexadecimal characters for the optional earlier refund hash.':
      earlier===hash?'The optional earlier refund hash must be different from the final close hash.':'';
     closeHashes={close:isHash(hash)?hash:'',earlier:earlierInput.slice(0,64),earlierIssue};
     if(!closeHashes.close)throw new BadForm();
     if((await settlementApi.getNetwork())?.passphrase!==Networks.TESTNET)return html(502,payoutUnavailable());
     const meta=await settlementApi.getTransaction(hash);
     let prior;
     if(earlier&&!earlierIssue&&meta?.status==='SUCCESS'){
      try{prior=await settlementApi.getTransaction(earlier);}catch{/* Optional receipt remains unverified. */}
     }
     view=undefined;
     view=await readCustom();
     if(meta?.status==='NOT_FOUND')return html(200,renderPayout(view,path,{closeHashes,notice:'No confirmed final close receipt yet. Check the same hash again; do not prepare another close just because a receipt is missing.'}));
     const confirmed={hash,meta};
     let closeReceipt=verifyClose(view,confirmed),notice;
     if(earlier){
      if(earlierIssue)notice='Final close is verified. The optional earlier refund hash was not checked.';
      else if(!prior||prior.status==='NOT_FOUND')notice='Final close is verified. The optional earlier refund receipt is still unconfirmed.';
      else{
       try{closeReceipt=verifyClose(view,confirmed,{priorExpiry:{hash:earlier,meta:prior}});}
       catch{notice='Final close is verified. The supplied earlier refund receipt did not match this round and close.';}
      }
     }
     return html(200,renderPayout(view,path,{closeReceipt,closeHashes,notice}));
    }
    const f=await form(req,PAYOUT_FIELDS), choice=parseChoice(f.method,f.index);
    if(action==='prepare'){
     if(!f.source||Object.hasOwn(f,'hash'))throw new BadForm();
     const proof=await preparePayout(settlementApi,view,choice.method,choice.index,f.source);
     if(contexts.get(contextKey)!==context||context.until<=Date.now())return html(404,payoutUnavailable());
     return html(200,renderPayout(view,path,{proof}));
    }
    if(!/^[a-f0-9]{64}$/i.test(f.hash||'')||Object.hasOwn(f,'source'))throw new BadForm();
    const hash=f.hash.toLowerCase();
    if((await settlementApi.getNetwork())?.passphrase!==Networks.TESTNET)return html(502,payoutUnavailable());
    const meta=await settlementApi.getTransaction(hash);
    view=undefined;
    view=await readCustom();
    if(meta?.status==='NOT_FOUND')return html(200,renderPayout(view,path,{notice:'No confirmed receipt yet. Check the same hash again before preparing anything else.'}));
    const checked=checkPayoutReceipt(view,choice.method,choice.index,hash,meta);
    return html(200,renderPayout(view,path,{checked}));
   }catch(e){
    if(!view||contexts.get(contextKey)!==context||context.until<=Date.now())return html(502,payoutUnavailable());
    // Never echo source inputs, uncertain provider text, or errors that could contain technical secrets.
    return html(422,renderPayout(view,path,{closeHashes,notice:e instanceof BadForm?'Use the fields shown for this action. Nothing was sent.':
     'That action or receipt could not be verified for this exact round. Check the inputs and current round before trying again. Nothing was sent.'}));
   }
  }
  const readReviewModel=custom?readCustom:readModel;
  const review=(data,opts)=>renderReview(data,{...opts,customReviewPath:customPath});
  const unavailable=()=>custom?renderCustomReviewUnavailable(customPath):renderReviewUnavailable();
  if(req.method==='GET'&&(u.pathname==='/review'||custom&&!custom[2])){
   if(localOnly){res.writeHead(302,{Location:'/review/practice'});return res.end();}
   try{return html(200,review(await readReviewModel()));}catch{return html(502,unavailable());}
  }
  if(localOnly&&['/review/assignment','/review/prepare','/review/receipt'].includes(route)){
   res.writeHead(403);return res.end('Use reviewer practice in the local preview. No vote was prepared.');
  }
  if(!postPaths.has(route)){
   res.writeHead(req.method==='GET'?404:405);return res.end('Not found');
  }
  if(req.method!=='POST'){res.setHeader('Allow','POST');res.writeHead(405);return res.end('POST required');}
  let f;
  try{f=await form(req);}catch{res.writeHead(400);return res.end('The form could not be read. Open it again and retry.');}
  if(u.pathname==='/review/practice/prepare'){
   const p=practice('start',true);
   if(!ballot(f.vote)||f.reviewer!==p.address||f.round!==p.model.id){
    return html(400,renderReview(p.model,{...p,sample:true,localOnly,error:'Choose one of the practice decisions before reviewing.'}));
   }
   return html(200,renderReview(p.model,{...p,sample:true,localOnly,ballotProof:{choice:f.vote}}));
  }
  let view;
  const address=account(f.reviewer)?f.reviewer:'';
  try{
   view=await readReviewModel({fresh:true});
   const assigned=address&&view.policy?.reviewers?.includes(address);
   if(!assigned) return html(400,review(view,{error:'Enter a public Stellar wallet address assigned to this dispute.',errorField:'reviewer'}));
   if(route==='/review/assignment')return html(200,review(view,{address}));
   if(f.round!==view.id)return html(409,review(view,{address,error:'The selected round is not current. Reopen the assigned dispute before continuing.'}));
   if(route==='/review/prepare')return html(200,review(view,{address,ballotProof:await prepare(view,address,f.vote)}));
   if(route==='/review/receipt'){
    const exactHash=(f.hash||'').toLowerCase(), expected=(f.expected_hash||'').toLowerCase();
    if(expected&&(!/^[a-f0-9]{64}$/.test(expected)||expected!==exactHash)){
     return html(400,review(view,{address,error:'This hash does not match the prepared vote. No receipt was looked up.',errorField:'receipt'}));
    }
    const found=await receipt(readReviewModel,address,exactHash);
    if(found.model.id!==f.round)return html(409,review(found.model,{address,error:'The round changed while checking the receipt. Reopen the assigned dispute.'}));
    return html(200,review(found.model,{address,receipt:found.receipt,receiptHash:exactHash,expectedHash:expected}));
   }
  }catch(e){
   if(view&&e instanceof ReviewError)return html(400,review(view,{address,error:e.message,errorField:route==='/review/receipt'?'receipt':''}));
   return html(502,unavailable());
  }
 });
}

if(require.main===module){
 const live=process.env.ROUND_ENABLE_TESTNET_READS==='1';
 const handoff=live&&process.env.ROUND_ENABLE_ORGANIZER_HANDOFF==='1';
 const deployFeeCap=handoff?deployFeeCapFromSetting(process.env.ROUND_TESTNET_DEPLOY_MAX_FEE_XLM):undefined;
 const organizerChain=handoff?
  draft=>organizerRound(draft,createOfficialOrganizerReader(draft.assetIssuer,{deployFeeCap})):undefined;
 const nativeSettlement=live&&process.env.ROUND_ENABLE_NATIVE_SETTLEMENT_READS==='1';
 const nativeOrganizerRecovery=handoff&&process.env.ROUND_ENABLE_NATIVE_RECEIPT_RECOVERY==='1'?
  createOfficialOrganizerRecoveryOptions(deployFeeCap,{currentRound:process.env.ROUND_ENABLE_NATIVE_CURRENT_ROUND==='1'}):undefined;
 const nativeWalletSetup=handoff&&process.env.ROUND_ENABLE_NATIVE_WALLET_SETUP==='1';
 const nativeApprovalReadiness=nativeWalletSetup&&process.env.ROUND_ENABLE_NATIVE_APPROVAL_READ==='1'?
  require('./native-wallet-freshness.cjs').createNativeOrganizerReadiness():undefined;
 createApp({localOnly:!live,organizerChain,nativeSettlement,nativeWalletSetup,nativeApprovalReadiness,nativeOrganizerRecovery,
  participantPublicOrigin:process.env.ROUND_PUBLIC_PARTICIPANT_ORIGIN}).listen(port,'127.0.0.1',()=>console.log('RoundClose local preview: http://127.0.0.1:'+port));
}
module.exports={createApp};
