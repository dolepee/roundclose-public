from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import subprocess,re,json,os
root=Path(__file__).resolve().parent.parent
out=[]
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=os.environ['ROUND_UI_CHROME'],headless=True,chromium_sandbox=True,args=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run'])
 for width,height in [(320,900),(390,844),(768,960),(1280,900),(1440,900)]:
  proc=subprocess.Popen(['node','app/native-public-release.cjs','--combined-fixture'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  try:
   origin=re.search(r'http://127\.0\.0\.1:\d+',proc.stdout.readline()).group()
   c=browser.new_context(viewport={'width':width,'height':height},service_workers='block')
   requests=[];external=[];errors=[]
   def guard(route):
    if route.request.url.startswith(origin+'/'):
     requests.append(route.request.url.removeprefix(origin));route.continue_()
    else:external.append(route.request.url);route.abort()
   c.route('**/*',guard)
   page=c.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
   def click(id):page.locator('#'+id).click()
   def fit():assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),(width,page.url)
   def status(id,text):
    page.wait_for_function('(args)=>document.getElementById(args[0]).textContent.includes(args[1])',arg=[id,text])
   def connect(i):
    page.locator('#fixture-account').select_option(str(i));click('connect-wallet');status('wallet-status','public account connected')
   def act(prepare,action=None):
    sends=requests.count('/api/send')
    if action is None:click(prepare)
    else:page.locator('[data-method="'+action.replace(' ','_')+'"]').click()
    page.locator('#review-controls').wait_for(state='visible');assert page.locator('#sign-action').is_disabled()
    page.locator('#review-confirm').check();click('sign-action');status('sign-status','Exact signature verified. Not submitted.')
    assert requests.count('/api/send')==sends
    assert page.locator('#send-action').is_disabled()
    page.locator('#send-confirm').check();click('send-action');status('send-status','Dispatch attempted: PENDING')
    assert requests.count('/api/send')==sends+1
    assert page.locator('#send-action').is_disabled()
    click('recover-action');status('receipt-result','receipt-confirmed');fit()
    return page.locator('#recover-hash').input_value()
   page.goto(origin);page.get_by_role('link',name='Open native wallet QA').click();assert page.get_by_text('Offline fixture only.').is_visible();fit()
   if width in (390,1440):page.screenshot(path=str(root/'qa'/f'wallet-home-{width}.png'),full_page=True)
   connect(0);page.locator('#new-draft summary').click();click('validate-plan');status('plan-status','Validated native grant policy');page.locator('#new-draft summary').click();deploy_hash=act('prepare-deploy');assert page.locator('#deploy-hash').input_value()==deploy_hash
   fund_hash=act('prepare-fund');locator=page.locator('#locator').input_value();assert json.loads(locator)['fund']['hash']==fund_hash
   connect(4);click('open-round');status('assignment','Recipient 1');act(None,'claim base')
   connect(1);click('open-round');status('assignment','Reviewer 1');act(None,'approve')
   connect(2);click('open-round');status('assignment','Reviewer 2');act(None,'approve')
   connect(5);click('open-round');status('assignment','Recipient 2');held=act(None,'claim tranche')
   assert 'Approved' in page.locator('#receipt-result').inner_text()
   if width in (390,1440):page.screenshot(path=str(root/'qa'/f'wallet-held-{width}.png'),full_page=True)
   # A clean browser can recover the same already-attempted receipt by hash.
   cold=browser.new_context(viewport={'width':width,'height':height},service_workers='block');cold.route('**/*',guard);fresh=cold.new_page();fresh.on('pageerror',lambda e:errors.append(str(e)));fresh.goto(origin+'/native-action');fresh.locator('#recover-hash').fill(held);fresh.locator('#recover-action').click()
   expect(fresh.locator('#receipt-result')).to_contain_text('receipt-confirmed')
   cold.close()
   connect(4);click('advance-claim');status('assignment','Synthetic clock moved');click('open-round');status('assignment','Recipient 1');act(None,'close')
   click('open-round');status('assignment','remaining 0 test XLM')
   assert requests.count('/api/send')==7
   page.locator('header .brand').click();assert page.get_by_role('link',name='Open native wallet QA').is_visible();
   assert not external and not errors,(external,errors)
   fit();out.append({'size':f'{width}x{height}','fixtureExactSendRequests':7,'separateSignAndSend':True,'heldClaimAndClose':True,'cleanPageRecover':True,'externalRequests':0,'pageErrors':0,'overflow':False})
   c.close()
  finally:
   proc.terminate();proc.wait(timeout=10)
 browser.close()
print(json.dumps(out,indent=2))
