// Run with --source for the working tree, otherwise test the packaged Windows app.
// Each phase runs hidden against the same temporary profile, with networking disabled.
const fs=require('node:fs/promises'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const source=process.argv.includes('--source');
const root=path.resolve(__dirname,source?'../..':'../../win-x64/resources/app');
const local=name=>require(path.join(root,name));
const prefix='rusich-settings-qa-';

async function run(){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),prefix)),dir=path.join(home,'PM-Dock');
  try{
    await fs.mkdir(dir);
    const project=path.join(home,'project');await fs.mkdir(project);
    const config={project,recent:[project],isolationVersion:1,wizardDone:true,cli:path.join(home,'absent','claude.exe')};
    await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify(config));
    const env={...process.env,RUSICH_TEST_APPDATA:home,APPDATA:path.join(home,'Roaming'),LOCALAPPDATA:path.join(home,'Local')};
    delete env.ELECTRON_RUN_AS_NODE;
    for(const p of [env.APPDATA,env.LOCALAPPDATA])await fs.mkdir(p,{recursive:true});
    for(const phase of ['start','save','restart']){
      const args=['--user-data-dir='+home,__filename,'--background-test',...(source?['--source']:[]),phase];
      const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,encoding:'utf8',timeout:33000});
      if(child.error)throw child.error;
      assert.equal(child.status,0,child.stderr.slice(-1800));
      assert.ok(child.stdout.includes('PASS '+phase),child.stdout);
      console.log(child.stdout.trim());
    }
  }finally{
    if(path.dirname(home)===os.tmpdir()&&path.basename(home).startsWith(prefix))await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

async function inspect(){
  const {app,session,dialog,BrowserWindow}=require('electron');
  const home=process.env.RUSICH_TEST_APPDATA,phase=process.argv.at(-1),dir=path.join(home,'PM-Dock');
  assert.equal(path.dirname(home),os.tmpdir());assert.ok(path.basename(home).startsWith(prefix));
  app.setPath('appData',home);app.setPath('userData',dir);app.setPath('sessionData',dir);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
  dialog.showErrorBox=()=>app.exit(3);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,reply)=>reply({cancel:true}));
  const onboarding=local('onboarding.cjs');
  onboarding.findClaude=async()=>null;
  local('environment.cjs').Environment.prototype.run=async()=>{};
  local('vpn.cjs').vpnRelay=async()=>({close:async()=>{}});
  local('browser-profile.cjs').lookup=async()=>{throw Error('Offline test');};
  const services=local('workspace-services.cjs').WorkspaceServices.prototype,action=services.action;
  services.action=async function(name,value){return name==='firewall-check'?[]:action.call(this,name,value);};

  const settings=path.join(dir,'settings.json'),workspace=path.join(dir,'workspace.json');
  const original=await fs.readFile(settings),rename=fs.rename;
  const absent=async file=>assert.rejects(fs.stat(file),{code:'ENOENT'});
  let denied=phase==='start'?settings:null,code='EPERM';
  fs.rename=async(a,b)=>{
    if(b===denied)throw Object.assign(Error('fixture '+code),{code});
    return rename(a,b);
  };
  let failure=null;
  process.on('unhandledRejection',e=>{failure=e;});
  local('main.cjs');
  for(let i=0;i<130&&!failure&&!BrowserWindow.getAllWindows().length;i++)await delay(60);
  assert.ifError(failure);
  const win=BrowserWindow.getAllWindows()[0];
  assert.ok(win&&!win.isVisible());
  const js=code=>win.webContents.executeJavaScript(code);
  const until=async predicate=>{
    for(let i=0;i<150;i++){
      assert.ifError(failure);
      if(await js(predicate).catch(()=>false))return;
      await delay(50);
    }
    assert.fail('Timed out waiting for '+predicate);
  };
  const status=()=>js("window.dock('status')");
  const ready="typeof el==='function' && state.project && !busy";
  const clickRetry=()=>js("el('recovery-retry').onclick()");
  if(phase==='start'){
    await until("typeof el==='function' && el('recovery').open && !busy");
    assert.ok((await status()).recoveryOnly);
    assert.ok(await js("el('recovery-reset').hidden && el('recovery-advice').hidden"));
    assert.equal(await js("el('recovery-retry').textContent"),'Повторить сохранение');
    assert.match(await js("el('recovery-files').textContent"),/settings\.json/);
    assert.deepEqual(await fs.readFile(settings),original);
    code='ENOSPC';
    await clickRetry();
    assert.ok(await js("el('recovery').open && !el('recovery-retry').disabled && el('recovery-reset').hidden"));
    assert.match(await js("el('recovery-info').textContent"),/место/);
    assert.deepEqual(await fs.readFile(settings),original);
    denied=null;
    await clickRetry();
    await until(ready);
    assert.ok(!await js("el('recovery').open"));
    assert.equal((await status()).project,JSON.parse(original).project);
    assert.equal(JSON.parse(await fs.readFile(settings)).cli,null);
    assert.deepEqual(await fs.readFile(settings+'.bak'),original);
    assert.ok(!(await fs.readdir(dir)).some(name=>name.includes('.damaged-')));
    console.log('PASS start: EPERM opens recovery, ENOSPC keeps retry available, successful retry preserves original settings and project');
  }else if(phase==='save'){
    await until(ready);
    await absent(workspace);
    denied=workspace;
    await js("perform('connector-add',{name:'calendar',url:'https://calendar.example.test/mcp'})");
    assert.match(await js("el('connector-note').textContent"),/не сохранены/);
    assert.deepEqual((await status()).connectors,[]);
    await absent(workspace);await absent(workspace+'.bak');
    const chosen=path.join(home,'claude.exe');await fs.writeFile(chosen,'empty fixture');
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[chosen]});
    onboarding.findClaude=onboarding.installClaude=async()=>chosen;
    denied=settings;
    assert.equal(JSON.parse(original).wizardDone,false);
    for(const name of ['cli','discover-cli','install-cli','wizard-done']){
      await js("run('"+name+"',{project:state.project})");
      assert.match(await js("el('message').textContent"),/EPERM/);
      const state=await status();
      assert.equal(state.cli,null);assert.equal(state.wizard,true);
      assert.deepEqual(await fs.readFile(settings),original);
    }
    denied=null;
    await js("run('wizard-done')");
    const data=JSON.parse(await fs.readFile(settings));
    assert.equal(data.wizardDone,true);
    assert.equal(data.cli,null);
    console.log('PASS save: no uncommitted backup, failed EXE selection, discovery, installation and wizard finish leave state unchanged');
  }else{
    await until(ready);
    const state=await status();
    assert.deepEqual(state.connectors,[]);
    assert.equal(state.cli,null);
    assert.equal(state.wizard,false);
    await absent(workspace);await absent(workspace+'.bak');
    await js("perform('connector-add',{name:'calendar',url:'https://calendar.example.test/mcp'})");
    assert.equal((await status()).connectors.length,1);
    assert.deepEqual(await fs.readFile(workspace+'.bak'),await fs.readFile(workspace));
    const chosen=path.join(home,'claude.exe');
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[chosen]});
    await js("run('cli')");
    assert.equal((await status()).cli,await fs.realpath(chosen));
    assert.equal(JSON.parse(await fs.readFile(settings)).cli,await fs.realpath(chosen));
    console.log('PASS restart: no rejected connector or EXE after restart, successful writes update both disk and app');
  }
  assert.ifError(failure);
  assert.ok(!win.isVisible());
}
if(process.versions.electron)inspect().then(()=>require('electron').app.exit(0),e=>{console.error(e);require('electron').app.exit(1);});
else run().catch(e=>{console.error(e);process.exitCode=1;});
