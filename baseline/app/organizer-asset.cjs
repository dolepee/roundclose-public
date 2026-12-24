'use strict';
const {Asset,Networks,StrKey}=require('@stellar/stellar-sdk');
const NATIVE_TESTNET_SAC=Asset.native().contractId(Networks.TESTNET);
const NATIVE_TESTNET_XLM=Object.freeze({
 kind:'native',network:Networks.TESTNET,code:'XLM',sac:NATIVE_TESTNET_SAC,issuer:null,eventAsset:'native',decimals:7,
});
const nativeTestnetAsset=contract=>contract===NATIVE_TESTNET_SAC;
function exactTestnetAsset(contract,issuer){
 if(nativeTestnetAsset(contract))return issuer===undefined||issuer===''?Asset.native():null;
 if(typeof issuer!=='string'||!StrKey.isValidEd25519PublicKey(issuer))return null;
 const asset=new Asset('RCUSD',issuer);
 return asset.contractId(Networks.TESTNET)===contract?asset:null;
}
module.exports={NATIVE_TESTNET_SAC,NATIVE_TESTNET_XLM,nativeTestnetAsset,exactTestnetAsset};
