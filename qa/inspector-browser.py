"""Local browser visual check: actual default UI and explicitly retained fixture result. No external reads or wallets."""
import os,re,subprocess,json,signal,tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
out=Path(os.environ.get('ROUND_UI_SHOTS',tempfile.mkdtemp(prefix='roundclose-inspector-qa-')))
out.mkdir(parents=True,exist_ok=True)
env={**os.environ,'NODE_OPTIONS':'--require='+str(root/'qa/Loopback-Only.cjs')}
fixture="""const M=require('./app/product-readonly-release.cjs'),R=require('./app/public-native-round-readonly.cjs'),f=require('./evidence/sbr7q/final-state-derived.json');M.startFixture({read:async r=>{if(r!==f.round)throw Error('UNKNOWN');return R.project({round:r,batchRaw:JSON.stringify(f.batch),horizonRaw:JSON.stringify(f.horizon),checkpointRaw:JSON.stringify(f.checkpoint),clock:f.clock})}}).then(d=>console.log(d.origin))"""
def launch(args):
    proc=subprocess.Popen(args,cwd=root,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,start_new_session=True)
    while True:
        line=proc.stdout.readline()
        if not line: raise RuntimeError('Private product did not start')
        m=re.search(r'http://127\.0\.0\.1:\d+',line)
        if m: return proc,m.group()
def stop(proc):
    try:os.killpg(proc.pid,signal.SIGTERM)
    except ProcessLookupError:pass
    try:proc.wait(timeout=5)
    except subprocess.TimeoutExpired:os.killpg(proc.pid,signal.SIGKILL);proc.wait()
actual,origin=launch(['npm','start'])
fixtureproc,local=launch(['node','-e',fixture])
try:
    report=[]
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.environ.get('ROUND_UI_CHROME','/usr/bin/chromium'),headless=True,chromium_sandbox=True,args=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run'])
        for w,h in [(320,900),(390,844),(768,960),(1280,900),(1440,900)]:
            ctx=browser.new_context(viewport={'width':w,'height':h},service_workers='block')
            external=[];errors=[]
            def guard(route):
                if route.request.url.startswith(origin+'/') or route.request.url.startswith(local+'/'):route.continue_()
                else:external.append(route.request.url);route.abort()
            ctx.route('**/*',guard);page=ctx.new_page();page.on('pageerror',lambda err:errors.append(str(err)))
            def fit():assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),f'overflow {w} {page.url}'
            page.goto(origin);page.get_by_role('link',name='Inspect live round',exact=True).click()
            assert page.get_by_text('One manual read, no writes.',exact=True).count()==1
            assert page.get_by_text('Native XLM only',exact=False).count()>=1
            assert page.get_by_role('heading',name='Observed round state').count()==0;fit()
            if w in (390,1440):page.screenshot(path=str(out/f'inspector-form-{w}.png'),full_page=True)
            page.goto(local+'/inspect');assert page.get_by_text('Retained fixture, not live.',exact=True).count()==1
            page.get_by_role('button',name='Read round state',exact=True).click()
            page.get_by_role('heading',name='Observed round state',exact=True).wait_for()
            assert page.get_by_text('Approved · Closed',exact=True).count()==1
            assert page.get_by_text('0.8 test XLM',exact=True).count()==1
            assert page.get_by_text('0.1 test XLM',exact=True).count()==1
            assert page.get_by_text('0 test XLM',exact=True).count()==2;fit()
            if w in (390,1440):page.screenshot(path=str(out/f'inspector-retained-result-{w}.png'),full_page=True)
            assert not external and not errors,(external,errors)
            report.append(dict(viewport=f'{w}x{h}',defaultForm=True,retainedFixtureResult=True,externalRequests=0,pageErrors=0,horizontalOverflow=False))
            ctx.close()
        browser.close()
    print(json.dumps({'checks':report,'screenshots':str(out),'scope':'actual default form and separate retained fixture result; no live reader POST'},indent=2))
finally:stop(fixtureproc);stop(actual)
