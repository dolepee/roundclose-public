"""Actual Chromium local-only practice planner QA. No external requests, wallet, or chain."""
import base64, binascii, json, os, re, subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
def address(n,version=48):
    raw=bytes([version])+bytes([n])*32
    return base64.b32encode(raw+binascii.crc_hqx(raw,0).to_bytes(2,'little')).decode()
def fields(n):
    return dict(title=f'Browser practice {n}',asset=address(88,16),sponsor=address(80),cap='2',now='250',decision='260',claim='280',
        reviewer1=address(81),reviewer2=address(82),reviewer3=address(83),
        csv='name,address,amount,lane\n'+'\n'.join(f'Award {i+1},{address(i+1)},1,{"hold" if i==n-1 else "clear"}' for i in range(n)))
proc=subprocess.Popen(['node','app/product-readonly-release.cjs'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
    line=proc.stdout.readline()
    origin=re.search(r'http://127\.0\.0\.1:\d+',line).group()
    report=[]
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.environ.get('ROUND_UI_CHROME','/usr/bin/chromium'),headless=True,chromium_sandbox=True,
            args=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run'])
        for width,height,n in [(320,900,2),(390,844,16),(768,960,2),(1440,900,16)]:
            context=browser.new_context(viewport={'width':width,'height':height}, service_workers='block')
            external=[];errors=[]
            def guard(route):
                if route.request.url.startswith(origin+'/'):route.continue_()
                else:external.append(route.request.url);route.abort()
            context.route('**/*',guard);page=context.new_page()
            page.on('pageerror',lambda error:errors.append(str(error)))
            def fit():assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),f'overflow {width}'
            def button(name):return page.get_by_role('button',name=name,exact=True)
            def summary():
                return page.locator('.summary strong').all_inner_texts()
            page.goto(origin);page.get_by_role('link',name='Open practice workspace',exact=True).click()
            page.get_by_role('heading',name='Builder awards',exact=True).wait_for();fit()
            page.get_by_label('Round title').fill(f'Browser practice {n}')
            page.get_by_label('Maximum award per recipient').fill('2')
            page.get_by_label('Grant roster CSV').fill(fields(n)['csv'])
            page.get_by_text('Role addresses, asset and ledger cutoffs',exact=True).click()
            for key in ['sponsor','reviewer1','reviewer2','reviewer3','asset','now','decision','claim']:
                page.locator(f'input[name="{key}"]').fill(fields(n)[key])
            fit()
            button('Validate and update draft').click()
            page.get_by_role('heading',name=f'Browser practice {n}',exact=True).wait_for()
            assert page.locator('.award-row').count()==n and summary()==[str(n),'0','0','0']
            page.get_by_text('Save or reopen a practice plan',exact=True).click()
            saved=page.get_by_label('Validated draft JSON (copy to save)').input_value()
            assert json.loads(saved)['draft']['fields']['csv']==fields(n)['csv']
            page.get_by_label('Paste a saved practice manifest').fill(saved.replace(f'Browser practice {n}','Tampered'))
            button('Validate and reopen').click();assert page.get_by_role('alert').is_visible()
            assert page.get_by_role('heading',name=f'Browser practice {n}',exact=True).is_visible()
            page.get_by_text('Save or reopen a practice plan',exact=True).click()
            page.get_by_label('Paste a saved practice manifest').fill(saved)
            button('Validate and reopen').click();assert page.get_by_role('status').is_visible();fit()
            if width in (390,1440):
                page.get_by_text('Role addresses, asset and ledger cutoffs',exact=True).click();fit()
                page.screenshot(path=str(root/'qa'/f'custom-planner-{width}.png'),full_page=True)
            button('Fund practice pool').click();assert page.locator('input[name="sponsor"]').count()==0
            assert button('Claim held award').count()==0
            page.locator('.award-row').nth(n-2).get_by_role('button',name='Claim clear award').click()
            page.locator('.review-row').nth(2).get_by_role('button',name='Approve').click()
            page.locator('.review-row').nth(0).get_by_role('button',name='Approve').click()
            page.locator('.award-row').nth(n-1).get_by_role('button',name='Claim held award').click()
            button('Pass claim cutoff').click();button('Close and return remainder').click()
            assert summary()==[str(n),'2',str(n-2),'0'];fit()
            assert page.get_by_text('Practice only',exact=True).count()==1
            if width in (390,1440):page.screenshot(path=str(root/'qa'/f'custom-closed-{width}.png'),full_page=True)
            assert not external and not errors,(external,errors)
            report.append(dict(width=width,height=height,roster=n,manifestTamperRefused=True,manifestReopened=True,closedVector=summary(),horizontalOverflow=False,externalRequests=0,pageErrors=0))
            context.close()
        browser.close()
    print(json.dumps(report,indent=2))
finally:
    proc.terminate();proc.wait(timeout=10)
