// node test/spec195/state-audit.cjs · isolated audit of packaged application, no user data
// Test the actual panel IPC and tab strip with a temporary profile and no remote pages.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const output=path.resolve(__dirname,process.argv.includes('--v21')?'../spec21':process.argv.includes('--v203')?'../spec203':process.argv.includes('--v202')?'../spec202':process.argv.includes('--v201')?'../spec201':process.argv.includes('--v20')?'../spec20':'../spec196');
async function run(){
  await fs.mkdir(output,{recursive:true});
  const data=await fs.mkdtemp(path.join(os.homedir(),'rusich-tab-access-'));
  try{
    const env={...process.env,RUSICH_TEST_APPDATA:data};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+data,__filename,'--background-test',...process.argv.slice(2)];
    const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:60000});
    if(child.error)throw child.error;
    process.exitCode=child.status??1;
  }finally{
    if(path.dirname(data)===os.homedir() && path.basename(data).startsWith('rusich-tab-access-'))
      await fs.rm(data,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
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
  const {app,BrowserWindow,session,dialog}=require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('force-device-scale-factor','1');
  app.commandLine.appendSwitch('disable-background-networking');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(1)));
  const data=process.env.RUSICH_TEST_APPDATA;
  assert.ok(data && path.basename(data).startsWith('rusich-tab-access-'));
  const config=path.join(data,'PM-Dock'),folder=path.join(data,'museum');
  const id=crypto.createHash('sha256').update(folder.toLowerCase()).digest('hex');
  const profile=path.join(config,'profiles',id);
  await fs.mkdir(profile,{recursive:true});await fs.mkdir(folder);
  const second=path.join(data,'archive');
  await fs.mkdir(second);
  const secondProfile=path.join(config,'profiles',crypto.createHash('sha256').update(second.toLowerCase()).digest('hex'));
  await fs.mkdir(secondProfile,{recursive:true});
  await fs.writeFile(path.join(secondProfile,'conversations.json'),'[');
  await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({project:folder,recent:[folder,second],wizardDone:true,isolationVersion:1}));
  const chat={id:'museum',title:'Программа выставки',messages:[]};
  await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify([chat]));
  const local=name=>require(path.join(root,name));
  local('vpn.cjs').vpnRelay=async()=>({port:9,secret:'fixture',close:async()=>{}});
  local('browser-profile.cjs').lookup=async()=>({locale:'en-US',timeZone:'UTC'});
  local('onboarding.cjs').findClaude=async()=>null;
  // Hold a reference to the real project tab group so we can exercise busy and idle states.
  const tabs=local('project-tabs.cjs');
  let group;
  tabs.ProjectTabs=class extends tabs.ProjectTabs{
    constructor(...args){super(...args);group=this;}
  };
  local('main.cjs');
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
  const main=code=>panel.webContents.executeJavaScript(code);
  await until(()=>main("typeof state==='object' && state.project && !busy"));
  await main("window.dock('watch-browser',{project:state.project,chatId:'museum'})");
  const win=group.window,page=win.webContents;
  const js=code=>page.executeJavaScript(code);
  await until(()=>js("document.querySelector('#assignment option[value=museum]')?.text==='Программа выставки'"));
  const prefs={partition:'rusich-test-page',contextIsolation:true,sandbox:true,nodeIntegration:false};
  const tab=group.add(prefs,'https://museum.example.test/','museum',chat.title);
  await tab.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<title>Страница проекта</title>'));
  tab.loadingInitial=false;
  group.update();
  await until(()=>js("assignment.value==='museum'"));
  const audit={};
  win.setContentSize(890,510);
  page.setBackgroundThrottling(false);
  page.debugger.attach('1.3');
  const send=(name,params)=>page.debugger.sendCommand(name,params);
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  const click=async selector=>{
    const [x,y]=await js("(()=>{const box=document.querySelector("+JSON.stringify(selector)+").getBoundingClientRect();return [box.x+box.width/2, box.y+box.height/2]})()");
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  };
  const next=group.add(prefs,'https://second.example.test/','museum',chat.title);
  await next.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<title>Вторая вкладка</title>'));
  next.loadingInitial=false;
  group.select(next.tabId,false);
  await until(()=>js("address.value.includes('second.example.test') && document.querySelectorAll('.tab').length===2"));
  await click('#address');
  await js("address.select()");
  await send('Input.insertText',{text:'not-submitted.example.test'});
  await until(()=>js("address.value==='not-submitted.example.test' && editing"));
  await delay(350);
  await click('.tab.active button:last-child');
  await until(()=>js("document.querySelectorAll('.tab').length===1 && currentAddress.includes('museum.example.test')"));
  await delay(1200);
  audit.address=await js("({actual:currentAddress,display:address.value,focused:document.activeElement===address})");
  const capture=async (wc,name,crop)=>{
    wc.setBackgroundThrottling(false);
    wc.invalidate();
    await wc.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await delay(240);
    await fs.writeFile(path.join(output,name+'.png'),(await wc.capturePage(crop,{stayAwake:true})).toPNG());
  };
  await capture(page,'address',{x:0,y:0,width:win.getContentSize()[0],height:82});
  page.debugger.detach();
  panel.setContentSize(1280,790);
  panel.webContents.setBackgroundThrottling(false);
  panel.webContents.debugger.attach('1.3');
  await panel.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  // Model support changes on the second account refresh. No task is sent.
  await main("document.querySelectorAll('dialog[open]').forEach(d=>d.close()); showModels([{value:'opus',name:'Opus',effort:['medium','xhigh']}]); setTaskOptions({model:'opus',effort:'xhigh',mode:'plan'});el('draft').value='Тестовый черновик первого проекта';el('draft').dispatchEvent(new Event('input'));showModels([{value:'opus',name:'Opus',effort:['medium']}]);");
  audit.effort=await main("({offered:effortLevels('opus'),current:taskOptions().effort,choice:el('task-effort').selectedOptions[0].text,feedback:el('message').textContent})");
  await capture(panel.webContents,'effort');
  assert.equal(audit.address.display,audit.address.actual);
  assert.equal(audit.address.focused,false);
  assert.equal(audit.effort.current,'');
  assert.equal(audit.effort.choice,'Авто');
  assert.match(audit.effort.feedback,/Авто/);
  await main("addAttachments([{id:'first-only',name:'Только музей.txt',size:10}])");
  await main("el('recent-fold').open=true;el('recent').children[1].click()");
  await until(()=>main("!busy"));
  audit.change=await main("({second:state.project.endsWith('archive'),firstHeader:el('folder-pick').title.endsWith('museum'),previousThread:selected==='museum',previousText:el('draft').value.includes('первого проекта'),error:!!el('message').textContent})");
  assert.deepEqual(audit.change,{second:false,firstHeader:true,previousThread:true,previousText:true,error:true});
  const assertFirst=async()=>{
    assert.equal(await main("state.project"),folder);
    assert.equal(await main("window.dock('status').then(s=>s.project)"),folder);
    assert.equal(JSON.parse(await fs.readFile(path.join(config,'settings.json'),'utf8')).project,folder);
    assert.match(await main("el('message').textContent"),/Не удалось прочитать историю/);
  };
  await assertFirst();
  await main("el('draft').value+=' · добавлено после ошибки';el('draft').dispatchEvent(new Event('input'));");
  const secondId=path.basename(secondProfile);
  audit.change.savedToSecondKey=await main("Array.from(drafts.keys()).some(k=>["+JSON.stringify(secondId)+","+JSON.stringify(second)+"].includes(JSON.parse(k)[0]))");
  assert.equal(audit.change.savedToSecondKey,false);
  assert.ok(await main("drafts.get(draftKey(state.project,'museum')).files[0].id==='first-only'"));
  await capture(panel.webContents,'project');
  // Repeat with a fresh, unsent conversation. Repair the fixture file and switch twice.
  const switchTo=async folder=>{
    await main("run('recent',"+JSON.stringify(folder)+")");
    await until(()=>main("state.project==="+JSON.stringify(folder)+" && !busy"));
  };
  await switchTo(folder);
  await main("el('new').click(); el('draft').value='Первый проект · новый диалог'; el('draft').dispatchEvent(new Event('input'))");
  // The folder picker and recent list must reject the same faulty profile.
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[second]});
  await main("run('project')");
  await assertFirst();
  await fs.writeFile(path.join(secondProfile,'conversations.json'),'[{"id":"bad","messages":{}}]');
  await main("run('recent',"+JSON.stringify(second)+")");
  await assertFirst();
  assert.equal(await main("el('draft').value"),'Первый проект · новый диалог');
  await fs.writeFile(path.join(secondProfile,'conversations.json'),'[]');
  await switchTo(second);
  audit.change.shownAfterRepair=await main("({inSecond:state.project.endsWith('archive'),headerSecond:el('folder-pick').title.endsWith('archive'),showsFirstDraft:el('draft').value.includes('Первый проект')})");
  await capture(panel.webContents,'repaired');
  assert.deepEqual(audit.change.shownAfterRepair,{inSecond:true,headerSecond:true,showsFirstDraft:false});
  assert.ok(await main("!el('draft').value && !attachments.length && !selected && !list.length"));
  await switchTo(folder);
  // Return to the unsent draft selected at line of departure. Check both
  // drafts, including the attachment in the older conversation.
  assert.ok(await main("selected===null && !attachments.length && el('draft').value==='Первый проект · новый диалог'"));
  await main("el('history').children[0].click()");
  assert.ok(await main("selected==='museum' && el('draft').value.includes('после ошибки') && attachments[0].id==='first-only'"));
  await main("el('new').click()");
  assert.equal(await main("el('draft').value"),'Первый проект · новый диалог');
  panel.webContents.debugger.detach();
  // A damaged history at startup leaves navigation available and the composer locked.
  await switchTo(second);
  await fs.writeFile(path.join(secondProfile,'conversations.json'),'[');
  await panel.loadFile(path.join(root,'index.html'));
  await until(()=>main("typeof state==='object' && state.project && !busy"));
  assert.ok(await main("el('draft').disabled && el('send').disabled && el('attach').disabled && !el('draft').value"));
  await fs.writeFile(path.join(secondProfile,'conversations.json'),'[]');
  await switchTo(second);
  assert.ok(await main("!el('draft').disabled && !el('draft').value"));
  audit.change.recoveredAfterReload=true;
  assert.ok(!win.isVisible() && !panel.isVisible());
  console.log('AUDIT',JSON.stringify(audit));
  await fs.writeFile(path.join(output,'state.json'),JSON.stringify(audit,null,2));
  console.log('PASS tab address, supported effort, atomic project selection, draft and attachment isolation, restart and retry');
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else run().catch(error=>{console.error(error);process.exitCode=1;});
