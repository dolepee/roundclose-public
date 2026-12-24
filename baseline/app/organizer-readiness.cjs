'use strict';
const {OrganizerGateError,TestnetLedgerDrift,NativeDeploymentLedgerDrift,requireCurrentLedger}=require('./organizer-gate-error.cjs');
const {limits,assembleOrganizerEnvelope}=require('./organizer-envelope.cjs');
const {Account,Address,Networks,TransactionBuilder,rpc,xdr}=require('@stellar/stellar-sdk');
const {exactTestnetAsset,nativeTestnetAsset}=require('./organizer-asset.cjs');
const STROOPS_PER_XLM=10_000_000n;
const FLOOR=1_000_000n; // Keep 0.1 spendable test XLM after paying the simulated fee.
const FUND_FEE_CAP=1_000_000n;
const DEFAULT_DEPLOY_FEE_CAP=1_000_000n;
const ABSOLUTE_DEPLOY_FEE_CAP=50_000_000n;
const SIMULATION_BASE_FEE=1000n;
function formatXlm(stroops){
 const whole=stroops/STROOPS_PER_XLM, fraction=String(stroops%STROOPS_PER_XLM).padStart(7,'0').replace(/0+$/,'');
 return String(whole)+(fraction?'.'+fraction:'');
}
function deployFeeCapFromSetting(value){
 if(value===undefined)return DEFAULT_DEPLOY_FEE_CAP;
 if(typeof value!=='string'||!/^[0-5](?:\.[0-9]{1,7})?$/.test(value))
  throw new TypeError('ROUND_TESTNET_DEPLOY_MAX_FEE_XLM must be a decimal from 0.1 to 5 test XLM.');
 const [whole,frac='']=value.split('.');
 const cap=BigInt(whole)*STROOPS_PER_XLM+BigInt(frac.padEnd(7,'0'));
 if(cap<DEFAULT_DEPLOY_FEE_CAP||cap>ABSOLUTE_DEPLOY_FEE_CAP)
  throw new RangeError('ROUND_TESTNET_DEPLOY_MAX_FEE_XLM must be between 0.1 and 5 test XLM.');
 return cap;
}
const configId=xdr.ConfigSettingId.configSettingStateArchival;
const configKey=xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({configSettingId:configId}));
const rawId=a=>new Address(a).toScAddress().accountId;
const hashText=b=>Buffer.from(b?.value??b??[]).toString('hex');
const stop=m=>{throw new OrganizerGateError(m);};
const keyId=key=>key.toXDR('base64');
const amount=x=>typeof x==='bigint'&&x>=0n?x:stop('An unsupported balance or liability was returned.');
const safetyAccount=(entry,baseReserve)=>{
 if(!Number.isSafeInteger(entry.numSubEntries)||entry.numSubEntries<0)stop('Account reserve cannot be verified.');
 const v1=entry.ext?.v1, spons=v1?.ext?.v2;
 const reserveUnits=2+entry.numSubEntries+(spons?.numSponsoring??0)-(spons?.numSponsored??0);
 if(!Number.isSafeInteger(reserveUnits)||reserveUnits<0)stop('Account sponsorship reserve cannot be verified.');
 return amount(entry.balance)-BigInt(reserveUnits)*baseReserve-amount(v1?.liabilities?.selling??0n);
};
const lineAvailability=entry=>{
 const current=amount(entry.balance), limit=amount(entry.limit);
 return {assetAuthorized:(entry.flags&1)!==0,
  assetBalance:(current-amount(entry.ext?.v1?.liabilities?.selling??0n)).toString(),
  receiveHeadroom:(limit-current-amount(entry.ext?.v1?.liabilities?.buying??0n)).toString()};
};
const accountKey=a=>xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId:rawId(a)}));
const trustKey=(a,asset)=>xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({accountId:rawId(a),asset:asset.toTrustLineXdrObject()}));
const planningAccounts=p=>[...new Set([p.sponsor,...p.recipients,...p.reviewers])];
const assetAccounts=p=>[p.sponsor,...p.recipients];
const I64_MAX=(1n<<63n)-1n;
const plannedAsset=p=>exactTestnetAsset(p.asset,p.issuer)??stop('The exact canonical Testnet asset could not be verified.');
const plannedTrustKeys=(p,asset)=>asset.isNative()?[]:assetAccounts(p).map(a=>trustKey(a,asset));
const planningLedgerKeys=p=>[configKey,...planningAccounts(p).map(accountKey),...plannedTrustKeys(p,plannedAsset(p))];
async function readPlanningLedger(api,p,proof,operation,{deployFeeCap=DEFAULT_DEPLOY_FEE_CAP,genericFundFeeCap=FUND_FEE_CAP,readInspection,now=Date.now}={}){
 if(p.phase!=='deploy'&&p.phase!=='fund')stop('Select a supported Testnet fee phase.');
 const generic=p.envelopeTerms?.genericNativeLease===true&&nativeTestnetAsset(p.asset);
 if(typeof deployFeeCap!=='bigint'||deployFeeCap<(generic?1n:DEFAULT_DEPLOY_FEE_CAP)||deployFeeCap>(generic?4000000000n:ABSOLUTE_DEPLOY_FEE_CAP)||
    typeof genericFundFeeCap!=='bigint'||genericFundFeeCap<1n||genericFundFeeCap>(generic?1000000000n:FUND_FEE_CAP)||!generic&&genericFundFeeCap!==FUND_FEE_CAP)stop(generic?'The exact native Testnet fee cap is invalid.':'The local Testnet deployment fee cap is invalid.');
 const feeCap=p.phase==='deploy'?deployFeeCap:generic?genericFundFeeCap:FUND_FEE_CAP;
 if(proof?.network!==Networks.TESTNET||proof.asset!==p.asset||proof.round!==p.round||
    proof.codeHash!==p.wasmHash||!Number.isSafeInteger(proof.ledger))stop('Code, asset and round evidence did not match the exact Testnet plan.');
 const all=planningAccounts(p), users=assetAccounts(p);
 const asset=plannedAsset(p),native=asset.isNative();
 // Both canonical Stellar assets use seven-decimal ledger amounts.
 if(asset.contractId(Networks.TESTNET)!==proof.asset||proof.assetKind!=='stellar-asset-contract'||(!native&&users.includes(p.issuer)))
  stop('The organizer and recipients must use distinct RCUSD trustlines, or the verified canonical native Testnet asset.');
 const aKeys=all.map(accountKey), tKeys=plannedTrustKeys(p,asset), requested=[configKey,...aKeys,...tKeys];
 const headRequest=()=>api.getLedgers({startLedger:proof.ledger,pagination:{limit:1}});
 const [preReadHeader,record]=proof.planningRecord?[null,proof.planningRecord]:await Promise.all([
  headRequest(),api.getLedgerEntries(...requested)
 ]);
 const drift='Testnet advanced or the base reserve was not verified. Retry the complete preflight.';
 requireCurrentLedger(record?.latestLedger,proof.ledger,drift);
 const allowed=new Set(requested.map(keyId)), rows=new Map();
 for(const row of record.entries??[]){
  const id=keyId(row.key);
  if(!allowed.has(id)||rows.has(id)||!Number.isSafeInteger(row.lastModifiedLedgerSeq)||row.lastModifiedLedgerSeq<1||
     row.lastModifiedLedgerSeq>proof.ledger)stop('Unexpected or future Testnet readiness evidence.');
  rows.set(id,row.val);
 }
 const settings=rows.get(keyId(configKey))?.configSetting;
 const maxTtl=settings?.type==='configSettingStateArchival'?settings.stateArchivalSettings.maxEntryTtl-1:0;
 if(!Number.isSafeInteger(maxTtl)||maxTtl<=120960)stop('Network storage horizon was not verified.');
 const accounts=Object.create(null);
 for(const [i,a] of all.entries()){
  const e=rows.get(keyId(aKeys[i]));
  if(e?.type!=='account'||Address.fromScAddress(xdr.ScAddress.scAddressTypeAccount(e.account.accountId)).toString()!==a)
   stop('Every organizer, reviewer and recipient account must exist on Testnet.');
  accounts[a]={active:true};
 }
 if(!native)for(const [i,a] of users.entries()){
  const e=rows.get(keyId(tKeys[i]));
  if(e?.type!=='trustline'||Address.fromScAddress(xdr.ScAddress.scAddressTypeAccount(e.trustLine.accountId)).toString()!==a||
     e.trustLine.asset.toXDR('base64')!==asset.toTrustLineXdrObject().toXDR('base64'))
   stop('An exact organizer or recipient RCUSD trustline is missing.');
  Object.assign(accounts[a],lineAvailability(e.trustLine));
 }
 if(!native&&proof.planningRecord&&p.phase==='fund'&&users.some(a=>accounts[a].assetAuthorized!==true))
  stop('The organizer and recipient RCUSD trustlines must be authorized.');
 const source=rows.get(keyId(aKeys[all.indexOf(p.sponsor)])).account;
 const seq=String(source.seqNum);
 if(!/^\d{1,20}$/.test(seq))stop('Testnet organizer sequence could not be verified.');
 // Both simulations use the organizer sequence in the same combined ledger response.
 const builder=new TransactionBuilder(new Account(p.sponsor,seq),{
  fee:String(SIMULATION_BASE_FEE),networkPassphrase:Networks.TESTNET});
 const quoteIssuedAt=now();
 if(p.envelopeTerms){
  const b=limits(p,proof.ledger);
  builder.setLedgerbounds(b.minLedger,b.maxLedger).setTimebounds(0,Math.floor(quoteIssuedAt/1000)+(p.envelopeTerms.genericNativeLease===true?600:90));
 }else builder.setTimeout(30);
 const tx=builder.addOperation(operation).build();
 const [ledger,res,inspection]=await Promise.all([
  preReadHeader??headRequest(),api.simulateTransaction(tx,undefined,'record'),
  readInspection?.(seq).then(value=>({value}),error=>({error}))
 ]);
 const simulationFailure='Exact Testnet simulation did not pass the current ledger and restoration checks.';
 // Fail hard on restoration in either simulation, even if a second response shows forward drift.
 if(res?.restorePreamble)stop(simulationFailure);
 if(inspection?.error&&!(inspection.error instanceof TestnetLedgerDrift))throw inspection.error;
 const isSuccessful=rpc.Api.isSimulationSuccess(res)&&res.result?.retval;
 if(!isSuccessful)stop(simulationFailure);
 const fee=/^\d{1,12}$/.test(String(res.minResourceFee))?BigInt(res.minResourceFee)+SIMULATION_BASE_FEE:null;
 if(fee===null)stop('Testnet did not return a valid projected resource fee.');
 if(fee>feeCap){
  const phase=p.phase==='deploy'?'Deployment':'Funding';
  stop(phase+' simulation projects '+formatXlm(fee)+' test XLM, above the '+formatXlm(feeCap)+' test XLM '+p.phase+' cap. Nothing was sent.');
 }
 const header=ledger?.ledgers?.[0],head=header?.headerXdr,baseReserve=head?.header?.baseReserve;
 if(ledger?.ledgers?.length!==1||header.sequence!==proof.ledger||head?.header?.ledgerSeq!==proof.ledger||
    hashText(head.hash)!==proof.ledgerHash||!Number.isSafeInteger(baseReserve)||baseReserve<=0)stop(drift);
 for(const [i,a] of all.entries())accounts[a].feeReady=safetyAccount(rows.get(keyId(aKeys[i])).account,BigInt(baseReserve))>=FLOOR;
 if(safetyAccount(source,BigInt(baseReserve))<fee+FLOOR)
  stop('The organizer needs the projected '+formatXlm(fee)+' test XLM fee plus 0.1 spendable test XLM after reserves and liabilities.');
 if(native){
  const poolText=p.envelopeTerms?.poolBaseUnits;
  if(typeof poolText!=='string'||!/^[1-9][0-9]{0,18}$/.test(poolText)||BigInt(poolText)>I64_MAX)
   stop('The native Testnet XLM pool must fit a positive native account balance.');
  const pool=BigInt(poolText), laterFundingFee=p.phase==='deploy'?FUND_FEE_CAP:0n;
  if(safetyAccount(source,BigInt(baseReserve))<pool+fee+laterFundingFee+FLOOR)
   stop('Native Testnet XLM must cover the full pool, the projected fee'+(laterFundingFee?', the later funding fee cap':'')+' and 0.1 spendable test XLM after reserves and liabilities.');
  for(const a of users){
   const entry=rows.get(keyId(aKeys[all.indexOf(a)])).account;
   const headroom=I64_MAX-amount(entry.balance)-amount(entry.ext?.v1?.liabilities?.buying??0n);
   if(headroom<0n)stop('Native Testnet XLM receiving capacity could not be verified.');
   Object.assign(accounts[a],{assetAuthorized:true,assetBalance:safetyAccount(entry,BigInt(baseReserve)).toString(),receiveHeadroom:headroom.toString()});
  }
 }
 if(users.some(a=>!accounts[a].feeReady))stop('Budget at least 0.1 spendable test XLM for each organizer or recipient account.');
 let quoteHead;
 if(p.envelopeTerms?.genericNativeLease===true){
  const {projectAccount,budgetHead}=require('./native-generic-budget.cjs');
  quoteHead=budgetHead({network:Networks.TESTNET,ledger:proof.ledger,ledgerHash:proof.ledgerHash,observedAccounts:[projectAccount(source,p.sponsor)]},p.sponsor,head.header,now());
 }
 const envelope=p.envelopeTerms?assembleOrganizerEnvelope({p,proof,operation,tx,simulation:res,fee,feeCap,now,quoteHead,quoteIssuedAt}):undefined;
 // Only a complete, successful, bounded native deploy observation can
 // request another snapshot. Other organizer modes keep their existing rules.
 if(native&&p.phase==='deploy'){
  if(![ledger?.latestLedger,res?.latestLedger].every(v=>Number.isSafeInteger(v)&&v>=proof.ledger&&v<=0xffffffff))
   stop('Testnet returned an invalid deployment ledger. Nothing was sent.');
  const newest=Math.max(ledger.latestLedger,res.latestLedger);
  if(newest>proof.ledger)throw new NativeDeploymentLedgerDrift(drift,newest);
 }
 // Only let forward drift request another snapshot once all definitive parallel refusal checks have passed.
 requireCurrentLedger(ledger.latestLedger,proof.ledger,drift);
 requireCurrentLedger(res.latestLedger,proof.ledger,simulationFailure);
 if(inspection?.error)throw inspection.error;
 return {network:Networks.TESTNET,ledger:proof.ledger,maxTtl,asset:{contract:p.asset,issuer:p.issuer,decimals:7,canonical:true},
  code:{hash:p.wasmHash,available:true},accounts,...(quoteHead?{quoteHead,quoteIssuedAt}:{}),...(envelope?{envelope}:{}),...(readInspection?{inspection:inspection.value}:{}),feePolicy:{estimateStroops:String(fee),capStroops:String(feeCap),estimateXlm:formatXlm(fee),capXlm:formatXlm(feeCap)}};
}
module.exports={readPlanningLedger,safetyAccount,lineAvailability,deployFeeCapFromSetting,planningLedgerKeys,FUND_FEE_CAP};
