// Regression checks from compare196. Run with Node, optionally with --source.
// Each hidden Electron process gets its own profile. No API, terminal or WSL calls.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const source=process.argv.includes('--source');
const root=path.resolve(__dirname,source?'../..':'../../win-x64/resources/app');
const local=name=>require(path.join(root,name));
const valid={
  'settings.json':JSON.stringify({wizardDone:true,cli:null,recent:['Demo'],isolationVersion:1}),
  'workspace.json':JSON.stringify({projects:{},auto:false,source:'folder'})
};
const damaged={'settings.json':'{"recent":["Demo"],"profilePaths":{','workspace.json':'{"projects":{'};
const configs=Object.keys(valid);
const broken=mode=>configs.filter(file=>mode==='both'||mode==='backup'||file===mode+'.json');
const prefix='rusich-compare20-';
async function start(){
  for(const mode of process.argv.includes('--workspace-ui')?['workspace-ui']:['control','workspace','settings','both','backup','first','panel']){
    const home=await fs.mkdtemp(path.join(os.tmpdir(),prefix));
    try{
      const data=path.join(home,'PM-Dock');
      const env={...process.env,RUSICH_TEST_APPDATA:home,APPDATA:path.join(home,'Roaming'),LOCALAPPDATA:path.join(home,'Local')};
      delete env.ELECTRON_RUN_AS_NODE;
      for(const folder of [data,env.APPDATA,env.LOCALAPPDATA])await fs.mkdir(folder);
      if(mode!=='first')for(const file of configs){
        await fs.writeFile(path.join(data,file),broken(mode).includes(file)?damaged[file]:valid[file]);
        if(mode==='backup')await fs.writeFile(path.join(data,file+'.bak'),valid[file]);
      }
      const args=['--user-data-dir='+home,__filename,'--background-test',...(source?['--source']:[]),mode];
      const run=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,encoding:'utf8',timeout:33000});
      if(run.error)throw run.error;
      if(run.status!==0)throw Error('Failed '+mode+' '+run.stderr.slice(-1800));
      console.log('PASS',source?'source':'packaged',mode,await fs.readFile(path.join(home,'result.json'),'utf8'));
    }finally{
      if(path.dirname(home)===os.tmpdir() && path.basename(home).startsWith(prefix))
        await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}
function controls(win){
  const js=code=>win.webContents.executeJavaScript(code);
  const until=async code=>{
    for(let i=0;i<150;i++){if(await js(code))return;await delay(60);}
    throw Error('Timeout '+code+' · '+await js("document.body.innerText.slice(-700)"));
  };
  return {js,until};
}
async function testStartup(mode,home,data,BrowserWindow){
  if(mode==='workspace-ui'){
    const crypto=require('node:crypto'),{publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
    const project=path.join(home,'project'),feed=path.join(home,'feed');
    await Promise.all([fs.mkdir(project),fs.mkdir(feed)]);
    await fs.writeFile(path.join(data,'settings.json'),JSON.stringify({project,recent:[project],wizardDone:true,isolationVersion:1}));
    await fs.writeFile(path.join(data,'workspace.json'),JSON.stringify({projects:{},auto:false,source:'folder',releaseDir:feed}));
    const service=local('workspace-services.cjs').WorkspaceServices;
    service.prototype.releaseKey=async()=>publicKey;
    const body=Buffer.from('local test data'),version='1000.0.0',name='Rusich-Setup-'+version+'-x64.exe';
    const manifest=Buffer.from(JSON.stringify({version,name,size:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex')}));
    await fs.writeFile(path.join(feed,'release.json'),manifest);
    await fs.writeFile(path.join(feed,'release.sig'),crypto.sign(null,manifest,privateKey));
    await fs.writeFile(path.join(feed,name),body);
  }
  local('onboarding.cjs').findClaude=async()=>null;
  local('vpn.cjs').vpnRelay=async()=>{throw Error('Offline test');};
  local('environment.cjs').Environment.prototype.run=async action=>assert.equal(action,'environment-check');
  local('main.cjs');
  for(let i=0;i<120&&!BrowserWindow.getAllWindows().length;i++)await delay(60);
  const [win]=BrowserWindow.getAllWindows();
  assert.ok(win,'No panel');
  assert.ok(!win.isVisible());
  const {js,until}=controls(win);
  await until("typeof el==='function' && typeof window.dock==='function' && document.readyState==='complete'");
  const status=()=>js("window.dock('status')");
  const read=file=>fs.readFile(path.join(data,file),'utf8');
  if(mode==='workspace-ui'){
    await until("!busy && state.project && !el('settings-open').disabled");
    const go=page=>js("document.querySelector('[data-page="+page+"]').click()");
    await js("el('settings-open').click()");
    await go('mcp');
    await js("el('page-mcp').querySelector('details').open=true;el('connector-name').value='example';el('connector-url').value='https://calendar.example.test/mcp'");
    const rename=fs.rename;
    fs.rename=async(a,b)=>{
      if(b===path.join(data,'workspace.json'))throw Object.assign(Error('ENOSPC'),{code:'ENOSPC'});
      return rename(a,b);
    };
    try{
      await js("el('connector-add').click()");
      await until("el('connector-note').textContent.includes('не сохранены')");
      assert.equal((await status()).connectors.length,0);
      assert.ok(await js("el('connector-list').children.length===0 && el('connector-name').value==='example'"));
    }finally{fs.rename=rename;}
    await js("el('connector-add').click()");
    await until("el('connector-list').children.length===1");
    assert.equal((await status()).connectors.length,1);
    await go('release');
    const cached=path.join(data,'updates','Rusich-Setup-1000.0.0-x64.exe');
    for(const trigger of ['settings','install','check']){
      await js("el('release-check').click()");
      await until("!el('release-install').hidden && state.update==='1000.0.0'");
      await fs.unlink(cached);
      if(trigger==='settings'){await go('mcp');await go('release');}
      if(trigger==='install')await js("el('release-install').click()");
      if(trigger==='check'){
        await fs.unlink(path.join(home,'feed','release.json'));
        await js("el('release-check').click()");
      }
      await until("el('release-install').hidden && el('release-note').textContent.includes('заново')");
      assert.doesNotMatch(await js("el('release-note').textContent"),/ENOENT|Доступна сохранённая/);
      assert.equal((await status()).update,null);
    }
    return {MCP:'rollback and retry',missingPackage:'settings, install and check',hidden:!win.isVisible()};
  }
  if(mode==='first'){
    await until("el('setup-dialog').open && !busy && !setupAction('project-create').disabled");
    await js("setupAction('project-create').click()");
    await until("!busy && Boolean(state.project)");
    const folder=path.join(home,'RusichProjects','Первый проект');
    assert.deepEqual(await fs.readdir(folder),[]);
    assert.equal((await status()).project,folder);
    const saved=JSON.parse(await read('settings.json'));
    assert.equal(saved.project,folder);
    assert.deepEqual(saved.recent,[folder]);
    return {created:path.relative(home,folder),empty:true};
  }
  const problems=broken(mode);
  const archives=async file=>(await fs.readdir(data)).filter(n=>n.startsWith(file+'.damaged-'));
  async function intact(){
    for(const file of configs){
      assert.equal(await read(file),problems.includes(file)?damaged[file]:valid[file]);
      assert.deepEqual(await archives(file),[]);
    }
  }
  if(problems.length && mode!=='backup'){
    await until("el('recovery').open && !el('recovery-reset').disabled");
    const blocked=await status();
    assert.equal(blocked.recoveryOnly,true);
    assert.deepEqual(blocked.problems.filter(p=>p.blocked).map(p=>p.name).sort(),problems);
    await intact();
    await js("el('recovery-reset').click()");
    await until("el('recovery').open && !el('recovery-cancel').hidden");
    await intact();
    assert.equal((await status()).recoveryOnly,true);
    await js("el('recovery-reset').click()");
  }
  await until("!el('recovery').open && !busy && Array.isArray(state.recent)");
  const after=await status();
  assert.ok(!after.recoveryOnly);
  if(mode==='backup'){
    assert.deepEqual(after.recoveryProblems.filter(p=>p.restored).map(p=>p.name).sort(),problems);
    assert.equal(after.auto,false);
  }
  for(const file of configs){
    if(!problems.includes(file) || mode==='backup')assert.equal(await read(file),valid[file]);
    if(problems.includes(file)){
      const archived=await archives(file);
      assert.equal(archived.length,1);
      assert.equal(await read(archived[0]),damaged[file]);
      assert.ok(JSON.parse(await read(file)));
    }
  }
  assert.deepEqual(after.recent,problems.includes('settings.json')&&mode!=='backup'?[]:['Demo']);
  return {archived:problems,autoRestore:mode==='backup',recent:after.recent};
}
async function testPanel(home,data,{BrowserWindow,ipcMain}){
  const project=path.join(home,'sample'),files=local('project-files.cjs');
  const paths=['A/plan.txt','B/plan.txt'];
  for(const file of paths){
    await fs.mkdir(path.dirname(path.join(project,file)),{recursive:true});
    await fs.writeFile(path.join(project,file),'demo');
  }
  const state={project,profileKey:'demo',engineReady:true,wizard:false,autoCheckEnvironment:false,recent:[project],connectors:[],environment:{step:'ready'}};
  ipcMain.handle('dock',(_,action,p)=>{
    if(['status','region','environment-check'].includes(action))return state;
    if(['history','terminal-attach','terminal-sessions'].includes(action))return [];
    if(action==='account')return {loggedIn:false};
    if(action==='files')return files.list(project,p.path,p.since);
    if(action==='attach-project')return files.attachProject(data,project,p);
    throw Error('unexpected IPC '+action);
  });
  const win=new BrowserWindow({width:1300,height:840,show:false,skipTaskbar:true,webPreferences:{
    backgroundThrottling:false,offscreen:true,preload:path.join(root,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const {js,until}=controls(win);
  const ready="!busy && !accountLoading && el('account-name').textContent==='Вход не выполнен'";
  await win.loadFile(path.join(root,'index.html'));await until(ready);
  const signedOut=await js("el('draft').value='Проверка';el('draft').dispatchEvent(new Event('input'));({login:!el('chat-login').hidden && !el('chat-login').disabled,send:!el('send').disabled,wizard:el('setup-finish').textContent})");
  assert.deepEqual(signedOut,{login:true,send:false,wizard:'Войти позже'});
  const model=await js("showModels([{value:'demo-old',name:'Old',effort:['high']}]);setTaskOptions({model:'demo-old',effort:'high',mode:'plan'});showModels([{value:'demo-new',name:'New',effort:['medium']}]);({catalog:modelCatalog.map(m=>m.value),selected:el('task-model').value,outgoing:taskOptions()})");
  assert.deepEqual(model,{catalog:['demo-new'],selected:'',outgoing:{model:'',effort:'',mode:'plan'}});
  assert.deepEqual(local('panel-terminal.cjs').cliSettings(model.outgoing),['--permission-mode','plan']);
  await js("el('attach').click()");
  for(const d of ['A','B']){
    await until("el('picker-files').querySelectorAll('button.picker-folder').length===2");
    await js("Array.from(el('picker-files').querySelectorAll('button')).find(b=>b.textContent==='"+d+"').click()");
    await until("!!el('picker-files').querySelector('input')");
    await js("el('picker-files').querySelector('input').click()");
    if(d==='A')await js("el('picker-breadcrumbs').firstElementChild.click()");
  }
  assert.deepEqual(await js("Array.from(el('picker-selected').children,b=>b.textContent)"),paths.map(p=>p+' ×'));
  await js("el('picker-attach').click()");await until("!el('attachment-picker').open");
  assert.deepEqual(await js("attachments.map(x=>x.source)"),paths);
  const sent=await files.payload(data,await js("attachments"),'Demo',project);
  assert.deepEqual(sent.refs.map(ref=>ref.source),paths);
  assert.deepEqual(sent.content.filter(b=>b.text?.includes('Путь в проекте')).map(b=>b.text.split('Путь в проекте: ')[1]),paths);
  const width=await js("for(let i=0;i<5;i++)el('artifact-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}));el('artifact-divider').getAttribute('aria-valuenow')");
  assert.equal(width,'49');
  await win.loadFile(path.join(root,'index.html'));await until(ready);
  assert.equal(await js("el('artifact-divider').getAttribute('aria-valuenow')"),width);
  return {signedOut,model,paths,width};
}
async function inspect(){
  const electron=require('electron'),{app,session,dialog,BrowserWindow}=electron;
  const mode=process.argv.at(-1),home=process.env.RUSICH_TEST_APPDATA,data=path.join(home,'PM-Dock');
  assert.equal(path.dirname(home),os.tmpdir());assert.ok(path.basename(home).startsWith(prefix));
  app.setPath('appData',home);app.setPath('userData',data);app.setPath('sessionData',data);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
  dialog.showErrorBox=(_title,message)=>{console.error(message);app.exit(3);};
  dialog.showMessageBox=async()=>{throw Error('Unexpected native dialog');};
  process.on('unhandledRejection',e=>{console.error(e);app.exit(4);});
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const result=mode==='panel'?await testPanel(home,data,electron):await testStartup(mode,home,data,BrowserWindow);
  await fs.writeFile(path.join(home,'result.json'),JSON.stringify(result));
}
if(process.versions.electron){
  const {app}=require('electron');
  inspect().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
}else start().catch(e=>{console.error(e);process.exitCode=1;});
