// node test/spec21/integration.cjs [--source]
// Check the full setup and chat route with no Claude installed and a local app-server fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');

async function run(){
  const data=await fs.mkdtemp(path.join(os.homedir(),'rusich-integration21-'));
  try{
    const env={...process.env,RUSICH_TEST_APPDATA:data};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+data,__filename,'--background-test',...process.argv.slice(2)];
    env.RUSICH_NODE=process.execPath;
    const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:60000});
    if(child.error)throw child.error;
    process.exitCode=child.status??1;

  }finally{await fs.rm(data,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}
async function until(check){
  const limit=Date.now()+10000;
  while(Date.now()<limit){
    const value=await check();
    if(value)return value;
    await delay(50);
  }
  throw Error('Timed out waiting for '+check);
}
async function test(){
  const unlockPhrase=process.env.RUSICH_TEST_LOCK_PASSWORD;
  delete process.env.RUSICH_TEST_LOCK_PASSWORD;
  assert.ok(unlockPhrase,'Set RUSICH_TEST_LOCK_PASSWORD for the screen unlock test.');
  const {app,BrowserWindow,session}=require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.commandLine.appendSwitch('force-device-scale-factor','1');
  app.commandLine.appendSwitch('disable-background-networking');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(1)));
  const data=process.env.RUSICH_TEST_APPDATA;
  assert.ok(data && path.basename(data).startsWith('rusich-integration21-'));
  const config=path.join(data,'PM-Dock'),folder=path.join(data,'museum');
  const id=crypto.createHash('sha256').update(folder.toLowerCase()).digest('hex');
  const profile=path.join(config,'profiles',id);
  await fs.mkdir(profile,{recursive:true});await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({project:folder,recent:[folder],wizardDone:true,isolationVersion:1}));
  const local=name=>require(path.join(root,name));
  const node=process.env.RUSICH_NODE;
  const engine=local('codex-engine.cjs');
  const flag=path.join(config,'fixture-in');
  const fixture=path.join(data,'server.cjs');
  const trace=[],opened=[];
  await fs.writeFile(fixture,`
    const fs=require('node:fs');
    const flag=process.env.RUSICH_FLAG;
    const threadId='01932b25-e6dc-7a95-85c3-c467700df7f0',turnId='t';
    if(process.argv.at(-1)==='--version'){console.log('codex-cli 0.177.4');process.exit(0);}
    const send=(method,params)=>console.log(JSON.stringify({method,params}));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      const reply=result=>console.log(JSON.stringify({id,result}));
      if(method==='initialize')reply({});
      if(method==='account/read')reply({account:fs.existsSync(flag)?{type:'chatgpt',email:'qa@example.test',planType:'plus'}:null});
      if(method==='account/login/start'){
        reply({type:'chatgptDeviceCode',loginId:'session-test',verificationUrl:'https://auth.openai.com/codex/device',userCode:'QA-0123'});
        send('account/login/completed',{loginId:'unrelated',success:true});
        const timer=setInterval(()=>{if(fs.existsSync(flag)){clearInterval(timer);send('account/login/completed',{loginId:'session-test',success:true});}},30);
        process.stdin.once('end',()=>clearInterval(timer));
      }
      if(method==='account/logout'){fs.rmSync(flag,{force:true});reply({});}
      if(method==='model/list')reply({data:[{model:'gpt-test',displayName:'GPT Test',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]});
      if(method==='account/rateLimits/read')reply({rateLimits:{primary:{usedPercent:38,windowDurationMins:300},secondary:{usedPercent:100,windowDurationMins:10080}}});
      if(method==='thread/start' || method==='thread/resume')reply({thread:{id:threadId}});
      if(method==='turn/start'){
        reply({turn:{id:turnId}});
        const item={id:'a',type:'agentMessage',text:'Отвечает Codex'};
        send('item/started',{threadId,turnId,item:{...item,text:''}});
        send('item/agentMessage/delta',{threadId,turnId,itemId:item.id,delta:'Отвечает '});
        const finish=setInterval(()=>{
          if(!fs.existsSync(flag+'.finish'))return;
          clearInterval(finish);
          send('item/completed',{threadId,turnId,item});
          send('turn/completed',{threadId,turn:{id:turnId,status:'completed'}});
        },50);
        process.stdin.once('end',()=>clearInterval(finish));
      }
    });
  `);
  let installed=false;
  engine.exe=()=>node;
  engine.installed=async()=>installed;
  engine.install=async({relay})=>{assert.equal(relay.port,9);installed=true;return {version:'0.177.4'};};
  local('environment.cjs').Environment.prototype.run=async function(){this.info={step:'ready',note:'WSL'};};
  local('onboarding.cjs').findClaude=async()=>null;
  local('workspace-services.cjs').WorkspaceServices.prototype.action=async function(action){if(action==='firewall-check')return [];throw Error('Unexpected '+action);};
  local('vpn.cjs').vpnRelay=async()=>({port:9,secret:'fixture',close:async()=>{}});
  local('browser-profile.cjs').lookup=async()=>({locale:'en-US',timeZone:'UTC'});
  const tabs=local('project-tabs.cjs');
  let group;
  tabs.ProjectTabs=class extends tabs.ProjectTabs{constructor(...a){super(...a);group=this;}};
  local('isolation.cjs').session=async spec=>{
    assert.equal(spec.provider,'codex');
    assert.equal(spec.engine,node);
    assert.equal(spec.folder,folder);
    assert.equal(spec.connectors,undefined);
    assert.equal(spec.relay.port,9);
    trace.push(spec.mode);
    return {exe:node,cwd:folder,isolated:true,provider:'codex',readOnly:spec.readOnly,prefixArgs:[fixture],
      env:{...process.env,RUSICH_FLAG:flag},dispose(){}};
  };
  app.setPath('appData',data);app.setPath('userData',config);app.setPath('sessionData',config);
  local('main.cjs');
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  session.fromPartition('persist:pm-'+id).protocol.handle('https',async req=>{
    assert.equal(new URL(req.url).hostname,'auth.openai.com');opened.push(req.url);
    return new Response('<title>QA</title><p>Confirm</p>',{headers:{'Content-Type':'text/html'}});
  });
  const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
  const js=code=>panel.webContents.executeJavaScript(code);
  const wait=code=>until(()=>js(code).catch(()=>false)).catch(async e=>{
    console.error(code,trace,await js("({provider,ready:state.codexReady,note:state.codexNote,version:state.codexVersion,installed:state.codexInstalled,msg:el('message').textContent,wizard:el('setup-note').textContent,account:el('account-note').textContent,accountLoading,busy})"));
    throw e;
  });
  const click=name=>js("el('"+name+"').click()");
  await wait("typeof state==='object' && state.project && !busy");
  await js("chooseProvider('codex');el('open-setup').click()");
  await wait("!busy && provider==='codex' && state.environment.step==='ready' && !el('setup-codex').disabled");
  await click('setup-codex');
  await wait("state.codexReady && !busy && !accountLoading && signedOut()");
  assert.ok(await js("state.codexVersion==='0.177.4' && !state.engineReady && !el('setup-account').hidden"));
  console.log('PASS Codex-only wizard install, WSL version check and signed-out account through main IPC');
  await click('setup-login');
  await wait("el('codex-device-code').textContent==='QA-0123'");
  await until(()=>opened.length && group?.active?.manualOnly && !group?.active?.loadingInitial);
  assert.ok(!group.window.isVisible());
  await click('setup-cancel-login');
  await wait("!loginProject && !accountLoading && !el('setup-login').disabled");
  await click('setup-login');
  await until(()=>opened.length>=2);
  await fs.writeFile(flag,'ok');
  await wait("!busy && !loginProject && !el('setup-dialog').open && el('account-name').textContent==='qa@example.test'");
  assert.deepEqual(await js("Array.from(el('account-limits').querySelectorAll('progress'),bar=>bar.value)"),[62,0]);
  assert.ok(await js("Array.from(el('task-model').options,x=>x.value).includes('gpt-test')"));
  console.log('PASS Private project tab for device sign-in, cancellation, retry, matching completion, models and two quotas');
  await js("el('draft').value='Проверить Codex';el('draft').dispatchEvent(new Event('input'));el('send').click()");
  await wait("!!live?.ready && el('thread').innerText.includes('Отвечает')");
  await click('lock-app');
  const screen=await until(()=>panel.rusichLock.view && !panel.rusichLock.view.webContents.isLoading() && panel.rusichLock.view.webContents);
  await fs.writeFile(flag+'.finish','done');
  await wait("!live && el('thread').innerText.includes('Отвечает Codex')");
  assert.ok(panel.rusichLock.locked);
  await screen.executeJavaScript("input.value="+JSON.stringify(unlockPhrase)+";form.requestSubmit();true").catch(()=>{});
  await until(()=>!panel.rusichLock.locked);
  const item=await js("list.find(row=>row.id===selected)");
  assert.equal(item.provider,'codex');assert.ok(item.codexThreadId && !item.session);
  assert.equal(item.modelAccess,'ok');
  assert.ok(trace.includes('chat') && trace.includes('login'));
  console.log('PASS Codex chat stream completes while locked, saved history and thread ID restored on unlock');
  require('electron').dialog.showMessageBox=async()=>({response:1});
  await wait("!accountLoading && !el('account-logout').disabled && !el('account-logout').hidden");
  await click('account-logout');
  await wait("!busy && !accountLoading && signedOut()");
  await assert.rejects(fs.stat(flag),{code:'ENOENT'});
  assert.ok(!panel.isVisible());
  console.log('PASS Codex logout invalidates account, no Claude login or Windows popup');
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else run().catch(error=>{console.error(error);process.exitCode=1;});
