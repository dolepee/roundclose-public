'use strict';
const s=require('@stellar/stellar-sdk');
const { Networks, Address, Asset, Contract, Keypair, Operation, TransactionBuilder, xdr, scValToNative, rpc }=s;
const fs=require('node:fs'), assert=require('node:assert/strict');
const {createHash, randomBytes}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const RPC='https://soroban-testnet.stellar.org', NET=Networks.TESTNET, CODE='RCUSD';
const server=new rpc.Server(RPC,{timeout:25000});
const baseline=[500000,500000,500000,498793,454800,449183,428566,406386,246461,185016,164525,149264,141469,131288,128684,115565].map(x=>BigInt(x)*100n);
const fullPool=500000000n, fullCap=50000000n, disputed=12, trustlineMissing=15;
const rel=(path)=>require('node:path').join(__dirname,path);
const bin=rel('target/wasm32v1-none/release/roundclose_bounded.wasm');
const run=process.argv[2];
const mode=process.argv[3];
const preparingWallet=mode==='--prepare-wallet'||mode==='--resume-wallet-faucet';
const externalReviewers=mode==='--prepare-wallet'?process.argv.slice(4):[];
const bootstrapReviewers=process.env.ROUND_BOOTSTRAP_REVIEWERS==='1';
if(!['--prove','--repair-bootstrap','--prepare-wallet','--finish-wallet','--resume-baseline','--resume-prove','--resume-close','--resume-wallet-faucet'].includes(mode) || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(run||'')){
 console.error('Testnet only: node testnet.cjs <unique-run> --prove | --repair-bootstrap | --prepare-wallet | --resume-baseline | --resume-prove | --resume-close | --resume-wallet-faucet | --finish-wallet');process.exit(2);
}
if(externalReviewers.length!==0){
 assert.equal(externalReviewers.length,2,'Supply exactly two funded disposable testnet reviewer public keys');
 assert.equal(new Set(externalReviewers).size,2,'Reviewers must be distinct');
 assert(externalReviewers.every(s.StrKey.isValidEd25519PublicKey),'Only Stellar G public keys; never pass secrets');
}
if(bootstrapReviewers)assert(mode==='--prepare-wallet' && externalReviewers.length===2,'Bootstrap opt-in requires exactly two fresh external testnet reviewer keys');
const evidence=rel('evidence/'+run+'.json'), secret=rel('.private/'+run+'.json');
const cv={ address:a=>new Address(a).toScVal(), u32:n=>xdr.ScVal.scvU32(n),
 u64:n=>xdr.ScVal.scvU64(xdr.Uint64.fromString(String(n))), bool:b=>xdr.ScVal.scvBool(b),
 vec:a=>xdr.ScVal.scvVec(a), map:o=>xdr.ScVal.scvMap(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0)
 .map(([k,v])=>new xdr.ScMapEntry({key:xdr.ScVal.scvSymbol(k),val:v})))};
const jsonify=x=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?v.toString():v,2);
let p;
function save(){
 const tmp=evidence+'.tmp';
 fs.writeFileSync(tmp,jsonify(p)+'\n',{mode:0o600});fs.renameSync(tmp,evidence);
}
function note(obj){p.checks.push(obj);save();console.log('CHECK',jsonify(obj).replace(/\s+/g,' '));}
async function read(f){for(let i=0;;i++)try{return await f()}catch(e){if(i>=2)throw e;await sleep(500*(i+1));}}
const pk=k=>k.publicKey();
const call=(c,n,...a)=>new Contract(c).call(n,...a);
const review=(c,reviewer,accepted)=>call(c,accepted?'approve':'reject',cv.address(reviewer));
async function latest(){return (await read(()=>server.getLatestLedger())).sequence;}
async function tx(op,k,seconds=120){
 const a=await read(()=>server.getAccount(pk(k)));
 const b=new TransactionBuilder(a,{fee:'1000',networkPassphrase:NET}).setTimeout(seconds);
 for(const x of [op].flat())b.addOperation(x);
 return b.build();
}
async function simulate(op,k){
 const t=await tx(op,k);
 return {t,sim:await read(()=>server.simulateTransaction(t))};
}
async function result(hash){
 for(let i=0;i<18;i++){
  const r=await read(()=>server.getTransaction(hash));
  if(r.status!=='NOT_FOUND')return r;
  await sleep(1500);
 }
 throw Error('Ambiguous submission; check exact existing hash before retrying: '+hash);
}
async function submit(t,k,label,extras=[]){
 t.sign(k,...extras);
 const hash=Buffer.from(t.hash()).toString('hex');
 const item={label,hash,source:pk(k),status:'submitted',maxTime:t.timeBounds?.maxTime};p.transactions.push(item);save();
 let sent;
 try{sent=await server.sendTransaction(t)}catch(e){console.log('submission response not received',hash,String(e.message).slice(0,100));}
 if(sent && !['PENDING','DUPLICATE','TRY_AGAIN_LATER'].includes(sent.status)){
  item.status=sent.status;item.errorXdr=sent.errorResult?.toXDR('base64');save();throw Error(label+': '+item.errorXdr);
 }
 const r=await result(hash);
 Object.assign(item,{status:r.status,ledger:r.ledger,resultXdr:r.resultXdr?.toXDR('base64'),returnXdr:r.returnValue?.toXDR('base64')});
 save();console.log('TX',label,r.status,r.ledger,hash);assert.equal(r.status,'SUCCESS',label);
 return r;
}
async function classic(op,k,label,extras=[]){return submit(await tx(op,k),k,label,extras);}
async function write(op,k,label){
 const {t,sim}=await simulate(op,k);
 if(!rpc.Api.isSimulationSuccess(sim)) throw Error(label+' sim: '+String(sim.error).slice(0,5000));
 const auth=sim.result?.auth??[];
 assert(auth.every(a=>a.credentials.type==='sorobanCredentialsSourceAccount'),
   label+' contains another address authorization; not auto-signed');
 return submit(rpc.assembleTransaction(t,sim).build(),k,label);
}
async function observe(op,k){
 const {sim}=await simulate(op,k);
 assert(rpc.Api.isSimulationSuccess(sim),String(sim.error));return scValToNative(sim.result.retval);
}
async function rejected(op,k,label){
 const {sim}=await simulate(op,k);
 assert(rpc.Api.isSimulationError(sim),label+' should be rejected');
 note({label,kind:'negative simulation (not broadcast)',detail:String(sim.error).slice(0,1200)});
}
function mintConfig({sponsor,asset,people,reviewers,base,dispute,cap,dEnd,cEnd}){
 return cv.map({sponsor:cv.address(pk(sponsor)),asset:cv.address(asset),
  recipients:cv.vec(people.map(k=>cv.address(pk(k)))),reviewers:cv.vec(reviewers.map(k=>cv.address(pk(k)))),
  baseline:cv.vec(base.map(cv.u64)),dispute:cv.u32(dispute),
  recipient_cap:cv.u64(cap),decision_end:cv.u32(dEnd),claim_end:cv.u32(cEnd)});
}
function extractAddress(x){
 assert(x,'Expected created contract ID in RPC receipt');
 return Address.fromScVal(x).toString();
}
function wasms(){
 const bytes=fs.readFileSync(bin);
 return {bytes,hash:createHash('sha256').update(bytes).digest('hex')};
}
function policySnapshot(stat){
 const [policy,state,bonus,total]=stat;
 return {policy,state,bonus,total};
}
const status=async (c,k)=>policySnapshot(await observe(call(c,'inspect'),k));
const balance=(a,x,k)=>observe(call(a,'balance',cv.address(x)),k);
async function waitPast(target){
 for(let s=0;s<130;s++){if(await latest()>target)return;await sleep(3000);}
 throw Error('Testnet did not cross target ledger in bounded wait: '+target);
}
async function batches(list,fn,n=3){
 for(let i=0;i<list.length;i+=n){
  const settled=await Promise.allSettled(list.slice(i,i+n).map(fn));
  const fail=settled.find(x=>x.status==='rejected');
  if(fail)throw fail.reason;
 }
}
const external=(publicKey)=>({publicKey:()=>publicKey});
function fixture(){
 const reviewers=externalReviewers.length?[...externalReviewers.map(external),Keypair.random()]:Array.from({length:3},()=>Keypair.random());
 return {sponsor:Keypair.random(),issuer:Keypair.random(),relay:Keypair.random(),
  people:Array.from({length:16},()=>Keypair.random()),reviewers};
}
function remember(f){
 // Disposable testnet secrets local only. Never read into console or shipped proof.
 const o={sponsor:f.sponsor?.secret(),issuer:f.issuer.secret(),relay:f.relay.secret(),
  people:f.people.map(k=>k.secret()),reviewers:f.reviewers.map(k=>typeof k.secret==='function'?k.secret():{publicKey:pk(k)})};
 fs.writeFileSync(secret,jsonify(o),{mode:0o600});
}
function recall(){
 const o=JSON.parse(fs.readFileSync(secret,'utf8'));
 const k=t=>t?Keypair.fromSecret(t):null;
 return {sponsor:k(o.sponsor),issuer:k(o.issuer),relay:k(o.relay),people:o.people.map(k),reviewers:o.reviewers.map(v=>typeof v==='string'?k(v):external(v.publicKey))};
}
async function publicReady(){
 const n=await read(()=>server.getNetwork());
 assert.equal(n.passphrase,NET);assert.equal(new URL(RPC).hostname,'soroban-testnet.stellar.org');
 p.protocol=n.protocolVersion;save();
}
async function ensureFaucet(f,resuming){
 const address=pk(f.sponsor), fb=new URL('https://friendbot.stellar.org');
 fb.searchParams.set('addr',address);
 if(resuming){
  let funded;
  try{funded=await read(()=>server.getAccount(address));}
  catch(e){if(e.message!=='Account not found: '+address)throw e;}
  if(funded){
   note({kind:'faucet recovery',source:'Same disposable sponsor was already activated despite prior timeout; no repeated faucet call',address});
   return;
  }
 }
 const response=await fetch(fb,{signal:AbortSignal.timeout(65000)});
 if(!response.ok)throw Error('Official Friendbot rejected the same test-only sponsor: '+response.status+' '+(await response.text()).slice(0,200));
 const faucet=await response.json();
 assert(/^[0-9a-f]{64}$/.test(faucet.hash||''),'Official Friendbot receipt missing transaction hash');
 p.faucetHash=faucet.hash;save();
}
async function setup(existing){
 const f=existing||fixture();
 if(!existing){
  for(const address of externalReviewers){
   if(!bootstrapReviewers){await read(()=>server.getAccount(address));continue;}
   let found;
   try{found=await read(()=>server.getAccount(address));}
   catch(e){if(e.message!=='Account not found: '+address)throw e;}
   assert(!found,'Reviewer public key already funded; do not bootstrap '+address);
  }
  remember(f);
 }
 await ensureFaucet(f,Boolean(existing));
 const all=[f.issuer,f.relay,...f.people,...f.reviewers.filter(k=>typeof k.secret==='function')];
 await classic(all.map(k=>Operation.createAccount({destination:pk(k),startingBalance:k===f.relay?'250':'20'})),
  f.sponsor,'bootstrap disposable testnet accounts');
 if(bootstrapReviewers){
  await classic(externalReviewers.map(address=>Operation.createAccount({destination:address,startingBalance:'2'})),
   f.sponsor,'activate two public-only reviewer accounts with 2 test XLM each');
  note({kind:'external reviewer fees',accounts:externalReviewers,each:'2 test XLM including base account reserve',
   walletSecrets:'not imported or handled by the fixture runner'});
 }
 const asset=new Asset(CODE,pk(f.issuer));
 const a=asset.contractId(NET);
 p.asset={code:CODE,issuer:pk(f.issuer),sac:a,label:'Self-issued test-only stablecoin fixture; not USDC, not redeemable'};
 const lines=[f.sponsor,...f.people.filter((_,i)=>i!==trustlineMissing)];
 await classic(lines.map(k=>Operation.changeTrust({asset,source:pk(k),limit:'1000000'})),
  f.sponsor,'establish RCUSD trustlines (one intentionally omitted)',lines.filter(k=>pk(k)!==pk(f.sponsor)));
 await classic(Operation.payment({destination:pk(f.sponsor),asset,amount:'250'}),f.issuer,'issue 250 RCUSD fixture to sponsor');
 await write(Operation.createStellarAssetContract({asset}),f.issuer,'deploy RCUSD Stellar Asset Contract');
 await upload(f);return f;
}
async function upload(f){
 const wasm=wasms();p.wasmHash=wasm.hash;
 const uploaded=await write(Operation.uploadContractWasm({wasm:wasm.bytes}),f.relay,'upload bounded round Wasm');
 const id=Buffer.from(scValToNative(uploaded.returnValue)).toString('hex');
 assert.equal(id,wasm.hash);p.wasmHash=id;
 save();
}
async function repairBootstrap(f){
 assert.deepEqual(Object.keys(p.rounds),[]);
 const last=p.transactions.at(-1);
 assert.equal(last.label,'upload bounded round Wasm');assert.equal(last.status,'ERROR');
 const err=last.errorXdr??p.failure?.split(': ').at(-1);
 assert.equal(xdr.TransactionResult.fromXDR(err,'base64').result.type,'txInsufficientBalance');
 const all=[f.issuer,f.relay,...f.people,...f.reviewers];
 await classic(all.map(k=>Operation.payment({destination:pk(k),asset:Asset.native(),amount:k===f.relay?'250':'20'})),f.sponsor,'fund approved disposable testnet fee-only balances after rejected upload');
 delete p.failure;await upload(f);
}
async function newRound(f,name,base,dispute,cap,decisionLedgers=170,claimLedgers=340){
 const l=await latest(), dEnd=l+decisionLedgers,cEnd=l+claimLedgers, people=f.people.slice(0,base.length);
 const policy=mintConfig({sponsor:f.sponsor,asset:p.asset.sac,people,reviewers:f.reviewers,base,dispute,cap,dEnd,cEnd});
 const created=await write(Operation.createCustomContract({address:new Address(pk(f.relay)),wasmHash:Buffer.from(p.wasmHash,'hex'),
   salt:randomBytes(32),constructorArgs:[policy]}),f.relay,'deploy '+name);
 const c=extractAddress(created.returnValue), pool=base.reduce((x,y)=>x+y,0n);
 const funded=await write(call(c,'fund'),f.sponsor,'fund '+name);
 assert.equal(scValToNative(funded.returnValue),pool);
 p.rounds[name]={id:c,pool,base,dispute,cap,dEnd,cEnd};save();
 return c;
}
async function payBase(f,c,name,i){
 return write(call(c,'claim_base',cv.u32(i)),f.people[i],name+' fixed payout '+i);
}
async function payTranche(f,c,name,i){
 return write(call(c,'claim_tranche',cv.u32(i)),f.people[i],name+' disputed tranche payout '+i);
}
async function vote(f,c,label,i,approve){
 const reviewer=f.reviewers[i];
 return write(review(c,pk(reviewer),approve),reviewer,label);
}
async function verifyBase(f,c,before){
 const a=p.asset.sac;
 await rejected(call(c,'claim_base',cv.u32(disputed)),f.relay,'disputed award cannot use fixed payout lane');
 await rejected(call(c,'claim_tranche',cv.u32(disputed)),f.relay,'unresolved tranche cannot pay');
 await rejected(call(c,'claim_base',cv.u32(trustlineMissing)),f.relay,'missing trustline blocks only this cleared transfer');
 const snapshot=await status(c,f.relay);
 const ids=baseline.map((_,i)=>i).filter(i=>i!==disputed && i!==trustlineMissing && !(snapshot.state.base_paid & (1<<i)));
 await batches(ids,i=>payBase(f,c,'A',i));
 const now=await status(c,f.relay);
 const expected=fullPool-baseline[disputed]-baseline[trustlineMissing];
 assert.equal(now.state.total_paid,expected);
 assert.equal(now.state.tranche_paid,0);
 assert.equal((now.state.base_paid & (1<<trustlineMissing)),0);
 assert.equal(await balance(a,c,f.relay),fullPool-expected);
 const missing=f.people[trustlineMissing];
 await classic(Operation.changeTrust({asset:new Asset(CODE,p.asset.issuer),limit:'1000000'}),missing,'blocked recipient creates own RCUSD trustline');
 await payBase(f,c,'A',trustlineMissing);
 await rejected(call(c,'claim_base',cv.u32(trustlineMissing)),f.relay,'replay of fixed payout refused');
 const s0=await status(c,f.relay);
 assert.equal(s0.state.total_paid,fullPool-baseline[disputed]);
 assert.equal(await balance(a,c,f.relay),baseline[disputed]);
 assert.equal(s0.state.tranche_paid,0);
 assert.deepEqual(s0.policy,before.policy);
 for(let i=0;i<16;i++){
  const b=await balance(a,pk(f.people[i]),f.people[i]);
  assert.equal(b,i===disputed?0n:baseline[i]);
 }
 note({name:'A',kind:'15 cleared recipients paid exact fixed allocations before any votes',
  paid:s0.state.total_paid,escrowRemaining:baseline[disputed],basePaidMask:s0.state.base_paid,preVoteApprovals:s0.state.approvals,preVoteRejections:s0.state.rejections});
}
async function checkWalletReceipt(hash,reviewer,c){
 assert(/^[0-9a-f]{64}$/.test(hash||''),'Supply exact testnet wallet transaction hashes after --finish-wallet');
 const r=await result(hash);
 assert.equal(r.status,'SUCCESS');
 const t=TransactionBuilder.fromXDR(r.envelopeXdr.toXDR('base64'),NET);
 assert.equal(t.source,reviewer);
 assert.equal(t.operations.length,1);
 const op=t.operations[0], f=op.func?.invokeContract;
 assert.equal(op.type,'invokeHostFunction');assert(f);
 assert.equal(Address.fromScAddress(f.contractAddress).toString(),c);
 assert.equal(Buffer.from(f.functionName.bytes).toString('utf8'),'reject');
 assert.deepEqual(f.args.map(v=>scValToNative(v)),[reviewer]);
 assert(t.signatures.length>0);
 const previous=p.transactions.find(x=>x.hash===hash);
 if(previous){assert.equal(previous.source,reviewer);assert.equal(previous.status,'SUCCESS');assert.equal(previous.ledger,r.ledger);}
 else p.transactions.push({label:'external wallet native rejection vote',hash,source:reviewer,status:r.status,
  ledger:r.ledger,resultXdr:r.resultXdr?.toXDR('base64')});
 save();
}
async function finishRejection(f,c,walletMode){
 const a=p.asset.sac;
 if(!walletMode){
  await rejected(review(c,pk(f.relay),false),f.relay,'unlisted reviewer refused');
  const prescribed=await simulate(review(c,pk(f.reviewers[0]),false),f.relay);
  assert(rpc.Api.isSimulationSuccess(prescribed.sim));const listed=prescribed.sim.result.auth.map(x=>x.credentials.type);
  assert(listed.some(x=>/address/i.test(x)), 'different source must request independent reviewer auth: '+listed.join());
  note({kind:'reviewer cannot be replaced by transaction source',proof:'RPC requests separate reviewer address auth when a different account sources the vote'});
  await vote(f,c,'A reviewer 1 rejects',0,false);
  await rejected(review(c,pk(f.reviewers[0]),true),f.reviewers[0],'same reviewer cannot vote again via the other method');
  await rejected(call(c,'claim_tranche',cv.u32(5)),f.relay,'one vote cannot unlock tranche');
  await vote(f,c,'A reviewer 2 rejects',1,false);
 }
 const s1=await status(c,f.relay), expected=baseline[disputed];
 assert.equal(s1.state.rejections & 3,3,'expected two configured distinct reviewer rejection votes');
 assert.equal(s1.bonus.reduce((x,y)=>x+y,0n),expected);
 assert.equal(s1.state.base_paid,((1<<baseline.length)-1)&~(1<<disputed));
 const credited=s1.bonus.reduce((x,y,i)=>x+(s1.state.tranche_paid&(1<<i)?y:0n),0n);
 assert.equal(s1.state.total_paid,fullPool-expected+credited);
 await rejected(call(c,'claim_tranche',cv.u32(disputed)),f.relay,'rejected row cannot claim funds');
 const ids=s1.bonus.map((a,i)=>a>0n?i:-1).filter(i=>i>=0);
 await batches(ids.filter(i=>!(s1.state.tranche_paid&(1<<i))),i=>payTranche(f,c,'A',i));
 await rejected(call(c,'claim_tranche',cv.u32(ids[0])),f.relay,'replay of redistribution refused');
 const s2=await status(c,f.relay);
 assert.deepEqual(s2.policy,s1.policy);
 assert.equal(s2.state.total_paid,fullPool);
 assert.equal(await balance(a,c,f.relay),0n);
 for(let i=0;i<16;i++)
  assert.equal(await balance(a,pk(f.people[i]),f.people[i]),i===disputed?0n:baseline[i]+s1.bonus[i]);
 note({name:'A',kind:'two voters released only predetermined redistribution to fixed recipients',
   released:expected,alreadyPaidFixed:fullPool-expected,paid:fullPool,finalEscrow:0,voteSource:walletMode?'External submitted transactions: confirm the receipts/wallet UI independently':'CLI signed native Soroban authorizations; not an ordinary wallet UI proof'});
}
async function otherRounds(f){
 const b=p.rounds.B.id, m=p.rounds.C.id, a=p.asset.sac;
 const sums=[1000000n,1200000n,1800000n,1500000n];
 const before=await balance(a,pk(f.people[2]),f.relay);
 await payBase(f,b,'B',0);
 await vote(f,b,'B reviewer 1 approves',0,true);
 await vote(f,b,'B reviewer 3 approves',2,true);
 await rejected(call(b,'claim_tranche',cv.u32(0)),f.relay,'approval cannot redirect disputed tranche to an undisputed row');
 await payTranche(f,b,'B',2);
 await batches([1,3],i=>payBase(f,b,'B',i));
 const finalB=await status(b,f.relay);
 assert.equal(await balance(a,pk(f.people[2]),f.relay),before+sums[2]);
 assert.equal(finalB.state.total_paid,sums.reduce((x,y)=>x+y,0n));
 assert.equal(await balance(a,b,f.relay),0n);
 note({name:'B',kind:'approved original fixed disputed award, no alternative redirection',disputedAmount:sums[2],finalEscrow:0});
 const sponsor=p.sponsor;
 const stBefore=await balance(a,sponsor,f.relay);
 await waitPast(p.rounds.C.dEnd);
 await write(call(m,'expire_dispute'),f.relay,'C expired dispute refund, non-sponsor relay');
 assert.equal(await balance(a,sponsor,f.relay),stBefore+sums[2]);
 const s1=await status(m,f.relay);
 assert.equal(s1.state.total_refunded,sums[2]);
 await rejected(call(m,'expire_dispute'),f.relay,'repeat expiry refund refused');
 if (await latest()<=p.rounds.C.cEnd) await payBase(f,m,'C',1);
 await waitPast(p.rounds.C.cEnd);
 await rejected(call(m,'claim_base',cv.u32(0)),f.relay,'baseline claim after payout cutoff refused');
 await write(call(m,'close'),f.relay,'C final close, non-sponsor relay');
 await rejected(call(m,'close'),f.relay,'duplicate final close refused');
 const s2=await status(m,f.relay);
 const totalC=sums.reduce((x,y)=>x+y,0n);
 assert.equal(s2.state.total_refunded+s2.state.total_paid,totalC);
 assert.equal(await balance(a,m,f.relay),0n);
 note({name:'C',kind:'final accounting proves funded = paid + refunded, expiry has fixed destinations',
  pool:totalC,paid:s2.state.total_paid,refunded:s2.state.total_refunded,finalEscrow:0});
}
async function finishExistingClose(f){
 const r=p.rounds.C, c=r.id, asset=p.asset.sac;
 assert(p.checks.some(x=>x.name==='A' && x.finalEscrow===0));
 assert(p.checks.some(x=>x.name==='B' && x.finalEscrow===0));
 let statusC=await status(c,f.relay);
 assert.equal(statusC.state.total_refunded,BigInt(r.base[r.dispute]));
 if(await latest()<=r.cEnd && !(statusC.state.base_paid & (1<<1))){
  await payBase(f,c,'C',1);
 }
 await waitPast(r.cEnd);
 await rejected(call(c,'claim_base',cv.u32(0)),f.relay,'baseline claim after payout cutoff refused');
 statusC=await status(c,f.relay);
 if(!statusC.state.closed)await write(call(c,'close'),f.relay,'C final close, non-sponsor relay');
 await rejected(call(c,'close'),f.relay,'duplicate final close refused');
 statusC=await status(c,f.relay);
 assert.equal(statusC.state.total_refunded+statusC.state.total_paid,BigInt(r.pool));
 assert.equal(await balance(asset,c,f.relay),0n);
 note({name:'C',kind:'final accounting proves funded = paid + refunded, expiry has fixed destinations',
  pool:r.pool,paid:statusC.state.total_paid,refunded:statusC.state.total_refunded,finalEscrow:0});
 p.phase='completed';save();fs.unlinkSync(secret);
}
async function reconcileBeforeResume(priorMtime){
 const conservativeMax=Math.ceil(priorMtime/1000)+125;
 for(const x of p.transactions.filter(t=>t.status==='submitted')){
  let r=await read(()=>server.getTransaction(x.hash));
  if(r.status==='NOT_FOUND'){
   const expires=Number(x.maxTime)||conservativeMax;
   for(let n=0;n<65;n++){
    const tip=await read(()=>server.getLatestLedger());
    if(Number(tip.closeTime)>expires)break;
    if(n===64)throw new Error('Original envelope is not confirmed expired: '+x.hash);
    await sleep(2500);
   }
   r=await read(()=>server.getTransaction(x.hash));
  }
  if(r.status==='NOT_FOUND'){
   x.status='EXPIRED_UNFOUND';
   note({kind:'recovery',detail:'Original envelope past time bound and exact hash absent before resumption',hash:x.hash});
  }else{
   x.status=r.status;x.ledger=r.ledger;x.resultXdr=r.resultXdr?.toXDR('base64');x.returnXdr=r.returnValue?.toXDR('base64');
   note({kind:'recovery',detail:'Recovered existing envelope by hash before resumption',hash:x.hash,status:x.status});
  }
 }
}
async function main(){
 fs.mkdirSync(rel('evidence'),{recursive:true,mode:0o700});fs.mkdirSync(rel('.private'),{recursive:true,mode:0o700});
 let f;
 if(mode==='--finish-wallet'){
  p=JSON.parse(fs.readFileSync(evidence));f=recall();
  assert(['awaiting-wallet-votes','wallet-votes-confirmed'].includes(p.phase));
  const resumeTime=fs.statSync(evidence).mtimeMs;
  await publicReady();
  if(p.phase==='wallet-votes-confirmed')await reconcileBeforeResume(resumeTime);
  assert.equal(process.argv.length,6,'Supply exactly two reviewer hashes as arguments');
  assert.notEqual(process.argv[4],process.argv[5]);
  await checkWalletReceipt(process.argv[4],p.reviewers[0],p.rounds.A.id);
  await checkWalletReceipt(process.argv[5],p.reviewers[1],p.rounds.A.id);
  p.phase='wallet-votes-confirmed';delete p.failure;save();
 }else if(mode==='--resume-baseline'||mode==='--resume-prove'||mode==='--resume-close'){
  p=JSON.parse(fs.readFileSync(evidence));f=recall();
  assert(!f.sponsor,'This path must not have access to sponsor keys');
  const beforeReopening=fs.statSync(evidence).mtimeMs;
  await publicReady();await reconcileBeforeResume(beforeReopening);delete p.failure;save();
  if(mode==='--resume-close'){await finishExistingClose(f);return;}
  const c=p.rounds.A.id, before=await status(c,f.relay);
  assert.equal(before.state.approvals,0);assert.equal(before.state.rejections,0);
  if(mode==='--resume-baseline'){
   await verifyBase(f,c,before);
   p.phase='awaiting-wallet-votes';save();
   console.log('Prepared round and proof:',c,'reviewer accounts:',p.reviewers.join(','),'decision deadline ledger',p.rounds.A.dEnd);
   return;
  }
  assert.equal(before.state.total_paid,fullPool-baseline[disputed]);
 }else{
  if(mode==='--repair-bootstrap'){
   p=JSON.parse(fs.readFileSync(evidence));f=recall();await publicReady();
   await repairBootstrap(f);
  }else if(mode==='--resume-wallet-faucet'){
   p=JSON.parse(fs.readFileSync(evidence));f=recall();
   assert.equal(p.phase,'starting');assert.deepEqual(p.transactions,[]);
   assert(f.sponsor && f.reviewers.filter(k=>typeof k.secret!=='function').length===2);
   await publicReady();delete p.failure;f=await setup(f);
  }else{
   if(fs.existsSync(secret) || fs.existsSync(evidence))throw Error('Use unique run name; do not replace an interrupted proof');
   p={network:NET,phase:'starting',transactions:[],checks:[],rounds:{}};save();await publicReady();
   f=await setup();
  }
  p.sponsor=pk(f.sponsor);p.reviewers=f.reviewers.map(pk);p.recipients=f.people.map(pk);
  const publicOnly=f.reviewers.filter(k=>typeof k.secret!=='function').map(pk);
  if(publicOnly.length)p.externalReviewerAccounts=publicOnly;
  const c=await newRound(f,'A',baseline,disputed,fullCap,preparingWallet?1000:170,preparingWallet?1450:340);
  const sums=[1000000n,1200000n,1800000n,1500000n];
  if(mode==='--prove' || mode==='--repair-bootstrap'){
   await newRound(f,'B',sums,2,2500000n);
   await newRound(f,'C',sums,2,2500000n,16,115);
  }
  delete f.sponsor;remember(f); // No sponsor key available on this path after funding.
  const pre=await status(c,f.relay);
  assert.equal(await balance(p.asset.sac,c,f.relay),fullPool);
  await verifyBase(f,c,pre);
  if(preparingWallet){
   p.phase='awaiting-wallet-votes';save();
   console.log('Prepared round and proof:',c,'reviewer accounts:',p.reviewers.join(','),'decision deadline ledger',p.rounds.A.dEnd);
   return;
  }
 }
 await finishRejection(f,p.rounds.A.id,mode==='--finish-wallet');
 if(mode==='--prove' || mode==='--repair-bootstrap'||mode==='--resume-prove')await otherRounds(f);
 p.phase='completed';save();
 if(!preparingWallet)fs.unlinkSync(secret);
}
main().catch(e=>{console.error('FAIL',e.stack);if(p){p.failure=String(e.message);save();}process.exitCode=1;});
