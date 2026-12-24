'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fixture}=require('./close-browser-fixture.cjs');
const {plannerInput}=require('./operator-model.cjs');
async function open(t,mode){
 const {app,registry:r,pastCutoff,metrics}=fixture(mode);
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));t.after(()=>app.close());
 const base='http://127.0.0.1:'+app.address().port;
 const get=path=>fetch(base+path),post=(path,data)=>fetch(base+path,{method:'POST',body:new URLSearchParams(data)});
 const initial=await get('/organizer');assert.equal(initial.status,200);
 const attach=await post('/organizer/chain',{savedDraft:JSON.stringify(plannerInput(r.fields)),phase:'attach',assetIssuer:r.issuer,
  saltHex:r.salt,deployHash:r.deploy,fundHash:r.fund});
 assert.equal(attach.status,200);
 const path=(await attach.text()).match(/href="(\/payouts\/round\/[a-f0-9]{32})">Open payouts for this exact round/)?.[1];
 assert.ok(path);
 return {r,pastCutoff,metrics,path,get,post};
}
test('organizer cannot close at the claim cutoff; only an unsigned exact residual preview and separately checked close receipt follow',async t=>{
 const {r,pastCutoff,metrics,path,get,post}=await open(t,'pending');
 const before=await (await get(path)).text();
 assert.match(before,/only after claim cutoff ledger 194/);
 assert.doesNotMatch(before,/dedicated-close|Preview unsigned final close/);
 assert.equal((await post(path+'/close-prepare',{source:r.recipient})).status,422);
 assert.equal(metrics().prepareCount,0);
 assert.match(before,/<h2>Unresolved award refund<\/h2>/);
 pastCutoff();
 // A prior browser tab can still hold this formerly allowed form. The server
 // must deny it before even querying the settlement network.
 const stale=await post(path+'/prepare',{method:'expire_dispute',index:'',source:r.recipient});
 assert.equal(stale.status,422);
 assert.equal(metrics().networkCount,0);
 const after=await (await get(path)).text();
 assert.match(after,/unresolved dispute becomes expired/);
 assert.doesNotMatch(after,/<h2>Unresolved award refund<\/h2>/);
 assert.match(after,/Expected final refund: <strong>0\.3 test RCUSD/);
 const prep=await post(path+'/close-prepare',{source:r.recipient});
 assert.equal(prep.status,200);
 const preview=await prep.text();
 assert.match(preview,/Unsigned final close only/);
 assert.match(preview,/0\.0024 test XLM/);
 assert.doesNotMatch(preview,/Exact final close receipt verified/);
 const absent=await post(path+'/close-receipt',{hash:r.receipts.missing});
 assert.equal(absent.status,200);
 const missingPage=await absent.text();
 assert.match(missingPage,/Check the same hash again/);
 assert.match(missingPage,/id="close-receipt-form" open/);
 assert.ok(missingPage.includes('value="'+r.receipts.missing+'"'));
 const wrong=await post(path+'/close-receipt',{hash:r.receipts.wrong});
 assert.equal(wrong.status,422);
 assert.ok((await wrong.text()).includes('value="'+r.receipts.wrong+'"'));
 const done=await post(path+'/close-receipt',{hash:r.receipts.close});
 assert.equal(done.status,200);
 const html=await done.text();
 assert.match(html,/Exact final close receipt verified/);
 assert.match(html,/0\.6 paid · 0\.3 total refunded · 0 remaining/);
 assert.doesNotMatch(html,/Preview unsigned final close/);
 assert.doesNotMatch(html,/Check a separate earlier expiry receipt/);
 const revisit=await (await get(path)).text();
 assert.match(revisit,/Closed status alone does not prove a separate expiry transfer/);
 assert.doesNotMatch(revisit,/<h2>Unresolved award refund<\/h2>/);
 const notEarlier=await post(path+'/receipt',{method:'expire_dispute',index:'',hash:r.receipts.close});
 assert.equal(notEarlier.status,422);assert.doesNotMatch(await notEarlier.text(),/Verified dispute expiry refund/);

 assert.equal(metrics().prepareCount,1);
});
test('zero-close has no token transfer, and split close reports only the residual separately',async t=>{
 const zero=await open(t,'zero');zero.pastCutoff();
 const preview=await zero.post(zero.path+'/close-prepare',{source:zero.r.recipient});
 assert.equal(preview.status,200);assert.match(await preview.text(),/Final refund 0 test RCUSD/);
 const done=await zero.post(zero.path+'/close-receipt',{hash:zero.r.receipts.close});
 assert.equal(done.status,200);assert.match(await done.text(),/No token transfer was needed/);
 const split=await open(t,'split');split.pastCutoff();
 const checked=await split.post(split.path+'/close-receipt',{hash:split.r.receipts.close});
 assert.equal(checked.status,200);assert.match(await checked.text(),/separate receipt not checked/);
 const optional=await split.post(split.path+'/close-receipt',{hash:split.r.receipts.close,expiry_hash:split.r.receipts.missing});
 assert.equal(optional.status,200);
 const optionalPage=await optional.text();
 assert.match(optionalPage,/Exact final close receipt verified/);
 assert.match(optionalPage,/optional earlier refund receipt is still unconfirmed/);
 assert.ok(optionalPage.includes('value="'+split.r.receipts.close+'"'));
 assert.ok(optionalPage.includes('value="'+split.r.receipts.missing+'"'));
 const wrongEarlier=await split.post(split.path+'/close-receipt',{hash:split.r.receipts.close,expiry_hash:split.r.receipts.wrong});
 assert.equal(wrongEarlier.status,200);
 const wrongOptional=await wrongEarlier.text();
 assert.match(wrongOptional,/Exact final close receipt verified/);
 assert.match(wrongOptional,/supplied earlier refund receipt did not match/);
 const both=await split.post(split.path+'/close-receipt',{hash:split.r.receipts.close,expiry_hash:split.r.receipts.earlier});
 assert.equal(both.status,200);
 const html=await both.text();
 assert.match(html,/Final refund: 0\.6 test RCUSD/);
 assert.match(html,/Earlier refund: 0\.3 test RCUSD \(separate receipt verified\)/);
 assert.match(html,/0 paid · 0\.9 total refunded · 0 remaining/);
 const earlier=await split.post(split.path+'/receipt',{method:'expire_dispute',index:'',hash:split.r.receipts.earlier});
 assert.equal(earlier.status,200);
 assert.match(await earlier.text(),/Verified dispute expiry refund: 0\.3 test RCUSD/);
});


test('malformed optional earlier hash stays editable and does not prevent close; the required hash stays strict',async t=>{
 const {r,pastCutoff,metrics,path,post}=await open(t,'split');
 pastCutoff();
 const invalid=await post(path+'/close-receipt',{hash:'not-a-close-hash',expiry_hash:r.receipts.earlier});
 assert.equal(invalid.status,422);
 assert.equal(metrics().networkCount,0);
 assert.equal(metrics().receiptCount,0);
 const malformed=await post(path+'/close-receipt',{hash:r.receipts.close,expiry_hash:'<not-an-expiry-hash>'});
 assert.equal(malformed.status,200);
 const body=await malformed.text();
 assert.match(body,/Exact final close receipt verified/);
 assert.match(body,/optional earlier refund hash was not checked/);
 assert.match(body,/close-receipt-form" open/);
 assert.match(body,/value="&lt;not-an-expiry-hash&gt;" aria-invalid="true" aria-describedby="close-earlier-issue"/);
 assert.doesNotMatch(body,/<not-an-expiry-hash>/);
 assert.equal(metrics().receiptCount,1);
 const alike=await post(path+'/close-receipt',{hash:r.receipts.close,expiry_hash:r.receipts.close.toUpperCase()});
 assert.equal(alike.status,200);
 assert.match(await alike.text(),/optional earlier refund hash must be different from the final close hash/);
 assert.equal(metrics().receiptCount,2);
});
