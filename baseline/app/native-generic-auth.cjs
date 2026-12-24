'use strict';
// Login proof only. SEP-53 domain-separated message, never transaction or
// authorization-entry XDR. No wallet key, no signature persisted.
const {randomBytes,createHash}=require('node:crypto');
const {Networks,StrKey,Keypair}=require('@stellar/stellar-sdk');
const secret=()=>randomBytes(24).toString('hex'),sha=x=>createHash('sha256').update(x).digest('hex');
const fail=()=>{throw Error('Wallet ownership check unavailable or expired.');};
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
function createWalletAuth({origin,sessionId,clock=Date.now}={}){
 const local=/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin||'');
 if(!local||new URL(origin).origin!==origin||!/^[a-f0-9]{48}$/.test(sessionId??''))fail();
 let pending=null,verified=null;
 function clear(){pending=null;verified=null;}
 function issue({address,networkPassphrase}={}){
  clear();
  if(!StrKey.isValidEd25519PublicKey(address)||networkPassphrase!==Networks.TESTNET)fail();
  const expires=clock()+120000,nonce=secret();
  const message=['RoundClose wallet session','Login only. No transaction, asset transfer or contract authorization.',
   'Origin: '+origin,'Network: '+Networks.TESTNET,'Account: '+address,'Session: '+sha(sessionId),
   'Challenge: '+nonce,'Expires: '+new Date(expires).toISOString()].join('\n');
  pending={address,expires,message};return {message,address,expires};
 }
 function complete(response){
  const p=pending;pending=null;verified=null; // consume even failed attempts, no replay
  if(!p||clock()>=p.expires||!exact(response,['signerAddress','signature'])||response.signerAddress!==p.address||
     typeof response.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(response.signature))fail();
  const sig=Buffer.from(response.signature,'base64');
  if(sig.length!==64||sig.toString('base64')!==response.signature||!Keypair.fromPublicKey(p.address).verifyMessage(p.message,sig))fail();
  verified={address:p.address,expires:clock()+20*60*1000};
  return {address:p.address,expires:verified.expires};
 }
 function identity(){if(!verified||clock()>=verified.expires)fail();return verified.address;}
 return Object.freeze({issue,complete,identity,clear});
}
module.exports={createWalletAuth};
