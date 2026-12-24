'use strict';
// Local evidence checksum verifier, no network, wallet, signing, or contract deployment.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const EXPECTED='23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2';
const ARTIFACT='baseline/target/wasm32v1-none/release/roundclose_bounded.wasm';
const REQUIRED=Object.freeze(['baseline/src/lib.rs','baseline/src/math.rs','baseline/Cargo.toml','baseline/Cargo.lock','baseline/native-harness/Cargo.toml','baseline/native-harness/Cargo.lock','baseline/native-harness/tests/native_xlm.rs','baseline/native-harness/tests/payout.rs','baseline/tests/math.rs','baseline/app/organizer-testnet-identity.cjs','evidence/ordinary-xdr/storage-observed.json']);
const root=path.resolve(__dirname,'..');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function ordinaryBytes(base,rel){
 const file=path.join(fs.realpathSync(base),rel);let st;
 try{st=fs.lstatSync(file);}catch{throw Error('Required local source/artifact unavailable: '+rel);}
 if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('Expected regular local source/artifact: '+rel);
 return fs.readFileSync(file);
}
function verifySource(base=root){
 const p=JSON.parse(ordinaryBytes(base,'CONTRACT-BUILD-PINS.json'));
 if(p.schema!=='roundclose/contract-reproduction-pins/v1'||p.expectedWasmPath!==ARTIFACT||p.expectedWasmSha256!==EXPECTED||p.sorobanSdk!=='25.1.0'||p.target!=='wasm32v1-none'||p.rustMinimumDocumented!=='1.96.0'||p.historicalExactCompilerKnown!==false||p.verificationAtExport?.sourceToDeployedWasmByteMatchVerified!==false)throw Error('Recorded contract pins invalid');
 if(JSON.stringify(Object.keys(p.sourceInputs).sort())!==JSON.stringify([...REQUIRED].sort()))throw Error('Contract source input list mismatch');
 for(const k of REQUIRED)if(!/^[0-9a-f]{64}$/.test(p.sourceInputs[k])||sha(ordinaryBytes(base,k))!==p.sourceInputs[k])throw Error('Contract source checksum mismatch: '+k);
 const code=ordinaryBytes(base,'baseline/app/organizer-testnet-identity.cjs').toString('utf8');
 const storage=JSON.parse(ordinaryBytes(base,'evidence/ordinary-xdr/storage-observed.json'));
 if(!code.includes("const TESTED_WASM='"+EXPECTED+"'")||storage.wasmHash!==EXPECTED)throw Error('Expected observed Testnet code hash mismatch');
 return {sourceInputsVerified:true,sourceInputCount:REQUIRED.length,expectedWasmSha256:EXPECTED,expectedWasmPath:ARTIFACT,historicalExactCompilerKnown:false,sourceToDeployedWasmByteMatchVerified:false,sourceBuildProvenanceIndependentlyChecked:false,localWasmCompared:false,localWasmMatchesObservedCodeHash:null};
}
function checkWasmBytes(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<8||!bytes.subarray(0,8).equals(Buffer.from([0,97,115,109,1,0,0,0])))throw Error('Local artifact is not a valid WASM-format header');
 const actual=sha(bytes);if(actual!==EXPECTED)throw Error('Local WASM SHA256 mismatch; actual '+actual+', expected '+EXPECTED);
 return actual;
}
function run({base=root,wasm=false}={}){
 const out=verifySource(base);
 if(wasm){out.localWasmSha256=checkWasmBytes(ordinaryBytes(base,ARTIFACT));out.localWasmCompared=true;out.localWasmMatchesObservedCodeHash=true;}
 return out;
}
if(require.main===module){
 try{
 const args=process.argv.slice(2);if(args.length>1||(args.length&&args[0]!=='--wasm'))throw Error('Use no args for source checks, or --wasm for exact built artifact');
 console.log(JSON.stringify(run({wasm:args[0]==='--wasm'}),null,2));
 }catch(e){console.error(JSON.stringify({status:'STOP',sourceToDeployedWasmByteMatchVerified:false,reason:e.message}));process.exitCode=1;}
}
module.exports={verifySource,checkWasmBytes,run};
