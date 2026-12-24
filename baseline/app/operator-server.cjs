'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { blank, sample, inspectDraft, reopenDraft, plannerInput, DRAFT_LIMIT } = require('./operator-model.cjs');
const { OrganizerGateError }=require('./organizer-gate-error.cjs');
const { OrganizerApprovalError }=require('./native-wallet-approval.cjs');
const { nativeTestnetAsset }=require('./organizer-asset.cjs');
const {HANDOFF_LIMIT,publicHandoff,saveHandoff,reopenOrganizer}=require('./organizer-resume.cjs');
const { accounting } = require('./round-accounting.cjs');
const { render } = require('./view.cjs');
const { renderOrganizer, canRenderNativeWallet } = require('./operator-view.cjs');
const { NATIVE_LIVE_ROUTE,createNativeSettlementLiveDesk }=require('./native-settlement-live-desk.cjs');
const { NATIVE_SETTLEMENT_LIMIT }=require('./native-round-read.cjs');
const {NATIVE_RECOVERY_ROUTE,NATIVE_RECOVERY_LIMIT,createNativeOrganizerRecoveryDesk}=require('./native-organizer-recovery-desk.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE,NATIVE_PHASE_REFERENCE_LIMIT,createNativeCurrentRoundDesk}=require('./native-current-round-desk.cjs');

const LIMIT = 16_384;
const WALLET_ASSETS=Object.freeze({
  '/organizer/varial-sdk.js':()=>require.resolve('@stellar/varial-sdk'),
  '/organizer/native-wallet-onboarding.js':()=>path.join(__dirname,'native-wallet-onboarding.js'),
});
const isNativeWalletAsset=route=>Object.hasOwn(WALLET_ASSETS,route);
const chainNames = new Set(['savedDraft','phase','assetIssuer','saltHex','deployHash','fundHash']);
const reopenNames = new Set(['savedDraft']);
const headers = {
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};
const formNames = new Set(Object.keys(sample));
function send(res, status, type, body, script = false, connect = false) {
  res.writeHead(status,{...headers,...((script||connect)?{'Content-Security-Policy':headers['Content-Security-Policy']+(script?"; script-src 'self'":"")+(connect?"; connect-src 'self'":"")}:{}),'Content-Type':type});
  res.end(body);
}
function organizerPage(res, status, model) {
  send(res,status,'text/html; charset=utf-8',renderOrganizer(model),Boolean(model.qaApproval)||canRenderNativeWallet(model),Boolean(model.qaApproval));
}
function readForm(req, names = formNames, limit = LIMIT) {
  return new Promise((ok, fail) => {
    let length = 0; const chunks = [];
    req.on('data', chunk => { length += chunk.length; if (length <= limit) chunks.push(chunk); });
    req.on('error', () => fail(new Error('Unable to read the draft.')));
    req.on('end', () => {
      if (length > limit) return fail(new Error('The draft is too large.'));
      const values = Object.create(null);
      for (const [key, value] of new URLSearchParams(Buffer.concat(chunks).toString('utf8'))) {
        if (!names.has(key) || Object.hasOwn(values, key)) return fail(new Error('Unexpected or repeated draft field.'));
        values[key] = value;
      }
      ok(values);
    });
  });
}

function createOperatorHandler({ integrated = false, executeChain, registerVerifiedReview, readNativeReceipts,nativeSettlement=false,nativeWalletSetup=false,nativeApprovalReadiness,nativeApprovalQa,nativeOrganizerRecovery,participantPublicOrigin } = {}) {
  // Explicit dependency injection for a standalone loopback operator only.
  // Neither normal startup nor the integrated public app enables it.
  const nativeReceiptDesk=!integrated&&typeof readNativeReceipts==='function'?
    require('./native-organizer-reopen.cjs').createNativeOrganizerReopen(readNativeReceipts):null;
  const nativeLiveDesk=integrated&&nativeSettlement===true?createNativeSettlementLiveDesk():null;
  const recovery=integrated&&typeof executeChain==='function'&&nativeOrganizerRecovery?
    createNativeOrganizerRecoveryDesk(nativeOrganizerRecovery):null;
  const currentRound=recovery&&typeof nativeOrganizerRecovery.readCurrentRound==='function'?
    createNativeCurrentRoundDesk({read:nativeOrganizerRecovery.readCurrentRound,fixture:nativeOrganizerRecovery.fixture===true,participantPublicOrigin}):null;
  if(participantPublicOrigin!==undefined&&!currentRound)
    throw new TypeError('Enable the private native current round check before configuring HTTPS participant links.');
  const qa=integrated&&typeof nativeApprovalReadiness==='function'&&nativeApprovalQa?
    require('./native-organizer-approval-qa.cjs').createApprovalQa(nativeApprovalQa):null;
  return async (req, res) => {
    if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(req.headers.host ?? ''))
      return send(res, 421, 'text/plain; charset=utf-8', 'Use the local 127.0.0.1 operator address.');
    let url;
    try { url = new URL(req.url, 'http://' + req.headers.host); }
    catch { return send(res, 400, 'text/plain; charset=utf-8', 'Invalid path.'); }
    if (url.origin !== 'http://' + req.headers.host)
      return send(res, 400, 'text/plain; charset=utf-8', 'Invalid origin.');
    const route = url.pathname;
    const walletEnabled=integrated&&nativeWalletSetup===true&&typeof executeChain==='function'&&
      req.socket.remoteAddress==='127.0.0.1'&&req.headers.host==='127.0.0.1:'+req.socket.localPort;
    const onLoopback=req.socket.remoteAddress==='127.0.0.1'&&req.headers.host==='127.0.0.1:'+req.socket.localPort;
    const qaEnabled=Boolean(qa&&onLoopback);
    const nativeRecoveryEnabled=Boolean(recovery&&onLoopback);
    const nativeCurrentRoundEnabled=Boolean(currentRound&&onLoopback);
    const pageOpts={integrated,nativeWalletSetup:walletEnabled,qaEnabled,nativeRecoveryEnabled,nativeCurrentRoundEnabled};
    const runApprovalRead=integrated&&typeof nativeApprovalReadiness==='function'&&
      req.socket.remoteAddress==='127.0.0.1'&&req.headers.host==='127.0.0.1:'+req.socket.localPort;
    if(['/organizer/native-qa-read','/organizer/native-qa-approval.js','/organizer/native-qa-stellar.js'].includes(route)){
      if(!qaEnabled)return send(res,404,'text/plain; charset=utf-8','No isolated approval check.');
      if(route!=='/organizer/native-qa-read'){
        if(req.method!=='GET')return send(res,405,'text/plain; charset=utf-8','Use the local organizer page.');
        try{return send(res,200,'text/javascript; charset=utf-8',qa.asset(route));}
        catch{return send(res,503,'text/plain; charset=utf-8','Fixture approval dependency not available.');}
      }
      if(req.method!=='POST'||req.headers.origin!==url.origin||req.headers['sec-fetch-site']!=='same-origin'||
         !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??''))
        return send(res,403,'text/plain; charset=utf-8','Use the same-origin isolated approval control.');
      try{
        const {session}=await readForm(req,new Set(['session']),100);
        return send(res,200,'application/json; charset=utf-8',JSON.stringify(await qa.observe(session)));
      }catch{return send(res,422,'application/json; charset=utf-8',JSON.stringify({kind:'qa-read-unavailable'}));}
    }
    if([NATIVE_RECOVERY_ROUTE,NATIVE_CURRENT_ROUND_ROUTE].includes(route)){
      const paired=route===NATIVE_CURRENT_ROUND_ROUTE;
      const desk=paired?(nativeCurrentRoundEnabled?currentRound:null):(nativeRecoveryEnabled?recovery:null);
      if(!desk)return send(res,404,'text/plain; charset=utf-8','This organizer receipt check is unavailable.');
      let result;
      if(req.method==='GET')result=desk.form();
      else if(req.method!=='POST')return send(res,405,'text/plain; charset=utf-8','Use the local receipt recovery form.');
      else{
        if(req.headers.origin!==url.origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
          return send(res,403,'text/plain; charset=utf-8','Use the same-origin receipt recovery form.');
        if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??''))
          return send(res,415,'text/plain; charset=utf-8','Use the local unsigned checkpoint form.');
        try{
          if(paired){
            const {deployReference,fundReference}=await readForm(req,new Set(['deployReference','fundReference']),NATIVE_PHASE_REFERENCE_LIMIT*6+64);
            result=await desk.checkReferences(deployReference,fundReference);
          }else{
            const {checkpoint}=await readForm(req,new Set(['checkpoint']),NATIVE_RECOVERY_LIMIT*3+32);
            result=await desk.check(checkpoint);
          }
        }catch{result=desk.invalid();}
      }
      return send(res,result.status,'text/html; charset=utf-8',result.body);
    }
    if(isNativeWalletAsset(route)){
      if(!walletEnabled||req.method!=='GET')return send(res,404,'text/plain; charset=utf-8','Wallet account selection is not available.');
      try{return send(res,200,'text/javascript; charset=utf-8',fs.readFileSync(WALLET_ASSETS[route]()));}
      catch{return send(res,503,'text/plain; charset=utf-8','The local wallet account dependency is unavailable.');}
    }
    const nativeReceiptEnabled=Boolean(nativeReceiptDesk&&req.socket.remoteAddress==='127.0.0.1');
    const nativeSettlementEnabled=Boolean(nativeLiveDesk&&req.socket.remoteAddress==='127.0.0.1'&&req.headers.host==='127.0.0.1:'+req.socket.localPort);
    if(route===NATIVE_LIVE_ROUTE&&nativeLiveDesk){
      if(!nativeSettlementEnabled)return send(res,421,'text/plain; charset=utf-8','Use the local 127.0.0.1 organizer address.');
      let outcome;
      if(req.method==='GET')outcome=nativeLiveDesk.form();
      else if(req.method!=='POST')return send(res,405,'text/plain; charset=utf-8','Use the local receipt form.');
      else{
        if(req.headers.origin!==url.origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
          return send(res,403,'text/plain; charset=utf-8','Use the same-origin local Testnet receipt form.');
        if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??''))
          return send(res,415,'text/plain; charset=utf-8','Submit a saved receipt packet from the local form.');
        const limit=NATIVE_SETTLEMENT_LIMIT*3+64;
        let values;
        if(Number(req.headers['content-length'])>limit){req.resume();outcome=nativeLiveDesk.invalid();}
        if(!outcome){
          try{values=await readForm(req,new Set(['savedSettlementPacket']),limit);}
          catch{outcome=nativeLiveDesk.invalid();}
        }
        if(!outcome)outcome=await nativeLiveDesk.check(values.savedSettlementPacket);
      }
      return send(res,outcome.status,'text/html; charset=utf-8',outcome.body);
    }
    if (route === '/organizer/native-reopen' && nativeReceiptEnabled) {
      let outcome;
      if (req.method === 'GET') outcome=nativeReceiptDesk.form();
      else if (req.method !== 'POST') return send(res,405,'text/plain; charset=utf-8','Use the local receipt form.');
      else {
        if (req.headers.origin!==url.origin||(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
          return send(res,403,'text/plain; charset=utf-8','Use the same-origin local receipt form.');
        if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??''))
          return send(res,415,'text/plain; charset=utf-8','Submit a saved receipt packet from the local form.');
        let values;
        try {
          values=await readForm(req,new Set(['savedNativeReceipts']),HANDOFF_LIMIT*3+40);
        } catch {
          outcome=nativeReceiptDesk.invalid();
        }
        if(!outcome)outcome=await nativeReceiptDesk.check(values.savedNativeReceipts);
      }
      return send(res,outcome.status,'text/html; charset=utf-8',outcome.body);
    }
    if (req.method === 'GET' && route === '/') {
      res.writeHead(302, { ...headers, Location: '/organizer' }); return res.end();
    }
    if (req.method === 'GET' && ['/style.css', '/operator.css'].includes(route))
      return send(res, 200, 'text/css; charset=utf-8', fs.readFileSync(path.join(__dirname, route.slice(1))));
    if (req.method === 'GET' && route === '/organizer/guide') {
      try {
        return send(res,200,'text/plain; charset=utf-8',fs.readFileSync(path.join(__dirname,'ORGANIZER-TESTNET-PLAN.md')));
      } catch {
        return send(res,404,'text/plain; charset=utf-8','The guide is not available in this local copy. Return to the organizer worksheet for setup help.');
      }
    }
    if (req.method === 'GET' && route === '/organizer') {
      const mode = url.searchParams.get('example') === '1' ? 'example' : '';
      return organizerPage(res, 200, { data: mode ? sample : blank(), mode, ...pageOpts, nativeReceiptEnabled,nativeSettlementEnabled });
    }
    const chainEnabled=typeof executeChain==='function';
    if (req.method === 'POST' && ['/organizer/preview', '/organizer/reopen','/organizer/chain'].includes(route)) {
      if ((req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
          (req.headers.origin && req.headers.origin !== url.origin))
        return send(res, 403, 'text/plain; charset=utf-8', 'Use the local operator form.');
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
        return send(res, 415, 'text/plain; charset=utf-8', 'Submit this draft as a browser form.');
      if (route === '/organizer/chain') {
        if(!chainEnabled)return send(res,403,'text/plain; charset=utf-8','Testnet checks are not enabled in this local preview.');
        let fields,model;
        try{
          fields=await readForm(req,chainNames,DRAFT_LIMIT*3+1024);
          model=reopenDraft(fields.savedDraft);
          if(!model.preview||model.draftError)throw Error();
        }catch{return send(res,400,'text/plain; charset=utf-8','Start from a valid local worksheet draft. Nothing was sent.');}
        const {phase,assetIssuer,saltHex}=fields, deployHash=fields.deployHash||undefined, fundHash=fields.fundHash||undefined;
        const input=plannerInput(model.data),handoff=publicHandoff(fields);
        try{
          const proof={phase,assetIssuer,saltHex,deployHash,fundHash,input:JSON.parse(fields.savedDraft)};
          const result=await executeChain(proof);
          if(phase==='attach'){
            accounting(result);
            const customReviewPath=registerVerifiedReview?.(proof,result);
            return send(res,200,'text/html; charset=utf-8',render(result,{
              verifiedAttachment:true,organizerResume:saveHandoff(input,handoff),organizerSalt:handoff.saltHex,customReviewPath,
            }));
          }
          let readiness,qaApproval;
          if(runApprovalRead&&nativeTestnetAsset(input.fields.asset)&&result?.unsignedEnvelope){
            const e=result.unsignedEnvelope;
            try{
              const verified=await nativeApprovalReadiness({envelope:e,capStroops:result.feePolicy?.capStroops});
              if(verified?.kind!=='native-approval-readiness'||verified.hash!==e.hash||verified.source!==e.source||
                 verified.round!==e.round||verified.phase!==phase||verified.sequence!==e.sequence||
                 verified.feeStroops!==e.feeStroops||verified.network!=='Stellar Testnet'||
                 !Number.isSafeInteger(verified.ledger)||verified.ledger<e.ledger||verified.ledger>=e.expiresBeforeLedger)
                throw Error();
              readiness=verified;
              if(qaEnabled){
                if(phase==='fund'&&result.deployHash!==deployHash)throw Error();
                qaApproval=qa.issue({envelope:e,capStroops:result.feePolicy?.capStroops,readiness,phase,
                  sponsor:model.data.sponsor,saltHex,total:model.preview.total,policy:model.preview.policy});
              }
            }catch(error){
              readiness={kind:'native-approval-read-unavailable',
                message:error instanceof OrganizerApprovalError?error.message:
                  'The fresh organizer account could not be verified. Nothing was sent.'};
            }
          }
          const recoveryCheckpoint=nativeRecoveryEnabled&&nativeTestnetAsset(input.fields.asset)&&
            readiness?.kind!=='native-approval-read-unavailable'?
            recovery.checkpoint({draft:input,saltHex,phase,envelope:result?.unsignedEnvelope}):undefined;
          return organizerPage(res,readiness?.kind==='native-approval-read-unavailable'?422:200,
            {...model,...pageOpts,chainEnabled,nativeSettlementEnabled,handoff,chainResult:result,readiness,qaApproval,recoveryCheckpoint});
        }catch(e){
          // Only checked public-shaped fields survive the response. Raw request data and RPC responses never do.
          const reason=e instanceof OrganizerGateError?e.message:'The exact Testnet evidence could not be verified. Review the current draft and receipts, then retry. Nothing was sent.';
          return organizerPage(res,422,{...model,...pageOpts,chainEnabled,nativeSettlementEnabled,handoff,chainError:reason});
        }
      }
      if (route === '/organizer/reopen') {
        let model;
        try {
          // URL encoding can use three ASCII bytes per original byte.
          const values = await readForm(req, reopenNames, HANDOFF_LIMIT * 3 + 20);
          model = reopenOrganizer(values.savedDraft);
        } catch {
          model = { data: blank(), draftError: 'The saved draft could not be read. Paste it again in the local form.' };
        }
        return organizerPage(res, model.preview ? 200 : model.draftError ? 400 : 422, { ...model, ...pageOpts, chainEnabled,nativeSettlementEnabled });
      }
      try {
        const model = inspectDraft(await readForm(req));
        return organizerPage(res, model.preview ? 200 : 422, { ...model, ...pageOpts, chainEnabled,nativeSettlementEnabled });
      } catch (e) {
        return send(res, 400, 'text/plain; charset=utf-8', 'Draft could not be read. Paste it again in the local form.');
      }
    }
    return send(res, 404, 'text/plain; charset=utf-8', 'Not found. Open /organizer to plan a draft.');
  };
}
function createOperatorServer({readNativeReceipts}={}) {
  return http.createServer(createOperatorHandler({readNativeReceipts}));
}
if (require.main === module) {
  const port = Number(process.env.ROUND_OPERATOR_PORT || '4315');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use a local port from 1024 to 65535.');
  createOperatorServer().listen(port, '127.0.0.1', () => console.log('RoundClose organizer: http://127.0.0.1:' + port + '/organizer'));
}
module.exports = { createOperatorServer, createOperatorHandler, isNativeWalletAsset };
