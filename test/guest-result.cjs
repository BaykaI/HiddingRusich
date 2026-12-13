// A hidden Electron guest serves fixtures from a per-session protocol handler.
// A rejecting loopback proxy records unexpected attempts. No live requests.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const base=path.resolve(__dirname,process.argv.includes('--packaged')?'../win-x64/resources/app':'..');
const {openGuestResult,guestResultUrl}=require(path.join(base,'guest-result.cjs'));

async function start(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-guest-'));
  try{
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+tmp,__filename,...process.argv.slice(2)];
    const proc=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:45000});
    if(proc.error)throw proc.error;
    process.exitCode=proc.status??1;
  }finally{
    if(path.dirname(tmp)===os.tmpdir() && path.basename(tmp).startsWith('rusich-guest-'))
      await fs.rm(tmp,{recursive:true,force:true,maxRetries:5});
  }
}
async function run(){
  const {app,session,BrowserWindow,dialog}=require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
  dialog.showErrorBox=()=>app.exit(3);
  app.on('window-all-closed',()=>{});
  await app.whenReady();
  const proxy=require('node:http').createServer();
  const connects=[];
  proxy.on('connect',(req,socket)=>{connects.push(req.url);socket.destroy();});
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const controller=new AbortController();
  const relay={port:proxy.address().port,secret:'fixture',signal:controller.signal};
  const geo={locale:'en-US',timeZone:'America/New_York'};
  let live=true;
  const current=()=>live;
  const parent=new BrowserWindow({show:false,skipTaskbar:true});
  const open=(url,options={})=>openGuestResult({url,relay,geo,current,parent,backgroundTest:true,...options});
  const good='https://claude.ai/public/artifacts/abc-123';
  const profile=session.fromPartition('persist:fixture-test');
  await profile.cookies.set({url:good,name:'private',value:'logged_in'});
  const requests=[],guests=[];
  app.on('session-created',ses=>{
    guests.push(ses);
    ses.protocol.handle('https',async req=>{
      requests.push([req.method,req.url]);
      assert.equal(req.headers.get('cookie'),null);
      if(req.url.endsWith('/share/private'))return Response.redirect('https://claude.ai/login?token=redacted',302);
      if(req.url.endsWith('/share/other'))return Response.redirect('https://external.test/page?token=redacted',302);
      return new Response('<title>Published</title><body>Guest</body>',{headers:{'Content-Type':'text/html'}});
    });
  });
  try{
    for(const url of [null,'','https://claude.ai/chat/test','https://www.claude.ai/public/chat/test','https://claude.ai/login',
      'https://claude.ai.example/share/test','https://claude.ai:444/artifact/name','http://claude.ai/design/result',
      'https://user:password@claude.ai/share/one','https://claude.ai/public/artifacts/a%2fb','https://claude.ai/share/a/chat',
      'https://127.0.0.1/share/link','file:///c:/demo','javascript:alert(1)']){
      assert.equal(guestResultUrl(url),undefined);
      await assert.rejects(open(url),/ссылка/);
    }
    for(const url of [good,'https://www.claude.ai/share/one','https://claude.ai/code/design/canvas_2?version=11#preview',
      'https://claude.ai/artifact/name','https://claude.ai/artifacts/id/'])assert.equal(guestResultUrl(url),url);
    await assert.rejects(open(good,{relay:{...relay,paused:true}}),/Amnezia/);
    await assert.rejects(open(good,{relay:{...relay,port:'no-proxy'}}),/Amnezia/);
    await assert.rejects(open(good,{current:()=>false}),/Amnezia/);
    assert.equal(guests.length,0);
    let win=await open(good);
    const wc=win.webContents,ses=wc.session;
    const js=code=>wc.executeJavaScript(code);
    assert.equal(win.isVisible(),false);
    assert.match(win.getTitle(),/^Просмотр без входа/);
    assert.equal(ses.isPersistent(),false);
    assert.equal(ses.getStoragePath(),null);
    assert.notEqual(ses,profile);
    assert.equal(await ses.resolveProxy(good),'PROXY 127.0.0.1:'+relay.port);
    assert.equal(await ses.resolveProxy('https://127.0.0.1/test'),'PROXY 127.0.0.1:'+relay.port);
    assert.equal(await js("document.body.innerText"),'Guest');
    assert.equal(await js("document.cookie"),'');
    assert.equal(await js("typeof require"),'undefined');
    assert.ok(await js("!window.showOpenFilePicker && !window.showSaveFilePicker && !window.showDirectoryPicker && !window.RTCPeerConnection"));
    assert.equal(await js("window.open('https://claude.ai/share/other')===null"),true);
    assert.equal(await js("Notification.requestPermission()"),'denied');
    assert.equal(await js("fetch('/api/test',{method:'POST'}).then(()=>true,()=>false)"),false);
    assert.equal(await js("fetch('https://external.test/image').then(()=>true,()=>false)"),false);
    assert.equal(BrowserWindow.getAllWindows().length,2);
    const challenge=auth=>{
      let answers;
      wc.emit('login',{preventDefault(){}},{},auth,(...params)=>{answers=params;});
      return answers;
    };
    assert.deepEqual(challenge({isProxy:true,host:'127.0.0.1',port:relay.port}),['dock','fixture']);
    assert.deepEqual(challenge({isProxy:true,host:'other',port:relay.port}),[]);
    assert.deepEqual(challenge({isProxy:false,host:'127.0.0.1',port:relay.port}),[]);
    for(const url of ['https://claude.ai/chat/other','https://claude.ai/settings','https://claude.ai/login','https://external.test']){
      let blocked=false;
      wc.emit('will-frame-navigate',{url,isMainFrame:false,preventDefault(){blocked=true;}});
      assert.ok(blocked);
    }
    let denied=false;
    ses.emit('will-download',{preventDefault(){denied=true;}});
    assert.ok(denied);
    await js("location.href='https://claude.ai/chat/forbidden';void 0");
    await delay(100);
    assert.equal(wc.getURL(),good);
    await js("document.cookie='guest=temporary';localStorage.setItem('test','guest')");
    win.destroy();
    win=await open(good);
    assert.notEqual(win.webContents.session,ses);
    assert.equal(await win.webContents.executeJavaScript("document.cookie || localStorage.getItem('test')"),null);
    assert.equal((await profile.cookies.get({name:'private'}))[0].value,'logged_in');
    live=false;
    for(let i=0;i<30 && !win.isDestroyed();i++)await delay(60);
    assert.ok(win.isDestroyed());
    live=true;
    await assert.rejects(open('https://claude.ai/share/private'),err=>err.message.includes('требует вход') && !err.message.includes('redacted'));
    await assert.rejects(open('https://claude.ai/share/other'),err=>!err.message.includes('redacted'));
    assert.equal(BrowserWindow.getAllWindows().length,1);
    win=await open('https://claude.ai/design/canvas');
    controller.abort();
    assert.ok(win.isDestroyed());
    assert.deepEqual(connects,[]);
    assert.deepEqual(requests,[good,good,'https://claude.ai/share/private','https://claude.ai/share/other','https://claude.ai/design/canvas'].map(url=>['GET',url]));
    console.log('PASS guest preview isolated, hidden, routed through project proxy, no cookies reused, blocked login redirect, permissions, popups, downloads, POST and stale project');
  }finally{
    for(const win of BrowserWindow.getAllWindows())win.destroy();
    proxy.close();
  }
}
if(process.versions.electron){
  const {app}=require('electron');
  run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
}else start().catch(e=>{console.error(e);process.exitCode=1;});
