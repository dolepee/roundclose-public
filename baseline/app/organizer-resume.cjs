'use strict';

const {StrKey}=require('@stellar/stellar-sdk');
const {blank,plannerInput,reopenDraft,draftCredentialFields,DRAFT_LIMIT}=require('./operator-model.cjs');
const SCHEMA='roundclose/organizer-handoff/v1';
const HANDOFF_LIMIT=DRAFT_LIMIT+1024;
const fields=['phase','assetIssuer','saltHex','deployHash','fundHash'];
const phases=new Set(['deploy','fund','attach']);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
const invalid=()=>({data:blank(),draftError:'Paste the saved draft or local organizer handoff from this worksheet. Do not paste a wallet request, signature or secret key.'});
function publicHandoff(values={}){
 return {
  phase:phases.has(values.phase)?values.phase:'deploy',
  assetIssuer:typeof values.assetIssuer==='string'&&StrKey.isValidEd25519PublicKey(values.assetIssuer)?values.assetIssuer:'',
  saltHex:hash(values.saltHex)?values.saltHex:'',
  deployHash:hash(values.deployHash)?values.deployHash:'',
  fundHash:hash(values.fundHash)?values.fundHash:'',
 };
}
function saveHandoff(input,values){
 const state=publicHandoff(values);
 if(!input||input.provenance!=='entered-draft'||draftCredentialFields(input.fields).length||!(state.phase!=='deploy'||fields.slice(1).some(k=>state[k])))return null;
 const result=JSON.stringify({schema:SCHEMA,draft:input,handoff:state},null,2);
 return Buffer.byteLength(result,'utf8')<=HANDOFF_LIMIT?result:null;
}
function reopenOrganizer(raw){
 if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>HANDOFF_LIMIT)return invalid();
 let packet;
 try{packet=JSON.parse(raw);}catch{return reopenDraft(raw);}
 if(packet?.schema!==SCHEMA)return reopenDraft(raw);
 if(!exact(packet,['schema','draft','handoff'])||!exact(packet.handoff,fields))return invalid();
 const handoff=publicHandoff(packet.handoff);
 if(fields.some(k=>handoff[k]!==packet.handoff[k]))return invalid();
 // Validate decoded draft fields on the same path as a legacy saved draft.
 const reopened=reopenDraft(JSON.stringify(packet.draft));
 if(!reopened.preview||reopened.draftError||plannerInput(reopened.data)?.provenance!=='entered-draft')return invalid();
 return {...reopened,handoff,mode:'handoff-reopened'};
}
module.exports={HANDOFF_LIMIT,publicHandoff,saveHandoff,reopenOrganizer,hash};
