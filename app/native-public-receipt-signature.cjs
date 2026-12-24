'use strict';
// Exact original historical Ed25519 receipt verification, public key only.
const {Keypair,Networks,TransactionBuilder,xdr}=require('@stellar/stellar-sdk');
const XDR_MAX=24_000;
const HEX=/^[a-f0-9]{64}$/;
const DEC=/^[1-9][0-9]{0,18}$/;
const u32=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const hex=b=>Array.from(b,v=>v.toString(16).padStart(2,'0')).join('');
const canonical=(x,T)=>{
 if(typeof x!=='string'||x.length<1||x.length>XDR_MAX)throw Error();
 const v=T.fromXDR(x,'base64');if(v.toXDR('base64')!==x)throw Error();
 return v;
};
class OrganizerApprovalError extends Error{
 constructor(code,message){super(message);this.name='OrganizerApprovalError';this.code=code;}
}
const stop=(code,message)=>{throw new OrganizerApprovalError(code,message);};
const changed=()=>stop('wallet-response','The returned signature or transaction did not match this organizer action. Nothing was sent.');
function checkedWalletResponse(response,payload){
 if(response?.error)stop('declined','Wallet approval was not completed. Nothing was sent.');
 try{
  if(response?.signerAddress!==payload.source)changed();
  const env=canonical(response.signedTxXdr,xdr.TransactionEnvelope);
  if(env.type!=='envelopeTypeTx'||env.v1.tx.toXDR('base64')!==payload.body||env.v1.signatures.length!==1)changed();
  const parsed=TransactionBuilder.fromXDR(response.signedTxXdr,Networks.TESTNET);
  const [signature]=parsed.signatures;
  const key=Keypair.fromPublicKey(payload.source);
  if(hex(parsed.hash())!==payload.hash||hex(signature.hint.value??signature.hint)!==hex(key.signatureHint())||
     !key.verify(parsed.hash(),signature.signature.value??signature.signature))changed();
  return response.signedTxXdr;
 }catch(error){if(error instanceof OrganizerApprovalError)throw error;changed();}
}

module.exports={checkedWalletResponse};
