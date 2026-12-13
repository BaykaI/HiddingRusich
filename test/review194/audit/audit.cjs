// Run with node audit.cjs. All names, accounts and projects below are synthetic.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'../../../win-x64/resources/app');
const output=__dirname;

async function launch(){
  const {spawnSync}=require('node:child_process');
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-picker-'));
  try{
    const env={...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+profile,__filename,...process.argv.slice(2)];
    const result=spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:60000});
    if(result.error)throw result.error;
    process.exitCode=result.status??1;
  }finally{
    await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:200});
  }
}

function fixtures() {
  const project = 'C:\\Проекты\\Выставка';
  const checkedAt = new Date(2026, 11, 12, 14, 25).getTime();
  const state = {
    version: require(path.join(root,'package.json')).version, installed: true, auto: true,
    project, recent: [project, 'C:\\Проекты\\Архив музея', 'C:\\Проекты\\Путеводитель'],
    cli: 'C:\\Tools\\Claude\\claude.exe', engineReady: true, wizard: false,
    environment: {step: 'ready', note: 'WSL 2 и Ubuntu готовы к работе.', version: '2.1.0'},
    endpoint: 'AmneziaVPN', route: {
      ip: '203.0.113.24', country: 'Нидерланды', locale: 'nl-NL', timeZone: 'Europe/Amsterdam', checkedAt
    },
    browser: {width: 1440, height: 900, font: 'Arial'}, connectors: []
  };
  const account = {
    loggedIn: true, email: 'alex@example.test', plan: 'Pro', checkedAt,
    five: {remaining: 78, reset: checkedAt + 3 * 3600000},
    week: {remaining: 64, reset: checkedAt + 4 * 86400000},
    models: [{value: 'sonnet', name: 'Sonnet'}, {value: 'opus', name: 'Opus'}, {value: 'haiku', name: 'Haiku'}]
  };
  const titles = ['Афиша выставки', 'Программа открытия', 'Текст приглашения', 'Подписи к экспонатам', 'План экскурсии'];
  const history = titles.map((title, index) => ({id: 'demo-' + index, title, messages: []}));
  Object.assign(history[0], {
    settings: {model: 'sonnet', effort: 'medium', mode: 'default'},
    isolated: true, session: '00000000-0000-4000-8000-000000000001',
    messages: [
      {role: 'Вы', text: 'Собери афишу выставки «Форма и свет». Возьми даты из программы и покажи макет.'},
      {role: 'Действие', status: 'Завершено', text: 'Чтение файла · Программа.md'},
      {role: 'Действие', status: 'Завершено', text: 'Работа с Claude Design', artifact: {
        kind: 'design', title: 'Афиша выставки', path: 'Афиша.dc.html', url: 'https://claude.ai/design/preview'
      }},
      {role: 'Claude', text: '**Афиша готова.** Даты и место вынесены на первый план.\n\n- 14–28 марта, с 12:00 до 20:00\n- Галерея № 3, первый этаж\n\nОткройте предпросмотр, чтобы проверить макет.'}
    ]
  });
  return {state, account, history};
}


async function test(){
 const {app,session,ipcMain,BrowserWindow}=require('electron');
 app.disableHardwareAcceleration();
 app.commandLine.appendSwitch('force-device-scale-factor','1');
 app.commandLine.appendSwitch('disable-background-networking');
 app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
 app.on('window-all-closed',()=>{});
 app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(1)));
 await app.whenReady();
 session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
 const {state,account,history}=fixtures();
 state.autoCheckEnvironment=false;
 state.projectLibrary=state.recent=[state.project,'C:\\Архив\\Сайт','C:\\Музей\\Сайт'];
 const first=state.project;
 account.models.push({name:'Модель проекта',value:'model-from-old-project-v2',effort:['low','medium','high','xhigh']});
 const log={version:state.version},calls=[],unexpected=[];
 ipcMain.handle('dock',(_,action,p)=>{
  switch(action){
   case 'recent':state.project=p;return state;
   case 'status':case 'region':case 'environment-check':return state;
   case 'account':return state.project===first?account:{...account,models:[]};
   case 'history':return state.project===first?history:[];
   case 'terminal-attach':case 'terminal-sessions':case 'references':return [];
   case 'files':return !p.path?[{dir:true,name:'Издание',path:'Издание'}]:p.path==='Издание'?[{dir:true,name:'Архив',path:'Издание/Архив'}]:[];
   case 'preview':return {kind:'text',body:'Вёрстка сборника'};
   case 'firewall-check':return ['Domain','Private','Public'].map(name=>({name,enabled:true}));
   default:unexpected.push(action);throw Error(action);
  }
 });
 ipcMain.handle('tab-action',(_,action,...params)=>{calls.push(action);if(action==='assign' && calls.length===1)throw Error('Дождитесь окончания действия во вкладке.');});
 const boot=async(width,height,tabs=false)=>{
  const win=new BrowserWindow({width,height,show:false,skipTaskbar:true,useContentSize:true,frame:false,webPreferences:{
   preload:path.join(root,tabs?'tabs-preload.cjs':'preload.cjs'),offscreen:true,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  const page=win.webContents;
  page.setWindowOpenHandler(()=>({action:'deny'}));page.on('will-navigate',e=>e.preventDefault());
  const js=source=>page.executeJavaScript(source);
  const wait=async q=>{for(let i=0;i<80;i++){if(await js(q))return;await delay(60)}throw Error('timeout '+q)};
  const shot=async(name,rect)=>{await delay(245);assert.ok(!win.isVisible());await fs.writeFile(path.join(output,name+'.png'),(await page.capturePage(rect,{stayAwake:true})).toPNG())};
  await win.loadFile(path.join(root,tabs?'browser-tabs.html':'index.html'));
  await js("document.fonts.ready.then(()=>true)");
  if(!tabs)await wait("!busy && el('account-name').textContent.includes('example.test') && el('history').childElementCount===5");
  const cmd=(m,p)=>page.debugger.sendCommand(m,p);
  page.debugger.attach('1.3');
  await cmd('Emulation.setFocusEmulationEnabled',{enabled:true});
  async function names(){
    const doc=(await cmd('DOM.getDocument')).root.nodeId;
    const out={};
    for(const id of ['task-model','task-effort','task-mode']){
      const {nodeId}=await cmd('DOM.querySelector',{nodeId:doc,selector:'#'+id});
      const {nodes}=await cmd('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false});
      out[id]=nodes[0].name?.value;
    }
    return out;
  }
  return {win,page,js,wait,shot,names};
 };
 const {win,page,js,wait,shot,names}=await boot(1360,850);
 const draft="el('draft').value='Проверь текст, правки пока не вноси';el('draft').dispatchEvent(new Event('input'))";
 await js(draft+";el('task-model').value='opus';el('task-model').dispatchEvent(new Event('change'));el('task-mode').value='plan';el('task-effort').value='high';el('task-effort').dispatchEvent(new Event('change'));el('task-mode').dispatchEvent(new Event('change'))");
 const opt="({text:el('draft').value,...taskOptions()})";
 log.before=await js(opt);log.names1360=await names();
 await shot('draft-before');
 await js("el('history').children[1].click();el('history').children[0].click()");
 log.after=await js(opt);await shot('draft-after');
 await js("el('recent-fold').open=true");
 log.recent=await js("[...el('recent').children].map(b=>[b.textContent,b.title])");await shot('recent',{x:0,y:585,width:260,height:265});
 await js("el('recent-fold').open=false;el('files').open=true");
 await wait("el('tree').querySelector('details')");
 await js("el('tree').querySelector('details').open=true");
 await wait("el('tree').querySelector(':scope > details details')");
 await js("el('tree').querySelector(':scope > details details').open=true");await delay(210);
 await shot('tree-open',{x:0,y:120,width:260,height:360});
 await js("el('tree').querySelector('details').open=false");await delay(150);await js("el('create-entry').click()");
 log.newFile=await js("({closedParent:!!el('tree').querySelector(':scope > details:not([open]) details[open]'),dir:el('entry-dir').value})");
 await shot('folder');await js("el('entry-cancel').click();el('files').open=false");
 await js("el('task-model').value='model-from-old-project-v2';el('task-model').dispatchEvent(new Event('change'))");
 const modelName="el('task-model').selectedOptions[0].text";
 log.modelBefore=await js(modelName);
 await js("el('account-refresh').click()");await delay(300);
 log.modelAfter=await js(modelName);
 await shot('model');
 const settings="el('settings-open').click();document.querySelector('[data-page=mcp]').click();el('page-mcp').querySelector('details').open=true";
 await js(settings+";el('connector-name').value='museum';el('connector-url').value='https://museum.example.test/mcp';el('connector-token').value='FAKE-INPUT';el('settings-close').click();el('recent-fold').open=true;el('recent').children[1].click()");
 await wait("!busy && state.project.includes('Архив')");
 await js(settings);
 log.otherProject=await js("({project:state.project,form:el('connector-name').value,sameInput:el('connector-token').value==='FAKE-INPUT',options:[...el('task-model').options].map(o=>o.text)})");
 await shot('connector');await js("el('settings-close').click();el('recent').children[0].click()");
 await wait("!busy && state.project.includes('Выставка')");
 await js("el('recent-fold').open=false");
 win.setContentSize(680,580);await wait('innerWidth===680');log.names680=await names();
 await js("el('task-mode').value='acceptEdits'; el('task-model').value='';el('task-effort').value='medium'");
 await shot('narrow');
 await js("el('files').open=true;el('create-entry').click()");await shot('new-small');
 log.entryScroll=await js("[el('entry-dialog').clientHeight,el('entry-dialog').scrollHeight,el('entry-cancel').getBoundingClientRect().bottom,el('entry-dialog').getBoundingClientRect().bottom]");
 await js("el('entry-cancel').click(); el('files').open=false");
 await js("el('settings-open').click(); el('relocate-profile').click()");
 assert.equal(await js("getComputedStyle(el('relocate-source')).appearance"),'base-select');
 await page.executeJavaScript("el('relocate-source').showPicker()",true);
 await wait("el('relocate-source').matches(':open')");
 await shot('relocate');
 await js("el('relocate-dialog').close();el('settings-dialog').close()");
 await js("state.projectLibrary=[state.project,...Array.from({length:15},(_,i)=>'C:/Документы/Папка проекта с длинным названием/Музей старинных ремёсел/Временные выставки/Материалы к открытию/Версия '+(1+i))];el('settings-open').click(); el('relocate-profile').click()");
 await page.executeJavaScript("el('relocate-source').showPicker()",true);
 await wait("el('relocate-source').matches(':open')");await shot('paths');
 const end=async k=>{for(const type of ['rawKeyDown','keyUp'])await page.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:k,code:k,windowsVirtualKeyCode:({End:35,Escape:27,Enter:13})[k]})};
 await end('End');await delay(180);await shot('paths-end');
 log.pathEnd=await js("(()=>{const r=el('relocate-source').lastElementChild.getBoundingClientRect();return [r.y,r.bottom,innerHeight]})()");
 await end('Escape');
 await js("el('relocate-dialog').close();el('settings-dialog').close()");
 win.setContentSize(900,620);await wait("innerWidth===900");
 await js("openArtifact({name:'Афиша.txt',id:'test'});for(let n=0;n<8;n++)el('artifact-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))");
 await delay(400);
 await shot('split');
 log.split=await js("['composer','task-model','task-effort','task-mode','send','location'].map(id=>[id,el(id).clientWidth,el(id).scrollWidth,el(id).getBoundingClientRect().right])");
 await js("closeArtifact()");win.destroy();

 const b=await boot(900,480,true);
 const update=()=>b.page.send('project-tabs',[{tabId:'a',title:'Программа выставки',url:'https://museum.example.test/',active:true,chatId:'exhibit'}],'',[{id:'exhibit',title:'Афиша выставки'}]);
 update();await b.wait("assignment.value==='exhibit'");
 const readTab="({selected:assignment.selectedOptions[0].text,active:assignment.dataset.chat,tooltip:assignment.title,address:address.value,appearance:getComputedStyle(assignment).appearance,color:getComputedStyle(assignment).color})";
 const bar={x:0,y:0,width:900,height:82};
 log.tab=await b.js(readTab);await b.shot('tab',bar);
 await b.js("document.getElementById('new-tab').click(); assignment.value=':manual';assignment.dispatchEvent(new Event('change'));address.blur()");
 update();await delay(200);log.pending=await b.js(readTab);log.pendingCalls=calls.slice();
 await b.shot('tab-pending',bar);
 await b.js('resetAddress()');
 b.win.setContentSize(660,500);await b.wait('innerWidth===660');
 log.narrowTab=await b.js(readTab);await b.shot('tab-small',{...bar,width:660});
 b.win.setContentSize(900,480);await b.wait('innerWidth===900');
 const choose="assignment.value=':manual';assignment.dispatchEvent(new Event('change'))";
 await b.js(choose);await b.wait("message.textContent.length>0");
 await b.js(choose);await delay(200);
 b.page.send('project-tabs',[{tabId:'a',title:'Программа выставки',url:'https://museum.example.test/',active:true,chatId:null,manualOnly:true}],'',[{id:'exhibit',title:'Афиша выставки'}]);
 await b.wait("assignment.dataset.chat===':manual'");
 log.retry=await b.js("({label:assignment.selectedOptions[0].text,notice:message.textContent})");
 await b.shot('tab-retry',bar);
 b.win.destroy();
 log.unexpected=unexpected;
 console.log(JSON.stringify(log,null,2));
 await fs.writeFile(path.join(output,'findings.json'),JSON.stringify(log,null,2));
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else launch().catch(error=>{console.error(error);process.exitCode=1;});
