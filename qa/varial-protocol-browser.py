from pathlib import Path
from playwright.sync_api import sync_playwright,expect
import subprocess,re,json,os
root=Path(__file__).resolve().parent.parent
bridge=r"""
(() => {
 window.fixtureCalls=[];window.fixtureMode='normal';
 window.addEventListener('message',async ev=>{
  const r=ev.data;if(ev.source!==window||r?.source!=='FREIGHTER_EXTERNAL_MSG_REQUEST')return;
  window.fixtureCalls.push(r.type);
  let response={};const config=JSON.parse(document.querySelector('#main').dataset.config);
  const address=config.accounts[Number(document.querySelector('#fixture-account').value)].address;
  const api=async(input)=>{const f=await fetch('/api/fixture-wallet',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-RoundClose-CSRF':config.csrf},body:JSON.stringify(input)});if(!f.ok)throw Error();return f.json();};
  if(r.type==='REQUEST_CONNECTION_STATUS')response={isConnected:true};
  else if(r.type==='REQUEST_NETWORK_DETAILS')response={networkDetails:{network:window.fixtureMode==='wrong-net'?'PUBLIC':'TESTNET',networkPassphrase:window.fixtureMode==='wrong-net'?'Public Global Stellar Network ; September 2015':config.passphrase}};
  else if(r.type==='REQUEST_ACCESS'||r.type==='REQUEST_PUBLIC_KEY')response={publicKey:address};
  else if(r.type==='REQUEST_ALLOWED_STATUS')response={isAllowed:true};
  else if(r.type==='SUBMIT_BLOB'){
   if(r.accountToSign!==address||r.networkPassphrase!==config.passphrase||!r.blob.startsWith('RoundClose wallet session\n'))throw Error('Unexpected login scope');
   const p=await api({action:'login',message:r.blob,address});response={signerAddress:address,signedBlob:window.fixtureMode==='bad-login'?'A'.repeat(86)+'==':p.signature};
  }else if(r.type==='SUBMIT_TRANSACTION'){
   const txHash=[...document.querySelectorAll('#action-summary code')].map(x=>x.textContent).filter(s=>/^[a-f0-9]{64}$/.test(s))[0];
   if(r.accountToSign!==address||r.networkPassphrase!==config.passphrase||!txHash)throw Error('Unexpected transaction scope');
   const p=await api({action:'sign',hash:txHash,unsignedXdr:r.transactionXdr});response={signerAddress:address,signedTransaction:p.signedTxXdr};
  }else response={apiError:{code:-4,message:'Fixture only'}};
  window.postMessage({source:'FREIGHTER_EXTERNAL_MSG_RESPONSE',messagedId:r.messageId,...response},location.origin);
 });
})();
"""
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=os.environ['ROUND_UI_CHROME'],headless=True,chromium_sandbox=True,args=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run'])
 proc=subprocess.Popen(['node','baseline/app/native-generic-server.cjs','--sdk-fixture'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
 try:
  origin=re.search(r'http://127\.0\.0\.1:\d+',proc.stdout.readline()).group()
  out=[]
  for mode in ['wrong-net','bad-login','normal']:
   ctx=browser.new_context(viewport={'width':390,'height':844},service_workers='block')
   external=[];reqs=[];errors=[]
   def guard(route):
    if route.request.url.startswith(origin+'/'):reqs.append(route.request.url.removeprefix(origin));route.continue_()
    else:external.append(route.request.url);route.abort()
   ctx.route('**/*',guard);ctx.add_init_script(bridge);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
   page.goto(origin+'/native-action');page.evaluate('(mode)=>window.fixtureMode=mode',mode)
   page.locator('#connect-wallet').click()
   if mode!='normal':
    expect(page.locator('#wallet-status')).to_contain_text('No confirmed exact Testnet wallet.',timeout=5000)
    assert '/api/prepare-organizer' not in reqs and '/api/send' not in reqs
    assert 'SUBMIT_TRANSACTION' not in page.evaluate('window.fixtureCalls')
   else:
    expect(page.locator('#wallet-status')).to_contain_text('ownership verified',timeout=10000)
    page.locator('#prepare-deploy').click(); expect(page.locator('#review-controls')).to_be_visible()
    page.locator('#review-confirm').check();page.locator('#sign-action').click()
    expect(page.locator('#sign-status')).to_contain_text('Exact signature verified. Not submitted.',timeout=10000)
    assert '/api/send' not in reqs and page.evaluate('window.fixtureCalls').count('SUBMIT_BLOB')==1 and page.evaluate('window.fixtureCalls').count('SUBMIT_TRANSACTION')==1
    page.locator('#send-confirm').check();page.locator('#send-action').click()
    expect(page.locator('#send-status')).to_contain_text('Dispatch attempted: PENDING')
    page.locator('#recover-action').click();expect(page.locator('#receipt-result')).to_contain_text('receipt-confirmed')
    assert reqs.count('/api/send')==1
    page.locator('#prepare-fund').click();expect(page.locator('#review-controls')).to_be_visible()
    page.locator('#review-confirm').check();page.locator('#sign-action').click();expect(page.locator('#sign-status')).to_contain_text('Exact signature verified.')
    page.locator('#send-confirm').check();page.locator('#send-action').click();expect(page.locator('#send-status')).to_contain_text('Dispatch attempted: PENDING')
    page.locator('#recover-action').click();expect(page.locator('#receipt-result')).to_contain_text('receipt-confirmed')
    assert reqs.count('/api/send')==2
    loc=json.loads(page.locator('#locator').input_value());assert loc['provenance']=='synthetic-fixture'
    invite=origin+'/native-action#round-v1='+'.'.join(['fixture',loc['round'],loc['deploy']['hash'],str(loc['deploy']['ledger']),loc['fund']['hash'],str(loc['fund']['ledger'])])
    cold=ctx.new_page();cold.goto(invite);cold.evaluate("window.fixtureMode='normal'");cold.locator('#fixture-account').select_option('4');cold.locator('#connect-wallet').click()
    expect(cold.locator('#wallet-status')).to_contain_text('ownership verified');cold.locator('#open-round').click();expect(cold.locator('#assignment')).to_contain_text('Recipient 1');cold.close()
   assert not external and not errors,(mode,external,errors)
   assert '/varial-sdk.js' in reqs and page.evaluate('typeof window.freighterApi.signMessage')=='function'
   assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
   out.append({'fixture':mode,'sdkMessages':page.evaluate('window.fixtureCalls'),'sendRequests':reqs.count('/api/send'),'networkRequestsOutsideLoopback':len(external),'browserErrors':errors})
   ctx.close()
  print(json.dumps(out,indent=2))
 finally:
  proc.terminate();proc.wait(timeout=10);browser.close()
