import re,json,subprocess,time,http.client,urllib.parse,html
from pathlib import Path
root=Path(__file__).resolve().parent.parent
start=time.monotonic()
p=subprocess.Popen(['npm','run','preview:product'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
 while True:
  line=p.stdout.readline()
  if not line: raise RuntimeError('Preview did not start')
  m=re.search(r'http://127\.0\.0\.1:(\d+)',line)
  if m:break
 port=int(m.group(1));origin=f'http://127.0.0.1:{port}'
 cookie=None;checks=[]
 def req(path,method='GET',fields=None):
  global cookie
  conn=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
  headers={}
  if cookie:headers['Cookie']=cookie
  payload=None
  if fields is not None:
   payload=urllib.parse.urlencode(fields)
   headers.update({'Origin':origin,'Content-Type':'application/x-www-form-urlencoded'})
  conn.request(method,path,body=payload,headers=headers);r=conn.getresponse();body=r.read().decode('utf8')
  if r.getheader('Set-Cookie'):cookie=r.getheader('Set-Cookie').split(';',1)[0]
  out=(r.status,body,r.getheader('Location'));conn.close();return out
 def get(path):
  status,b,_=req(path);assert status==200,(path,status);return b
 def csrf(body):return re.search(r'name="csrf" value="([a-f0-9]{48})"',body)[1]
 def amounts(body):
  x=body.split('<div class="summary">',1)[1].split('<section class="balance">',1)[0]
  return [html.unescape(v) for v in re.findall(r'<strong>([^<]+)</strong>',x)]
 def action(body,name,index=None,**fields):
  v={'action':name,'csrf':csrf(body),**fields}
  if index is not None:v['index']=str(index)
  s,_,loc=req('/workspace','POST',v);assert s==303 and loc=='/workspace',(name,s)
  return get('/workspace')
 def outcome(label,body,expected,contains=None):
  assert amounts(body)==expected,(label,amounts(body),expected)
  if contains:assert contains in body,label
  checks.append({'step':label,'practiceAmountVector':expected})
 home=get('/');assert 'Everyone else can collect.' in home and '<svg' in home
 b=get('/workspace');outcome('Fresh signed-out practice, fictional pool',b,['900','0','0','0'],'Practice only')
 b=action(b,'plan',title='Invalid capacity',cap='600',a='600',b='600',c='200',held='2')
 outcome('Invalid headroom rejected, original draft unchanged',b,['900','0','0','0'],'role="alert"')
 b=action(b,'plan',title='Judge rehearsal',cap='700',a='600',b='100',c='200',held='2')
 outcome('Valid draft and policy',b,['900','0','0','0'],'Judge rehearsal')
 b=action(b,'fund');outcome('Sponsor funds fictional pool',b,['900','0','0','900'],'Practice pool funded')
 b=action(b,'claim-base',0);outcome('Clear grant pays before votes',b,['900','600','0','300'],'Under review')
 b=action(b,'claim-tranche',2);outcome('Held payout refused before review',b,['900','600','0','300'],'role="alert"')
 b=action(b,'approve',0);outcome('First reviewer does not pay',b,['900','600','0','300'],'Under review')
 b=action(b,'approve',0);outcome('Duplicate reviewer refused',b,['900','600','0','300'],'role="alert"')
 b=action(b,'approve',1);outcome('Second reviewer unlocks but does not pay',b,['900','600','0','300'],'Held award unlocked')
 b=action(b,'claim-tranche',2);outcome('Held claim pays separately',b,['900','800','0','100'],'Held award collected')
 b=action(b,'close');outcome('Early close refused',b,['900','800','0','100'],'role="alert"')
 b=action(b,'claim-passed');b=action(b,'close');outcome('Close returns unclaimed remainder',b,['900','800','100','0'],'Closed')
 b=action(b,'reset');b=action(b,'fund');b=action(b,'claim-base',0);b=action(b,'decision-passed');b=action(b,'expire')
 outcome('Timeout returns only held tranche',b,['900','600','200','100'],'Returned to sponsor')
 b=action(b,'claim-base',1);b=action(b,'claim-passed');b=action(b,'close');outcome('Other cleared recipient remains payable after timeout',b,['900','700','200','0'],'Closed')
 b=action(b,'reset');b=action(b,'fund');b=action(b,'reject',0);b=action(b,'reject',1)
 for i in [0,1]:b=action(b,'claim-base',i);b=action(b,'claim-tranche',i)
 outcome('Rejection redistribution and one-time bonus claims reconcile',b,['900','900','0','0'],'No held claim available')
 b=action(b,'claim-passed');b=action(b,'close');outcome('Fully allocated rejection round closes',b,['900','900','0','0'],'Closed')
 ev=get('/evidence')
 refs=re.findall(r'href="https://horizon-testnet\.stellar\.org/transactions/([a-f0-9]{64})"',ev)
 assert len(refs)==6 and len(set(refs))==6
 assert ev.count('No verified receipt in this exhibit yet')==3 and 'Cryptographically checked funding record' in ev and 'not a current account reading' in ev
 assert 'No held claim available' not in ev and 'Practice ledger' not in ev
 assert ev.index('Closed and reconciled.') < ev.index('Funding verified.') < ev.index('Simulated, not deployed.')
 assert 'Simulated, not deployed.' in ev and '0.3533193 XLM' in ev and 'No fee was paid, no contract was deployed, and no held award was paid' in ev
 assert 'did not complete the fresh public-state check' in ev and 'Unsigned envelope hash (not a transaction receipt)' in ev
 checks.append({'step':'Historic proof remains distinct from completed fictional workflow','receiptRefs':refs,'liveHeldReceiptVerified':False})
 old=get('/proof/recorded-timeout')
 assert '<a href="/">Home</a><a href="/evidence">Back to evidence</a>' in old
 assert len(re.findall(r'href="https://horizon-testnet\.stellar\.org/transactions/([a-f0-9]{64})"',old))==4
 assert 'No held approval or payout proved' in old
 assert 'Everyone else can collect.' in get('/') and 'What actually happened.' in get('/evidence')
 assert req('/proof/recorded-timeout','POST')[0]==405
 checks.append({'step':'Original timeout proof has explicit product return links; data unchanged; read-only'})
 guide=get('/guide');assert 'npm ci --ignore-scripts' in guide and 'npm test' in guide
 participant=get('/participant/paired-testnet');assert 'Synthetic fixture' in participant and 'href="/"' in participant
 checks.append({'step':'Local Run Guide and participant navigation; no real wallet or funds required'})
 # Report only intended loopback UI requests; no external destinations followed.
 print(json.dumps({'scope':'Fresh extracted source, HTTP-rendered product path only; no browser visual, actual wallet, Testnet transaction or current onchain claim.', 'elapsedSeconds':round(time.monotonic()-start,2),'passed':len(checks),'checks':checks},indent=2))
finally:
 p.terminate()
 try:p.wait(timeout=10)
 except subprocess.TimeoutExpired:p.kill();p.wait()
