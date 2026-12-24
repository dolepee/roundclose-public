'use strict';
// Private local durable once-only intent journal. No signed XDR is written.
// Marker creation is O_EXCL, fsync before any external dispatch. The file
// store is a trusted owner-only service directory, not a public input.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const H=/^[a-f0-9]{64}$/,sha=v=>createHash('sha256').update(v).digest('hex'),fail=m=>{throw Error(m)};
const max=128000, F=fs.constants;
function createJournal(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir))fail('Private absolute journal directory required.');
 const st=fs.lstatSync(dir);
 if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077)!==0||(typeof process.getuid==='function'&&st.uid!==process.getuid()))fail('Journal must be owner-only.');
 const safe=(id,suffix)=>{
  if(!H.test(id)||!['quote','sign','signed','dispatch','response','failure'].includes(suffix))fail('Invalid journal key.');
  return path.join(dir,id+'.'+suffix+'.json');
 };
 function write(id,suffix,value){
  const content=JSON.stringify(value);
  if(!content||Buffer.byteLength(content)>max||/signedTxXdr|signedXdr|seedPhrase|secretKey/.test(content))fail('No signed or secret material in journal.');
  const encoded=JSON.stringify({value,sha256:sha(content)});
  if(fs.readdirSync(dir).length>=20000)fail('Private journal storage limit reached. Recover existing hashes; no new write.');
  const f=safe(id,suffix);let fd;
  try{fd=fs.openSync(f,F.O_WRONLY|F.O_CREAT|F.O_EXCL|(F.O_NOFOLLOW||0),0o600);}
  catch(e){if(e.code==='EEXIST')fail('This exact action already has an immutable journal marker. Recover the original hash.');throw e;}
  try{fs.writeFileSync(fd,encoded,{encoding:'utf8'});fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const parent=fs.openSync(dir,F.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
 }
 function read(id,suffix,required=true){
  const f=safe(id,suffix);let fd;try{fd=fs.openSync(f,F.O_RDONLY|(F.O_NOFOLLOW||0));}
  catch(e){if(e.code==='ENOENT'&&!required)return null;throw e;}
  try{
   const st=fs.fstatSync(fd);if(!st.isFile()||st.size>max+256||(st.mode&0o077)!==0)fail('Journal marker invalid.');
   const x=JSON.parse(fs.readFileSync(fd,'utf8'));
   if(!x?.value||!H.test(x.sha256)||sha(JSON.stringify(x.value))!==x.sha256)fail('Journal marker corrupted. Recover manually; do not resend.');
   return x.value;
  }finally{fs.closeSync(fd);}
 }
 function semantic(raw){
  if(typeof raw?.terms?.semantic!=='string'||raw.terms.semantic.length>150||!H.test(raw.hash??''))fail('Invalid action identity.');
  return sha(raw.terms.semantic);
 }
 function chain(raw){
  const first=read(semantic(raw),'dispatch',false);if(!first)return [];
  const records=[first],seen=new Set();
  while(true){
   const previous=records.at(-1);
   if(!H.test(previous.hash??'')||seen.has(previous.hash)||previous.semantic!==raw.terms.semantic||records.length>8)fail('Journal lineage invalid.');
   seen.add(previous.hash);
   const next=read(sha(semantic(raw)+':'+previous.hash),'dispatch',false);
   if(!next)return records;
   if(next.predecessor!==previous.hash||!read(previous.hash,'failure',false))fail('Successor lineage or verified failure missing.');
   records.push(next);
  }
 }
 function recordFailure(raw,proof){
  if(proof?.status!=='receipt-failed'||proof.hash!==raw.hash||!Number.isSafeInteger(proof.ledger)||!H.test(proof.resultDigest??'')||!H.test(proof.metaDigest??''))fail('Exact failure proof required.');
  const old=read(raw.hash,'failure',false);
  if(old){if(JSON.stringify(old)!==JSON.stringify(proof))fail('Original failure evidence changed.');return old;}
  try{write(raw.hash,'failure',proof);}
  catch(e){const now=read(raw.hash,'failure',false);if(!now||JSON.stringify(now)!==JSON.stringify(proof))throw e;}
  return proof;
 }
 return Object.freeze({
  quote:raw=>write(raw.hash,'quote',raw), get:id=>{const raw=read(id,'quote');if(raw.hash!==id)fail('Wrong original hash.');return raw;},
  markSign:(raw,head)=>write(raw.hash,'sign',{hash:raw.hash,head}),
  sign:raw=>read(raw.hash,'sign'),
  markSigned:(raw,head)=>write(raw.hash,'signed',{hash:raw.hash,head}), signed:raw=>read(raw.hash,'signed'),
  sent:raw=>chain(raw).at(-1)??null, lineage:chain, failure:raw=>read(raw.hash,'failure',false), recordFailure,
  markDispatch:raw=>{
   const history=chain(raw),previous=history.at(-1),predecessor=raw.predecessor??null;
   if(previous?previous.hash!==predecessor||history.length>=8||!read(previous.hash,'failure',false):predecessor!==null)
    fail('Original action already reserved; recover same hash only.');
   write(predecessor?sha(semantic(raw)+':'+predecessor):semantic(raw),'dispatch',{hash:raw.hash,semantic:raw.terms.semantic,predecessor});
  },
  markResponse:(raw,status)=>write(raw.hash,'response',{hash:raw.hash,status}),
  response:raw=>read(raw.hash,'response',false)
 });
}
module.exports={createJournal};
