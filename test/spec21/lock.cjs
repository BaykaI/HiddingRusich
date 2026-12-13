// node test/spec21/lock.cjs [--source]
// Check the independent lock view, cold start, focus and IPC in hidden Electron.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');

async function run(){
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-screen-test-'));
  try{
    const env={...process.env,RUSICH_TEST_APPDATA:data};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+data,__filename,'--background-test',...process.argv.slice(2)];
    for(const phase of ['lock','restart']){
    env.RUSICH_LOCK_PHASE=phase;
    const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:60000});
    if(child.error)throw child.error;
    process.exitCode=child.status??1;
    if(process.exitCode)break;
    }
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
  assert.ok(data && path.basename(data).startsWith('rusich-screen-test-'));
  const config=path.join(data,'PM-Dock'),folder=path.join(data,'museum');
  const id=crypto.createHash('sha256').update(folder.toLowerCase()).digest('hex');
  const profile=path.join(config,'profiles',id);
  await fs.mkdir(profile,{recursive:true});await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({project:folder,recent:[folder],wizardDone:true,isolationVersion:1}));
  const local=name=>require(path.join(root,name));
  const restart=process.env.RUSICH_LOCK_PHASE==='restart';
  const marker=path.join(config,'screen.locked');
  if(restart)assert.ok(await fs.stat(marker));
  local('environment.cjs').Environment.prototype.run=async()=>{};
  local('onboarding.cjs').findClaude=async()=>null;
  local('vpn.cjs').vpnRelay=async()=>{throw Error('offline test');};
  app.setPath('appData',data);app.setPath('userData',config);app.setPath('sessionData',config);
  local('main.cjs');
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
  const js=code=>panel.webContents.executeJavaScript(code);
  const lock=panel.rusichLock;
  const screen=()=>until(()=>lock.view && !lock.view.webContents.isLoading() && lock.view.webContents.getURL().endsWith('/lock.html') && lock.view.webContents);
  await until(()=>js("typeof state==='object' && state.project && !busy").catch(()=>false));
  if(!restart){
    assert.equal(lock.locked,false);
    await js("el('draft').value='Конфиденциальное сообщение';el('draft').dispatchEvent(new Event('input'));el('lock-app').click()");
  }
  const wc=await screen();
  const cover=code=>wc.executeJavaScript(code);
  assert.ok(lock.locked && !panel.isVisible() && lock.persisted);
  assert.equal(panel.contentView.children.at(-1),lock.view);
  await assert.rejects(js("window.dock('send',{text:'forbidden'})"),/заблокирован/);
  assert.ok(await cover("input.type==='password' && !document.body.innerText.includes('Конфиденциальное') && getComputedStyle(document.querySelector('.seal')).animationName==='spin' && !window.dock"));
  if(!restart){
    await until(()=>cover("!document.getElementById('backdrop').hidden"));
    assert.equal(await cover("document.getElementById('backdrop').naturalWidth"),30);
    const dir=path.join(__dirname,process.argv.includes('--source')?'lock-source':'lock');
    await fs.mkdir(dir,{recursive:true});
    // Hidden native child views may have no capture surface on Windows.
    // Render the same file in an offscreen window for the PNG assertions.
    const preview=new BrowserWindow({show:false,skipTaskbar:true,frame:false,enableLargerThanScreen:true,
      webPreferences:{offscreen:true,backgroundThrottling:false,preload:path.join(root,'lock-preload.cjs'),contextIsolation:true,sandbox:true}});
    await preview.loadFile(path.join(root,'lock.html'));
    preview.webContents.send('lock-background',{colors:await cover("document.getElementById('backdrop').src"),persisted:true});
    for(const [w,h] of [[1200,760],[680,540]]){
      panel.setContentSize(w,h);
      preview.setContentSize(w,h);
      await delay(350);
      assert.deepEqual(lock.view.getBounds(),{x:0,y:0,width:w,height:h});
      assert.deepEqual(await preview.webContents.executeJavaScript('[innerWidth,innerHeight]'),[w,h]);
      await delay(250);
      const screenshot=await preview.webContents.capturePage(undefined,{stayAwake:true});
      assert.deepEqual(screenshot.getSize(),{width:w,height:h});
      await fs.writeFile(path.join(dir,w+'x'+h+'.png'),screenshot.toPNG());
    }
    await assert.rejects(preview.webContents.executeJavaScript("window.screenLock.unlock('other-window')"),/Недоступно/);
    preview.destroy();
    await cover("input.value='неверный пароль';form.requestSubmit()");
    await until(()=>cover("!input.disabled && hint.textContent.includes('Неверный') && !input.value"));
    assert.ok(lock.locked);
    console.log('PASS Lock button, native cover, blur, resize, disabled actions and rejected password');
  }
  await cover("input.value="+JSON.stringify(unlockPhrase)+";form.requestSubmit();true").catch(()=>{});
  await until(()=>!lock.locked);
  assert.ok(!lock.view);
  await assert.rejects(fs.stat(marker),{code:'ENOENT'});
  if(restart){console.log('PASS Lock persists across a full process restart until correct password');return;}
  assert.equal(await js("el('draft').value"),'Конфиденциальное сообщение');
  panel.webContents.sendInputEvent({type:'keyDown',keyCode:'L',modifiers:['control','shift']});
  await screen();
  assert.ok(lock.locked && !panel.isVisible());
  console.log('PASS Unlock preserves draft, Ctrl+Shift+L locks again');
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else run().catch(error=>{console.error(error);process.exitCode=1;});
