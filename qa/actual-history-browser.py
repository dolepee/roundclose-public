from pathlib import Path
import subprocess,re,json,os
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
proc=subprocess.Popen(['node','app/product-readonly-release.cjs'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
 origin=re.search(r'http://127\.0\.0\.1:\d+',proc.stdout.readline()).group()
 report=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(executable_path=os.environ.get('ROUND_UI_CHROME','/usr/bin/chromium'),headless=True,chromium_sandbox=True,args=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run'])
  for w,h in [(320,900),(390,844),(768,960),(1280,900),(1440,900)]:
   ctx=browser.new_context(viewport={'width':w,'height':h},service_workers='block')
   external=[];errors=[]
   def guard(route):
    if route.request.url.startswith(origin+'/'):route.continue_()
    else:external.append(route.request.url);route.abort()
   ctx.route('**/*',guard)
   page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
   page.goto(origin+'/evidence')
   hero=page.get_by_role('heading',name='Cryptographically checked funding record')
   hero.wait_for();assert page.get_by_role('heading',name='Clear and held awards paid. Round closed.').count()==1;assert page.get_by_text('Closed and fully reconciled',exact=True).count()==1;integrity=page.get_by_role('region',name='How the funding record was verified')
   assert integrity.get_by_text('0.9 XLM',exact=True).count()==2
   assert integrity.get_by_text('0 XLM',exact=True).count()==2
   assert integrity.get_by_text('Native XLM transfer committed by receipt metadata').count()==1
   assert page.locator('a[href^="https://horizon-testnet.stellar.org/transactions/"]').count()==13
   assert page.get_by_text('No verified receipt in this exhibit yet',exact=True).count()==3
   unsigned=page.get_by_role('region',name='Retired unsigned simulation note')
   assert unsigned.get_by_role('heading',name='Simulated, not deployed.').count()==1
   assert unsigned.get_by_text('0.3533193 XLM',exact=True).count()==1
   assert unsigned.get_by_text('Unsigned envelope hash (not a transaction receipt)',exact=True).count()==1
   assert unsigned.evaluate('(el)=>el.scrollWidth <= el.clientWidth')
   assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
   assert integrity.evaluate('(el)=>el.scrollWidth <= el.clientWidth')
   assert page.locator('nav').evaluate('(el)=>el.getBoundingClientRect().right<=innerWidth')
   if w in (390,1440):
    integrity.screenshot(path=str(root/'qa'/f'actual-history-{w}.png'))
   page.get_by_role('link',name='RoundClose home',exact=True).click()
   assert 'Everyone else can collect.' in page.locator('h1').inner_text()
   assert not errors and not external
   report.append({'viewport':f'{w}x{h}','verifiedRecordVisible':True,'horizontalOverflow':False,'externalRequests':len(external),'pageErrors':len(errors),'existingHomeReturns':True})
   ctx.close()
  browser.close()
 print(json.dumps(report,indent=2))
finally:
 proc.terminate();proc.wait(timeout=10)
