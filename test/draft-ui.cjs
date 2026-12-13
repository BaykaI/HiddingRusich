// node test/draft-ui.cjs [--packaged] [--out=...] · local fixture only, no WSL, network or real user profile
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,process.argv.includes('--packaged')?'../win-x64/resources/app':'..');

async function launch(){
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-draft-'));
  try{
    const env={...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+profile,__filename,...process.argv.slice(2)];
    const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:45000});
    if(child.error)throw child.error;
    process.exitCode=child.status??1;
  }finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}

async function test(){
  const {app,session,ipcMain,BrowserWindow}=require('electron');
  app.commandLine.appendSwitch('force-device-scale-factor','1');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(1)));
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const recent=['C:\\Музей\\Сайт','C:\\Архив\\Сайт','D:\\Архив\\Сайт','C:\\Издание'];
  const state={project:recent[0],recent,projectLibrary:recent,profileKey:'one',engineReady:true,wizard:false,autoCheckEnvironment:false,
    environment:{step:'ready',note:'WSL 2'},connectors:[],endpoint:'Тест'};
  const original={model:'sonnet',effort:'medium',mode:'default'},custom={model:'exhibit-v2',effort:'xhigh',mode:'plan'};
  const models=[{value:'sonnet',name:'Sonnet'},{value:custom.model,name:'Модель проекта',effort:['medium','xhigh']}];
  const history=[{id:'one',title:'Афиша',settings:original,messages:[]},{id:'two',title:'Программа',messages:[]},
    {id:'old',title:'Архив',settings:{model:'old-model'},messages:[]}];
  const unexpected=[];
  let completeProbe;
  ipcMain.handle('dock',(_,action,p)=>{
    switch(action){
      case 'recent':
        assert.ok(recent.includes(p));
        state.project=p;state.profileKey=p===recent[0]?'one':'two';
        return state;
      case 'status':case 'region':case 'environment-check':return state;
      case 'history':return history;
      case 'terminal-attach':case 'terminal-sessions':case 'files':case 'references':return [];
      case 'connector-probe':return new Promise(resolve=>{completeProbe=resolve;});
      case 'account':return {loggedIn:true,email:'user@example.test',models:p.project===recent[0]?models:[]};
      default:unexpected.push(action);throw Error(action);
    }
  });
  const win=new BrowserWindow({width:1360,height:850,skipTaskbar:true,show:false,webPreferences:{
    offscreen:true,backgroundThrottling:false,preload:path.join(root,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const page=win.webContents;
  const output=process.argv.find(arg=>arg.startsWith('--out='))?.slice(6);
  const shot=async name=>{
    if(!output)return;
    await fs.mkdir(output,{recursive:true});
    await delay(240);assert.ok(!win.isVisible());
    const frame=await page.capturePage(undefined,{stayAwake:true});
    await fs.writeFile(path.join(output,name+'.png'),frame.toPNG());
  };
  const js=source=>page.executeJavaScript(source);
  const until=async condition=>{
    for(let i=0;i<100;i++){if(await js(condition))return;await delay(40);}
    throw Error('Timed out waiting for '+condition);
  };
  const ready="!busy && !accountLoading && el('account-name').textContent==='user@example.test'";
  const newProject=async i=>{
    await js("el('recent').children["+i+"].click()");
    await until("state.project==="+JSON.stringify(recent[i])+" && "+ready);
  };
  const choose=async (name,value)=>js("el('task-"+name+"').value="+JSON.stringify(value)+";el('task-"+name+"').dispatchEvent(new Event('change'))");
  const accountLabel="el('task-model').selectedOptions[0].text";
  const values="Array.from(el('task-model').options,o=>o.value)";
  const draft="el('draft').value='Уточнить программу';el('draft').dispatchEvent(new Event('input'))";
  try{
    await win.loadFile(path.join(root,'index.html'));await until(ready);
    assert.deepEqual(await js("Array.from(el('recent').children,b=>b.title)"),recent);
    const labels=await js("Array.from(el('recent').children,b=>b.textContent)");
    assert.equal(new Set(labels).size,recent.length);
    assert.equal(labels[3],'Издание');
    assert.ok(labels[0].includes('Музей') && labels[1].includes('Архив'));
    await js("el('recent-fold').open=true");
    await shot('recent');
    console.log('PASS distinct labels at different folder depths, full path tooltips');

    await js(draft);await choose('model',custom.model);await choose('effort',custom.effort);await choose('mode',custom.mode);
    await shot('draft-before');
    await js("addAttachments([{id:'file-1',name:'Афиша.txt',size:50}]);el('history').children[1].click()");
    assert.equal(await js("el('draft').value"),'');
    await choose('mode','plan');await js("el('history').children[0].click()");
    assert.deepEqual(await js("taskOptions()"),custom);
    assert.equal(await js("el('draft').value"),'Уточнить программу');
    assert.equal(await js("attachments[0].name"),'Афиша.txt');
    await shot('draft-after');
    await js("el('history').children[1].click()");
    assert.equal(await js("taskOptions().mode"),'plan');
    await js("el('history').children[0].click();saveDrafts()");
    await page.reload();await until(ready);
    assert.deepEqual(await js("taskOptions()"),custom);
    assert.equal(await js("attachments.length"),1);
    console.log('PASS draft settings before and after text entry, attachments and reload');

    await js("el('account-refresh').click()");await until(ready);
    assert.equal(await js(accountLabel),models[1].name);
    models[1].name='Новое название';
    await js("el('account-refresh').click()");await until(ready);
    assert.equal(await js(accountLabel),models[1].name);
    assert.equal(await js("el('task-model').querySelector('selectedcontent').textContent"),models[1].name);
    await shot('model');
    assert.deepEqual(await js("taskOptions()"),custom);
    await js("el('history').children[2].click()");
    assert.deepEqual(await js("taskOptions()"),{model:'',effort:'',mode:'default'});
    assert.match(await js("el('message').textContent"),/old-model.+нет в списке/);
    assert.ok(!(await js(values)).includes('opus'));
    await js("el('history').children[0].click()");
    assert.ok(!(await js(values)).includes('old-model'));
    console.log('PASS current catalog names, unavailable history model reset and selectedcontent');

    await js("el('settings-open').click();document.querySelector('[data-page=mcp]').click();el('page-mcp').querySelector('details').open=true;"+
      "el('connector-name').value='demo';el('connector-url').value='https://demo.example.test';el('connector-token').value='test-only';"+
      "window.__probe=perform('connector-probe',{name:'fixture'});el('settings-close').click()");
    await newProject(1);
    assert.deepEqual(await js("['name','url','token'].map(n=>el('connector-'+n).value)"),['','','']);
    assert.equal(await js("el('connector-project').textContent"),recent[1]);
    assert.ok(await js("!el('page-mcp').querySelector('details').open && !el('connector-note').textContent"));
    await js("el('settings-open').click();document.querySelector('[data-page=mcp]').click();el('page-mcp').querySelector('details').open=true;");
    await shot('connector');
    await js("el('settings-close').click()");
    assert.deepEqual(await js('taskOptions()'),original);
    assert.equal(await js("el('draft').value"),'');
    assert.ok(!(await js(values)).includes(custom.model));
    await newProject(0);
    completeProbe({count:2});await js("window.__probe");
    assert.equal(await js("el('connector-note').textContent"),'');
    assert.deepEqual(await js('taskOptions()'),custom);
    assert.equal(await js("el('draft').value"),'Уточнить программу');
    assert.equal(await js("attachments.length"),1);
    console.log('PASS distinct profile drafts and catalogs, clean connector form, late response ignored');

    models[1].effort=['medium'];
    await js("el('account-refresh').click()");await until(ready);
    const adjusted={...custom,effort:''};
    assert.deepEqual(await js('taskOptions()'),adjusted);
    assert.deepEqual(await js("Array.from(el('task-effort').options,o=>o.value)"),['','medium']);
    assert.match(await js("el('message').textContent"),/Авто/);
    assert.equal(await js("JSON.parse(sessionStorage.getItem('rusich.drafts')).find(([k])=>k===draftKey(state.project,selected))[1].settings.effort"),'');
    await js("switchChat('two');switchChat('one')");
    assert.deepEqual(await js('taskOptions()'),adjusted);
    assert.equal(await js("el('draft').value"),'Уточнить программу');
    assert.equal(await js("attachments.length"),1);
    await choose('effort','medium');
    await js("el('account-refresh').click()");await until(ready);
    assert.equal(await js('taskOptions().effort'),'medium');
    models[1].effort=[];
    await js("el('account-refresh').click()");await until(ready);
    assert.deepEqual(await js("Array.from(el('task-effort').options,o=>o.value)"),['']);
    assert.deepEqual(await js('taskOptions()'),adjusted);
    console.log('PASS unavailable effort removed from menu, outgoing settings and stored draft, compatible effort preserved');

    await js("drafts.set(draftKey(state.project,'two'),{text:'Старый формат',files:[]});switchChat('two')");
    assert.equal(await js("el('draft').value"),'Старый формат');
    assert.equal(await js("taskOptions().mode"),'default');
    console.log('PASS drafts saved without settings');

    await choose('model','sonnet');await choose('effort','medium');await choose('mode','acceptEdits');
    await js("switchChat(null)");
    assert.deepEqual(await js("taskOptions()"),original);
    await js("switchChat('two')");
    assert.equal(await js("taskOptions().mode"),'acceptEdits');
    models[1].effort=['medium','xhigh'];
    await js("el('account-refresh').click()");await until(ready);
    await choose('model',custom.model);await choose('effort',custom.effort);
    await js("switchChat(null)");
    const newSettings={...custom,mode:'default'};
    assert.deepEqual(await js('taskOptions()'),newSettings);
    await newProject(1);
    await js("switchChat(null)");
    assert.deepEqual(await js('taskOptions()'),{model:'',effort:'',mode:'default'});
    assert.match(await js("el('account-models').textContent"),/Список моделей не получен/);
    await choose('model','haiku');
    await newProject(0);
    await js("switchChat(null)");
    assert.deepEqual(await js('taskOptions()'),newSettings);
    await page.reload();await until(ready);
    assert.deepEqual(await js('taskOptions()'),newSettings);
    console.log('PASS new chats use profile model and effort across projects and reloads, never inherit edit permission');

    const available=models.splice(0);
    await js("window.realDelay=setTimeout; window.setTimeout=(f,ms,...a)=>{if(ms===12000){window.retryCatalog=f;return;}return realDelay(f,ms,...a)};true");
    await js("el('account-refresh').click()");await until(ready);
    assert.deepEqual(await js('taskOptions()'),newSettings);
    assert.match(await js("el('account-models').textContent"),/Список моделей не получен/);
    await js("showModels(undefined,true)");
    assert.match(await js("el('account-models').textContent"),/Проверяем список моделей/);
    models.push(...available);
    assert.ok(await js("typeof window.retryCatalog==='function'"));
    await js("window.setTimeout=window.realDelay;window.retryCatalog()");await until(ready);
    console.log('PASS automatic retry after a transient missing catalog');
    assert.deepEqual(await js('taskOptions()'),newSettings);
    assert.equal(await js(accountLabel),models[1].name);
    assert.match(await js("el('account-models').textContent"),/Модели · Sonnet/);
    await js("showModels(undefined)");
    assert.deepEqual(await js('taskOptions()'),newSettings);
    await js("showModels([{value:'--invalid'},null])");
    assert.deepEqual(await js('taskOptions()'),newSettings);
    await choose('mode','plan');await js(draft);
    const removed=models.pop();
    await js("el('account-refresh').click()");await until(ready);
    const fallback={model:'',effort:'',mode:'plan'};
    assert.deepEqual(await js('taskOptions()'),fallback);
    assert.deepEqual(await js('modelDefaults()'),{model:'',effort:''});
    assert.deepEqual(await js("drafts.get(draftKey(state.project,null)).settings"),fallback);
    assert.match(await js("el('message').textContent"),/exhibit-v2.+нет в списке/);
    assert.equal(await js("el('draft').value"),'Уточнить программу');
    models.push(removed);
    await js("el('account-refresh').click()");await until(ready);
    assert.deepEqual(await js('taskOptions()'),fallback);
    await newProject(1);await js("switchChat(null)");
    assert.deepEqual(await js('taskOptions()'),{model:'haiku',effort:'',mode:'default'});
    await newProject(0);await js("switchChat(null)");
    assert.deepEqual(await js('taskOptions()'),fallback);
    console.log('PASS no catalog preserves custom settings, confirmed removal clears model and effort in composer, draft and defaults');
    assert.deepEqual(unexpected,[]);
    assert.ok(!win.isVisible());
  }finally{win.destroy();}
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
}else launch().catch(e=>{console.error(e);process.exitCode=1;});
