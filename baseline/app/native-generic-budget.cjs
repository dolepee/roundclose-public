'use strict';
// Parse native account data and derive exact spendable balance from an
// anchored canonical ledger header. No float calculations, no account keys.
const {Networks,Address,xdr,StrKey}=require('@stellar/stellar-sdk'),{createHash}=require('node:crypto');
const fail=()=>{throw Error('Exact wallet activation, reserve or fee budget could not verify.');};
const H=/^[a-f0-9]{64}$/,D=/^(0|[1-9][0-9]{0,18})$/,MAX=(1n<<63n)-1n;
function projectAccount(entry,source){
 if(!StrKey.isValidEd25519PublicKey(source)||Address.fromScAddress(xdr.ScAddress.scAddressTypeAccount(entry.accountId)).toString()!==source)fail();
 const v1=entry.ext?.v1,s=v1?.ext?.v2,selling=v1?.liabilities?.selling??0n,buying=v1?.liabilities?.buying??0n;
 const reserve=2+entry.numSubEntries+(s?.numSponsoring??0)-(s?.numSponsored??0),sequence=String(entry.seqNum);
 if(typeof entry.balance!=='bigint'||entry.balance<0n||typeof selling!=='bigint'||selling<0n||selling>entry.balance||
    typeof buying!=='bigint'||buying<0n||entry.balance+buying>MAX||!Number.isSafeInteger(reserve)||reserve<0||
    !D.test(sequence)||BigInt(sequence)>=MAX)fail();
 return {account:source,active:true,sequence,balanceStroops:String(entry.balance),sellingLiabilitiesStroops:String(selling),reserveUnits:String(reserve)};
}
function budgetHead(proof,actor,header,now){
 const a=proof?.observedAccounts?.find(x=>x.account===actor),closedAt=Number(header?.scpValue?.closeTime)*1000;
 if(!a||a.active!==true||![a.balanceStroops,a.sellingLiabilitiesStroops,a.reserveUnits,a.sequence].every(x=>typeof x==='string'&&D.test(x))||
    proof.network!==Networks.TESTNET||!H.test(proof.ledgerHash??'')||header?.ledgerSeq!==proof.ledger||
    !Number.isSafeInteger(header.ledgerVersion)||header.ledgerVersion<=0||!Number.isSafeInteger(header.baseReserve)||header.baseReserve<=0||
    createHash('sha256').update(header.toXDR()).digest('hex')!==proof.ledgerHash||
    !Number.isSafeInteger(closedAt)||!Number.isSafeInteger(now)||now-closedAt< -2000||now-closedAt>35000)fail();
 const spendable=BigInt(a.balanceStroops)-BigInt(a.sellingLiabilitiesStroops)-BigInt(a.reserveUnits)*BigInt(header.baseReserve);
 if(spendable<0n)fail();
 return Object.freeze({source:actor,network:Networks.TESTNET,ledger:proof.ledger,hash:proof.ledgerHash,closedAt,sequence:a.sequence,spendableStroops:String(spendable)});
}
function budget(h,fee,amount='0'){
 if(!D.test(h?.spendableStroops??'')||!D.test(fee??'')||!D.test(amount??'')||BigInt(h.spendableStroops)<BigInt(fee)+BigInt(amount))fail();
}
function instanceTuple(entry){
 const data=xdr.LedgerEntryData.fromXDR(entry,'base64'),v=data.contractData?.val,stored=v?.instance?.storage;
 if(data.toXDR('base64')!==entry||data.type!=='contractData'||v.type!=='scvContractInstance'||!Array.isArray(stored)||stored.length!==4)fail();
 const values=['Policy','State','Bonus','Pool'].map(name=>{
  const k=xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]).toXDR('base64'),rows=stored.filter(x=>x.key.toXDR('base64')===k);
  if(rows.length!==1)fail();return rows[0].val;
 });
 return xdr.ScVal.scvVec(values);
}
async function canonicalBudgetHead(proof,actor,api,clock=Date.now){
 const rows=(await api.getLedgers({startLedger:proof.ledger,pagination:{limit:1}}))?.ledgers;
 if(rows?.length!==1||rows[0].sequence!==proof.ledger||
    Buffer.from(rows[0].headerXdr?.hash?.value??rows[0].headerXdr?.hash??[]).toString('hex')!==proof.ledgerHash)fail();
 return budgetHead(proof,actor,rows[0].headerXdr.header,clock());
}
module.exports={projectAccount,budgetHead,budget,instanceTuple,canonicalBudgetHead};
