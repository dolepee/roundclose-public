'use strict';
// Deliberately fabricated display data. No keypair, signed envelope, or RPC.
const {Networks,StrKey}=require('@stellar/stellar-sdk');
const {NATIVE_TESTNET_XLM}=require('./organizer-asset.cjs');
const {startPublicCap66FixtureDesk}=require('./native-public-cap66-desk.cjs');
const {createNativeParticipantFixtureReader}=require('./native-round-read.cjs');
const address=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const sample=Object.freeze({schema:'roundclose/public-cap66-native-receipts/v1',round:StrKey.encodeContract(Buffer.alloc(32,8)),deploy:Object.freeze({outerHash:'a'.repeat(64),innerHash:'b'.repeat(64),ledger:100}),fund:Object.freeze({hash:'c'.repeat(64),ledger:110})});
const recipient=address(4),sponsor=address(5),unknown=address(6);
const legacyLocator=JSON.stringify({schema:'roundclose/native-participant-locator/v1',network:'Stellar Testnet',provenance:'synthetic-fixture',round:StrKey.encodeContract(Buffer.alloc(32,9)),assetContract:NATIVE_TESTNET_XLM.sac,deploy:{hash:'d'.repeat(64),ledger:120},fund:{hash:'e'.repeat(64),ledger:125}});
function value(raw){
 const l=JSON.parse(raw);if(l.round!==sample.round||JSON.stringify(l.deploy)!==JSON.stringify(sample.deploy)||JSON.stringify(l.fund)!==JSON.stringify(sample.fund))throw Error('Fabricated failure');
 return {kind:'public-cap66-paired-synthetic-fixture',fixture:true,network:Networks.TESTNET,round:sample.round,asset:NATIVE_TESTNET_XLM.sac,source:sponsor,wasmHash:'f'.repeat(64),currentStateVerified:true,writesEnabled:false,funded:true,individualSettlementReceiptsVerified:false,
 deploy:{...sample.deploy,feePayer:sponsor,applicationOrder:1,feeChargedStroops:'42'},fund:{...sample.fund,applicationOrder:2},ledger:500,ledgerHash:'1'.repeat(64),claimEnd:400,decisionEnd:300,decision:'Expired',decisionWindowEnded:true,claimWindowEnded:true,approvals:0,rejections:0,closed:true,totals:{fundedStroops:'9000000',paidStroops:'6000000',refundedStroops:'3000000',remainingStroops:'0'},
 ...(l.participant?{assignment:l.participant===recipient?{address:recipient,role:'recipient-clear',baselineStroops:'6000000',claimableFromState:'0',baseRecordedPaid:true,trancheRecordedPaid:false,individualTransferReceiptVerified:false}:{address:l.participant,role:'unassigned'}}:{})};
}
const forbidden=()=>{throw Error('Fixture has no receipt transport');};
function start({productFixture=false,walletFixture=false}={}){return startPublicCap66FixtureDesk({sample,reader:{project:value},recordedFixture:true,productFixture,walletFixture,legacyReader:createNativeParticipantFixtureReader({api:{simulateTransaction:forbidden},fetchImpl:forbidden,read:forbidden}),legacySample:{locator:legacyLocator,address:recipient}});}
module.exports={start,sample,recipient,unknown,legacyLocator};
