'use strict';

const {Address,Networks,StrKey,hash,xdr}=require('@stellar/stellar-sdk');
const TESTED_WASM='23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2';
function deploymentId(source,saltHex){
 if(typeof saltHex!=='string'||!/^[a-f0-9]{64}$/.test(saltHex))throw Error('Use an exact deployment salt.');
 const salt=Uint8Array.from(saltHex.match(/../g),v=>parseInt(v,16));
 const sender=new xdr.ContractIdPreimageFromAddress({address:new Address(source).toScAddress(),salt});
 const contractIdPreimage=xdr.ContractIdPreimage.contractIdPreimageFromAddress(sender);
 const networkId=hash(new TextEncoder().encode(Networks.TESTNET));
 const preimage=xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({networkId,contractIdPreimage}));
 return StrKey.encodeContract(hash(preimage.toXDR()));
}
module.exports={TESTED_WASM,deploymentId};
