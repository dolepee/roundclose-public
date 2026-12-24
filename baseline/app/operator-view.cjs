'use strict';
const { Networks } = require('@stellar/stellar-sdk');
const { tokens, plannerInput } = require('./operator-model.cjs');
const { navigation } = require('./navigation.cjs');
const { NATIVE_TESTNET_SAC, nativeTestnetAsset } = require('./organizer-asset.cjs');
const {HANDOFF_LIMIT,publicHandoff,saveHandoff,hash}=require('./organizer-resume.cjs');
const {NATIVE_RECOVERY_ROUTE}=require('./native-organizer-recovery-desk.cjs');
const {NATIVE_CURRENT_ROUND_ROUTE}=require('./native-current-round-desk.cjs');

const escape = v => String(v).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const fields = {
  title: ['Round name', 'text'],
  asset: ['Seven-decimal test token contract', 'text'],
  sponsor: ['Organizer address', 'text'],
  cap: ['Maximum per recipient', 'decimal'],
  now: ['Planning ledger', 'numeric'],
  decision: ['Decision cutoff ledger', 'numeric'],
  claim: ['Claim cutoff ledger', 'numeric'],
  reviewer1: ['Reviewer 1 address', 'text'],
  reviewer2: ['Reviewer 2 address', 'text'],
  reviewer3: ['Reviewer 3 address', 'text'],
};

function input(key, value, errors) {
  const [name, mode] = fields[key];
  const messages = errors.filter(x => x.field === key);
  return '<label for="' + key + '">' + name +
    '<input id="' + key + '" name="' + key + '" inputmode="' + mode +
    '" required maxlength="' + (key === 'title' ? 80 : mode === 'text' ? 56 : 24) +
    '" autocomplete="off" spellcheck="false" value="' + escape(value) + '"' +
    (messages.length ? ' aria-invalid="true" aria-describedby="' + key + '-errors"' : '') + '>' +
    (messages.length ? '<span class="field-error" id="' + key + '-errors">' +
      messages.map(x => escape(x.message)).join(' ') + '</span>' : '') + '</label>';
}
function renderResumeCopy(resume){
  return resume?'<details open><summary>Save this organizer handoff</summary><label for="organizer-handoff">Copy the handoff JSON and keep it private. Reopen it from this worksheet whenever you return. The saved hashes are references, not proof; checks will run again only if you submit a Testnet phase.</label><textarea id="organizer-handoff" readonly rows="6" spellcheck="false">'+escape(resume)+'</textarea></details>':'';
}
function renderApprovalReadiness(readiness,qaEnabled){
  if(!readiness)return '';
  if(readiness.kind==='native-approval-read-unavailable')return '<section id="organizer-approval-readiness" class="op-notice" aria-labelledby="approval-readiness-title"><h4 id="approval-readiness-title">Organizer sequence not verified</h4><p role="alert">'+escape(readiness.message)+'</p><p>This preview is unavailable. Check the same phase again. No wallet prompt was opened.</p></section>';
  return '<section id="organizer-approval-readiness" class="op-notice" aria-labelledby="approval-readiness-title"><h4 id="approval-readiness-title">Organizer sequence checked</h4><p role="status">'+(qaEnabled?'Synthetic Testnet fixture':'Official Testnet read')+' at ledger '+escape(readiness.ledger)+'. The exact prepared request uses sequence '+escape(readiness.sequence)+'.</p>'+
   '<p>This is a read-only check for this preview, not approval, a submitted transaction, or a wallet ownership check. It must be refreshed before any later signing.</p></section>';
}
function renderChain(input, result, chainError, remembered, readiness, qaEnabled, qaApproval, recoveryCheckpoint) {
  const native=nativeTestnetAsset(input.fields.asset);
  const state=publicHandoff(remembered), resume=saveHandoff(input,state);
  const f = (id, label, max, required = false) => '<label for="'+id+'">'+label+'</label><input id="'+id+'" name="'+id+'" maxlength="'+max+'" autocomplete="off" spellcheck="false" value="'+escape(state[id])+'"'+(required?' required':'')+'>';
  const step=(key,label)=>'<option value="'+key+'"'+(state.phase===key?' selected':'')+'>'+label+'</option>';
  const checkedDeploy=result?.phase==='fund'&&hash(result.deployHash)?result.deployHash:'';
  return '<section id="testnet-handoff" class="op-notice" aria-labelledby="testnet-heading"><h3 id="testnet-heading">Testnet organizer handoff</h3>'+
   (native?'<p>Native Testnet XLM requires no issuer or trustline. These two checks prepare unsigned envelopes only. Use it for inspection and cancellation only. Do not submit native funding here: funded-board attachment, payouts and close are not available for this mode.</p>':'<p>Start with a deploy plan, verify the confirmed deployment before planning funding, and attach only after both receipts reconcile.</p>')+
   '<p>'+(qaEnabled?'This check uses simulated Testnet evidence and does not connect a real wallet.':'This reads Testnet. It never connects a wallet, signs, sends or authorizes a payment.')+' <a href="#testnet-setup">Read prerequisites or skip Testnet checks</a>.</p>'+
   (chainError ? '<p class="op-note" role="alert">'+escape(chainError)+'</p>' : '')+
   (result&&readiness?.kind!=='native-approval-read-unavailable' ? '<p role="status">Unsigned '+escape(result.phase)+' operation checked '+(qaEnabled?'in the synthetic fixture':'on Testnet')+'. Nothing was sent.</p>'+
    (state.saltHex?'<p>Exact deploy salt: <code>'+escape(state.saltHex)+'</code>. Keep this and the same draft throughout.</p>':'')+
    (checkedDeploy?(qaEnabled?'<p>Checked simulated deployment reference: <code>'+escape(checkedDeploy)+'</code>. It is not a live receipt.</p>':
     '<p>Checked deployment receipt: <a href="https://horizon-testnet.stellar.org/transactions/'+escape(checkedDeploy)+'"><code>'+escape(checkedDeploy)+'</code></a>. Funding has only been simulated.</p>'):'')+
    '<p class="op-note">'+(native?
     (qaEnabled?'Only the isolated approval control below can exercise a simulated signature. This preview cannot submit.':
      result.phase==='deploy'?'Step 2 is available only for an independently authorized and confirmed deployment of this exact draft. Do not sign or submit this preview.':'End of native unsigned preparation. Nothing was funded.'):
     (result.phase==='deploy'?'After a separate confirmed deployment, paste its transaction hash and select step 2.':'After a separate confirmed funding transaction, paste its hash and select step 3 to verify both receipts.'))+'</p>'+
    (result.feePolicy ? '<p>Projected network fee: '+escape(result.feePolicy.estimateXlm)+' test XLM. This phase caps the estimate at '+escape(result.feePolicy.capXlm)+' test XLM. This is not payment approval.</p>' : '')+
    (result.unsignedEnvelope?renderEnvelope(result.unsignedEnvelope,result.feePolicy,qaEnabled):
     '<label for="operation-plan">Copy unsigned operation and exact checked terms</label><textarea readonly id="operation-plan" rows="8">'+escape(JSON.stringify(result,null,2))+'</textarea>') : '')+
   renderApprovalReadiness(readiness,qaEnabled)+
   (recoveryCheckpoint?'<details class="op-notice"><summary>Save the unsigned receipt recovery checkpoint</summary><label for="native-recovery-checkpoint">Keep a private copy if you need to look up this exact original hash later. A checkpoint does not prove submission.</label><textarea id="native-recovery-checkpoint" readonly rows="6" spellcheck="false">'+escape(recoveryCheckpoint)+'</textarea><p><a href="'+NATIVE_RECOVERY_ROUTE+'">Open read-only receipt recovery</a>.</p></details>':'')+
   (qaApproval?require('./native-organizer-approval-control.cjs').renderOrganizerApprovalControl(qaApproval.envelope,{session:qaApproval}):'')+
   '<form method="post" action="/organizer/chain#testnet-handoff" class="op-form op-chain-form">'+
   '<textarea name="savedDraft" hidden>'+escape(JSON.stringify(input))+'</textarea>'+
   '<label for="handoffPhase">Choose one phase</label><select name="phase" id="handoffPhase">'+
   step('deploy','1. Check unsigned deployment')+step('fund','2. Verify deployment and check unsigned funding')+
   (native?'':step('attach','3. Verify both receipts and open funded board'))+'</select>'+
   (native?'':f('assetIssuer','Testnet RCUSD issuer public G address',56,true))+f('saltHex','Exact deploy salt, 64 lowercase hexadecimal characters',64,true)+
   f('deployHash',native?'Deployment transaction hash (required for step 2)':'Deployment transaction hash (required for steps 2 and 3)',64)+
   (native?'':f('fundHash','Funding transaction hash (required for step 3)',64))+
   '<button type="submit">Check selected phase</button></form>'+
   renderResumeCopy(resume)+
   '</section>';
}
function renderEnvelope(e,fee,qaEnabled){
  const fund=e.phase==='fund',native=nativeTestnetAsset(e.asset),amount=escape(tokens(BigInt(e.poolBaseUnits)));
  const action=native?
   (fund?'Funding preview only: simulated transfer of '+amount+' test XLM into this round.':
    'Deployment preview only: proposed pool of '+amount+' test XLM. Deploying does not transfer pool funds or pay grants.'):
   (fund?'Fund this exact round with '+amount+' test RCUSD.':
    'Deploy this exact round with a '+amount+' test RCUSD funding plan. This deployment moves no RCUSD.');
  return '<section id="organizer-unsigned-envelope" class="op-notice"><h4>Full unsigned Stellar Testnet transaction</h4>'+
   '<p><strong>'+action+'</strong></p>'+
   '<p>Organizer source <code>'+escape(e.source)+'</code> · Round <code>'+escape(e.round)+'</code>.</p>'+
   '<p>Exact test asset <code>'+escape(e.asset)+'</code>'+
   (native?' · Native XLM has no issuer.':' · Issuer <code>'+escape(e.issuer)+'</code>.')+'</p>'+
   '<p>Checked fee: '+escape(fee.estimateXlm)+' test XLM. Expires at '+escape(e.expires)+' or before ledger '+escape(e.expiresBeforeLedger)+', whichever is earlier.</p>'+
   (fund?'':'<p>Constructor policy digest <code>'+escape(e.policyDigest)+'</code>.</p>')+
   (native?(qaEnabled?'<p>This is a synthetic unsigned envelope. Review it only in the isolated test control. No fee was charged and it cannot be sent here.</p>':'<p>The preview did not charge a fee. A submitted transaction can incur a network charge up to the quoted fee. Inspect only in a trusted Testnet wallet, then choose Reject or Cancel. <strong>Do not sign or submit.</strong> If this preview expires, run the check again.</p>'):
    '<p>This app did not sign or send anything. Use only a trusted Testnet wallet tool that can show the exact action, source, fee and terms; do not use a transfer field or a Mainnet wallet. If the envelope expires or a submitted hash is unclear, recheck the current draft and original hash before preparing another.</p>')+
   '<label for="organizer-envelope-xdr">Copy this full unsigned envelope (XDR)</label>'+
   '<textarea readonly id="organizer-envelope-xdr" rows="6" spellcheck="false">'+escape(e.xdr)+'</textarea>'+
   '<p>Prepared transaction hash <code>'+escape(e.hash)+'</code>.</p></section>';
}
function renderPreview(p, data, options) {
  const input = plannerInput(data);
  const line = (label, value, note) => '<div><dt>' + label + '</dt><dd>' + tokens(value) +
    '<small>' + note + '</small></dd></div>';
  const rows = p.grants.map(g => {
    const hold = g.lane === 'hold';
    const additional = g.bonus > 0n ? '+' + tokens(g.bonus) : '0';
    return '<li><div><strong>' + escape(g.name) + '</strong><code>' + escape(g.address) + '</code></div>' +
      '<span class="' + (hold ? 'is-held' : 'is-queued') + '">' + (hold ? 'Held in plan' : 'Queued in plan') +
      '</span><span><small>Base allocation</small>' + tokens(g.amount) +
      '</span><span><small>Bonus if rejected</small>' + additional + '</span></li>';
  }).join('');
  return '<section class="operator-preview" aria-labelledby="preview-heading" id="preview"><h2 id="preview-heading">' +
    escape(p.title) + '</h2><p class="op-muted">Draft preview only. The funding total would be <strong>' +
    tokens(p.total) + '</strong> test token units. No transaction was built, signed or submitted.</p><dl class="op-lanes">' +
    line('Queued', p.queued, 'Cleared awards could be claimed after funding, subject to recipient eligibility.') +
    line('Held', p.held, 'This one allocation waits for a decision after funding.') +
    line('Paid', p.paid, 'No payment evidence in a draft.') + '</dl>' +
    '<h3>Who gets what</h3><ul class="op-rows" aria-label="Grant allocations">' + rows + '</ul>' +
    '<div class="op-outcomes"><p><strong>If approved:</strong> the held amount would go to its original recipient.</p>' +
    '<p><strong>If rejected:</strong> capped bonuses shown above would become claimable by cleared recipients. With no decision, the organizer’s address is the fixed refund destination after expiry.</p></div>' +
    '<details><summary>Inspect draft policy JSON</summary><label for="policy">Copy only if you need to inspect the proposed immutable terms. The JSON is not a transaction.</label>' +
    '<textarea id="policy" readonly rows="10" spellcheck="false">' + escape(JSON.stringify(p.policy, null, 2)) +
    '</textarea></details><details><summary>Copy saved draft JSON</summary><label for="planner-input">' +
    (input.provenance === 'fictional-example' ? 'Fictional example. It cannot be funded.' :
      'User-entered draft, not verified Testnet data. This JSON includes recipient labels. Keep it private.') +
    '</label><p class="op-note">Save a private copy of this JSON. Use Reopen saved draft to resume later.</p>' +
    '<textarea id="planner-input" readonly rows="10" spellcheck="false">' +
    escape(JSON.stringify(input, null, 2)) + '</textarea></details>' +
    (input.provenance !== 'entered-draft' ? '' : options.chainEnabled
      ? renderChain(input, options.chainResult, options.chainError, options.handoff, options.readiness, options.qaEnabled, options.qaApproval, options.recoveryCheckpoint)
      : renderResumeCopy(saveHandoff(input,options.handoff))) + '</section>';
}
function renderReopen(draftError) {
  return '<details class="op-reopen"' + (draftError ? ' open' : '') + '><summary>Reopen saved draft or organizer handoff</summary>' +
    '<p id="reopen-help">Paste saved draft or organizer handoff JSON. This restores the draft and any public handoff fields, not previous verification. Nothing is stored or sent to Stellar.</p>' +
    (draftError ? '<p class="op-note" id="reopen-error" role="alert">' + escape(draftError) + '</p>' : '') +
    '<form method="post" action="/organizer/reopen#draft-result" class="op-form">' +
    '<label for="savedDraft">Saved draft or organizer handoff JSON</label><textarea id="savedDraft" name="savedDraft" rows="5" required' +
    ' maxlength="' + HANDOFF_LIMIT + '" autocomplete="off" spellcheck="false" aria-describedby="reopen-help' +
    (draftError ? ' reopen-error" aria-invalid="true' : '') + '"></textarea><button type="submit">Reopen draft</button></form></details>';
}
const canRenderNativeWallet=({data,mode,nativeWalletSetup})=>
  nativeWalletSetup===true&&mode!=='example'&&(!data.asset||nativeTestnetAsset(data.asset));
function renderOrganizer({ data, errors = [], preview = null, mode = '', draftError = '', integrated = false, chainEnabled = false, nativeReceiptEnabled = false,nativeSettlementEnabled = false, nativeWalletSetup = false, handoff, chainResult, chainError, readiness,qaEnabled=false,qaApproval,nativeRecoveryEnabled=false,nativeCurrentRoundEnabled=false,recoveryCheckpoint }) {
  const field = k => input(k, data[k], errors);
  const importErrors = errors.some(x => x.field === 'csv');
  const walletSetup=canRenderNativeWallet({data,mode,nativeWalletSetup});
  const walletScripts=walletSetup?'<script defer src="/organizer/varial-sdk.js"></script>'+
    '<script defer src="/organizer/native-wallet-onboarding.js"></script>':'';
  const qaScripts=qaApproval?'<script defer src="/organizer/native-qa-stellar.js"></script><script defer src="/organizer/native-qa-approval.js"></script>':'';
  const walletPanel=walletSetup?'<section class="op-wallet-panel" aria-labelledby="native-wallet-title" data-native-wallet-setup'+
    ' data-native-asset="'+escape(NATIVE_TESTNET_SAC)+'" data-testnet-passphrase="'+escape(Networks.TESTNET)+'">'+
    '<h2 id="native-wallet-title">Set up a native Testnet organizer</h2>'+
    '<p>In Varial, choose a disposable account and Stellar Testnet. This step can copy its public address into this draft. It does not ask for a key, signature or transaction.</p>'+
    '<button type="button" aria-describedby="native-wallet-status" disabled>Use my Varial Testnet account</button>'+
    '<p id="native-wallet-status" class="op-note" role="status" aria-live="polite">Prefer manual setup? Enter the organizer and asset in the worksheet below.</p>'+
    '<noscript><p>Enable JavaScript for the wallet account check, or enter the public address manually.</p></noscript></section>':'';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
   '<title>Prepare a grant round | RoundClose</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/operator.css">' + walletScripts + qaScripts + '</head>' +
   '<body class="operator"><a class="op-skip" href="#main">Skip to setup</a><header class="round-app-header">' +
   '<a class="brand" href="' + (integrated ? '/' : '/organizer') + '"><span class="mark" aria-hidden="true">R</span>RoundClose</a>' + (integrated ? navigation('organizer') : '') + '<span class="network">Local draft only</span></header>' +
   '<main id="main"><h1>Prepare a grant round</h1><p class="lead">Import an award list, mark the one grant that needs review, and see what can move without waiting for that decision.</p>' +
   (qaEnabled?'<p class="op-notice">Isolated QA. Ledger checks and wallet results are simulated. No transaction can be submitted.</p>':'')+
   '<div class="op-notice"><p>This is a planning worksheet for a seven-decimal test token. It checks the terms you enter, not the current ledger, balances, trustlines or wallet ownership.</p>' +
   '<a href="/organizer?example=1">Load fictional round</a></div>' +
   (nativeSettlementEnabled?'<p class="op-notice"><a href="/organizer/native-live-settlement">Check live Testnet settlement receipts</a>. Read-only verification of a saved native XLM settlement packet. This is not the payout board.</p>':'') +
   (nativeRecoveryEnabled?'<p class="op-notice"><a href="'+NATIVE_RECOVERY_ROUTE+'">Recover an original organizer receipt</a>. Checks a saved native XLM deploy or fund checkpoint without submitting a transaction.</p>':'')+
   (nativeCurrentRoundEnabled?'<p class="op-notice"><a href="'+NATIVE_CURRENT_ROUND_ROUTE+'">Verify the current funded round</a>. Checks both saved receipt references and the current native Testnet state.</p>':'')+
   (nativeReceiptEnabled?'<p class="op-notice"><a href="/organizer/native-reopen">Check saved native Testnet XLM receipts</a>. Local read-only inspection. This is not the payout board.</p>':'') +
   '<details id="testnet-setup" class="op-notice"><summary>Optional Testnet checks: prerequisites and how to stop</summary>'+
   '<p>To keep this draft only, use Preview draft and Reopen. The worksheet does not read Stellar until you submit a Testnet phase. To turn the feature off at its source, stop the local server and restart it without the two Testnet enable settings in the organizer guide. It is off by default.</p>'+
   '<p>For live checks, arrange a preissued <strong>test-only RCUSD</strong> token and the exact issuer. The organizer needs an authorized trustline with the full draft total and spendable test XLM for fees. Every recipient needs an authorized RCUSD trustline with room for its largest possible award. Three separate reviewer accounts need test XLM. A Testnet XLM faucet does not supply RCUSD.</p>'+
   '<p>Alternatively, use the native Testnet XLM asset contract <code>'+escape(NATIVE_TESTNET_SAC)+'</code> for unsigned deploy and funding preparation only. No issuer or trustlines are needed. The organizer needs the XLM pool and both fee budgets in addition to account reserves. Every participant must have an active Testnet account. Funded-board attachment is not available in this mode.</p>'+
   '<p>Generate one 32-byte deploy salt before the first check and keep it with the draft. If a deployment or funding check provides a full unsigned Testnet envelope, copy it only to a trusted Testnet inspection view, not a transfer form or Mainnet wallet. Check the exact action, source, fee and expiry; stop if the tool cannot show them. An operation-only result is not a complete transaction. A preview is not confirmation of deployment or funding. '+(walletSetup?'The account helper can read the wallet’s public address. This app never signs or sends.':'This app never connects a wallet, signs or sends.')+'</p>'+
   '<p>The Payout board link always opens the default board. Only the last step opens a checked custom board; save the organizer handoff to reopen and verify it later.</p>'+
   '<a href="/organizer/guide">Read the full Testnet handoff guide (plain text)</a></details>' +
   (mode === 'example' ? '<p class="op-note" role="status">Fictional data loaded. These addresses are examples only. Preview the draft to see how the funding would split.</p>' : '') +
   '<div id="draft-result">' + renderReopen(draftError) +
   (mode === 'reopened' ? '<p class="op-note" role="status">Draft reopened. These are proposed allocations, not payments or a live round.</p>' : '') +
   (mode === 'handoff-reopened' ? '<p class="op-note" role="status">Organizer handoff reopened. Public fields were restored. Prior checks were not restored and nothing was sent to Testnet.</p>' : '') +
   (errors.length ? '<div class="op-errors" id="errors" role="alert"><h2>Fix these items before previewing</h2><ul>' +
     errors.map(x => '<li><a href="#' + escape(x.field) + '">' + escape(x.message) + '</a></li>').join('') +
     '</ul></div>' : '') +
   (preview ? renderPreview(preview, data, {chainEnabled,handoff,chainResult,chainError,readiness,qaEnabled,qaApproval,recoveryCheckpoint}) : '') + '</div>' +
   '<form method="post" action="/organizer/preview' + (preview ? '#preview' : '') + '" id="organizer-worksheet" class="op-form" novalidate>' + walletPanel +
   '<fieldset><legend>Round terms</legend><div class="op-grid">' +
   ['title', 'asset', 'sponsor', 'cap', 'now', 'decision', 'claim'].map(field).join('') +
   '</div><p class="op-note">Use a planning ledger to order the cutoffs. Confirm actual limits and token decimals on Testnet before funding.</p></fieldset>' +
   '<fieldset><legend>Three reviewers</legend><p class="op-note">Use separate accounts. Two matching votes decide the held grant.</p><div class="op-grid">' +
   ['reviewer1','reviewer2','reviewer3'].map(field).join('') + '</div></fieldset>' +
   '<fieldset><legend>Grant import</legend><label for="csv">Paste CSV rows</label><p id="csv-help" class="op-note">' +
   'Use <code>name,address,amount,lane</code> as the header. Use <code>hold</code> for one row and <code>clear</code> for the rest. Lane order is preserved for rounding ties.</p>' +
   '<textarea name="csv" id="csv" rows="8" maxlength="8192" required aria-describedby="csv-help" spellcheck="false"' +
   (importErrors ? ' aria-invalid="true"' : '') + '>' + escape(data.csv) + '</textarea></fieldset>' +
   '<button type="submit">Preview draft</button><p class="op-note">Previewing a draft does not connect to an existing round. Nothing is saved or broadcast.</p></form></main>' +
   '<footer>RoundClose <span>Grant operations / draft planning</span></footer></body></html>';
}
module.exports = { renderOrganizer, canRenderNativeWallet };
