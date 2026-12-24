'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {once}=require('node:events');
const {Address,Networks,StrKey,xdr}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {plannerInput}=require('./operator-model.cjs');
const {observeOrganizerHead,createNativeOrganizerReadiness}=require('./native-wallet-freshness.cjs');
const publicAccount=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const source=publicAccount(41),other=publicAccount(42);
const sfn=(source,sequence)=>xdr.LedgerEntryData.account(new xdr.AccountEntry({
  accountId:new Address(source).toScAddress().accountId,balance:xdr.Int64.fromString('150000000'),
  seqNum:xdr.Int64.fromString(sequence),numSubEntries:0,inflationDest:null,flags:0,homeDomain:Buffer.alloc(0),
  thresholds:Buffer.from([1,0,0,0]),signers:[],ext:xdr.AccountEntryExt.v0(),
})).toXDR('base64');
const key=xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId:new Address(source).toScAddress().accountId})).toXDR('base64');
const reqs=['getNetwork','getLatestLedger','getLedgerEntries','getLatestLedger'];
const reject=(promise,code)=>a.rejects(promise,e=>e?.code===code);

function transport({at=Date.now(),sequence='112100000000004',network=Networks.TESTNET,heads=[112,112],change,changeHead,changeBatch}={}){
  const calls=[], waits=[];let headIndex=0,batches=0;
  const headers=Object.fromEntries([112,113,114].map(id=>[id,{
    sequence:id,id:id.toString(16).padStart(2,'0').repeat(32),closeTime:String(Math.floor(at/1000) +id-114),protocolVersion:30,
  }]));
  const reader=()=>observeOrganizerHead(source,{clock:()=>at,wait:async n=>{waits.push(n);},fetchImpl:async(url,o)=>{
    a.equal(url,'https://soroban-testnet.stellar.org');a.equal(o.credentials,'omit');a.equal(o.redirect,'error');a.equal(o.method,'POST');
    const {id,method,params}=JSON.parse(o.body);calls.push(method);
    let result;
    if(method==='getNetwork')result={passphrase:network};
    else if(method==='getLatestLedger'){
      const h={...headers[heads[headIndex++]??heads[heads.length-1]]};
      result=changeHead?.(h,headIndex)??h;
    }else{
      a.equal(method,'getLedgerEntries');a.deepEqual(params,{keys:[key],xdrFormat:'base64'});
      const row={key,lastModifiedLedgerSeq:110,xdr:sfn(source,sequence)};
      const edited=change?.(row,++batches)??row;
      const batch={latestLedger:heads[headIndex-1]??heads[heads.length-1],entries:[edited]};
      result=changeBatch?.(batch,batches)??batch;
    }
    return {ok:true,json:async()=>({jsonrpc:'2.0',id,result})};
  }});
  return {reader,calls,waits,headers};
}

test('official-read adapter checks one exact canonical organizer account at a pinned Testnet head',async()=>{
  const f=transport();
  const h=await f.reader();
  a.deepEqual(f.calls,reqs);
  a.equal(h.network,Networks.TESTNET);a.equal(h.source,source);a.equal(h.ledger,112);
  a.equal(h.hash,f.headers[112].id);a.equal(h.sequence,'112100000000004');
  a.deepEqual(f.waits,[]);
});

test('wrong network and malformed or stale account evidence terminate; ordinary ledger movement retries at most three times',async()=>{
  const wrong=transport({network:Networks.PUBLIC});await reject(wrong.reader(),'wrong-network');a.deepEqual(wrong.calls,['getNetwork']);
  for(const opt of [
    {change:r=>({...r,key:'other'})},
    {change:r=>({...r,xdr:sfn(other,'112100000000004')})},
    {change:r=>({...r,lastModifiedLedgerSeq:113})},
    {change:r=>({...r,xdr:r.xdr+' '})},
    {sequence:'-1'}, {sequence:'9223372036854775807'},
    {changeBatch:b=>({...b,entries:[]})}, {changeBatch:b=>({...b,entries:[...b.entries,...b.entries]})},
    {changeBatch:b=>({...b,latestLedger:0x100000001})},
    {changeHead:(h,i)=>i===2?{...h,id:'z'}:h},
    {changeHead:(h,i)=>i===2?{...h,closeTime:'200'}:h},
    {heads:[113,112]},
    {heads:[112,113],change:r=>({...r,xdr:'incomplete response must remain terminal'})},
  ]){
    const f=transport(opt);await reject(f.reader(),'ledger-unverified');a.deepEqual(f.calls,reqs);a.deepEqual(f.waits,[]);
  }
  const forward=transport({heads:[112,113,113,113]});
  a.equal((await forward.reader()).ledger,113);a.equal(forward.waits.length,1);
  a.deepEqual(forward.calls,[...reqs,...reqs.slice(1)]);
  const never=transport({heads:[112,113,112,113,112,113]});
  await reject(never.reader(),'ledger-drift');
  a.deepEqual(never.calls,[...reqs,...reqs.slice(1),...reqs.slice(1)]);a.equal(never.waits.length,2);
});

test('only a read attached to the exact checked native envelope can produce visible readiness metadata',async()=>{
  const f=fixture('',{native:true}); const e=(await f.run('deploy')).unsignedEnvelope;
  const prior=String(BigInt(e.sequence)-1n);
  const ok=transport({sequence:prior});const check=createNativeOrganizerReadiness({readFreshHead:ok.reader});
  const out=await check({envelope:e,capStroops:'40000000'});
  a.deepEqual(out,{kind:'native-approval-readiness',phase:'deploy',hash:e.hash,source:e.source,round:e.round,
    ledger:112,sequence:e.sequence,feeStroops:e.feeStroops,issuer:'',network:'Stellar Testnet'});
  a.deepEqual(ok.calls,reqs);
  const old=transport({sequence:e.sequence});
  await reject(createNativeOrganizerReadiness({readFreshHead:old.reader})({envelope:e,capStroops:'40000000'}),'account-sequence');
  const never=async()=>a.fail('Reject the unbound envelope before consulting any provider');
  await reject(createNativeOrganizerReadiness({readFreshHead:never})({envelope:{...e,hash:'bc'.repeat(32)},capStroops:'40000000'}),'envelope-mismatch');
  await reject(createNativeOrganizerReadiness({readFreshHead:never})({envelope:e,capStroops:'not a fee cap'}),'envelope-mismatch');
});

async function chain({native=true,makeRead,patch={}}={}){
  let called=0;
  const f=fixture('',{native,nativeApprovalReadiness:makeRead?async r=>{called++;return makeRead(r);}:undefined});
  const {app,registry}=f;
  app.listen(0,'127.0.0.1');await once(app,'listening');
  try{
    const r=await fetch('http://127.0.0.1:'+app.address().port+'/organizer/chain',{method:'POST',
     body:new URLSearchParams({savedDraft:JSON.stringify(plannerInput(registry.fields)),phase:'deploy',saltHex:registry.salt,assetIssuer:registry.issuer,...patch})});
    return {status:r.status,body:await r.text(),called};
  }finally{await new Promise(resolve=>app.close(resolve));}
}
const readFor=r=>createNativeOrganizerReadiness({readFreshHead:requested=>{
  a.equal(requested,r.envelope.source);
  return transport({sequence:String(BigInt(r.envelope.sequence)-1n)}).reader();
}})(r);

test('integrated organizer only displays readiness for exact native output, never for RCUSD or disabled mode',async()=>{
  const ok=await chain({makeRead:readFor});
  a.equal(ok.status,200);a.equal(ok.called,1);
  a.match(ok.body,/Organizer sequence checked|not approval/);a.match(ok.body,/organizer-envelope-xdr/);
  a.match(ok.body,/Do not sign or submit/);a.doesNotMatch(ok.body,/signedXdr|approval-test|Sign with Varial/);
  for(const opts of [{},{native:false,makeRead:readFor}]){
    const out=await chain(opts);a.equal(out.called,0);a.equal(out.status,200);
    a.doesNotMatch(out.body,/organizer-approval-readiness/);a.match(out.body,/organizer-envelope-xdr/);
  }
});
test('live-shaped organizer readiness refuses stale/missing/mismatched evidence without leaking a handoff',async()=>{
  for(const read of [
    r=>createNativeOrganizerReadiness({readFreshHead:transport({sequence:r.envelope.sequence}).reader})(r),
    async()=>{throw Error('raw provider message');},
    async r=>({...await readFor(r),hash:'ab'.repeat(32)}),
  ]){
    const result=await chain({makeRead:read});
    a.equal(result.called,1);a.equal(result.status,422);a.match(result.body,/Organizer sequence not verified/);
    a.doesNotMatch(result.body,/organizer-envelope-xdr|operation-plan|raw provider message|Organizer sequence checked/);
    a.match(result.body,/Check selected phase/);
  }
});
