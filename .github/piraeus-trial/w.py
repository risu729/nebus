# Synthetic vault writer. usage: w.py init | write SECONDS OUT [INTERVAL] [BASE] | check OUT
import sys,json,time,base64,urllib.request,urllib.parse,urllib.error
import os
B=os.environ['BASE'].split() if 'BASE' in os.environ else ['http://10.9.0.%d:30080'%i for i in (11,12,13)]
if len(sys.argv)>5: B=[sys.argv[5]]
b=lambda n:base64.b64encode(bytes(n)).decode()
E='2.'+b(16)+'|'+b(32)+'|'+b(32); PW=b(32)
def rq(p,d=None,t=None,form=False,to=3):
    h={'Bitwarden-Client-Version':'2026.12.0','Bitwarden-Client-Name':'web','Device-Type':'9'}
    if d is not None:
        h['Content-Type']='application/x-www-form-urlencoded' if form else 'application/json'
        d=(urllib.parse.urlencode(d) if form else json.dumps(d)).encode()
    if t: h['Authorization']='Bearer '+t
    try: r=urllib.request.urlopen(urllib.request.Request(B[0]+p,d,h),timeout=to).read()
    except urllib.error.HTTPError as e: raise RuntimeError('%d %s'%(e.code,e.read()[:300]))
    except Exception: B.append(B.pop(0)); raise
    try: return json.loads(r) if r else None
    except ValueError: return r.decode()
def login():
    for i in range(60):
        try: return rq('/identity/connect/token',dict(grant_type='password',username='lab@example.com',password=PW,scope='api offline_access',client_id='web',deviceType=9,deviceIdentifier='6f8d2f0a-0000-4000-8000-000000000001',deviceName='lab'),form=True,to=10)['access_token']
        except Exception as e: err=e; time.sleep(1)
    raise err
c=sys.argv[1]
if c=='init':
    for i in range(30):
        try:
            tok=rq('/identity/accounts/register/send-verification-email',dict(email='lab@example.com',name='lab',receiveMarketingEmails=False),to=20)
            rq('/identity/accounts/register/finish',dict(email='lab@example.com',emailVerificationToken=tok,masterPasswordHash=PW,masterPasswordHint=None,userSymmetricKey=E,kdf=0,kdfIterations=600000,userAsymmetricKeys=dict(publicKey=b(64),encryptedPrivateKey=E)),to=20); break
        except Exception as e:
            err=e; time.sleep(2)
            if 'already exists' in str(e): break
    else: raise err
    login(); print('account ready')
elif c=='write':
    iv=float(sys.argv[4]) if len(sys.argv)>4 else 0
    t=login(); end=time.time()+float(sys.argv[2]); f=open(sys.argv[3],'w'); down=None; n=0; last=time.time()
    while time.time()<end:
        try:
            r=rq('/api/ciphers',dict(type=2,name=E,notes=None,secureNote=dict(type=0),favorite=False,organizationId=None),t)
            now=time.time(); f.write('%.2f %s\n'%(now,r['id'])); f.flush(); n+=1
            if down: print('  writes back at %s, gap %.1fs'%(time.strftime('%T'),now-down),flush=True); down=None
            last=now; time.sleep(iv)
        except Exception as e:
            if not down: down=last; print('  writes stop at',time.strftime('%T'),type(e).__name__,str(e)[:80],flush=True)
            time.sleep(.3)
    if down: print('  STILL DOWN after %.0fs'%(time.time()-down))
    print('  acknowledged',n)
else:
    L=[l.split() for l in open(sys.argv[2])]; have={x['id'] for x in rq('/api/ciphers',t=login(),to=60)['data']}
    lost=[i for i,x in enumerate(L) if x[1] not in have]
    span=float(L[-1][0])-float(L[lost[0]][0]) if lost else 0
    print('  CHECK acknowledged %d lost %d, oldest lost item was %.1fs before the last acknowledged one; server holds %d'%(len(L),len(lost),span,len(have)))
