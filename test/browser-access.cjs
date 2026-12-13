// node test/browser-access.cjs [--packaged] [--out=...]
// Test the actual panel IPC and tab strip with a temporary profile and no remote pages.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,process.argv.includes('--packaged')?'../win-x64/resources/app':'..');
const output=process.argv.find(arg=>arg.startsWith('--out='))?.slice(6);
async function run(){
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-tab-access-'));
  try{
    const env={...process.env,RUSICH_TEST_APPDATA:data};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+data,__filename,'--background-test',...process.argv.slice(2)];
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
  const {app,BrowserWindow,session}=require('electron');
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
  await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({project:folder,recent:[folder],wizardDone:true,isolationVersion:1}));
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
  const renamed=await main("window.dock('rename-chat',{project:state.project,id:'museum',title:'  Новое имя  '})");
  assert.equal(renamed[0].title,'Новое имя');
  await delay(200);
  assert.equal(await js("assignment.selectedOptions[0].text"),'Новое имя','The open access menu must reflect a rename immediately');
  assert.equal(await js("document.querySelector('.group').textContent"),'Новое имя');
  console.log('PASS renamed chat in tab group and access menu');
  win.setContentSize(660,500);
  page.setBackgroundThrottling(false);
  page.debugger.attach('1.3');
  const cmd=(name,args)=>page.debugger.sendCommand(name,args);
  await cmd('Emulation.setFocusEmulationEnabled',{enabled:true});
  await until(()=>js("innerWidth===660"));
  const click=async selector=>{
    const [x,y]=await js("(()=>{const r=document.querySelector("+JSON.stringify(selector)+").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
    await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    for(const type of ['mousePressed','mouseReleased'])await cmd('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  };
  const key=async key=>{
    for(const type of ['rawKeyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:{ArrowDown:40,Escape:27,Enter:13,End:35}[key]});
  };
  const shot=async(name,height=82)=>{
    if(!output)return;
    await fs.mkdir(output,{recursive:true});
    page.invalidate();
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await delay(240);
    const image=await page.capturePage({x:0,y:0,width:660,height},{stayAwake:true});
    assert.ok(!image.isEmpty());
    await fs.writeFile(path.join(output,name+'.png'),image.toPNG());
  };
  const picked=()=>js("assignment.querySelector('selectedcontent').textContent");
  assert.equal(await picked(),'Новое имя');
  assert.equal(await js("getComputedStyle(assignment).appearance"),'base-select');
  assert.equal(await js("getComputedStyle(assignment,'::picker(select)').appearance"),'base-select');
  assert.equal(await js("getComputedStyle(assignment).color"),'rgb(49, 40, 31)');
  await shot('browser-tab');
  const original=tab.view.getBounds();
  const open=async()=>{
    await click('#assignment');
    await until(()=>js("assignment.matches(':open')"));
    await until(()=>tab.view.getBounds().y>82);
    const bounds=tab.view.getBounds();
    assert.equal(bounds.height,original.height);
    const [left,top,right,bottom]=await js("(()=>{const r=assignment.options[0].getBoundingClientRect();return [r.left,r.top,r.right,assignment.options[2].getBoundingClientRect().bottom]})()");
    assert.ok(left>0 && right<=660 && top>=82 && bottom<=bounds.y,JSON.stringify({left,right,top,bottom,bounds}));
  };
  const closed=async()=>{
    await until(()=>js("!assignment.matches(':open')"));
    await until(()=>tab.view.getBounds().y===82);
  };
  await open();await shot('browser-menu',tab.view.getBounds().y);
  await key('Escape');await closed();
  assert.equal(await picked(),'Новое имя');
  console.log('PASS custom access menu, native guest bounds, visible owner at 660px and Escape');
  await click('#new-tab');
  await until(()=>group.drafting);
  assert.ok(await js("!draft.hidden && !waiting.hidden && !document.querySelector('#tabs .active') && !address.value && document.getElementById('reload').disabled"));
  await open();await key('Escape');await closed();
  assert.ok(group.drafting && await js("!draft.hidden"));
  await open();
  await click('#assignment option:nth-of-type(2)');await closed();
  assert.ok(await js("!draft.hidden && assignment.value===':manual' && assignment.title.includes('Новая вкладка')"));
  assert.ok(group.drafting && !tab.manualOnly && tab.chatId==='museum');
  await shot('browser-new',460);
  await click('#cancel-draft');
  await until(()=>!group.drafting);
  assert.equal(await picked(),'Новое имя');
  assert.ok(await js("draft.hidden && waiting.hidden && address.value.includes('museum.example.test') && !!document.querySelector('#tabs .active')"));
  console.log('PASS new tab draft hides existing page, separate permissions, cancellation');
  tab.busy=true;
  await open();await click('#assignment option:nth-of-type(2)');await closed();
  await until(()=>js("message.textContent.includes('Дождитесь')"));
  assert.equal(await picked(),'Новое имя');
  tab.busy=false;
  await open();await click('#assignment option:nth-of-type(2)');await closed();
  await until(()=>tab.manualOnly && !tab.chatId);
  assert.equal(await picked(),'Только для меня');
  assert.ok(await js("!message.textContent && assignment.parentElement.dataset.mode==='manual'"));
  await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:200,y:40});
  await shot('browser-manual');
  console.log('PASS busy assignment, retry, cleared notice and manual-only indicator');
  group.registerChats(Array.from({length:20},(_,i)=>({id:'extra-'+i,title:'Диалог '+(i+1)})));
  await until(()=>js("assignment.options.length===23"));
  await open();await key('End');await delay(100);
  const bottom=await js("assignment.lastElementChild.getBoundingClientRect().bottom");
  assert.ok(bottom>82 && bottom<=tab.view.getBounds().y);
  await key('Enter');await closed();
  await until(()=>tab.chatId==='extra-19');
  assert.equal(await picked(),'Диалог 20');
  console.log('PASS keyboard access to the last of 23 options');
  const second=group.add(prefs,'https://second.example.test/',tab.chatId,'Диалог 20');
  await second.webContents.loadURL('data:text/html;charset=utf-8,<title>Second</title>');
  second.loadingInitial=false;
  group.update();
  await until(()=>js("address.value==='https://second.example.test/' && document.querySelectorAll('.tab').length===2"));
  const typed='not-submitted.example.test';
  const typeAddress=async()=>{
    await click('#address');
    await js('address.select()');
    await cmd('Input.insertText',{text:typed});
    assert.equal(await js('address.value'),typed);
  };
  await typeAddress();
  await second.webContents.executeJavaScript("document.title='Updated'");
  await until(()=>js("document.querySelector('.tab.active .tab-name')?.textContent==='Updated'"));
  assert.equal(await js('address.value'),typed,'Same-tab updates must preserve address input');
  await click('.tab.active button:last-child');
  await until(()=>js("document.querySelectorAll('.tab').length===1 && currentAddress==='https://museum.example.test/'"));
  assert.equal(await js('address.value'),tab.initialURL,'Closing the active tab must discard its unfinished address');
  console.log('PASS address input survives page updates and clears on tab close');
  await typeAddress();
  const third=group.add(prefs,'https://third.example.test/',tab.chatId,'Диалог 20');
  await until(()=>js("currentAddress==='https://third.example.test/'"));
  assert.equal(await js('address.value'),third.initialURL,'A tab change from chat must refresh even a focused address');
  await click('#new-tab');
  await until(()=>group.drafting);
  await typeAddress();
  group.select(tab.tabId,false);
  await until(()=>js("currentAddress==='https://museum.example.test/'"));
  assert.equal(await js('address.value'),typed,'A separate new-tab draft survives background changes');
  await click('#cancel-draft');
  await until(()=>!group.drafting);
  assert.equal(await js('address.value'),tab.initialURL);
  console.log('PASS focused address on chat switch and independent new-tab draft');
  page.debugger.detach();
  assert.ok(!win.isVisible() && !panel.isVisible());
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else run().catch(error=>{console.error(error);process.exitCode=1;});
