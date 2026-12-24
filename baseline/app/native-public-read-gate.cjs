'use strict';

class PublicReadGateError extends Error{
 constructor(status,message,retryAfter){
  super(message);this.status=status;this.retryAfter=retryAfter;
 }
}

// Bounded, address-free, node-wide fallback. A future host also needs a
// separately reviewed edge limit; never key counters by untrusted headers.
function createPublicReadGate({maxChecks=8,windowMs=60_000,responseMs=15_000,now=()=>performance.now()}={}){
 let active=false,starts=[];
 return async function check(read){
  const t=now();
  starts=starts.filter(start=>t-start<windowMs);
  if(active)throw new PublicReadGateError(429,'Another round check is running. Try again shortly. No assignment or amounts are shown.',2);
  if(starts.length>=maxChecks)
   throw new PublicReadGateError(429,'The round checker is busy. Wait briefly, then try again. No assignment or amounts are shown.',
    Math.max(1,Math.ceil((windowMs-t+starts[0])/1000)));
  starts.push(t);active=true;
  let timer;
  const work=Promise.resolve().then(read).finally(()=>{active=false;clearTimeout(timer);});
  const deadline=new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(new PublicReadGateError(503,'The official read did not finish in time. Try again shortly. No assignment or amounts are shown.',2)),responseMs);
  });
  // A timed-out caller gets no result, but the slot stays held until the
  // existing bounded reader drains. Do not launch duplicate backend work.
  return Promise.race([work,deadline]);
 };
}
module.exports={PublicReadGateError,createPublicReadGate};
