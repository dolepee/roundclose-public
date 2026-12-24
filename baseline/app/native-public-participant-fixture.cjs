'use strict';

// One isolated listener, three independent deterministic test round models.
// Requests still go through the real native receipt/state validation logic.
const {Address}=require('@stellar/stellar-sdk');
const {participantFixture}=require('./native-participant-flow-fixture.cjs');
const {createNativeParticipantFixtureReader}=require('./native-round-read.cjs');
const {startNativePublicParticipantFixture}=require('./native-participant-fixture-desk.cjs');
const {pathFor}=require('./native-round-share-link.cjs');

async function publicParticipantFixture({participantPublicOrigin}={}){
 const all=await Promise.all([participantFixture(),participantFixture(),participantFixture()]);
 const [sample,...ordinary]=all;
 const byRound=new Map(all.map(item=>[item.f.r.round,item.f.participantTransports]));
 const byReceipt=new Map(all.flatMap(item=>[item.f.expected.deploy,item.f.expected.fund].map(hash=>[hash,item.f.participantTransports])));
 let reads=0;
 const reader=createNativeParticipantFixtureReader({
  fetchImpl:async(url,options)=>{
   const request=JSON.parse(options.body);reads++;
   if(request.method==='getNetwork')return sample.f.participantTransports.fetchImpl(url,options);
   if(request.method==='getTransaction'&&byReceipt.has(request.params.hash))
    return byReceipt.get(request.params.hash).fetchImpl(url,options);
   const result={status:'NOT_FOUND',txHash:request.params.hash,oldestLedger:105,latestLedger:121};
   return {ok:true,json:async()=>({jsonrpc:'2.0',id:request.id,result})};
  },
  read:(query,inspect)=>byRound.get(query.round).read(query,inspect),
  wait:async()=>{},
  api:{simulateTransaction:(tx,...args)=>{
   const address=Address.fromScAddress(tx.operations[0].func.invokeContract.contractAddress).toString();
   return byRound.get(address).api.simulateTransaction(tx,...args);
  }},
 });
 const server=await startNativePublicParticipantFixture({reader,participantPublicOrigin,sample:{locator:sample.locator,address:sample.recipient}});
 for(const item of all)item.url=server.origin+pathFor(item.locator,true);
 return {server,sample,ordinary,readCount:()=>reads};
}
module.exports={publicParticipantFixture};
