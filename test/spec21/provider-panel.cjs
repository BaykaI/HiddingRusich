// node test/spec21/provider-panel.cjs [--source] [--capture]
// Hidden renderer, disposable draft storage, simulated device flow and local IPC.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const base=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');

async function launch(){
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-providers-'));
  try{
    const env={...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const run=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+profile,__filename,...process.argv.slice(2)],
      {env,windowsHide:true,stdio:'inherit',timeout:65000});
    if(run.error)throw run.error;
    process.exitCode=run.status??1;
  }finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
}

async function test(){
  const {app,session,ipcMain,BrowserWindow}=require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.commandLine.appendSwitch('force-device-scale-factor','1');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const {DraftStore}=require(path.join(base,'draft-store.cjs'));
  const storage=new DraftStore(app.getPath('userData'),{isEncryptionAvailable:()=>true,
    encryptString:text=>Buffer.from(text),decryptString:data=>data.toString('utf8')});
  const recent=['C:\\Демо\\Мастерская','C:\\Демо\\Архив'];
  const state={project:recent[0],recent,profileKey:'a'.repeat(64),durableDrafts:true,
    engineReady:true,codexReady:false,codexInstalled:false,environment:{step:'ready',note:'WSL 2',installed:true},
    wizard:false,autoCheckEnvironment:false,connectors:[],route:{ip:'192.0.2.1',country:'Германия'}};
  const claude={loggedIn:true,email:'claude@example.test',models:[{value:'sonnet',name:'Sonnet',effort:['medium']}]};
  const codex={loggedIn:true,method:'chatgpt',email:'codex@example.test',plan:'Team',
    meters:[{label:'3 часа',remaining:72},{label:'7 дней',remaining:40}],
    models:[{value:'gpt-test',name:'GPT Test',effort:['low','xhigh']}]};
  const legacy={id:'old',title:'Программа выставки',messages:[{role:'Claude',text:'Какие даты указать?'}],
    settings:{model:'sonnet',effort:'medium',mode:'acceptEdits'}};
  const history=[legacy];
  const projects=new Map([[recent[0],history],[recent[1],[]]]);
  const terminals=[],requests=[],unexpected=[],errors=[];
  let device,loggedIn=false,releaseAccount,slow=false,finish;
  ipcMain.handle('dock',async(e,action,p)=>{
    requests.push({action,p});
    switch(action){
      case 'recent':
        state.project=p;state.profileKey=(p===recent[0]?'a':'b').repeat(64);return state;
      case 'status':case 'region':case 'environment-check':case 'wizard-done':case 'chat':return state;
      case 'drafts-load':return storage.load(p.profile);
      case 'drafts-save':return storage.save(p.profile,p);
      case 'history':return projects.get(state.project);
      case 'terminal-attach':return terminals.filter(t=>t.project===p.project);
      case 'terminal-sessions':case 'files':case 'references':case 'firewall-check':return [];
      case 'terminal-open':{
        const term={...p,id:'term'+terminals.length,session:'session'+terminals.length,title:'Консоль',sequence:0,mode:p.settings.mode};
        terminals.push(term);return term;
      }
      case 'terminal-size':case 'terminal-input':case 'codex-copy-code':case 'codex-reopen':return;
      case 'install-codex':
        e.sender.send('cli-progress',50);
        state.codexInstalled=true;state.codexVersion='1.0.0';return state;
      case 'codex-check':state.codexReady=true;return state;
      case 'account':return claude;
      case 'codex-account':
        if(slow){slow=false;return new Promise(resolve=>{releaseAccount=resolve;});}
        return loggedIn?codex:{loggedIn:false};
      case 'codex-login':
        device=Promise.withResolvers();
        e.sender.send('login-phase',{project:state.project,phase:'codex-device',code:'TEST-ONLY',note:'Тестовый код без авторизации.'});
        return device.promise;
      case 'codex-cancel-login':device.reject(Error('Вход отменён.'));return;
      case 'codex-logout':loggedIn=false;return state;
      case 'send':{
        const id='openai',run=p.run;
        const row={provider:p.provider,id,codexThreadId:'thread-test',title:'План работы',settings:p.settings,
          messages:[{role:'Вы',text:p.text,key:'1'},{role:'Codex',text:'**Готово**',key:'2'}]};
        for(const update of [{type:'started',id,title:row.title},{type:'ready'},{type:'rows',rows:row.messages}])
          e.sender.send('chat-update',{run,...update});
        await new Promise(resolve=>{finish=resolve;});
        history.unshift(row);
        return {id,list:history};
      }
      case 'follow-up':case 'permission':return;
      default:unexpected.push(action);throw Error('Unexpected '+action);
    }
  });
  const win=new BrowserWindow({width:1200,height:800,useContentSize:true,show:false,skipTaskbar:true,webPreferences:{
    offscreen:true,backgroundThrottling:false,preload:path.join(base,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const page=win.webContents;
  page.on('console-message',event=>{if(event.level==='error')errors.push(event.message);});
  const js=code=>page.executeJavaScript(code);
  const until=async expression=>{
    for(let i=0;i<140;i++){if(await js(expression))return;await delay(35);}
    throw Error('Timed out: '+expression+' · '+errors.join('; ')+' · '+await js('document.body.innerText.slice(-800)'));
  };
  const last=action=>requests.findLast(item=>item.action===action)?.p;
  const click=id=>js("el('"+id+"').click()");
  const set=(id,value,event='change')=>js("el('"+id+"').value="+JSON.stringify(value)+";el('"+id+"').dispatchEvent(new Event('"+event+"'))");
  const ready="!busy && !accountLoading && !loginProject";
  const signed=engine=>until(ready+" && provider==='"+engine+"' && el('account-name').textContent==='"+engine+"@example.test'");
  const assistant=engine=>set('task-provider',engine);
  const draft=text=>set('draft',text,'input');
  const reload=async()=>{
    await storage.flush();
    await js("sessionStorage.clear();true");
    await win.loadFile(path.join(base,'index.html'));
  };
  const capture=async (width,height,step='')=>{
    win.setContentSize(width,height);
    await until("innerWidth==="+width);
    await delay(180);
    const clipped=await js("[...document.querySelectorAll('.topbar,#composer,.composer-head,#task-provider,.task-settings,.task-settings label,.task-settings select,#setup-dialog[open]')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className)");
    assert.deepEqual(clipped,[],'clipped controls at '+width);
    if(process.argv.includes('--capture')){
      const frame=await page.capturePage(undefined,{stayAwake:true});
      await fs.writeFile(path.join(__dirname,'provider-'+width+step+'.png'),frame.toPNG());
    }
  };
  try{
    await win.loadFile(path.join(base,'index.html'));await signed('claude');
    assert.equal(await js("selected"),legacy.id);
    await draft('Старое обсуждение');
    await click('new');await draft('Новый черновик Claude');
    await js("commitAttachments([{name:'legacy.txt',id:'legacy',size:4}])");
    await assistant('codex');
    assert.deepEqual(await js("[selected,el('draft').value,attachments.length,taskOptions(),el('task-mode').querySelector('[value=acceptEdits]').disabled]"),
      [null,'',0,{model:'',effort:'',mode:'default'},true]);
    assert.deepEqual(await js("Array.from(el('task-model').options,o=>o.value)"),['']);
    await click('chat-login');
    await until("el('setup-dialog').open && !busy && !el('setup-codex').disabled");
    assert.equal(last('environment-check').provider,'codex');
    await set('setup-provider','claude');await signed('claude');
    assert.equal(await js("el('draft').value"),'Новый черновик Claude');
    await set('setup-provider','codex');
    await click('setup-codex');
    await until("!busy && !setupAction('codex-check').hidden");
    await js("setupAction('codex-check').click()");
    await until(ready+" && !el('setup-login').disabled && el('account-name').textContent==='Вход не выполнен'");
    await click('setup-login');
    await until("!el('codex-device').hidden && el('codex-device-code').textContent==='TEST-ONLY'");
    assert.ok(await js("el('task-provider').disabled && el('setup-provider').disabled && el('login-tools').hidden"));
    await click('codex-copy-code');await click('codex-reopen');
    await until("el('setup-note').textContent.includes('открыта')");
    for(const action of ['install-codex','codex-check','codex-login','codex-copy-code','codex-reopen'])assert.equal(last(action).project,state.project);
    await click('setup-cancel-login');
    await until(ready+" && el('codex-device').hidden && !el('codex-device-code').textContent");
    await click('setup-login');
    await until("!el('codex-device').hidden");
    loggedIn=true;device.resolve(codex);
    await signed('codex');
    assert.ok(await js("!el('setup-dialog').open && !el('codex-device-code').textContent && !JSON.stringify(localStorage).includes('TEST-ONLY')"));
    assert.deepEqual(await js("Array.from(el('account-limits').querySelectorAll('progress'),bar=>bar.value)"),[72,40]);
    assert.match(await js("el('account-limits').textContent"),/3 часа/);
    await js("document.querySelector('[data-action=chat]').click()");await until(ready);
    assert.equal(last('chat').provider,'codex');
    console.log('PASS provider setup, install, check, simulated device code, copy/reopen, cancellation, login, quotas and web chat');
    await set('task-model','gpt-test');await set('task-effort','xhigh');await set('task-mode','plan');
    await draft('Новый черновик Codex');
    await js("commitAttachments([{name:'plan.md',id:'fixture',size:4}])");
    await reload();await signed('codex');
    assert.deepEqual(await js("[selected,el('draft').value,attachments[0].name,taskOptions()]"),
      [null,'Новый черновик Codex','plan.md',{model:'gpt-test',effort:'xhigh',mode:'plan'}]);
    await assistant('claude');await signed('claude');
    assert.deepEqual(await js("[el('draft').value,attachments[0].name,taskOptions().mode]"),['Новый черновик Claude','legacy.txt','default']);
    await js("switchChat('old')");await signed('claude');
    assert.deepEqual(await js("[el('draft').value,taskOptions()]"),['Старое обсуждение',legacy.settings]);
    await assistant('codex');await signed('codex');
    assert.equal(await js("selected"),null);
    await js("el('recent').children[1].click()");await signed('claude');
    assert.deepEqual(await js("[el('draft').value,attachments.length,taskOptions().model]"),['',0,'']);
    await js("el('recent').children[0].click()");await signed('codex');
    assert.equal(await js("el('draft').value"),'Новый черновик Codex');
    slow=true;await click('account-refresh');await until('accountLoading');
    await assistant('claude');await signed('claude');
    releaseAccount(codex);await delay(100);
    assert.deepEqual(await js("[el('account-name').textContent,Array.from(el('task-model').options,o=>o.value)]"),['claude@example.test',['','sonnet']]);
    await assistant('codex');await signed('codex');
    console.log('PASS encrypted draft store interface with test codec, old and new chats, files, model/effort, profile selection, reload and delayed identity');
    await js("commitAttachments([{name:'check.pdf',id:'pdf',size:4,delivery:'full'}])");
    assert.match(await js("el('chips').lastElementChild.textContent"),/текст PDF/);
    await js("el('chips').lastElementChild.querySelector('button').click()");
    await capture(1200,800);await capture(680,600);
    await click('send');await until("live?.ready && el('thread').querySelector('strong')?.textContent==='Готово'");
    assert.deepEqual([last('send').provider,last('send').id,last('send').settings],['codex',null,{model:'gpt-test',effort:'xhigh',mode:'plan'}]);
    assert.ok(await js("el('task-model').disabled && el('task-effort').disabled && el('task-mode').disabled && !el('stop').hidden"));
    await js("receiveChatUpdate({type:'permission',run:live.run,request:'file',tool:'Codex · правка файлов',input:{changes:[{path:'/project/test.txt',kind:{type:'update'},diff:'-before\\n+after'}]}})");
    assert.deepEqual(await js("Array.from(el('permissions').querySelectorAll('pre'),p=>p.textContent)"),['/project/test.txt','-before\n+after']);
    await js("el('permissions').querySelector('button:last-child').click()");
    await delay(50);assert.equal(last('permission').allow,false);
    await js("receiveChatUpdate({type:'dismiss',run:live.run,request:'file'})");
    await draft('Уточнение');await click('send');
    await until("!live?.sending && !el('draft').value");
    assert.equal(last('follow-up').text,'Уточнение');
    finish();await until("!live && !accountLoading && selected==='openai' && !el('terminal-resume').hidden");
    await click('terminal-resume');
    await until("el('terminal-dialog').open && el('terminal-chat').hidden && el('terminal-text').hidden");
    const opened=last('terminal-open');
    assert.deepEqual([opened.provider,opened.chatId,opened.codexThreadId],['codex','openai','thread-test']);
    await click('terminal-chat');await click('terminal-text');
    assert.ok(await js("el('terminal-reading').hidden"));
    await click('terminal-minimize');
    await js("switchChat('old')");await signed('claude');
    assert.equal(await js("el('draft').value"),'Старое обсуждение');
    await click('terminal-open');
    await until("el('terminal-dialog').open && !el('terminal-chat').hidden && !el('terminal-text').hidden");
    assert.equal(last('terminal-open').provider,'claude');
    await click('terminal-minimize');
    await js("switchChat('openai')");await signed('codex');
    await click('new');
    assert.deepEqual(await js("[el('draft').value,attachments.length,taskOptions()]"),['',0,{model:'gpt-test',effort:'xhigh',mode:'default'}]);
    await click('account-logout');
    await until(ready+" && el('account-name').textContent==='Вход не выполнен'");
    assert.equal(last('codex-logout').project,state.project);
    assert.equal(await js("el('account-limits').childElementCount"),0);
    await assistant('claude');await signed('claude');
    assert.equal(await js("el('draft').value"),'Новый черновик Claude');
    assert.deepEqual(unexpected,[]);
    assert.ok(!win.isVisible());
    console.log('PASS Codex streaming and steering, pinned provider, terminal fork, Claude terminal isolation, logout and no cross-provider draft deletion');
  }finally{win.destroy();await storage.flush();}
}
if(process.versions.electron){
  const {app}=require('electron');
  app.on('window-all-closed',()=>{});
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else launch().catch(error=>{console.error(error);process.exitCode=1;});
