from pathlib import Path
import os, subprocess, re, time, json
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
proc=subprocess.Popen(['node','app/product-readonly-release.cjs'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
 origin=re.search(r'http://127\.0\.0\.1:\d+',proc.stdout.readline()).group()
 report=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(executable_path=os.environ.get('ROUND_UI_CHROME','/usr/bin/chromium'),headless=True,chromium_sandbox=True,args=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run'])
  for width,height in [(320,900),(390,844),(768,960),(1280,900),(1440,900)]:
   context=browser.new_context(viewport={'width':width,'height':height},service_workers='block')
   external=[];errors=[]
   def guard(route):
    if route.request.url.startswith(origin+'/'):
     route.continue_()
    else:
     external.append(route.request.url);route.abort()
   context.route('**/*',guard)
   page=context.new_page()
   page.on('pageerror',lambda err:errors.append(str(err)))
   def fit():
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),f'horizontal overflow {width} {page.url}'
   def label(text):return page.get_by_role('heading',name=text,exact=True)
   def button(text):return page.get_by_role('button',name=text,exact=True)
   page.goto(origin)
   page.locator('h1').wait_for()
   assert 'Everyone else can collect.' in page.locator('h1').inner_text()
   assert page.locator('svg[role=img]').count()==1
   fit()
   if width in (390,1440):page.screenshot(path=str(root/'qa'/f'overview-{width}.png'),full_page=True)
   page.get_by_role('link',name='Open practice workspace').click()
   label('Builder awards').wait_for();fit()
   # Draft validates edited cap and rejects no headroom without losing prior state.
   page.get_by_label('Maximum award per recipient').fill('600')
   csv=page.get_by_label('Grant roster CSV'); original_csv=csv.input_value(); changed=original_csv.splitlines(); cells=changed[2].split(',');cells[2]='600';changed[2]=','.join(cells);csv.fill('\n'.join(changed))
   button('Validate and update draft').click()
   assert page.get_by_role('alert').is_visible()
   page.get_by_label('Round title').fill('Community awards')
   button('Validate and update draft').click()
   label('Community awards').wait_for()
   button('Fund practice pool').click()
   assert button('Practice pool funded').is_disabled()
   assert page.get_by_text('Terms are locked.',exact=False).is_visible()
   page.locator('.award-row').nth(0).get_by_role('button',name='Claim clear award').click()
   assert page.locator('.award-row').nth(0).get_by_role('button',name='Collected').is_disabled()
   page.locator('.review-row').nth(0).get_by_role('button',name='Approve').click()
   assert page.locator('.review-row').nth(0).get_by_role('button',name='Reject').is_disabled()
   assert page.get_by_text('No held claim available').is_visible()
   page.locator('.review-row').nth(1).get_by_role('button',name='Approve').click()
   assert page.get_by_role('button',name='Claim held award').is_enabled()
   assert page.locator('.summary div').nth(1).locator('strong').inner_text()=='600'
   page.get_by_role('button',name='Claim held award').click()
   assert page.locator('.summary div').nth(1).locator('strong').inner_text()=='800'
   fit()
   if width in (390,1440):page.screenshot(path=str(root/'qa'/f'workspace-{width}.png'),full_page=True)
   button('Pass claim cutoff').click();button('Close and return remainder').click()
   assert page.locator('.summary div').nth(2).locator('strong').inner_text()=='100'
   assert page.locator('.summary div').nth(3).locator('strong').inner_text()=='0'
   fit()
   # Timeout: no vote path, clear claims continue, refund only held first.
   button('Start over').click();button('Fund practice pool').click()
   page.locator('.award-row').nth(0).get_by_role('button',name='Claim clear award').click()
   button('Pass review cutoff').click();button('Return unresolved award').click()
   assert page.locator('.summary div').nth(2).locator('strong').inner_text()=='200'
   page.locator('.award-row').nth(1).get_by_role('button',name='Claim clear award').click()
   button('Pass claim cutoff').click();button('Close and return remainder').click()
   assert page.locator('.summary div').nth(1).locator('strong').inner_text()=='700'
   assert page.locator('.summary div').nth(3).locator('strong').inner_text()=='0'
   fit()
   # Rejection: both clear recipients can claim separate bonuses; no held payment.
   button('Start over').click();button('Fund practice pool').click()
   for i in (0,1):page.locator('.review-row').nth(i).get_by_role('button',name='Reject').click()
   for i in (0,1):
    page.locator('.award-row').nth(i).get_by_role('button',name='Claim clear award').click()
    page.locator('.award-row').nth(i).get_by_role('button',name='Claim bonus').click()
   assert page.locator('.summary div').nth(1).locator('strong').inner_text()=='900'
   assert page.locator('.summary div').nth(3).locator('strong').inner_text()=='0'
   assert page.get_by_text('No held claim available').is_visible()
   fit()
   # Recorded evidence is always independent of this simulated session.
   page.get_by_role('link',name='Evidence',exact=True).click()
   label('What actually happened.').wait_for()
   assert page.locator('a[href^="https://horizon-testnet.stellar.org/transactions/"]').count()==13
   assert page.get_by_text('No verified receipt in this exhibit yet',exact=True).count()==3
   assert page.get_by_text('Practice only',exact=True).count()==0
   fit()
   if width in (390,1440):page.screenshot(path=str(root/'qa'/f'evidence-{width}.png'),full_page=True)
   page.get_by_role('link',name='Open the preserved original exhibit.').click()
   assert page.locator('a[href^="https://horizon-testnet.stellar.org/transactions/"]').count()==4
   fit()
   page.goto(origin+'/guide');page.get_by_role('link',name='Inspect live round',exact=True).last.click()
   assert page.get_by_text('One manual read, no writes.',exact=True).count()==1
   page.get_by_role('link',name='RoundClose home',exact=True).click()
   assert 'Everyone else can collect.' in page.locator('h1').inner_text()
   assert external==[],external
   assert errors==[],errors
   report.append({'viewport':f'{width}×{height}','paths':'draft validation, approval and claim, timeout, rejection bonuses, evidence, original historical exhibit and native read-only form navigation','external':0,'pageErrors':0,'horizontalOverflow':False})
   context.close()
  browser.close()
 print(json.dumps(report,indent=2))
finally:
 proc.terminate()
 proc.wait(timeout=10)
