'use strict';
const {OrganizerGateError,NativeDeploymentLedgerDrift,requireCurrentLedger}=require('./organizer-gate-error.cjs');
const {createHash}=require('node:crypto');
const {Address,Asset,Networks,StrKey,xdr}=require('@stellar/stellar-sdk');
const {exactTestnetAsset,nativeTestnetAsset}=require('./organizer-asset.cjs');
const RPC='https://soroban-testnet.stellar.org';
const WASM='23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2';
const MAX_LEDGER_AGE=35;
const HASH=/^[a-f0-9]{64}$/;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const stop=message=>{throw new OrganizerGateError(message);};
const contractInstanceKey=xdr.ScVal.scvLedgerKeyContractInstance();
const persistent=xdr.ContractDataDurability.persistent;
function instanceKey(contract){
 return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract:new Address(contract).toScAddress(),key:contractInstanceKey,durability:persistent,
 })).toXDR('base64');
}
function codeKey(hash){
 return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({hash:Buffer.from(hash,'hex')})).toXDR('base64');
}
function accountKey(account){
 return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId:new Address(account).toScAddress().accountId})).toXDR('base64');
}
const roundEvidenceKeys=({round,asset,accounts,wasmHash})=>[codeKey(wasmHash),instanceKey(asset),instanceKey(round),...accounts.map(accountKey)];
const ledgerAgreement='Official Testnet reads did not agree on one fresh ledger.';
const uint32Positive=n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff;
function requireNativeHeader(header,now){
 const timestamp=typeof header?.closeTime==='string'&&/^[1-9][0-9]{0,15}$/.test(header.closeTime)?Number(header.closeTime):NaN;
 const age=Math.floor(now/1000)-timestamp;
 if(!uint32Positive(header?.sequence)||typeof header.id!=='string'||!HASH.test(header.id)||
    !uint32Positive(header.protocolVersion)||!Number.isSafeInteger(timestamp)||!Number.isSafeInteger(age)||
    age< -2||age>MAX_LEDGER_AGE)
  stop(ledgerAgreement);
}
function requireNativeProgression(before,after,entryLedger=before.sequence){
 // A valid forward header must not contradict the preceding observations.
 if(entryLedger<before.sequence||after.sequence<entryLedger||
    (after.sequence===before.sequence&&(after.id!==before.id||after.closeTime!==before.closeTime||
      after.protocolVersion!==before.protocolVersion))||
    (after.sequence>before.sequence&&(after.id===before.id||Number(after.closeTime)<Number(before.closeTime)||
      after.protocolVersion<before.protocolVersion)))
  stop(ledgerAgreement);
}
function requireFreshHeader(before,after,now){
 const age=Math.floor(now/1000)-Number(before?.closeTime);
 if(!before||!Number.isSafeInteger(before.sequence)||before.sequence<1||!HASH.test(before.id||'')||
    !Number.isSafeInteger(age)||age< -2||age>MAX_LEDGER_AGE||
    !Number.isInteger(before.protocolVersion)||before.protocolVersion<1)stop(ledgerAgreement);
 if(after===undefined)return;
 if(!after)stop(ledgerAgreement);
 requireCurrentLedger(after.sequence,before.sequence,ledgerAgreement);
 if(before.id!==after.id||String(before.closeTime)!==String(after.closeTime)||before.protocolVersion!==after.protocolVersion)
  stop(ledgerAgreement);
}
function checkedEntries({params,before,result,after,now,planningKeys,nativeSettlement=false,nativeDeployment=false,minFreshLedger=0,genericJoin=false}){
 const {round,asset,accounts,wasmHash}=params;
 const planning=planningKeys!==undefined;
 const strictNative=nativeSettlement||nativeDeployment;
 requireFreshHeader(before,undefined,now);
 if(!Array.isArray(result?.entries))stop(ledgerAgreement);
 if(strictNative){
  requireNativeHeader(before,now);
  requireNativeHeader(after,now);
  if((nativeSettlement&&planning)||(nativeDeployment&&(!planning||nativeSettlement))||
     !uint32Positive(result.latestLedger))stop(ledgerAgreement);
  if(nativeDeployment&&(!Number.isSafeInteger(minFreshLedger)||minFreshLedger<0||minFreshLedger>0xffffffff||
     [before.sequence,result.latestLedger,after.sequence].some(value=>value<minFreshLedger)))
   stop('The native Testnet deployment check moved backward. Nothing was sent.');
  requireNativeProgression(before,after,result.latestLedger);
 }else{
  requireCurrentLedger(result.latestLedger,before.sequence,ledgerAgreement);
  if(!planning)requireFreshHeader(before,after??null,now);
 }
 // A native batch must be complete and valid at its own reported ledger
 // before it can be classified as true forward drift. Keep existing paths unchanged.
 const observationLedger=strictNative?result.latestLedger:before.sequence;
 const keys=roundEvidenceKeys(params), allowed=new Set([...keys,...(planningKeys??[])]), rows=new Map();
 if(nativeSettlement&&result.entries.length!==keys.length)stop('The native Testnet ledger batch is incomplete.');
 for(const e of result.entries){
  if(!allowed.has(e?.key)||rows.has(e.key)||!Number.isInteger(e.lastModifiedLedgerSeq)||
     e.lastModifiedLedgerSeq<1||e.lastModifiedLedgerSeq>observationLedger||typeof e.xdr!=='string')
   stop('Testnet returned an unexpected, duplicated or future ledger record.');
  let data;
  try{data=xdr.LedgerEntryData.fromXDR(e.xdr,'base64');}catch{stop('Testnet ledger record could not be decoded.');}
  if(data.toXDR('base64')!==e.xdr)stop('Testnet ledger record is not canonical XDR.');
  rows.set(e.key,{...e,data});
 }
 const live=e=>e&&Number.isInteger(e.liveUntilLedgerSeq)&&e.liveUntilLedgerSeq>=observationLedger&&
  (!strictNative||uint32Positive(e.liveUntilLedgerSeq));
 const code=rows.get(keys[0]);
 if(!live(code)||code.data.type!=='contractCode'||Buffer.from(code.data.contractCode.hash.value??code.data.contractCode.hash).toString('hex')!==wasmHash||
    sha(code.data.contractCode.code)!==wasmHash)stop('Pinned WASM is absent, expired or does not hash to the expected bytes.');
 function instance(e,expected){
  if(!live(e)||e.data.type!=='contractData')stop('Expected contract instance is absent or expired.');
  const d=e.data.contractData;
  if(Address.fromScAddress(d.contract).toString()!==expected||
     d.key.toXDR('base64')!==contractInstanceKey.toXDR('base64')||d.durability.name!==persistent.name||
     d.val.type!=='scvContractInstance')stop('Contract instance record does not match its requested key.');
  return d.val.instance;
 }
 if(instance(rows.get(keys[1]),asset).executable?.type!=='contractExecutableStellarAsset')
  stop('The selected asset instance is not a Stellar Asset Contract.');
 const observedRound=rows.get(keys[2]);
 let roundObservation='not-returned-by-live-ledger';
 if(observedRound){
  const executable=instance(observedRound,round).executable;
  if(executable.type!=='contractExecutableWasm'||Buffer.from(executable.wasmHash.value??executable.wasmHash).toString('hex')!==wasmHash)
   stop('Observed round was not built with the pinned WASM.');
  roundObservation='live-pinned-instance';
 }
 if(genericJoin&&(!nativeSettlement||!observedRound||accounts.length<1||accounts.length>2))stop('Generic joined action scope not verified.');
 const observedAccounts=accounts.map((account,i)=>{
  const row=rows.get(keys[i+3]);
  if(!row)return {account,active:false};
  if(row.data.type!=='account'||Address.fromScAddress(xdr.ScAddress.scAddressTypeAccount(row.data.account.accountId)).toString()!==account)
   stop('Account record does not match its requested key.');
  if(!strictNative)return {account,active:true};
  const entry=row.data.account;
  if(nativeDeployment){
   const v1=entry.ext?.v1,sponsorship=v1?.ext?.v2;
   const selling=v1?.liabilities?.selling??0n,buying=v1?.liabilities?.buying??0n;
   const reserve=2+entry.numSubEntries+(sponsorship?.numSponsoring??0)-(sponsorship?.numSponsored??0);
   if(typeof entry.balance!=='bigint'||entry.balance<0n||typeof selling!=='bigint'||selling<0n||selling>entry.balance||
      typeof buying!=='bigint'||buying<0n||entry.balance+buying>(1n<<63n)-1n||
      !Number.isSafeInteger(reserve)||reserve<0)stop('The native deployment account reserves or liabilities were incomplete.');
  }
  // Bind the exact public account sequence to the same XDR ledger batch.
  const sequence=String(entry.seqNum);
  if(!/^(0|[1-9]\d{0,18})$/.test(sequence)||BigInt(sequence)>=(1n<<63n)-1n)
   stop('The organizer sequence was not usable on the pinned ledger.');
  return genericJoin?require('./native-generic-budget.cjs').projectAccount(entry,account):{account,active:true,sequence};
 });
 if(genericJoin&&observedAccounts.some(a=>!a.active))stop('Exact joined generic wallet absent.');
 if(nativeDeployment){
  // Deployment is the only strict native read in which the round instance must
  // be absent. Do not classify occupied, missing, or malformed proof as drift.
  if(observedRound)stop('That deployment salt already resolves to a live contract. Never deploy over it.');
  if(observedAccounts.some(a=>!a.active))stop('Every organizer, reviewer and recipient account must exist on Testnet.');
  const configuration=planningKeys.filter(key=>!keys.includes(key));
  const cfg=configuration.length===1?rows.get(configuration[0])?.data:null;
  const ttl=cfg?.configSetting?.stateArchivalSettings?.maxEntryTtl;
  if(cfg?.type!=='configSetting'||cfg.configSetting.type!=='configSettingStateArchival'||
     !uint32Positive(ttl)||ttl<=120961)stop('Network storage horizon was not verified.');
  if(after.sequence>before.sequence)throw new NativeDeploymentLedgerDrift(ledgerAgreement,after.sequence);
 }
 if(strictNative)requireCurrentLedger(after.sequence,before.sequence,ledgerAgreement);
 return {kind:'partial-read-only-evidence',network:Networks.TESTNET,ledger:before.sequence,ledgerHash:before.id,
  codeHash:wasmHash,codeLiveUntil:code.liveUntilLedgerSeq,asset,assetKind:'stellar-asset-contract',
  round,roundObservation,observedAccounts,plannerReady:false,...(genericJoin?{joinedRoundEntry:rows.get(keys[2]).xdr}:{}),
  ...(planning?{planningRecord:{latestLedger:result.latestLedger,entries:planningKeys.flatMap(key=>{
   const row=rows.get(key);
   return row?[{key:xdr.LedgerKey.fromXDR(key,'base64'),val:row.data,lastModifiedLedgerSeq:row.lastModifiedLedgerSeq}]:[];
  })}}:{}),
  missing:['network storage TTL limit',nativeTestnetAsset(asset)?'native account balance and receiving capacity':'asset decimals and trustline headroom','account fee readiness','unambiguous unused slot or exact deployment receipt and untouched instance state']};
}
function createOfficialReadRpc(fetchImpl=globalThis.fetch){
 let id=0;
 return async(method,params)=>{
  if(!['getNetwork','getLatestLedger','getLedgerEntries','getTransaction'].includes(method))
   stop('This organizer reader allows only pinned Testnet read methods.');
  const want=++id;
  const res=await fetchImpl(RPC,{method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',credentials:'omit',
   signal:AbortSignal.timeout(8000),body:JSON.stringify({jsonrpc:'2.0',id:want,method,params})});
  if(!res.ok)stop('Official Stellar Testnet read is unavailable.');
  const t=await res.json();
  if(t.jsonrpc!=='2.0'||t.id!==want||t.error||!t.result)stop('Official Stellar Testnet read did not return the requested result.');
  return t.result;
 };
}
async function readEvidence({round,assetIssuer,assetContract,accounts=[]},{fetchImpl=globalThis.fetch,clock=Date.now,genericJoin=false}={},planningKeys,inspectNative,nativeDeploymentFloor){
 const nativeDeployment=nativeDeploymentFloor!==undefined;
 const expected=assetContract??(StrKey.isValidEd25519PublicKey(assetIssuer)?new Asset('RCUSD',assetIssuer).contractId(Networks.TESTNET):null);
 if(!StrKey.isValidContract(round)||!expected||!exactTestnetAsset(expected,assetIssuer)||!Array.isArray(accounts)||accounts.length>20||
    new Set(accounts).size!==accounts.length||accounts.some(a=>!StrKey.isValidEd25519PublicKey(a)))
  stop('Supply only the expected Testnet round, RCUSD issuer or canonical Testnet XLM, and distinct public accounts.');
 const asset=expected;
 if(asset===round)stop('Round and asset contracts must differ.');
 const params={round,asset,accounts,wasmHash:WASM};
 const rpc=createOfficialReadRpc(fetchImpl);
 if(planningKeys!==undefined){
  const [network,before]=await Promise.all([rpc('getNetwork',{}),rpc('getLatestLedger',{})]);
  if(network.passphrase!==Networks.TESTNET)stop('Official endpoint did not report Stellar Testnet.');
  const keys=[...new Set([...roundEvidenceKeys(params),...planningKeys])];
  const result=await rpc('getLedgerEntries',{keys,xdrFormat:'base64'});
  const after=nativeDeployment?await rpc('getLatestLedger',{}):undefined;
  return checkedEntries({params,before,result,after,now:clock(),planningKeys,nativeDeployment,minFreshLedger:nativeDeploymentFloor});
 }
 return readPinnedLedger({rpc,params,clock,inspectNative,genericJoin});
}
async function readPinnedLedger({rpc,params,clock,inspectNative,genericJoin=false}){
 const network=await rpc('getNetwork',{});
 if(network.passphrase!==Networks.TESTNET)stop('Official endpoint did not report Stellar Testnet.');
 const before=await rpc('getLatestLedger',{});
 const result=await rpc('getLedgerEntries',{keys:roundEvidenceKeys(params),xdrFormat:'base64'});
 const after=await rpc('getLatestLedger',{});
 const proof=checkedEntries({params,before,result,after,now:clock(),nativeSettlement:inspectNative!==undefined,genericJoin});
 if(inspectNative===undefined)return proof;
 if(genericJoin)return inspectNative(proof);
 const inspection=await inspectNative(proof);
 // Confirm code, asset, account and inspector still refer to one fresh head.
 const final=await rpc('getLatestLedger',{});
 const now=clock();
 requireNativeHeader(final,now);
 requireNativeProgression(before,final);
 requireFreshHeader(before,final,now);
 return inspection;
}
function readOfficialNativeJoinedInspection({round,assetContract,sponsor,actor},inspect,deps){
 if(!nativeTestnetAsset(assetContract)||![sponsor,actor].every(v=>StrKey.isValidEd25519PublicKey(v))||typeof inspect!=='function')stop('Use exact native round and active wallet for joined inspection.');
 return readEvidence({round,assetContract,accounts:[...new Set([sponsor,actor])]},{...deps,genericJoin:true},undefined,inspect);
}
function readOfficialNativeInspection({round,assetContract,sponsor},inspect,deps){
 if(!nativeTestnetAsset(assetContract)||!StrKey.isValidEd25519PublicKey(sponsor)||typeof inspect!=='function')
  stop('Use the canonical Testnet XLM asset and explicit organizer for native inspection.');
 return readEvidence({round,assetContract,accounts:[sponsor]},deps,undefined,inspect);
}
const readOfficialEvidence=(args,deps)=>readEvidence(args,deps);
function readOfficialPlanningEvidence(args,keys,deps){
 if(!Array.isArray(keys)||keys.length>40||
    keys.some(k=>!['account','trustline','configSetting'].includes(k?.type)))stop('Invalid local Testnet planning keys.');
 const requested=keys.map(k=>k.toXDR('base64'));
 if(new Set(requested).size!==requested.length)stop('Duplicate local Testnet planning keys.');
 return readEvidence(args,deps,requested);
}
function readOfficialNativeDeploymentEvidence(args,keys,{minFreshLedger=0,...deps}={}){
 if(!nativeTestnetAsset(args?.assetContract)||(args.assetIssuer!==undefined&&args.assetIssuer!=='')||
    !StrKey.isValidContract(args.round)||args.round===args.assetContract||
    !Number.isSafeInteger(minFreshLedger)||minFreshLedger<0||minFreshLedger>0xffffffff||
    !Array.isArray(args.accounts)||args.accounts.length<1||args.accounts.length>20||
    new Set(args.accounts).size!==args.accounts.length||args.accounts.some(a=>!StrKey.isValidEd25519PublicKey(a))||!Array.isArray(keys)||keys.length!==args.accounts.length+1||
    !keys.every(k=>['account','configSetting'].includes(k?.type)))
  stop('Use only canonical Testnet XLM and exact native deployment planning keys.');
 const configuration=keys.filter(k=>k.type==='configSetting');
 const expected=roundEvidenceKeys({round:args.round,asset:args.assetContract,wasmHash:WASM,accounts:args.accounts}).slice(3);
 const requested=keys.map(k=>k.toXDR('base64'));
 if(configuration.length!==1||configuration[0].configSetting.configSettingId.name!=='configSettingStateArchival'||
    new Set(requested).size!==requested.length||!expected.every(k=>requested.includes(k)))
  stop('Native deployment planning keys do not match all exact accounts and storage settings.');
 return readEvidence(args,deps,requested,undefined,minFreshLedger);
}
module.exports={readOfficialNativeJoinedInspection,readOfficialEvidence,readOfficialPlanningEvidence,readOfficialNativeInspection,readOfficialNativeDeploymentEvidence,checkedEntries,roundEvidenceKeys,createOfficialReadRpc,readPinnedLedger};
