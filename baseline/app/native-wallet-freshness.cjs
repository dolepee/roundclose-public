'use strict';

// Fixed, credential-free, read-only Testnet transport. This module does not
// obtain a wallet or construct, sign, submit, activate, or fund a transaction.
const {Address,Networks,StrKey,rpc,xdr}=require('@stellar/stellar-sdk');
const {projectAccount,canonicalBudgetHead}=require('./native-generic-budget.cjs');
const {createOfficialReadRpc}=require('./organizer-testnet-evidence.cjs');
const {exactIntent,checkedHead,OrganizerApprovalError}=require('./native-wallet-approval.cjs');
const {TestnetLedgerDrift}=require('./organizer-gate-error.cjs');
const MAX_SEQUENCE=(1n<<63n)-1n;
const HEAD_MAX_MS=35000;
const u32=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
const HEX=/^[a-f0-9]{64}$/;
const SEQUENCE=/^(0|[1-9][0-9]{0,18})$/;
const refuse=(code,msg)=>{throw new OrganizerApprovalError(code,msg);};
const unavailable=()=>refuse('ledger-unverified','Stellar Testnet could not confirm a fresh complete account read. Nothing was sent.');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function normalizeHeader(h,now){
 if(!h||!u32(h.sequence)||!u32(h.protocolVersion)||typeof h.id!=='string'||!HEX.test(h.id)||
    typeof h.closeTime!=='string'||!/^[1-9][0-9]{0,12}$/.test(h.closeTime))unavailable();
 const closedAt=Number(h.closeTime)*1000;
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(closedAt)||now-closedAt< -2000||now-closedAt>HEAD_MAX_MS)unavailable();
 return {ledger:h.sequence,hash:h.id,closedAt,protocol:h.protocolVersion};
}
function validateAccount(row,source,key,batchLedger){
 if(!row||row.key!==key||!u32(row.lastModifiedLedgerSeq)||row.lastModifiedLedgerSeq>batchLedger||
    typeof row.xdr!=='string'||!row.xdr||row.xdr.length>16384)unavailable();
 let data,seq;
 try{
  data=xdr.LedgerEntryData.fromXDR(row.xdr,'base64');
  if(data.type!=='account'||data.toXDR('base64')!==row.xdr||
     Address.fromScAddress(xdr.ScAddress.scAddressTypeAccount(data.account.accountId)).toString()!==source)unavailable();
  seq=String(data.account.seqNum);
  if(!SEQUENCE.test(seq)||BigInt(seq)>=MAX_SEQUENCE)unavailable();
 }catch(error){if(error instanceof OrganizerApprovalError)throw error;unavailable();}
 return seq;
}
async function observeOrganizerHead(source,{fetchImpl=globalThis.fetch,clock=Date.now,wait=sleep}={}){
 if(!StrKey.isValidEd25519PublicKey(source))unavailable();
 const rpc=createOfficialReadRpc(fetchImpl);
 const key=xdr.LedgerKey.account(new xdr.LedgerKeyAccount({
  accountId:new Address(source).toScAddress().accountId,
 })).toXDR('base64');
 let network;
 try{network=await rpc('getNetwork',{});}
 catch{unavailable();}
 if(network?.passphrase!==Networks.TESTNET)refuse('wrong-network','The account reader did not report official Stellar Testnet.');
 for(let attempt=1;attempt<=3;attempt++){
  try{
   const before=normalizeHeader(await rpc('getLatestLedger',{}),clock());
   const batch=await rpc('getLedgerEntries',{keys:[key],xdrFormat:'base64'});
   const after=normalizeHeader(await rpc('getLatestLedger',{}),clock());
   if(!u32(batch.latestLedger)||batch.latestLedger<before.ledger||after.ledger<batch.latestLedger||
      !Array.isArray(batch.entries)||batch.entries.length!==1)unavailable();
   const sequence=validateAccount(batch.entries[0],source,key,batch.latestLedger);
   if(after.ledger===before.ledger){
    if(after.hash!==before.hash||after.closedAt!==before.closedAt||after.protocol!==before.protocol)unavailable();
    return Object.freeze({network:Networks.TESTNET,ledger:before.ledger,hash:before.hash,closedAt:before.closedAt,source,sequence});
   }
   if(after.hash===before.hash||after.closedAt<before.closedAt||after.protocol<before.protocol)unavailable();
   throw new TestnetLedgerDrift('Testnet advanced during the account read.');
  }catch(error){
   if(error instanceof OrganizerApprovalError)throw error;
   if(!(error instanceof TestnetLedgerDrift))unavailable();
   if(attempt===3)refuse('ledger-drift','Stellar Testnet advanced during every account check. Recheck the same draft.');
   await wait(150+attempt*53);
  }
 }
}
async function observeGenericBudgetHead(source,{fetchImpl=globalThis.fetch,api=new rpc.Server('https://soroban-testnet.stellar.org',{timeout:8000}),clock=Date.now,wait=sleep}={}){
 if(!StrKey.isValidEd25519PublicKey(source))unavailable();
 const read=createOfficialReadRpc(fetchImpl),key=xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId:new Address(source).toScAddress().accountId})).toXDR('base64');
 if((await read('getNetwork',{}))?.passphrase!==Networks.TESTNET)unavailable();
 for(let i=0;i<3;i++){
  const before=normalizeHeader(await read('getLatestLedger',{}),clock()),batch=await read('getLedgerEntries',{keys:[key],xdrFormat:'base64'}),after=normalizeHeader(await read('getLatestLedger',{}),clock());
  if(!u32(batch.latestLedger)||batch.latestLedger<before.ledger||after.ledger<batch.latestLedger||batch.entries?.length!==1)unavailable();
  const row=batch.entries[0];validateAccount(row,source,key,batch.latestLedger);
  const a=projectAccount(xdr.LedgerEntryData.fromXDR(row.xdr,'base64').account,source);
  if(before.ledger===after.ledger){
   if(before.hash!==after.hash||before.closedAt!==after.closedAt||before.protocol!==after.protocol)unavailable();
   return canonicalBudgetHead({network:Networks.TESTNET,ledger:before.ledger,ledgerHash:before.hash,observedAccounts:[a]},source,api,clock);
  }
  if(after.hash===before.hash||after.closedAt<before.closedAt||after.protocol<before.protocol)unavailable();
  if(i<2)await wait(100+i*53);
 }
 unavailable();
}
function createNativeOrganizerReadiness({readFreshHead=observeOrganizerHead,clock=Date.now}={}){
 if(typeof readFreshHead!=='function'||typeof clock!=='function')throw new TypeError('Use an explicit Testnet head reader.');
 return async ({envelope,capStroops})=>{
  if(typeof capStroops!=='string'||!/^[1-9][0-9]{0,18}$/.test(capStroops))
   refuse('envelope-mismatch','The organizer request has no verified fee limit.');
  const p=exactIntent(envelope,BigInt(capStroops));
  const observed=await readFreshHead(p.source);
  const h=checkedHead(observed,p,null,clock);
  return Object.freeze({kind:'native-approval-readiness',phase:p.phase,hash:p.hash,source:p.source,round:p.round,
   ledger:h.ledger,sequence:p.sequence,feeStroops:p.feeStroops,issuer:'',network:'Stellar Testnet'});
 };
}
module.exports={observeGenericBudgetHead,observeOrganizerHead,createNativeOrganizerReadiness};
