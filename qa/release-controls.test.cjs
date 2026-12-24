'use strict';
require('./Loopback-Only.cjs');
const a=require('node:assert/strict'),{test}=require('node:test');
const {createPublicCap66ProjectionFixture,createHeldOfficialPublicCap66Projection}=require('../app/native-public-cap66-reader.cjs');
const {parsePublicCap66Locator}=require('../app/native-cap66-public-deployment.cjs');
const {checkedWalletResponse}=require('../app/native-public-receipt-signature.cjs');
const {sample,recipient}=require('../app/native-public-release-fixture.cjs');
const {Keypair,Transaction,FeeBumpTransaction}=require('@stellar/stellar-sdk');
// These focused tests could not produce or sign a transaction even by mistake.
for(const t of [Keypair,Transaction,FeeBumpTransaction])if(t?.prototype)Object.defineProperty(t.prototype,'sign',{value:()=>{throw Error('sign forbidden')},configurable:false});
test('production paired reader held; malformed locator rejected ahead of transport',async()=>{a.throws(()=>createHeldOfficialPublicCap66Projection());let calls=0;const forbidden=()=>{calls++;throw Error('unexpected transport')};const reader=createPublicCap66ProjectionFixture({api:{simulateTransaction:forbidden},fetchImpl:forbidden,read:forbidden});await a.rejects(reader.project('{}'));a.equal(calls,0);});
test('exact public locator rejects injected signer, aliases, invalid chronology',()=>{a.deepEqual(parsePublicCap66Locator(JSON.stringify(sample)),sample);for(const x of [{...sample,signerAddress:recipient},{...sample,deploy:{...sample.deploy,innerHash:sample.deploy.outerHash}},{...sample,fund:{...sample.fund,ledger:99}}])a.throws(()=>parsePublicCap66Locator(JSON.stringify(x)));});
test('unsigned garbage cannot enter receipt signature branch as proof',()=>a.throws(()=>checkedWalletResponse({signerAddress:recipient,signedTxXdr:'AAAA'},{source:recipient,hash:'a'.repeat(64),body:'AAAA'})));
