// Independent observations on a local build. Windows are always hidden. No external API or user profile.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'../../win-x64/resources/app');
const local=name=>require(path.join(root,name));
async function start(){
  const results={};
  for(const name of ['control','workspace','settings','panel']){
    const home=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-compare-'));
    try{
      const data=path.join(home,'PM-Dock');
      await fs.mkdir(data);
      await fs.writeFile(path.join(data,'settings.json'),JSON.stringify({wizardDone:true,cli:null,recent:['Demo'],isolationVersion:1}));
      if(['workspace','settings'].includes(name))await fs.writeFile(path.join(data,name+'.json'),name==='settings'?'{"recent":["Demo"],"profilePaths":{':'{"projects":{');
      const env={...process.env,RUSICH_TEST_APPDATA:home};
      delete env.ELECTRON_RUN_AS_NODE;
      const run=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+home,__filename,'--background-test',name],{env,windowsHide:true,encoding:'utf8',timeout:33000});
      if(run.error)throw run.error;
      if(run.status!==0)throw Error('Failed '+name+' '+run.stderr.slice(-500));
      results[name]=JSON.parse(await fs.readFile(path.join(home,'result.json'),'utf8'));
      console.log(name,JSON.stringify(results[name]));
    }finally{
      if(path.dirname(home)===os.tmpdir()&&path.basename(home).startsWith('rusich-compare-'))await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
  assert.equal(results.control.created,true);
  await fs.writeFile(path.join(__dirname,'observations.json'),JSON.stringify(results,null,2));
}
async function inspect(){
  const {app,session,ipcMain,dialog,BrowserWindow}=require('electron');
  const mode=process.argv.at(-1),home=process.env.RUSICH_TEST_APPDATA,data=path.join(home,'PM-Dock');
  assert.equal(path.dirname(home),os.tmpdir());assert.ok(path.basename(home).startsWith('rusich-compare-'));
  app.setPath('appData',home);app.setPath('userData',data);app.setPath('sessionData',data);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  const result={};
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
  dialog.showErrorBox=(_title,message)=>{result.warning=message;};
  dialog.showMessageBox=async()=>({response:0});
  app.on('window-all-closed',()=>{});
  process.on('unhandledRejection',e=>{result.rejection=e.name;result.module=(e.stack.match(/workspace-services\.cjs:\d+/)||[])[0]});
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  if(mode!=='panel'){
    local('onboarding.cjs').findClaude=async()=>null;
    const target=path.join(data,(mode==='workspace'?'workspace':'settings')+'.json');
    const before=await fs.readFile(target,'utf8');
    local('main.cjs');
    for(let i=0;i<100&&!result.rejection&&!BrowserWindow.getAllWindows().length;i++)await delay(60);
    await delay(350);
    result.created=BrowserWindow.getAllWindows().length>0;
    const after=await fs.readFile(target,'utf8');
    result.changed=before!==after;
    if(mode!=='workspace')result.recentAfter=JSON.parse(after).recent;
    result.configFiles=(await fs.readdir(data)).filter(n=>/workspace|settings/.test(n));
  }else{
    const project=path.join(home,'sample'),files=local('project-files.cjs');
    for(const dir of ['A','B']){
      await fs.mkdir(path.join(project,dir),{recursive:true});
      await fs.writeFile(path.join(project,dir,'plan.txt'),'demo');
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
    const panel=new BrowserWindow({width:1300,height:840,show:false,skipTaskbar:true,webPreferences:{backgroundThrottling:false,offscreen:true,preload:path.join(root,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    const js=s=>panel.webContents.executeJavaScript(s);
    const until=async s=>{for(let i=0;i<140;i++){if(await js(s))return;await delay(45);}throw Error('timeout '+s+' '+await js("el('picker-note').textContent"));};
    const ready="!busy && !accountLoading && el('account-name').textContent==='Вход не выполнен'";
    await panel.loadFile(path.join(root,'index.html'));await until(ready);
    result.signedOut=await js("el('draft').value='Проверка';el('draft').dispatchEvent(new Event('input'));({account:el('account-name').textContent,sendEnabled:!el('send').disabled,wizard:el('setup-finish').textContent})");
    result.model=await js("showModels([{value:'demo-old',name:'Old',effort:['high']}]);setTaskOptions({model:'demo-old',effort:'high',mode:'plan'});showModels([{value:'demo-new',name:'New',effort:['medium']}]);({catalog:modelCatalog.map(m=>m.value),selected:el('task-model').selectedOptions[0].text,outgoing:taskOptions()})");
    result.terminal=local('panel-terminal.cjs').cliSettings(result.model.outgoing);
    await js("el('attach').click()");
    for(const d of ['A','B']){
      await until("el('picker-files').querySelectorAll('button.picker-folder').length===2");
      await js("Array.from(el('picker-files').querySelectorAll('button')).find(b=>b.textContent==='"+d+"').click()");
      await until("!!el('picker-files').querySelector('input')");
      await js("el('picker-files').querySelector('input').click()");
      if(d==='A')await js("el('picker-breadcrumbs').firstElementChild.click()");
    }
    result.picked=await js("Array.from(el('picker-selected').children,b=>b.textContent)");
    await js("el('picker-attach').click()");await until("!el('attachment-picker').open");
    result.attached=await js("attachments.map(x=>x.source)");
    const sent=await files.payload(data,await js("attachments"),'Demo');
    result.pathsInLocalPayload=sent.content.filter(b=>b.text?.includes('Путь в проекте')).map(b=>b.text.split('Путь в проекте: ')[1]);
    result.width=await js("for(let i=0;i<5;i++)el('artifact-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}));el('artifact-divider').getAttribute('aria-valuenow')");
    await panel.loadFile(path.join(root,'index.html'));await until(ready);
    result.widthReloaded=await js("el('artifact-divider').getAttribute('aria-valuenow')");
  }
  await fs.writeFile(path.join(home,'result.json'),JSON.stringify(result));
}
if(process.versions.electron){
  const {app}=require('electron');
  inspect().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
}else start().catch(e=>{console.error(e);process.exitCode=1;});
