'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{StrKey}=require('@stellar/stellar-sdk'),M=require('../app/public-readonly-round-desk-HELD.cjs');
const round='CC7HYETPFLOEH7ARD46Q2CVXA6YLFHSXM4UHED53ISKCAVFBV6QSBR7Q';
test('read-only desk exact origin/token/contract, result/error, throttle and actual OFF',async()=>{
 a.throws(()=>M.startHeld(),/held/);let calls=0,now=100000;const d=await M.startFixture({clock:()=>now,read:async r=>{calls++;if(r!==round)throw Error('bad');return {round,ledger:6441051,closedAt:'2026-12-25T20:01:54Z',receiptProvenanceVerified:false,maySign:false,maySend:false,mayAdvance:false,state:'Approved',closed:false,committedPool:'9000000',paid:'8000000',refunded:'0',remaining:'1000000',nativeBalance:'1000000',hash:'2c12c255f83522c56e44000b7c89f2de37e85db4568057b053e71aba50ab3f33'};}});
 try{
 const g=await fetch(d.origin+'/');a.equal(g.status,200);let h=await g.text(),csrf=h.match(/name="csrf" value="([a-f0-9]+)"/)[1],cookie=g.headers.get('set-cookie').split(';')[0];a.match(h,/no fresh network state/);
 const post=(r,origin=d.origin,t=csrf)=>fetch(d.origin+'/inspect',{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({round:r,csrf:t})});
 a.equal((await post(round,'https://example.com')).status,403);a.equal((await post('invalid')).status,400);a.equal(calls,0);
 const v=await post(round);a.equal(v.status,200);h=await v.text();a.match(h,/Not closed/);a.match(h,/0.1 test XLM/);a.match(h,/not cryptographic inclusion proof/);a.equal(calls,1);
 a.equal((await post(round)).status,400);csrf=h.match(/name="csrf" value="([a-f0-9]+)"/)[1];
 const busy=await post(round);a.equal(busy.status,429);a.equal(calls,1);h=await busy.text();csrf=h.match(/name="csrf" value="([a-f0-9]+)"/)[1];now+=31000;
 const unknown=await post(StrKey.encodeContract(Buffer.alloc(32,1)));a.equal(unknown.status,503);a.equal(calls,2);a.doesNotMatch(await unknown.text(),/Observed round state/);
 a.equal((await fetch(d.origin+'/send',{method:'POST'})).status,405);
 }finally{await d.close();}
});
