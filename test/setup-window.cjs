const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
// node test/setup-window.cjs --source tests the renderer before packaging.
if(!process.versions.electron){
  (async()=>{
    const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-wizard-profile-'));
    try{
      const env={...process.env};
      delete env.ELECTRON_RUN_AS_NODE;
      const child=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+profile,__filename,...process.argv.slice(2)],
        {env,windowsHide:true,stdio:'inherit',timeout:45000});
      if(child.error)throw child.error;
      process.exitCode=child.status ?? 1;
    }finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
  })().catch(error=>{console.error(error);process.exitCode=1;});
  return;
}
const {app,ipcMain,BrowserWindow}=require('electron');
app.disableHardwareAcceleration();
const base=process.argv.includes('--source')?path.resolve(__dirname,'..'):path.resolve('win-x64/resources/app');
const {readAccount,meter}=require(path.join(base,'account.cjs'));
const {findClaude}=require(path.join(base,'onboarding.cjs'));
app.whenReady().then(async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-wizard-'));
  const fixture=path.join(tmp,'cli.cjs');
  await fs.writeFile(fixture,`
    if(process.argv.includes('auth')){
      console.log(JSON.stringify({loggedIn:true,email:'user@example.test',authMethod:'claude.ai',subscriptionType:'pro'}));
    }else{
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const m=JSON.parse(line);
        if(m.type!=='control_request')process.exit(2);
        const response=m.request.subtype==='initialize'?{account:{email:'user@example.test'},models:[{value:'sonnet',displayName:'Sonnet'}]}:{rate_limits_available:true,rate_limits:{five_hour:{utilization:100},seven_day:{utilization:0}}};
        console.log(JSON.stringify({type:'control_response',response:{request_id:m.request_id,subtype:'success',response}}));
      });
    }
  `);
  const answer=await readAccount({exe:process.execPath,prefixArgs:[fixture],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},cwd:tmp});
  assert.equal(answer.five.remaining,0);assert.equal(answer.week.remaining,100);
  assert.equal(meter({utilization:null}),null);
  assert.deepEqual(answer.models,[{value:'sonnet',name:'Sonnet'}]);
  const fakeEnv={USERPROFILE:tmp,LOCALAPPDATA:tmp,PATH:''};
  assert.equal(await findClaude(tmp,fakeEnv,async()=>true),null);
  const native=path.join(tmp,'.local','bin','claude.exe');
  await fs.mkdir(path.dirname(native),{recursive:true});await fs.writeFile(native,'fixture');
  assert.equal(await findClaude(tmp,fakeEnv,async()=>true),native);
  assert.equal(await findClaude(tmp,fakeEnv,async()=>false),null);
  const state={recent:[],wizard:true};
  let mode='loggedIn',installCount=0,firewall=0,checks=0,online=false;
  let releaseLogout,sends=0;
  ipcMain.handle('dock',async(e,action)=>{
    if(action==='firewall-check'){firewall++;return [{name:'Private',enabled:true}];}
    if(action==='environment-check'){
      checks++;
      state.engineReady=online && Boolean(state.project);
      state.environment={step:'ready',note:'WSL 2',installed:true,version:state.engineReady?'2.1.1':undefined,
        engineNote:state.engineReady?'Запуск изолированного чата проверен.':'Amnezia отключена.'};
    }
    if(action==='project')state.project=tmp;
    if(action==='install-engine'){
      installCount++;
      if(installCount===1)throw Error('Туннель отключён');
      e.sender.send('cli-progress',100);state.engineReady=true;
    }
    if(action==='wizard-done')state.wizard=false;
    if(['history','terminal-attach','terminal-sessions'].includes(action))return [];
    if(action==='logout')mode='delayed';
    if(action==='send'){sends++;throw Error('Unexpected send');}
    if(action==='account' && mode==='delayed')return new Promise(ok=>releaseLogout=ok);
    if(action==='account' && mode==='unavailable')throw Error('Не удалось проверить вход через Claude Code.');
    if(action==='account')return mode==='loggedIn'?answer:{loggedIn:false};
    return state;
  });
  const win=new BrowserWindow({show:false,skipTaskbar:true,width:680,height:540,
    webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,preload:path.join(base,'preload.cjs')}});
  win.on('show',()=>assert.fail('unexpected visible window'));
  const js=code=>win.webContents.executeJavaScript(code);
  async function until(code){for(let n=0;n<100;n++){if(await js(code))return;await new Promise(r=>setTimeout(r,30));}throw Error('Timeout '+code);}
  await win.loadFile(path.join(base,'index.html'));
  await until("document.querySelector('#setup-dialog').open");
  await until("el('firewall-state').textContent.includes('включён')");
  assert.equal(firewall,1);
  assert.ok(await js("!el('setup-cli').closest('details').open && el('login-copy-help').textContent.includes('вручную')"));
  assert.ok(await js("document.querySelector('#setup-engine').disabled"));
  assert.equal(installCount,0);
  await js("document.querySelector('[data-setup=project]').click()");
  await until("!document.querySelector('#setup-engine').disabled");
  await js("document.querySelector('#setup-engine').click()");
  await until("document.querySelector('#setup-note').textContent.includes('отключён')");
  await js("document.querySelector('#setup-engine').click()");
  await until("document.querySelector('#setup-engine').hidden && document.querySelector('#account-name').textContent==='user@example.test'");
  await js("document.querySelector('#setup-finish').click()");
  await until("!document.querySelector('#setup-dialog').open");
  assert.deepEqual(await js("Array.from(document.querySelectorAll('#account-limits progress'),p=>p.value)"),[0,100]);
  await js("el('draft').value='Отправка после выхода';el('draft').dispatchEvent(new Event('input'));el('account-logout').click()");
  await until("!busy && accountLoading");
  assert.ok(await js("el('send').disabled && el('setup-finish').textContent!=='Готово'"));
  await js("el('send').click(); el('composer').requestSubmit(); sendTask()");
  assert.equal(sends,0);
  mode='loggedOut';releaseLogout({loggedIn:false});
  await until("document.querySelector('#account-name').textContent==='Вход не выполнен'");
  assert.equal(await js("document.querySelectorAll('#account-limits progress').length"),0);
  await js("document.querySelector('#open-setup').click()");
  await until("document.querySelector('#setup-dialog').open");
  console.log('PASS missing/signed/untrusted CLI, explicit installation, retry, wizard completion, account, remaining 0/100, logout');
  Object.assign(state,{wizard:true,project:null,engineReady:false,cli:native,environment:{step:'unknown',installed:true}});
  await win.loadFile(path.join(base,'index.html'));
  await until("!busy && state.environment?.step==='ready' && el('firewall-state').textContent.includes('включён')");
  assert.equal(checks,1);
  assert.ok(await js("el('setup-engine').hidden && el('setup-account').hidden && el('setup-finish').textContent!=='Готово'"));
  await js("setupAction('project').click()");
  await until("!busy && state.project && el('engine-state').textContent.includes('Amnezia отключена')");
  assert.equal(checks,2);
  assert.ok(await js("el('setup-login').disabled && el('terminal-open').disabled && el('setup-account').hidden && el('setup-finish').textContent!=='Готово'"));
  online=true;
  await js("setupAction('environment-check').click()");
  await until("!busy && !el('setup-login').disabled && el('setup-finish').textContent==='Войти позже' && el('account-name').textContent==='Вход не выполнен'");
  assert.ok(await js("el('draft').value='Проверка';el('draft').dispatchEvent(new Event('input'));el('send').disabled && !el('chat-login').hidden"));
  mode='loggedIn';await js("el('setup-check').click()");
  await until("!accountLoading && el('chat-login').hidden && !el('send').disabled && el('setup-finish').textContent==='Готово' && el('access-note').textContent.includes('не подтверждён')");
  mode='unavailable';await js("el('setup-check').click()");
  await until("!accountLoading && el('account-note').textContent.includes('Не удалось')");
  assert.ok(await js("el('send').disabled && !el('chat-login').hidden && el('chat-login').textContent==='Проверить вход'"));
  mode='loggedIn';await js("el('chat-login').click()");
  await until("!accountLoading && !el('send').disabled && el('draft').value==='Проверка'");
  assert.equal(sends,0);
  console.log('PASS stale account cleared before logout refresh, unknown sign-in blocks submission, retry preserves draft');
  assert.equal(checks,3);
  assert.equal(installCount,2);
  Object.assign(state,{wizard:false,engineReady:false,environment:{step:'unknown',installed:true}});
  await win.loadFile(path.join(base,'index.html'));
  await until("!busy && state.engineReady && !el('setup-dialog').open && !el('terminal-open').disabled");
  assert.equal(checks,4);
  assert.equal(installCount,2);
  console.log('PASS startup firewall check, optional EXE, offline probe, recovery, prepared CLI background probe');
  await fs.rm(tmp,{recursive:true,force:true,maxRetries:5});
  app.exit(0);
}).catch(e=>{console.error(e.message);app.exit(1);});
