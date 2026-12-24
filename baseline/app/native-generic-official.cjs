'use strict';
// This adapter is intentionally disabled until independent positive Testnet
// qualification and explicit owner release. No env override or user endpoint.
const ENABLE_OFFICIAL_GENERIC_ACTIONS=false;
const {rpc,Networks,TransactionBuilder}=require('@stellar/stellar-sdk');
const {createHeldOfficialNativeActionReader}=require('./native-round-read.cjs');
const {observeGenericBudgetHead}=require('./native-wallet-freshness.cjs');
const {createOfficialReadRpc}=require('./organizer-testnet-evidence.cjs');
const {createOfficialOrganizerReader}=require('./organizer-round-reader.cjs');
const {organizerRound}=require('./organizer-round.cjs');
const {createGenericActionService}=require('./native-generic-service.cjs');
function createHeldOfficialGenericAdapters(){
 if(!ENABLE_OFFICIAL_GENERIC_ACTIONS)throw Error('Native generic action activation held.');
 const officialRead=createOfficialReadRpc(globalThis.fetch);
 const api=new rpc.Server('https://soroban-testnet.stellar.org',{timeout:8000});
 const roleReader=createHeldOfficialNativeActionReader();
 return {
  readAction:loc=>roleReader.open(loc),
  readHead:observeGenericBudgetHead,
  readJoinedAction:(loc,source)=>roleReader.open(loc,source),
  simulate:(tx,mode)=>api.simulateTransaction(tx,undefined,mode),
  prepareOrganizer:(input,cap)=>organizerRound(input,createOfficialOrganizerReader('',input.phase==='deploy'?{deployFeeCap:cap}:{genericFundFeeCap:cap})),
  readReceipt:h=>h===null?officialRead('getNetwork',{}):officialRead('getTransaction',{hash:h,xdrFormat:'base64'}),
  submit:async signed=>{
   if((await officialRead('getNetwork',{}))?.passphrase!==Networks.TESTNET)throw Error('Not Testnet.');
   return api.sendTransaction(TransactionBuilder.fromXDR(signed,Networks.TESTNET));
  }
 };
}
function createHeldOfficialGenericService(dir){return createGenericActionService({fixture:false,dir,adapters:createHeldOfficialGenericAdapters()});}
module.exports={createHeldOfficialGenericService,createHeldOfficialGenericAdapters};
