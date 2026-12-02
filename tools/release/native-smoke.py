"""Native release acceptance using a dedicated empty PostgreSQL database.
Input JSON on stdin: binary, dataDir, port, database, admin/password. Secrets are never printed.
This creates application tables in the supplied dedicated database; never use a production database.
"""
import hashlib,json,os,pathlib,signal,subprocess,sys,time,urllib.request,urllib.error
cfg=json.loads(sys.stdin.read())
binary=pathlib.Path(cfg['binary']).resolve();data=pathlib.Path(cfg['dataDir']).resolve();port=int(cfg['port'])
base='http://127.0.0.1:'+str(port); report={'platform':sys.platform,'binarySha256':hashlib.sha256(binary.read_bytes()).hexdigest(),'checks':[]}
process=None
# All captured output remains private test state, never business logging.
stdout_path=data.parent/'test-process-output.txt'
def check(name, ok=True):
    if not ok:raise RuntimeError(name)
    report['checks'].append(name)
def request(path,method='GET',body=None,token=None,origin=None):
    headers={'Origin':origin or base,'Content-Type':'application/json'}
    if token:headers['X-SIP2IM-Setup-Token']=token
    raw=None if body is None else json.dumps(body).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(base+path,data=raw,method=method,headers=headers),timeout=25) as response:
            return response.status,{k.lower():v for k,v in response.headers.items()},response.read()
    except urllib.error.HTTPError as response:return response.code,{k.lower():v for k,v in response.headers.items()},response.read()
def wait(path,predicate,seconds=120):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        if process.poll() is not None:raise RuntimeError('process exited before '+path)
        try:
            status,headers,body=request(path)
            if status==200 and predicate(json.loads(body)):return
        except (OSError,urllib.error.URLError,TimeoutError,json.JSONDecodeError):pass
        time.sleep(.4)
    raise RuntimeError('readiness timeout '+path)
def start():
    global process
    data.parent.mkdir(parents=True,exist_ok=True)
    stream=stdout_path.open('ab')
    env=os.environ.copy()
    for key in list(env):
        if key.startswith(('VOIPGW_','SIP2IM_','NODE_','BUN_','NAPI_RS_')):env.pop(key)
    env['WS_NO_BUFFER_UTIL']='1'
    kwargs={'creationflags':subprocess.CREATE_NEW_PROCESS_GROUP} if os.name=='nt' else {'start_new_session':True}
    process=subprocess.Popen([str(binary),'serve','--data-dir',str(data),'--port',str(port)],cwd=str(data.parent),env=env,stdout=stream,stderr=stream,**kwargs)
    stream.close()
def stop():
    global process
    if process and process.poll() is None:
        if os.name=='nt':process.send_signal(signal.CTRL_BREAK_EVENT)
        else:process.send_signal(signal.SIGTERM)
        try:process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            process.kill();process.wait(timeout=10)
            raise RuntimeError('graceful shutdown timeout')
    process=None
try:
    for flag in ['--version','--help','--self-test']:
        result=subprocess.run([str(binary),flag],cwd=str(binary.parent),capture_output=True,timeout=90)
        check(flag+' exits 0 without DB',result.returncode==0)
        if flag=='--self-test':check('Argon2id native self-test',json.loads(result.stdout)['ok'] is True)
    if data.exists():raise RuntimeError('fresh acceptance data directory required')
    start();wait('/api/setup/status',lambda j:j['data']['required'] and j['data']['phase']=='ready')
    check('fresh executable opens setup without Node/npm or config')
    initial=json.loads(request('/api/setup/status')[2])['data']
    check('custom listen address and port are advertised to the wizard',initial.get('serverPort')==port and initial.get('bindHost')=='127.0.0.1')
    token=(data/'setup.token').read_text().strip()
    dbbody={'database':cfg['database']}
    check('setup writes require initialization key',request('/api/setup/database/test','POST',dbbody)[0]==401)
    check('setup rejects cross-origin credentials',request('/api/setup/database/test','POST',dbbody,token,'https://outside.invalid')[0]==403)
    tested=request('/api/setup/database/test','POST',dbbody,token)
    if tested[0]!=200:
        fixed=json.loads(tested[2]).get('error',{})
        raise RuntimeError('database test rejected: '+str(tested[0])+' '+str(fixed.get('code'))+' '+str(fixed.get('details')))
    check('database connection test succeeds')
    payload={**dbbody,'admin':{'username':cfg['admin'],'password':cfg['password'],'passwordConfirm':cfg['password']},'server':{'publicHost':'127.0.0.1','bindHost':'127.0.0.1','port':port}}
    for field,value in [('port',port+1),('bindHost','::1')]:
        invalid={**payload,'server':{**payload['server'],field:value}}
        check('mismatched listener rejected before writes '+field,request('/api/setup/install','POST',invalid,token)[0]==400 and not (data/'setup.started.json').exists())
    status,headers,body=request('/api/setup/install','POST',payload,token)
    check('empty database initialization returns confirmed completion',status==200 and json.loads(body)['data']['phase']=='complete')
    wait('/api/health',lambda j:j['data']['ok'] is True)
    check('setup hands off same port to normal integrated runtime')
    check('setup status is closed after install',json.loads(request('/api/setup/status')[2])['data']['required'] is False)
    check('normal runtime has no install write route',request('/api/setup/install','POST',payload,token)[0]==404)
    status,_,body=request('/api/auth/login','POST',{'username':cfg['admin'],'password':cfg['password']})
    check('chosen administrator signs in',status==200 and bool(json.loads(body)['data']['token']))
    for path in ['/','/login','/setup','/install-guide','/dashboard','/sms/dev_1%3Asim_1%3A%2B12025550101','/sms/dev_1%3Asim_1%3Asender%2Fname']:
        status,headers,body=request(path);check('static SPA '+path,status==200 and 'text/html' in headers.get('content-type',''))
    status,headers,body=request('/sip2im-mark.png?v=soft-pillow-02');check('embedded branding MIME bytes',status==200 and headers.get('content-type','').startswith('image/png') and body.startswith(b'\x89PNG'.replace(b'\\x89',bytes([137]))))
    for path in ['/config.toml','/setup.token','/api/unknown-route','/ws/unknown']:
        check('private/unknown path rejected '+path,request(path)[0]==404)
    check('initialization key removed after handoff',not (data/'setup.token').exists())
    stop();check('native runtime graceful stop')
    config=data/'config.toml';text=config.read_text(encoding='utf-8');text=text.replace('public_host = "127.0.0.1"','public_host = "192.0.2.10"');config.write_text(text,encoding='utf-8');os.chmod(config,0o600)
    start();wait('/api/health',lambda j:j['data']['ok'] is True)
    check('restart accepts normal validated configuration edit without reopening setup')
    status,_,body=request('/api/auth/login','POST',{'username':cfg['admin'],'password':cfg['password']})
    check('administrator survives restart',status==200 and bool(json.loads(body)['data']['token']))
    stop();check('restart graceful stop')
    report['ok']=True
except Exception as error:
    report['ok']=False;report['failedCheck']=str(error)
finally:
    try:stop()
    except Exception:report['ok']=False;report['cleanup']='shutdown unconfirmed'
    (data.parent/'acceptance.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report))
    if not report.get('ok'):sys.exit(1)
