const {app,BrowserWindow,session,clipboard,dialog}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const base=path.resolve(__dirname,process.argv.includes('--source')?'..':'../win-x64/resources/app');
const local=name=>require(path.join(base,name));
const sync=require('node:fs');
const data=sync.mkdtempSync(path.join(os.tmpdir(),'rusich-login-ui-'));
const appData=path.join(data,'PM-Dock');
sync.mkdirSync(appData);
app.setPath('appData',data);
app.setPath('userData',appData);
app.setPath('sessionData',appData);
process.argv.push('--background-test');
const shown=[];
app.on('browser-window-created',(_,win)=>{
  if(win.isVisible())shown.push(win.id);
  win.on('show',()=>shown.push(win.id));
});
app.disableHardwareAcceleration();
const live=process.argv.includes('--live');
const reconnect=live && process.argv.includes('--reconnect');
const helpers=[];
if(reconnect){
  // Only watch tunnel processes created by this disposable Electron instance.
  const child=require('node:child_process'),spawn=child.spawn;
  child.spawn=function(file,...args){
    const process=spawn.call(child,file,...args);
    if(file===path.join(base,'native','tunnel.exe'))helpers.push(process);
    return process;
  };
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check){
  const limit=Date.now()+45000;
  while(Date.now()<limit){const result=await check();if(result)return result;await wait(80);}
  throw Error('Timed out waiting for '+check);
}
async function test(){
  const {ProjectLogin}=local('login.cjs');
  for(const received of [false,true]){
    const login=new ProjectLogin('unit'),window=new (require('node:events').EventEmitter)();
    window.isDestroyed=()=>true;
    login.attach(window);login.received=received;
    window.emit('closed');
    assert.equal(login.signal.aborted,!received);
    login.dispose();
  }
  console.log('PASS close cancels only before the callback');
  const root=await fs.mkdtemp(path.join(os.homedir(),'.rusich-login-test-'));
  const other=path.join(root,'second');
  await fs.mkdir(other);
  const folders=[root,other];
  const id=p=>crypto.createHash('sha256').update(p.toLowerCase()).digest('hex');
  await fs.writeFile(path.join(appData,'settings.json'),JSON.stringify({project:root,recent:folders,wizardDone:false,isolationVersion:1}));
  const engine=local('onboarding.cjs').guestExe;
  let proxy,disconnect,relay,forwarded=0;
  const checked=new WeakSet(),probed=new WeakSet(),deliveries=new WeakMap();
  let interruptUsage=false,usageReconnects=0;
  if(live){
    local('onboarding.cjs').guestExe=()=>engine(path.join(process.env.APPDATA,'PM-Dock'));
  }else{
    const bin=engine(appData);
    await fs.mkdir(path.dirname(bin),{recursive:true});
    await fs.writeFile(bin,fixture);
    proxy=http.createServer((q,s)=>{forwarded++;s.writeHead(502);s.end();});
    await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
    const exits=new WeakMap();
    local('vpn.cjs').probe=async candidate=>{probed.add(candidate);};
    const accounts=local('account.cjs'),readAccount=accounts.readAccount;
    accounts.readAccount=async(spec,identity)=>{
      if(interruptUsage && identity){
        interruptUsage=false;
        relay.restore=async verify=>{
          const candidate={port:relay.port,secret:relay.secret};
          const geo=await verify(candidate);
          if(probed.has(candidate) && checked.has(candidate))usageReconnects++;
          return geo;
        };
        disconnect('adapter-lost');
        throw Error('Read interrupted by VPN restart');
      }
      return readAccount(spec,identity);
    };
    local('vpn.cjs').vpnRelay=async(_value,onExit)=>{
      const current={port:proxy.address().port,secret:'fixture',close:async()=>{}};
      exits.set(current,onExit);
      return current;
    };
    // Switching to a second project can leave its relay alive. Interrupt the
    // one actually wired into the browser that opens the consent page.
    const configure=local('browser-profile.cjs').configureSession;
    local('browser-profile.cjs').configureSession=async(ses,geo,current)=>{
      relay=current;
      disconnect=exits.get(current);
      await configure(ses,geo,current);
    };
    local('browser-profile.cjs').lookup=async candidate=>{
      checked.add(candidate);
      return {ip:'192.0.2.1',country:'Тест',locale:'en-US',timeZone:'UTC'};
    };
    // Count actual handoffs to the isolated CLI separately from browser callbacks.
    const attach=ProjectLogin.prototype.attach;
    ProjectLogin.prototype.attach=function(win){
      const send=this.send,receive=this.receive.bind(this);
      const trace={sent:0,offered:0,receive,early:false};
      deliveries.set(win,trace);
      this.send=data=>{
        trace.sent++;
        if(trace.waitingForVerification)trace.early=true;
        return send(data);
      };
      this.receive=raw=>{trace.offered++;return receive(raw);};
      return attach.call(this,win);
    };
  }
  try{
    require(path.join(base,'main.cjs'));
    await app.whenReady();
    const browserSession=session.fromPartition('persist:pm-'+id(root));
    const outcome=live && require('./claude-page.cjs').watch(browserSession);
    if(!live){
      browserSession.protocol.handle('https',request=>{
        const url=new URL(request.url);
        if(!url.pathname.endsWith('/authorize'))return new Response('',{status:404});
        const fields=url.searchParams;
        const href=fields.get('redirect_uri')+'?code=test-only&state='+fields.get('state');
        return new Response('<a id="bad" href="'+href.replace(/state=.+$/,'state=wrong')+'">Wrong attempt</a><a id="confirm" href="'+href+'">Confirm</a>',{headers:{'Content-Type':'text/html'}});
      });
    }
    const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
    const js=s=>panel.webContents.executeJavaScript(s);
    await until(()=>js("document.querySelector('#setup-dialog')?.open && !document.querySelector('#setup-login').disabled"));
    const open=async()=>{
      await until(()=>js("!document.querySelector('#setup-login').disabled"));
      await js("document.querySelector('#setup-login').click()");
      return until(()=>BrowserWindow.getAllWindows().find(w=>w!==panel && w.webContents.getURL().startsWith('https://')));
    };
    let win=await open();
    assert.equal(win.webContents.session,browserSession);
    if(live){
      await until(()=>{try{const u=new URL(win.webContents.getURL());return u.protocol==='https:' && ['claude.com','claude.ai','www.claude.com','platform.claude.com'].includes(u.hostname);}catch{return false;}});
      const doc=await outcome(win.webContents);
      console.log('Claude login document',doc);
      assert.ok(!doc.challenge && doc.status>=200 && doc.status<300 && ['sign-in','consent'].includes(doc.screen),'Claude login form not confirmed');
      console.log('PASS real CLI login page through Amnezia, stopped before account entry');
      if(reconnect){
        const wc=win.webContents;
        const check=async()=>{
          const current=helpers.at(-1),count=helpers.length;
          assert.ok(current && current.exitCode===null);
          const start=Date.now();
          // Trigger only this local helper's normal EOF path. Amnezia stays up.
          current.stdin.end();
          await until(()=>js("state.route?.recovering && el('setup-note').textContent.includes('Восстанавливаем')"));
          await until(()=>js("!state.route?.error && !!state.route?.ip && el('setup-note').textContent.includes('восстановлено')"));
          assert.ok(helpers.length>count && helpers.at(-1).exitCode===null);
          assert.ok(!win.isDestroyed() && win.webContents===wc && wc.session===browserSession);
          const after=await outcome(wc,4000);
          assert.equal(after.status,200);
          assert.ok(!after.challenge && ['sign-in','consent'].includes(after.screen));
          assert.ok(await js("Boolean(loginProject)"));
          console.log('PASS same live authorization window, fresh verified helper in',Date.now()-start,'ms');
        };
        await check();
        await check();
        assert.ok(await js("window.dock('network').then(s=>!!s.route.ip && !!s.route.diagnosis && !s.route.error)"));
      }
    }
    win.close();
    await until(()=>js("!document.querySelector('#setup-login').disabled && document.querySelector('#setup-note').textContent.includes('отменён')"));
    if(live)return;
    win=await open();disconnect('adapter-lost');
    await until(()=>js("!document.querySelector('#setup-login').disabled && document.querySelector('#setup-note').textContent.includes('Amnezia')"));
    assert.ok(win.isDestroyed());
    const child=s=>win.webContents.executeJavaScript(s);
    async function outage(failFirst=false){
      const original=relay,window=win,trace=deliveries.get(win);
      const marker=await child('window.testDocument=Math.random()');
      const state={attempts:0,verified:0,trace};
      trace.waitingForVerification=true;
      const gate=new Promise(resolve=>{state.release=resolve;});
      original.restore=async(verify,signal)=>{
        if(++state.attempts===1 && failFirst)throw Error('Temporary adapter failure');
        state.signal=signal;
        try{
          await gate;
          signal.throwIfAborted();
          const candidate={port:original.port,secret:original.secret};
          const geo=await verify(candidate);
          if(checked.has(candidate) && probed.has(candidate))state.verified++;
          trace.waitingForVerification=false;
          return geo;
        }finally{state.settled=true;}
      };
      disconnect('adapter-lost');
      await until(()=>state.signal);
      await until(()=>js("el('setup-note').textContent.includes('Восстанавливаем')"));
      assert.equal(state.attempts,failFirst?2:1);
      assert.equal(trace.sent,0);
      state.checkWindow=async()=>{
        assert.equal(relay,original);
        assert.ok(!window.isDestroyed());
        assert.equal(window.webContents.session,browserSession);
        assert.equal(await child('window.testDocument'),marker,'login page was reloaded');
      };
      await state.checkWindow();
      return state;
    }
    async function offerWhileOffline(state){
      const href=await child("document.getElementById('confirm').href");
      const before=state.trace.offered;
      await child("document.getElementById('confirm').click()");
      await until(()=>state.trace.offered>before);
      // Re-delivery of the same redirect must not replace or duplicate the pending code.
      state.trace.receive(href);
      assert.equal(state.trace.sent,0);
      assert.equal(state.verified,0);
    }
    win=await open();
    await until(()=>child("Boolean(document.getElementById('confirm'))").catch(()=>false));
    const cancelled=await outage();
    await offerWhileOffline(cancelled);
    await js("el('setup-cancel-login').click()");
    await until(()=>cancelled.signal.aborted);
    cancelled.release();
    await until(()=>cancelled.settled);
    await until(()=>js("!el('setup-login').disabled && el('setup-note').textContent.includes('отменён') && el('account-name').textContent==='Вход не выполнен'"));
    assert.ok(win.isDestroyed());
    assert.equal(cancelled.trace.sent,0);
    assert.equal(cancelled.verified,0);
    console.log('PASS cancellation during tunnel recovery discards a pending confirmation');
    win=await open();
    await until(()=>child("Boolean(document.getElementById('confirm'))").catch(()=>false));
    let copy='';
    Object.defineProperty(clipboard,'writeText',{configurable:true,value:value=>{copy=value;}});
    await js("el('login-copy').click()");
    await until(()=>copy);
    assert.ok(copy===win.webContents.getURL());
    await child("document.getElementById('confirm').remove()");
    await js("el('login-reopen').click()");
    await until(()=>child("Boolean(document.getElementById('confirm'))").catch(()=>false));
    assert.equal(win.webContents.session,browserSession);
    const outsider=new BrowserWindow({show:false,webPreferences:{session:browserSession,sandbox:true}});
    try{await outsider.loadURL(await child("document.getElementById('confirm').href")).catch(()=>{});}
    finally{outsider.destroy();}
    assert.ok(!win.isDestroyed());
    await child("document.getElementById('bad').click()");
    assert.ok(!win.isDestroyed());
    const restored=await outage(true);
    restored.release();
    await until(()=>js("el('setup-note').textContent.toLowerCase().includes('восстановлено')"));
    await restored.checkWindow();
    assert.equal(restored.verified,1);
    assert.equal(restored.trace.sent,0);
    await child("document.getElementById('confirm').click()");
    await until(()=>js("document.querySelector('#account-name').textContent==='fixture@example.test' && !document.querySelector('#setup-dialog').open && document.querySelectorAll('#account-limits progress').length===2 && !document.querySelector('#setup-login').disabled"));
    assert.deepEqual(await js("Array.from(document.querySelectorAll('#account-limits progress'),p=>p.value)"),[63,19]);
    assert.equal(restored.trace.sent,1);
    assert.equal(restored.trace.early,false);
    assert.equal(cancelled.trace.sent,0);
    console.log('PASS failed restore, retry and verified recovery keep the same login page and CLI');
    await js("document.querySelector('#open-setup').click()");win=await open();
    await until(()=>child("Boolean(document.getElementById('confirm'))").catch(()=>false));
    await js("document.querySelector('#login-confirmation').value='test-only#wrong';document.querySelector('#login-confirm').click()");
    await until(()=>js("document.querySelector('#setup-note').textContent.includes('не подошло')"));
    interruptUsage=true;
    await js("document.querySelector('#login-confirmation').value='test-only#fixture-state';document.querySelector('#login-confirm').click()");
    await until(()=>js("!document.querySelector('#setup-dialog').open && document.querySelectorAll('#account-limits progress').length===2 && !document.querySelector('#setup-login').disabled"));
    assert.equal(usageReconnects,1);
    assert.equal(deliveries.get(win).sent,1);
    console.log('PASS account and usage resumed after an outage without resubmitting the authorization code');
    assert.equal(await js("document.querySelector('#login-confirmation').value"),'');
    assert.equal(forwarded,0);
    await js("document.querySelectorAll('#recent button')[1].click()");
    await until(()=>js("document.querySelector('#account-name').textContent==='Вход не выполнен' && document.querySelectorAll('#account-limits progress').length===0"));
    await js("document.querySelectorAll('#recent button')[0].click()");
    await until(()=>js("!el('account-logout').hidden && !el('account-logout').disabled"));
    await browserSession.cookies.set({url:'https://claude.ai',name:'test',value:'fixture'});
    await browserSession.cookies.set({url:'https://example.test',name:'unrelated',value:'keep'});
    let confirmed=0;
    dialog.showMessageBox=async()=>({response:++confirmed===1?0:1,checkboxChecked:true});
    await js("el('account-logout').click()");
    await until(()=>confirmed===1);
    await until(()=>js("!el('account-logout').hidden && !el('account-logout').disabled"));
    assert.equal((await browserSession.cookies.get({name:'test'})).length,1);
    await js("el('account-logout').click()");
    await until(()=>js("el('account-name').textContent==='Вход не выполнен' && el('account-logout').hidden"));
    assert.equal((await browserSession.cookies.get({name:'test'})).length,0);
    assert.equal((await browserSession.cookies.get({name:'unrelated'})).length,1);
    await until(()=>js("!el('account-login').hidden && !el('account-login').disabled"));
    await js("el('account-login').click()");
    win=await until(()=>BrowserWindow.getAllWindows().find(w=>w!==panel && w.webContents.getURL().startsWith('https://')));
    assert.equal(win.webContents.session,browserSession);
    await until(()=>child("Boolean(document.getElementById('confirm'))").catch(()=>false));
    const deferred=await outage();
    await offerWhileOffline(deferred);
    deferred.release();
    await until(()=>js("el('account-name').textContent==='fixture@example.test' && !el('setup-dialog').open && el('account-login').hidden && el('account-limits').querySelectorAll('progress').length===2"));
    assert.equal(deferred.verified,1);
    assert.equal(deferred.trace.sent,1);
    assert.equal(deferred.trace.early,false);
    assert.equal(forwarded,0);
    console.log('PASS duplicate OAuth confirmation delivered exactly once after tunnel verification');
    console.log('PASS direct sign-in from sidebar with the same project browser and usage limits');
    console.log('PASS login copy and reopen, cancelled and confirmed project logout, selective browser cleanup');
    console.log('PASS wizard, cancellation/retry, callback state, isolated CLI, immediate account and limits, second project signed out');
  }finally{
    local('isolation.cjs').endSessions();
    proxy?.close();
    await execute('wsl.exe',['--cd','/','--exec','/usr/bin/python3','-I','-c',"import pathlib,re,shutil,sys; root=pathlib.Path.home()/'.local/share/rusich/projects'; assert all(re.fullmatch('[a-f0-9]{64}',x) and (root/x).resolve()==root/x for x in sys.argv[1:]); [shutil.rmtree(root/x,ignore_errors=True) for x in sys.argv[1:]]",...folders.map(id)],{windowsHide:true});
    // Windows may keep the project mount busy briefly after WSL teardown.
    // Retry removal of this test's own directory, and report a persistent lock.
    if(path.dirname(root)===os.homedir() && path.basename(root).startsWith('.rusich-login-test-'))await fs.rm(root,{recursive:true,force:true,maxRetries:12,retryDelay:200});
  }
}
const fixture=`#!/usr/bin/python3 -I
import http.server, json, os, pathlib, subprocess, sys
from urllib.parse import parse_qs,urlsplit,urlencode
marker=pathlib.Path.home()/'.claude/fixture-login'
args=sys.argv[1:]
if args==['--version']:
    print('2.1.332 (Claude Code)')
    sys.exit(0)
if args==['auth','login','--claudeai']:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            assert self.path=='/callback?code=test-only&state=fixture-state'
            marker.touch()
            self.send_response(200); self.end_headers()
        def log_message(self,*a): pass
    with http.server.HTTPServer(('127.0.0.1',0),Handler) as server:
        args={'redirect_uri':'http://localhost:'+str(server.server_port)+'/callback','state':'fixture-state','code_challenge_method':'S256','code_challenge':'fixture'}
        subprocess.run([os.environ['BROWSER'],'https://claude.com/cai/oauth/authorize?'+urlencode(args)],check=True)
        server.handle_request()
    sys.exit(0 if marker.exists() else 1)
if args==['auth','logout']:
    marker.unlink(missing_ok=True)
    sys.exit(0)
if args==['auth','status']:
    print(json.dumps({'loggedIn':marker.exists(),'email':'fixture@example.test','authMethod':'claude.ai','subscriptionType':'pro'}))
else:
    for line in sys.stdin:
        m=json.loads(line); result={} if m['request']['subtype']=='initialize' else {'rate_limits':{'five_hour':{'utilization':37},'seven_day':{'utilization':81}}}
        print(json.dumps({'type':'control_response','response':{'request_id':m['request_id'],'subtype':'success','response':result}}),flush=True)
`;
test().then(()=>assert.deepEqual(shown,[],'test windows must stay hidden')).then(()=>app.exit(0),e=>{console.error(e.message);app.exit(1);});
