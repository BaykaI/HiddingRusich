// Use a disposable project and two loopback-only gateways. Do not touch the OS
// adapter, any installed VPN service, live account, or user's browser profile.
const {app,BrowserWindow,session}=require('electron');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const net=require('node:net');
const os=require('node:os');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const vpn=require('../vpn.cjs');
const profiles=require('../browser-profile.cjs');

process.argv.push('--background-test');
app.disableHardwareAcceleration();
const shown=[];
app.on('browser-window-created',(_,win)=>{
  if(win.isVisible())shown.push(win.id);
  win.on('show',()=>shown.push(win.id));
});
const data=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'rusich-net-'));
const appData=path.join(data,'PM-Dock');
require('node:fs').mkdirSync(appData);
app.setPath('appData',data);
app.setPath('userData',appData);
app.setPath('sessionData',appData);

async function until(test,label){
  const deadline=Date.now()+18000;
  while(Date.now()<deadline){
    const result=await test();
    if(result)return result;
    await delay(50);
  }
  throw Error('Timed out waiting for '+label);
}
async function listen(server,port=0){
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
function request(options){
  return new Promise((resolve,reject)=>{
    const req=http.get({...options,agent:false,signal:AbortSignal.timeout(3500)},res=>{
      res.resume();
      res.once('end',()=>resolve(res.statusCode));
      res.once('error',reject);
    });
    req.once('error',reject);
  });
}
const sockets=new Set();
const seen=[];
const upstream=http.createServer((req,res)=>{
  const url=new URL(req.url);
  seen.push(url.pathname);
  res.setHeader('Cache-Control','no-store');
  if(url.pathname==='/page'){
    res.setHeader('Content-Type','text/html');
    res.end('<title>Network fixture</title><form method="post" action="/submit"><input id="draft" name="draft"></form>');
  }else if(['/proxy.bin','/vpn.bin'].includes(url.pathname)){
    res.setHeader('Content-Disposition','attachment; filename="'+url.pathname.slice(1)+'"');
    res.end('after recovery');
  }else if(['/proxy','/vpn','/browser','/download'].includes(url.pathname)){
    if(url.pathname==='/download')res.setHeader('Content-Disposition','attachment; filename="unfinished.bin"');
    res.setHeader('Content-Length',1024*1024);
    res.write('Partial '+url.pathname+'\n');
    res.write(Buffer.alloc(65536));
    // Keep requests in flight. A transport outage must interrupt these bodies.
  }else res.end('ready\n');
});
upstream.on('connection',socket=>{
  sockets.add(socket);
  socket.on('error',()=>{});
  socket.once('close',()=>sockets.delete(socket));
});
upstream.on('connect',(req,socket)=>{
  if(req.url==='127.0.0.1:'+control.address().port){
    seen.push('control-tunnel');
    socket.end('HTTP/1.1 503 Fixture\r\n\r\n');
    return;
  }
  assert.equal(req.url,'claude.ai:443');
  socket.end('HTTP/1.1 200 Connection established\r\n\r\n');
});
let directHits=0,connections=0;
const control=http.createServer((req,res)=>{directHits++;res.end('outside');});
control.on('connection',()=>connections++);

async function test(){
  const project=await fs.mkdtemp(path.join(os.homedir(),'.rusich-network-test-'));
  const id=crypto.createHash('sha256').update(project.toLowerCase()).digest('hex');
  const bin=require('../onboarding.cjs').guestExe(appData);
  const port=await listen(upstream);
  const controlPort=await listen(control);
  const address='http://127.0.0.1:'+controlPort+'/probe';
  const secureAddress=address.replace(/^http:/,'https:');
  const proxy='http://127.0.0.1:'+port;
  let online=true,drop,lookups=0,exit=77,gate;
  const gateways=new Set();
  // Only the Windows adapter helper is substituted. Proxy auth, the Electron
  // proxy configuration, transfers, chat transport and WSL isolation are real.
  vpn.vpnRelay=async(value,onExit)=>vpn.managedRelay(async()=>{
    if(!online)throw Error('Amnezia offline');
    if(value)assert.equal(new URL(value).origin,proxy);
    const clients=new Set();
    const tunnel=net.createServer(client=>{
      clients.add(client);
      client.once('close',()=>clients.delete(client));
      const peer=net.connect(port,'127.0.0.1');
      client.on('error',()=>peer.destroy());
      peer.on('error',()=>client.destroy());
      peer.once('close',()=>client.destroy());
      client.once('close',()=>peer.destroy());
      client.pipe(peer).pipe(client);
    });
    const helper={url:'http://127.0.0.1:'+await listen(tunnel),closed:false,stop(){
      if(helper.closed)return;
      helper.closed=true;
      gateways.delete(helper);
      for(const client of clients)client.destroy();
      tunnel.close();
    }};
    gateways.add(helper);
    drop=()=>{online=false;helper.stop();helper.onExit('adapter-lost');};
    return helper;
  },onExit);
  // The local HTTP tunnel below does not host Claude's public TLS endpoints.
  vpn.checkServices=async()=>({ok:true,note:'Локальный тест маршрута'});
  profiles.lookup=async relay=>{
    const authorization='Basic '+Buffer.from('dock:'+relay.secret).toString('base64');
    const status=await request({host:'127.0.0.1',port:relay.port,path:'http://region.test/lookup',
      headers:{'Proxy-Authorization':authorization}});
    if(status!==200)throw Error('Region route offline');
    lookups++;
    if(gate)await gate;
    return profiles.region('192.0.2.'+exit,'GB','Europe/London');
  };
  try{
    await fs.writeFile(path.join(appData,'settings.json'),JSON.stringify({project,recent:[project],wizardDone:true,isolationVersion:1}));
    await fs.mkdir(path.dirname(bin),{recursive:true});
    const fixture=await fs.readFile(path.join(__dirname,'network-guest.py'),'utf8');
    await fs.writeFile(bin,fixture.replaceAll('\r\n','\n'));
    require('../main.cjs');
    const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')),'app');
    const ui=code=>panel.webContents.executeJavaScript(code);
    await until(()=>ui("Boolean(window.dock && document.querySelector('#cli')?.textContent.includes('WSL 2'))"),'CLI');
    await until(()=>ui("el('account-name').textContent==='fixture@example.test'"),'isolated test account');
    await ui("window.started=0;window.onChatUpdate(update=>{if(update.type==='started')window.started++;if(update.type==='rows')for(const row of update.rows)if(row.role==='Claude')window.partial=row.text;});true");
    await ui("window.dock('proxy',"+JSON.stringify(proxy)+")");
    const profile=session.fromPartition('persist:pm-'+id);
    const host=()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/browser-tabs.html'));
    const open=()=>ui("window.dock('browser-link',{project:state.project,url:'http://browser.test/page'})");
    const send=name=>ui("window.partial='';window.dock('send',{run:"+JSON.stringify(crypto.randomUUID())+",text:"+JSON.stringify(name)+"})");
    const typeDraft=text=>ui("el('draft').value="+JSON.stringify(text)+";el('draft').dispatchEvent(new Event('input'))");
    const check=()=>ui("window.dock('network')");
    const staged=async()=>{
      const entries=await fs.readdir(path.join(appData,'browser-transfers'),{recursive:true,withFileTypes:true})
        .catch(error=>{if(error.code==='ENOENT')return [];throw error;});
      return entries.filter(entry=>entry.isFile()).map(entry=>entry.name);
    };
    const inside=(url='http://browser.test/probe')=>profile.fetch(url,{cache:'no-store',signal:AbortSignal.timeout(3500)}).then(r=>r.ok,()=>false);
    for(const mode of ['proxy','vpn']){
      const beforeFiles=await fs.readdir(project);
      if(mode==='vpn')await ui("window.dock('proxy','')");
      await check();
      await open();
      const browser=host();
      const wc=browser.contentView.children.at(-1).webContents;
      const page=code=>wc.executeJavaScript(code);
      const marker=await page("document.getElementById('draft').value=String(Math.random())");
      const pageRequests=seen.filter(entry=>entry==='/page').length;
      assert.equal(await inside(),true);
      assert.ok(seen.includes('/probe'),'probe must reach the project proxy');
      assert.equal(await inside(address),false,'project callback guard blocks Windows loopback');
      const tunnels=seen.filter(entry=>entry==='control-tunnel').length;
      assert.equal(await inside(secureAddress),false);
      assert.ok(seen.filter(entry=>entry==='control-tunnel').length>tunnels,'HTTPS CONNECT must reach test proxy');
      const before=directHits;
      const beforeConnections=connections;
      await ui("el('new').click();window.partial='';true");
      await typeDraft(mode);
      assert.equal(await ui("el('send').disabled"),false);
      await ui("el('send').click();true");
      await until(async()=>await ui("window.partial")==='Partial /'+mode,'streamed response');
      await page(`window.partial=false;window.done=false;
        fetch('/browser').then(async response=>{
          const reader=response.body.getReader();
          const first=await reader.read();
          window.partial=first.value.length>0;
          while(!(await reader.read()).done){}
          window.done='complete';
        }).catch(()=>window.done='interrupted');true`);
      await until(()=>page('window.partial'),'browser body');
      let downloaded;
      profile.once('will-download',(_,item)=>{downloaded=item;});
      wc.downloadURL('http://browser.test/download');
      await until(()=>downloaded?.getReceivedBytes()>0,'download bytes');
      assert.equal(downloaded.getState(),'progressing');
      await until(async()=>(await staged()).length>0,'staged file');
      let endState='';
      downloaded.once('done',(_,state)=>{endState=state;});
      if(mode==='proxy'){
        const closed=once(upstream,'close');
        upstream.close();
        for(const socket of sockets)socket.destroy();
        await closed;
      }else await drop();
      await until(()=>endState,'terminal download event');
      assert.ok(['cancelled','interrupted'].includes(endState),'download should end without publishing');
      await until(async()=>(await staged()).length===0,'partial file cleanup');
      await until(()=>ui("Boolean(state.route?.recovering && state.route?.interrupted && el('exit-info').hidden && el('guard-state').textContent==='Переподключение')"),'automatic offline status');
      const item=await until(()=>ui("!live && list.find(row=>row.id===selected)"),'interrupted task in chat history');
      assert.equal(item.interrupted,true,mode+' task must be marked interrupted');
      const rows=item.messages;
      assert.equal(await ui("el('resume-chat')?.disabled"),true,'cannot prepare continuation offline');
      assert.ok(rows.some(row=>row.role==='Claude' && row.text==='Partial /'+mode));
      assert.ok(rows.some(row=>row.role==='Система'),'partial answer must have an interruption notice');
      assert.ok(!rows.some(row=>row.text==='Finished fixture response'));
      assert.ok(!wc.isDestroyed() && !browser.isDestroyed(),'tunnel loss must keep loaded tabs');
      await until(()=>page('window.done'),'browser stream end');
      assert.equal(await page('window.done'),'interrupted');
      await page("document.querySelector('form').requestSubmit();true");
      assert.equal(await inside(),false,'browser used direct fallback');
      assert.equal(await inside(address),false,'control origin must remain blocked');
      assert.equal(await inside(secureAddress),false,'HTTPS direct route must remain blocked');
      assert.equal(connections,beforeConnections,'browser attempted a direct connection after interruption');
      assert.equal(directHits,before,'control origin reached directly from browser');
      assert.equal(await request({host:'127.0.0.1',port:controlPort,path:'/probe'}),200);
      assert.equal(directHits,before+1);
      await assert.rejects(check());
      await assert.rejects(open());
      const blocked=await send('restored');
      const blockedRows=blocked.list.find(row=>row.id===blocked.id).messages;
      assert.ok(blockedRows.some(row=>row.role==='Система'),'offline chat must report an error');
      assert.ok(!blockedRows.some(row=>row.role==='Claude'),'offline chat produced a reply');
      assert.deepEqual(await fs.readdir(project),beforeFiles,'partial downloads must not be published');
      const previous=lookups;
      let verified;
      gate=new Promise(resolve=>{verified=resolve;});
      exit++;
      if(mode==='proxy')await listen(upstream,port);
      else online=true;
      await until(()=>lookups>previous,'private verification before recovery');
      assert.equal(await inside(),false,'unverified route exposed to browser');
      assert.ok(await ui("state.route?.recovering"));
      const started=await ui('window.started');
      verified();gate=null;
      await until(()=>ui("el('exit-ip').textContent==='192.0.2."+exit+"' && !el('exit-info').hidden && el('guard-state').textContent==='Через Amnezia'"),'recovered status');
      const resumeDraft=()=>ui("el('resume-chat').click();el('draft').value");
      assert.equal(await ui("el('resume-chat')?.disabled"),false);
      assert.match(await resumeDraft(),/Продолжи.*Не повторяй отправку форм и команд/);
      await until(()=>ui("!accountLoading && !el('send').disabled"),'account rechecked after recovery');
      assert.equal(await ui("el('send').disabled"),false);
      const custom='Мой черновик для '+mode;
      await typeDraft(custom);
      await ui("el('new').click();true");
      assert.equal(await ui("el('draft').value"),'');
      await ui("Array.from(el('history').querySelectorAll('button')).find(b=>b.textContent==="+JSON.stringify(mode)+").click();true");
      assert.equal(await ui('selected'),item.id);
      assert.equal(await ui("el('draft').value"),custom);
      assert.equal(await resumeDraft(),custom,'continuation must not overwrite an existing draft');
      assert.equal(host(),browser);
      assert.equal(await page("document.getElementById('draft').value"),marker);
      assert.equal(seen.filter(entry=>entry==='/page').length,pageRequests,'page reloaded');
      assert.equal(seen.filter(entry=>entry==='/'+mode).length,1,'model request replayed');
      assert.ok(!seen.includes('/submit'),'form replayed');
      assert.equal(await inside(),true);
      host().contentView.children.at(-1).webContents.downloadURL('http://browser.test/'+mode+'.bin');
      await until(async()=>await fs.readFile(path.join(project,mode+'.bin'),'utf8').catch(()=>null)==='after recovery','complete download after recovery');
      assert.equal(await ui('window.started'),started,'preparing a draft must not submit another task');
      const saved=await ui("window.dock('history').then(items=>items.find(row=>row.id===selected))");
      assert.equal(saved.interrupted,true);
      assert.deepEqual(saved.messages,rows,'preparing a draft changed the saved conversation');
      assert.equal(seen.filter(entry=>entry==='/'+mode).length,1,'continuation submitted another model request');
      assert.ok(!seen.includes('/submit'),'continuation replayed a form');
      const resume=await send('restored');
      assert.ok(resume.list.find(row=>row.id===resume.id).messages.some(row=>row.text==='Finished fixture response'));
      browser.destroy();
      console.log('PASS '+mode+' outage during browser stream, download and WSL chat response; automatic verified recovery, retained tab, interrupted history, manual continuation draft preserved without submission or form replay, new chat completed');
    }
    assert.deepEqual(shown,[]);
  }finally{
    require('../isolation.cjs').endSessions();
    for(const helper of gateways)helper.stop();
    for(const socket of sockets)socket.destroy();
    if(upstream.listening)upstream.close();
    control.close();
    const cleanup="import pathlib,re,shutil,sys; root=pathlib.Path.home()/'.local/share/rusich/projects'; name=sys.argv[1]; assert re.fullmatch('[a-f0-9]{64}',name) and (root/name).resolve()==root/name; shutil.rmtree(root/name,ignore_errors=True)";
    await execute('wsl.exe',['--cd','/','--exec','/usr/bin/python3','-I','-c',cleanup,id],{windowsHide:true});
    if(path.dirname(project)===os.homedir() && path.basename(project).startsWith('.rusich-network-test-'))
      await fs.rm(project,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  }
}
test().then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});
