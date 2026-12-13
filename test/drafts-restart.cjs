// Real Electron processes, Windows credential storage, two temporary projects.
// No network or Claude Code calls; close the panel normally so quit hooks run.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const delay=require('node:timers/promises').setTimeout;
const prefix='rusich-restart-';
const damaged=Buffer.from('fixture: damaged encrypted draft');
const root=path.resolve(__dirname,process.argv.includes('--source')?'..':'../win-x64/resources/app');
function fixture(home){
  const first=path.join(home,'first'),second=path.join(home,'second'),data=path.join(home,'PM-Dock');
  const profile=folder=>path.join(data,'profiles',createHash('sha256').update(folder.toLowerCase()).digest('hex'));
  return {first,second,data,profile};
}
async function run(){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),prefix));
  const {first,second,data,profile}=fixture(home);
  try{
    await Promise.all([first,second,profile(first)].map(folder=>fs.mkdir(folder,{recursive:true})));
    await fs.writeFile(path.join(first,'plan.txt'),'fixture body');
    const history=JSON.stringify([{id:'first-chat',title:'Диалог',messages:[]},{id:'older',title:'Архив',messages:[]}]);
    await fs.writeFile(path.join(profile(first),'conversations.json'),history);
    await fs.writeFile(path.join(data,'settings.json.bak'),JSON.stringify({project:first,recent:[first,second],cli:null,wizardDone:true,isolationVersion:1}));
    await fs.writeFile(path.join(data,'workspace.json.bak'),JSON.stringify({projects:{},auto:false,source:'folder'}));
    const file=path.join(profile(first),'drafts.bin');
    let intact;
    for(const phase of ['write','restore','empty','history','damaged','locked','reopen']){
      if(phase==='damaged')await fs.writeFile(file,damaged);
      const env={...process.env,RUSICH_TEST_APPDATA:home,APPDATA:path.join(home,'Roaming'),LOCALAPPDATA:path.join(home,'Local')};
      delete env.ELECTRON_RUN_AS_NODE;
      for(const folder of [env.APPDATA,env.LOCALAPPDATA])await fs.mkdir(folder,{recursive:true});
      const args=['--user-data-dir='+home,__filename,'--background-test',...process.argv.slice(2),phase];
      const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,encoding:'utf8',timeout:35000});
      if(child.error)throw child.error;
      assert.equal(child.status,0,child.stderr.slice(-1400));
      assert.ok(child.stdout.includes('TEST OK '+phase),child.stdout);
      if(phase==='write'){
        for(const folder of [first,second]){
          const bytes=await fs.readFile(path.join(profile(folder),'drafts.bin'));
          assert.ok(!bytes.includes('private-') && !bytes.includes('plan.txt'));
        }
      }else if(phase==='restore')await assert.rejects(fs.stat(path.join(profile(first),'drafts.bin')),{code:'ENOENT'});
      if(phase==='history'){
        assert.equal(await fs.readFile(path.join(profile(first),'conversations.json'),'utf8'),history);
        assert.ok((await fs.stat(file)).size>0);
      }
      if(phase==='damaged'){
        const archives=(await fs.readdir(profile(first))).filter(n=>n.startsWith('drafts.bin.damaged-'));
        assert.equal(archives.length,1);
        assert.deepEqual(await fs.readFile(path.join(profile(first),archives[0])),damaged);
        intact=await fs.readFile(file);
        assert.ok(!intact.includes('private-') && !intact.equals(damaged));
      }
      if(phase==='locked')assert.deepEqual(await fs.readFile(file),intact);
      console.log('PASS '+phase+' · '+({
        write:'encrypted drafts and separate profiles, second chat and unsent new chat restored on project return',
        restore:'restart restores selected chat, attachment and task mode',
        empty:'cleared drafts do not reappear',
        history:'delayed history write failure preserves new and existing drafts with attachments, no started event',
        damaged:'damaged draft archived byte for byte before new encrypted write, failed archive leaves original intact',
        locked:'read failure leaves original untouched and new draft available in memory across chat and project switches',
        reopen:'replacement draft survives a full restart'
      })[phase]);
    }
  }finally{
    if(path.dirname(home)===os.tmpdir() && path.basename(home).startsWith(prefix))await fs.rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
async function test(){
  const {app,session,dialog,BrowserWindow}=require('electron');
  const home=process.env.RUSICH_TEST_APPDATA,phase=process.argv.at(-1);
  assert.equal(path.dirname(home),os.tmpdir());assert.ok(path.basename(home).startsWith(prefix));
  const {first,second,data,profile}=fixture(home);
  const draftFile=path.join(profile(first),'drafts.bin'),historyFile=path.join(profile(first),'conversations.json');
  app.setPath('appData',home);app.setPath('userData',data);app.setPath('sessionData',data);
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
  dialog.showErrorBox=()=>app.exit(3);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const local=file=>require(path.join(root,file));
  local('onboarding.cjs').findClaude=async()=>null;
  local('vpn.cjs').vpnRelay=async()=>{throw Error('Offline test');};
  local('environment.cjs').Environment.prototype.run=async action=>assert.equal(action,'environment-check');
  if(phase==='history')Object.defineProperty(local('environment.cjs').Environment.prototype,'ready',{get(){return true;}});
  if(phase==='locked'){
    const read=fs.readFile;
    fs.readFile=async(p,...args)=>{
      if(p===draftFile)throw Object.assign(Error('test read error'),{code:'EACCES'});
      return read(p,...args);
    };
  }
  local('main.cjs');
  for(let i=0;i<200 && !BrowserWindow.getAllWindows().length;i++)await delay(40);
  const win=BrowserWindow.getAllWindows()[0];
  assert.ok(win && !win.isVisible());
  const js=code=>win.webContents.executeJavaScript(code);
  for(let i=0;i<200;i++){
    if(await js("typeof el==='function' && !busy && state.project && state.durableDrafts && !accountLoading && (openedDrafts.has(state.profileKey) || temporaryDrafts.has(state.profileKey))").catch(()=>false))break;
    await delay(50);
  }
  assert.equal(await js('state.project'),first);
  assert.equal(await js('state.auto'),false);
  const type=text=>js("el('draft').value="+JSON.stringify(text)+";el('draft').dispatchEvent(new Event('input'))");
  const change=async folder=>{await js("run('recent',"+JSON.stringify(folder)+")");assert.equal(await js("state.project"),folder);};
  const form=()=>js("[selected,el('draft').value,attachments.map(f=>f.source),taskOptions().mode]");
  const attach=()=>js("window.dock('attach-project',{project:state.project,path:'plan.txt'}).then(f=>commitAttachments([f]))");
  const until=async condition=>{
    for(let i=0;i<100;i++){if(await js(condition))return;await delay(35);}
    throw Error('Timed out waiting for '+condition);
  };
  if(phase==='write'){
    assert.equal(await js("state.recoveryProblems.filter(p=>p.missing && p.restored).length"),2);
    await type('private-dialog');
    await change(second);
    assert.deepEqual(await form(),[null,'',[],'default']);
    await type('private-second');
    await change(first);
    assert.deepEqual(await form(),['first-chat','private-dialog',[],'default']);
    await js("switchChat('older')");
    await change(second);await change(first);
    assert.deepEqual(await form(),['older','',[],'default']);
    await js("el('new').click(); el('task-mode').value='plan'; el('task-mode').dispatchEvent(new Event('change'))");
    await attach();
    await type('private-new');
    await change(second);await change(first);
    assert.deepEqual(await form(),[null,'private-new',['plan.txt'],'plan']);
    await js("for(let i=0;i<42;i++){el('draft').value='private-new-'+i;el('draft').dispatchEvent(new Event('input'))}true");
  }else if(phase==='restore'){
    assert.deepEqual(await form(),[null,'private-new-41',['plan.txt'],'plan']);
    assert.equal(await js("window.dock('preview',{project:state.project,ref:attachments[0]}).then(p=>p.body)"),'fixture body');
    await js("el('chips').querySelector('button').click(); el('task-mode').value='default'; el('task-mode').dispatchEvent(new Event('change'))");
    await type('');
    await js("switchChat('first-chat')");
    assert.deepEqual(await form(),['first-chat','private-dialog',[],'default']);
    await type('');
  }else if(phase==='empty'){
    assert.deepEqual(await form(),['first-chat','',[],'default']);
    await js("el('new').click()");
    assert.deepEqual(await form(),[null,'',[],'default']);
    await change(second);
    assert.deepEqual(await form(),[null,'private-second',[],'default']);
    await change(first);
  }else if(phase==='history'){
    const rename=fs.rename;
    let failed=0;
    fs.rename=async(a,b)=>{
      if(b!==historyFile)return rename(a,b);
      await delay(120);failed++;
      throw Object.assign(Error('fixture history write error'),{code:'EACCES'});
    };
    await js("window.events=[];window.onChatUpdate(e=>window.events.push(e.type));renderAccount({loggedIn:true,email:'user@example.test',models:[]});controls()");
    for(const id of ['first-chat',null]){
      await js("switchChat("+JSON.stringify(id)+")");
      await type('private-unsent-'+id);await attach();
      assert.equal(await js("el('send').disabled"),false);
      await js("run('send')");
      assert.match(await js("el('message').textContent"),/Не удалось записать сообщение/);
      assert.deepEqual(await form(),[id,'private-unsent-'+id,['plan.txt'],'default']);
      assert.deepEqual(await js('window.events'),[]);
      assert.equal(await js("el('send').disabled"),false);
    }
    assert.equal(failed,2);
    const saved=await js("window.dock('drafts-load',{profile:state.profileKey})");
    assert.equal(saved.items.length,2);
    for(const [id,value] of saved.items){
      assert.equal(value.text,'private-unsent-'+id);
      assert.equal(value.files[0].source,'plan.txt');
    }
  }else if(phase==='damaged'){
    assert.match(await js("el('draft-notice').textContent"),/исходный файл/);
    await js("switchChat('older');switchChat('first-chat')");
    assert.deepEqual(await fs.readFile(draftFile),damaged);
    const write=fs.writeFile;
    fs.writeFile=async(p,...args)=>{
      if(String(p).startsWith(draftFile+'.damaged-'))throw Object.assign(Error('archive full'),{code:'ENOSPC'});
      return write(p,...args);
    };
    await type('private-before-retry');
    await until("el('draft-notice').textContent.includes('не сохранены')");
    assert.deepEqual(await fs.readFile(draftFile),damaged);
    fs.writeFile=write;
    await type('private-recovered');
    await until("el('draft-notice').hidden");
    await js("switchChat(null);switchChat('first-chat')");
    assert.deepEqual(await form(),['first-chat','private-recovered',[],'default']);
  }else if(phase==='locked'){
    assert.match(await js("el('draft-notice').textContent"),/только в этом окне/);
    await type('private-in-memory');await attach();
    await js("switchChat(null);switchChat('first-chat')");
    await change(second);assert.equal(await js("el('draft-notice').hidden"),true);
    await change(first);
    assert.deepEqual(await form(),['first-chat','private-in-memory',['plan.txt'],'default']);
    assert.equal(await js("el('draft-notice').hidden"),false);
    assert.equal(await js("sessionStorage.getItem('rusich.drafts')"),null);
  }else{
    assert.equal(phase,'reopen');
    assert.deepEqual(await form(),['first-chat','private-recovered',[],'default']);
    assert.equal(await js("el('draft-notice').hidden"),true);
  }
  assert.ok(!win.isVisible());
  console.log('TEST OK '+phase);
  win.close();
}
if(process.versions.electron)test().catch(error=>{console.error(error);require('electron').app.exit(1);});
else run().catch(error=>{console.error(error);process.exitCode=1;});
