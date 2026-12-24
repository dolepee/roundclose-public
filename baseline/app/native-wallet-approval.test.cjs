'use strict';
const a=require('node:assert/strict');
const {test}=require('node:test');
const {Keypair,Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {fixture}=require('./organizer-envelope-fixture.cjs');
const {createOrganizerApproval}=require('./native-wallet-approval.cjs');

const options={confirmed:true,feeCapStroops:40_000_000n};
const make=async()=>{
  // Ephemeral test keys in memory only, never applied to an actual network.
  const key=Keypair.random(), different=Keypair.random();
  const f=fixture('',{native:true,sponsor:key.publicKey()});
  const staged={deploy:(await f.run('deploy')).unsignedEnvelope,fund:(await f.run('fund')).unsignedEnvelope};
  return {key,different,staged};
};
function signed(x,s,n=Networks.TESTNET,more){
  const tx=TransactionBuilder.fromXDR(x,n);
  tx.sign(s);if(more)tx.sign(more);
  return tx.toXDR();
}
function controller(f,opt={}){
  const calls=[];
  const n=opt.now??Math.floor(Date.now()/1000)*1000, head=opt.head??{ledger:112,hash:'34'.repeat(32),closedAt:n};
  let blocks=0,read=0,net=0,accounts=0;
  const approval=createOrganizerApproval({
    clock:()=>opt.clock?.()??n,
    readFreshHead:async source=>{
      calls.push('ledger');read++;
      return {network:Networks.TESTNET,source,sequence:(BigInt(f.staged.deploy.sequence)-1n).toString(),...head,...opt.readPatch?.(read,head)};
    },
    wallet:{
      isConnected:async()=>{calls.push('connect');return {isConnected:!opt.off};},
      getNetwork:async()=>{
        calls.push('network');net++;
        return opt.network?.(net)??{network:'TESTNET',networkPassphrase:Networks.TESTNET};
      },
      getAddress:async()=>{
        calls.push('account');accounts++;
        return {address:opt.account?.(accounts)??f.key.publicKey()};
      },
      signTransaction:async(x,input)=>{
        calls.push('wallet-approval');blocks++;
        a.deepEqual(input,{address:f.key.publicKey(),networkPassphrase:Networks.TESTNET});
        return opt.respond?await opt.respond(x,blocks):{signerAddress:f.key.publicKey(),signedTxXdr:signed(x,f.key)};
      },
      sendTransaction:async()=>a.fail('Never send anything'),
      submitTransaction:async()=>a.fail('Never submit anything'),
      requestAccess:async()=>a.fail('Never request another account automatically'),
    },
  });
  return {calls,approval,count:()=>blocks};
}
const reject=(transaction,code)=>a.rejects(transaction,e=>e?.code===code&&e.name==='OrganizerApprovalError',code);
const beforeCalls=['connect','network','account','ledger'];
const fullCalls=[...beforeCalls,'wallet-approval','network','account','ledger'];

test('exact native deploy and fund return signing-only proof verified with established Stellar SDK and no submit',async()=>{
  const f=await make(), r=controller(f);
  for(const phase of ['deploy','fund']){
    const e=f.staged[phase],out=await r.approval.approve(e,options);
    a.deepEqual({...out,signedXdr:undefined},{kind:'signed-only-not-submitted',network:Networks.TESTNET,source:e.source,
      round:e.round,phase,hash:e.hash,feeStroops:e.feeStroops,verifiedAtLedger:112,signedXdr:undefined});
    a.equal(TransactionBuilder.fromXDR(out.signedXdr,Networks.TESTNET).signatures.length,1);
  }
  a.deepEqual(r.calls,[...fullCalls,...fullCalls]);
  await reject(r.approval.approve(f.staged.deploy,options),'already-requested');
  a.equal(r.count(),2);
});

test('without explicit approval or exact checked native envelope the wallet is never contacted',async()=>{
  const f=await make(),r=controller(f);const d=f.staged.deploy;
  await reject(r.approval.approve(d,{...options,confirmed:false}),'not-confirmed');
  for(const patch of [{network:'Mainnet'},{asset:'RCUSD'},{phase:'fund'},{feeStroops:'1'},{poolBaseUnits:'1'},
    {round:f.different.publicKey()},{hash:'34'.repeat(32)},{policyDigest:'78'.repeat(32)},{issuer:f.key.publicKey()},
    {expiresBeforeLedger:d.expiresBeforeLedger+1},{sequence:'42'},{xdr:d.xdr+' '}])
    await reject(r.approval.approve({...d,...patch},options),'envelope-mismatch');
  await reject(r.approval.approve(d,{...options,feeCapStroops:1n}),'envelope-mismatch');
  a.deepEqual(r.calls,[]);
});

test('ordinary wallet/account/ledger mismatch or insufficient review window stops before any approval',async()=>{
  const f=await make(), e=f.staged.deploy;
  const scenarios=[
    [{off:true},'wallet-unverified',['connect']],
    [{network:()=>({network:'PUBLIC',networkPassphrase:Networks.PUBLIC})},'wallet-network',['connect','network']],
    [{network:()=>({network:'CUSTOM',networkPassphrase:Networks.TESTNET})},'wallet-network',['connect','network']],
    [{account:()=>f.different.publicKey()},'wallet-account',['connect','network','account']],
    [{readPatch:()=>({network:Networks.PUBLIC})},'ledger-unverified',beforeCalls],
    [{readPatch:()=>({sequence:'77'})},'account-sequence',beforeCalls],
    [{readPatch:()=>({source:f.different.publicKey()})},'account-sequence',beforeCalls],
    [{readPatch:()=>({ledger:111})},'ledger-unverified',beforeCalls],
    [{readPatch:()=>({ledger:121})},'expired',beforeCalls],
    [{readPatch:(_,h)=>({closedAt:h.closedAt-36000})},'ledger-unverified',beforeCalls],
    [{now:Date.parse(e.expires)-10000},'expired',beforeCalls],
  ];
  for(const [option,code,calls] of scenarios){
    const t=controller(f,option);
    await reject(t.approval.approve(e,options),code);
    a.deepEqual(t.calls,calls);a.equal(t.count(),0);
  }
});

test('wallet rejection, changed transaction, different signer, different network signature and incomplete signature are never accepted',async()=>{
  const f=await make(),d=f.staged.deploy;
  const response=(x,signer=f.key)=>({signedTxXdr:x,signerAddress:signer.publicKey()});
  const invalid=[
    [()=>({error:{message:'vendor detail'}}),'declined'],
    [()=>response(signed(f.staged.fund.xdr,f.key)),'wallet-response'],
    [x=>response(signed(x,f.different),f.different),'wallet-response'],
    [x=>response(signed(x,f.different)),'wallet-response'],
    [x=>response(signed(x,f.key,Networks.PUBLIC)),'wallet-response'],
    [x=>response(signed(x,f.key,Networks.TESTNET,f.different)),'wallet-response'],
    [x=>response(x),'wallet-response'],
    [()=>response('bad XDR'),'wallet-response'],
  ];
  for(const [respond,code] of invalid){
    const t=controller(f,{respond});
    await reject(t.approval.approve(d,options),code);
    a.deepEqual(t.calls,[...beforeCalls,'wallet-approval']);
    await reject(t.approval.approve(d,options),'already-requested');
    a.equal(t.count(),1);
  }
});

test('a valid returned signature is still rejected if account/network/deadline or fresh ledger changes incompatibly',async()=>{
  const f=await make(), e=f.staged.fund;const earliest=Date.parse(e.expires)-30000;
  let taken=earliest;
  for(const [opt,code] of [
    [{account:n=>n===2?f.different.publicKey():f.key.publicKey()},'wallet-account'],
    [{network:n=>n===2?{network:'PUBLIC',networkPassphrase:Networks.PUBLIC}:undefined},'wallet-network'],
    [{readPatch:n=>n===2?{sequence:'77'}:{}},'account-sequence'],
    [{readPatch:n=>n===2?{ledger:111}:{}}, 'ledger-unverified'],
    [{readPatch:n=>n===2?{hash:'67'.repeat(32)}:{}},'ledger-unverified'],
    [{readPatch:n=>n===2?{ledger:122,hash:'67'.repeat(32)}:{}},'expired'],
    [{now:earliest,clock:()=>taken,respond:x=>{taken=Date.parse(e.expires);return {signerAddress:e.source,signedTxXdr:signed(x,f.key)};},
      readPatch:(n,h)=>n===2?{ledger:115,hash:'67'.repeat(32),closedAt:h.closedAt+27000}:{}},'expired'],
  ]){
    const t=controller(f,opt);await reject(t.approval.approve(e,options),code);a.equal(t.count(),1);
  }
  const t=controller(f,{readPatch:n=>n===2?{ledger:116,hash:'67'.repeat(32)}:{}});
  a.equal((await t.approval.approve(e,options)).verifiedAtLedger,116);
});

test('concurrent clicks cannot open a second wallet approval',async()=>{
  const f=await make(),first=f.staged.deploy;
  let resume;const t=controller(f,{respond:x=>new Promise(resolve=>{resume=()=>resolve({signerAddress:first.source,signedTxXdr:signed(x,f.key)});})});
  const started=t.approval.approve(first,options);
  for(let i=0;i<15&&!resume;i++)await new Promise(resolve=>setImmediate(resolve));
  a.equal(typeof resume,'function');
  await reject(t.approval.approve(f.staged.fund,options),'approval-in-progress');
  resume();
  a.equal((await started).kind,'signed-only-not-submitted');
  a.equal(t.count(),1);
});

test('wallet timeout keeps a different action locked until the old prompt actually settles',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=await make();
  for(const providerRejects of [false,true]){
    let settle;
    const gate=controller(f,{respond:(x,n)=>n===1?new Promise((resolve,reject)=>{
      settle=()=>providerRejects?reject(new Error('simulated wallet canceled the old prompt')):
        resolve({signerAddress:f.key.publicKey(),signedTxXdr:signed(x,f.key)});
    }):{signerAddress:f.key.publicKey(),signedTxXdr:signed(x,f.key)}});
    const starts=gate.approval.approve(f.staged.deploy,options);
    for(let i=0;i<15&&!settle;i++)await new Promise(resolve=>setImmediate(resolve));
    a.equal(typeof settle,'function');
    const timedOut=reject(starts,'wallet-timeout');
    t.mock.timers.tick(45001);
    await timedOut;
    await reject(gate.approval.approve(f.staged.fund,options),'approval-in-progress');
    a.deepEqual(gate.calls,[...beforeCalls,'wallet-approval']);
    settle();
    await new Promise(resolve=>setImmediate(resolve));
    // Late approval never makes the previously timed-out promise successful.
    a.deepEqual(gate.calls,[...beforeCalls,'wallet-approval']);
    await reject(gate.approval.approve(f.staged.deploy,options),'already-requested');
    const next=await gate.approval.approve(f.staged.fund,options);
    a.equal(next.kind,'signed-only-not-submitted');
    a.equal(gate.count(),2);
  }
});
