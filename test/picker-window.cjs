// node test/picker-window.cjs [--out=...] [--packaged]
// Exercise the Chromium picker in a hidden renderer, without a project, WSL or a live account.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,process.argv.includes('--packaged')?'../win-x64/resources/app':'..');
const output=path.resolve(process.argv.find(arg=>arg.startsWith('--out='))?.slice(6)||path.join(os.tmpdir(),'rusich-picker-review'));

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

async function inspect(win,width,height){
  const page=win.webContents;
  page.setWindowOpenHandler(()=>({action:'deny'}));
  page.on('will-navigate',e=>e.preventDefault());
  const run=source=>page.executeJavaScript(source);
  const cmd=(name,args)=>page.debugger.sendCommand(name,args);
  const until=async condition=>{
    for(let i=0;i<100;i++){
      if(await run(condition))return;
      await delay(50);
    }
    throw Error('Timed out at '+width+'x'+height+' waiting for '+condition+' '+await run("JSON.stringify([el('task-effort').value,document.activeElement?.tagName,document.activeElement?.id])"));
  };
  const key=async key=>{
    for(const type of ['rawKeyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:{ArrowDown:40,Enter:13,Escape:27,End:35}[key]});
  };
  const click=async selector=>{
    const {x,y}=await run(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    for(const type of ['mousePressed','mouseReleased'])await cmd('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x,y});
  };
  async function open(id,photo){
    const select="el('"+id+"')";
    // Fail before dispatching any mouse event if Chromium would use a system popup.
    assert.equal(await run(`getComputedStyle(${select}).appearance`),'base-select',id);
    assert.equal(await run(`getComputedStyle(${select},'::picker(select)').appearance`),'base-select',id+' picker');
    const clickCaption=photo && id==='task-effort' && width===1200;
    await click(clickCaption?'label:has(#'+id+') span':'#'+id);
    await until(`${select}.matches(':open')`);
    await delay(230);
    const state=await run(`(()=>{
      const node=${select},options=Array.from(node.options);
      const rows=options.map(o=>o.getBoundingClientRect());
      const tile=(node.closest('label')||node).getBoundingClientRect();
      const panel=getComputedStyle(node,'::picker(select)');
      return {
        count:rows.length,radius:parseFloat(panel.borderTopLeftRadius),
        inside:rows.every(r=>r.x>=0 && r.y>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1),
        separate:rows.every(r=>r.bottom<=tile.top+1 || r.top>=tile.bottom-1),
        minHeight:Math.min(...rows.map(r=>r.height)),width:rows[0].width,
        overflow:document.documentElement.scrollWidth>innerWidth+1,
        position:rows[0].top<tile.top?'above':'below'
      };
    })()`);
    if(photo){
      console.log(width+'x'+height,id,JSON.stringify(state));
      const frame=await page.capturePage(undefined,{stayAwake:true});
      assert.deepEqual(frame.getSize(),{width,height});
      await fs.writeFile(path.join(output,id+'-'+width+'x'+height+'.png'),frame.toPNG());
    }
    assert.ok(state.count>=2 && state.inside && state.separate && !state.overflow,id+' bounds');
    assert.ok(state.radius>=6 && state.minHeight>=24 && state.width>=90,id+' dimensions');
    assert.ok(!win.isVisible());
  }
  await win.loadFile(path.join(root,'index.html'));
  await until("!el('task-effort').disabled && el('account-name').textContent.includes('example.test')");
  await run("el('new').click(); document.fonts.ready.then(()=>true)");
  assert.equal(await run("document.querySelector('.rail-ribbons')===null"),true);
  await until("el('task-effort').value==='' && !el('task-effort').disabled");
  page.debugger.attach('1.3');
  await cmd('Emulation.setFocusEmulationEnabled',{enabled:true});
  await open('task-model',true);
  await click('#task-model option[value=sonnet]');
  await until("!el('task-model').matches(':open') && el('task-model').value==='sonnet'");
  await open('task-effort',false);
  await click('#task-effort option[value=medium]');
  await until("!el('task-effort').matches(':open') && taskOptions().effort==='medium'");
  await open('task-effort',true);
  await key('ArrowDown');
  await key('Escape');
  await until("!el('task-effort').matches(':open') && taskOptions().effort==='medium'");
  await open('task-effort',false);
  await key('ArrowDown');
  await key('Enter');
  await until("!el('task-effort').matches(':open') && taskOptions().effort==='high'");
  await open('task-mode',true);
  await key('Escape');
  await until("!el('task-mode').matches(':open') && taskOptions().mode==='default'");
  await run("state.projectLibrary=[state.project,'Archive']; refreshOtherHistory()");
  await until("!el('history-scope').hidden");
  await open('history-scope',true);
  await click('#draft');
  await until("!el('history-scope').matches(':open') && el('history-scope').value==='here'");
  const capture=async name=>{
    assert.equal(win.isVisible(),false);
    await delay(175);
    const frame=await page.capturePage(undefined,{stayAwake:true});
    await fs.writeFile(path.join(output,name+'.png'),frame.toPNG());
  };
  async function checkNames(){
    const doc=(await cmd('DOM.getDocument')).root.nodeId;
    for(const [id,title] of [['task-model','Модель'],['task-effort','Усилие'],['task-mode','Правки']]){
      const {nodeId}=await cmd('DOM.querySelector',{nodeId:doc,selector:'#'+id});
      const {nodes}=await cmd('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:false});
      assert.equal(nodes[0].name?.value,title,id+' accessible name');
    }
  }
  await checkNames();
  if(width===680){
    // Expand a second folder first. The most recent visible opening wins over DOM order.
    await run("el('files').open=true");
    await until("el('tree').childElementCount===2");
    const verifyDirectory=async dir=>{
      await run("el('create-entry').click()");
      assert.equal(await run("el('entry-dir').value"),dir,'creation target');
      if(!dir)await capture('folder');
      await run("el('entry-cancel').click()");
    };
    await run("el('tree').lastElementChild.open=true");
    await until("creationDirectory()==='Фото'");
    await run("el('tree').firstElementChild.open=true");
    await until("el('tree').querySelector(':scope > details details')");
    await verifyDirectory('Издание');
    await run("el('tree').querySelector(':scope > details details').open=true");
    await until("creationDirectory()==='Издание/Архив'");
    await verifyDirectory('Издание/Архив');
    await run("el('tree').firstElementChild.open=false");
    await until("!creationDirectory()");
    await verifyDirectory('');
    await run("el('files').open=false");
    await run("state.projectLibrary=[state.project,...Array.from({length:15},(_,i)=>'C:/Документы/Папка проекта с длинным названием/Музей старинных ремёсел/Временные выставки/Материалы к открытию/Версия '+(1+i))];el('settings-open').click(); el('relocate-profile').click()");
    assert.equal(await run("getComputedStyle(el('relocate-source')).appearance"),'base-select');
    await click('#relocate-source');
    await until("el('relocate-source').matches(':open')");
    await capture('paths');
    const start=await run("(()=>{const s=el('relocate-source'),r=s.getBoundingClientRect(),t=s.options[0].getBoundingClientRect();return {field:r.bottom,first:t.top}})()");
    console.log('long list',start);
    assert.ok(start.first>=start.field+5,'long menu must not cover the field');
    await key('End');
    await until("el('relocate-source').lastElementChild.getBoundingClientRect().bottom<=innerHeight");
    await capture('paths-end');
    assert.ok(await run("el('relocate-source').lastElementChild.getBoundingClientRect().top > el('relocate-source').getBoundingClientRect().bottom"));
    await key('Escape');
    await until("!el('relocate-source').matches(':open')");
    assert.ok(await run("el('relocate-dialog').open && el('relocate-source').value===state.project"));
    await run("el('relocate-dialog').close();el('settings-dialog').close()");
    await run("el('task-mode').value='acceptEdits'; el('task-model').value=''; el('task-effort').value='medium';openArtifact({name:'Афиша.txt',id:'test'});for(let n=0;n<8;n++)el('artifact-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))");
    for(const w of [900,660,1101,1121,1360]){
      win.setContentSize(w,620);
      await until("innerWidth==="+w);
      await capture('split-'+w);
      await checkNames();
      const clipped=await run("[...document.querySelectorAll('#composer,.composer-tools,.task-settings,.task-settings label,.task-settings select,#task-model>button')].filter(o=>o.scrollWidth>o.clientWidth+1).map(o=>[o.id||o.className||o.tagName,o.scrollWidth,o.clientWidth])");
      assert.deepEqual(clipped,[],w+' cropped controls: '+JSON.stringify(clipped));
    }
    await run("el('task-model').add(new Option('Модель с очень длинным названием для проверки ширины','fixture'));el('task-model').value='fixture'");
    await capture('long-model');
    assert.ok(await run("el('task-model').scrollWidth<=el('task-model').clientWidth+1 && el('task-model').firstElementChild.scrollWidth>el('task-model').firstElementChild.clientWidth"));
    await run("closeArtifact()");
    console.log('PASS folder target, accessible names, long menu, split widths and long model label');
  }
  page.debugger.detach();
  console.log('PASS model, effort, mode, history, click, ArrowDown, Escape and Enter at '+width+'x'+height);
}

async function test(){
  const {app,BrowserWindow,session,ipcMain}=require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('force-device-scale-factor','1');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.on('window-all-closed',()=>{});
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(1)));
  await app.whenReady();
  await fs.mkdir(output,{recursive:true});
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const project='C:\\Проекты\\Выставка';
  const state={version:require(path.join(root,'package.json')).version,project,recent:[project],engineReady:true,wizard:false,autoCheckEnvironment:false,
    environment:{step:'ready',note:'WSL 2',version:'2.1.0'},connectors:[],endpoint:'AmneziaVPN',route:{ip:'203.0.113.24',country:'Нидерланды',locale:'nl-NL',timeZone:'Europe/Amsterdam'}};
  const unexpected=[];
  ipcMain.handle('dock',(_,action,params)=>{
    switch(action){
      case 'status':case 'region':case 'environment-check':return state;
      case 'history':case 'terminal-attach':case 'terminal-sessions':case 'references':return [];
      case 'files':return !params.path?[{dir:true,name:'Издание',path:'Издание'},{dir:true,name:'Фото',path:'Фото'}]:
        params.path==='Издание'?[{dir:true,name:'Архив',path:'Издание/Архив'}]:[];
      case 'preview':return {kind:'text',body:'Вёрстка сборника'};
      case 'account':return {loggedIn:true,email:'alex@example.test',plan:'Pro',five:{remaining:78},week:{remaining:64}};
      default:unexpected.push(action);throw Error('Unexpected request '+action);
    }
  });
  for(const [width,height] of [[1200,800],[680,580]]){
    const win=new BrowserWindow({width,height,show:false,skipTaskbar:true,frame:false,useContentSize:true,
      webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(root,'preload.cjs')}});
    try{await inspect(win,width,height);}finally{win.destroy();}
  }
  assert.deepEqual(unexpected,[]);
  console.log('PASS picker review in hidden windows',output);
}

if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else launch().catch(error=>{console.error(error);process.exitCode=1;});
