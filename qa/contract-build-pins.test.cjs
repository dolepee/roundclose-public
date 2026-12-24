'use strict';
const a=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {verifySource,checkWasmBytes,run}=require('./verify-contract-build.cjs');
test('contract pins validate eleven inputs and do not claim a WASM rebuild',()=>{
 const x=verifySource();a.equal(x.sourceInputCount,11);a.equal(x.sourceInputsVerified,true);a.equal(x.localWasmCompared,false);a.equal(x.localWasmMatchesObservedCodeHash,null);a.equal(x.sourceBuildProvenanceIndependentlyChecked,false);a.equal(x.sourceToDeployedWasmByteMatchVerified,false);a.equal(x.historicalExactCompilerKnown,false);
});
test('missing source file, malformed or changed WASM bytes never claim deployment match',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'roundclose-build-pins-'));
 try{
 const orig=path.join(__dirname,'..'),p=JSON.parse(fs.readFileSync(path.join(orig,'CONTRACT-BUILD-PINS.json')));
 fs.writeFileSync(path.join(root,'CONTRACT-BUILD-PINS.json'),JSON.stringify(p));
 for(const k of Object.keys(p.sourceInputs)){const f=path.join(root,k);fs.mkdirSync(path.dirname(f),{recursive:true});fs.copyFileSync(path.join(orig,k),f);}
 a.equal(run({base:root}).sourceToDeployedWasmByteMatchVerified,false);a.throws(()=>run({base:root,wasm:true}));
 const dest=path.join(root,p.expectedWasmPath);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,Buffer.from([0,97,115,109,1,0,0,0]));
 a.throws(()=>run({base:root,wasm:true}),/SHA256 mismatch/);
 a.throws(()=>checkWasmBytes(Buffer.from('not-wasm')),/header/);
 fs.appendFileSync(path.join(root,'baseline/src/lib.rs'),' ');a.throws(()=>run({base:root}),/checksum mismatch/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
