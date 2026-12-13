const {app,BrowserWindow,webContents,dialog,shell}=require('electron');
app.on('window-all-closed',()=>{});
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const http=require('node:http');
const base=path.resolve(__dirname,process.argv.includes('--source')?'..':'../win-x64/resources/app');
async function until(check){
  const limit=Date.now()+15000;
  while(Date.now()<limit){const result=await check();if(result)return result;await new Promise(r=>setTimeout(r,60));}
  throw Error('Timed out: '+String(check));
}
async function run(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-preview-'));
  const work=await fs.mkdtemp(path.join(os.homedir(),'.rusich-preview-project-'));
  const root=path.join(work,'Проект'),stateDir=path.join(tmp,'settings'),data=path.join(stateDir,'PM-Dock');
  app.setPath('appData',stateDir);app.setPath('userData',data);app.setPath('sessionData',data);
  process.argv.push('--background-test');
  const shown=[];
  app.on('browser-window-created',(_,win)=>win.on('show',()=>shown.push(win.id)));
  const server=http.createServer((_,res)=>{server.hits++;res.end('control');});server.hits=0;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const external='http://127.0.0.1:'+server.address().port+'/';
    await fs.mkdir(root);await fs.mkdir(data,{recursive:true});
    await fs.writeFile(path.join(data,'settings.json'),JSON.stringify({project:root,recent:[root],wizardDone:true,isolationVersion:1}));
    await fs.writeFile(path.join(root,'info.json'),'{"value":7}');
    await fs.writeFile(path.join(tmp,'private.json'),'{"outside":1}');
    await fs.link(path.join(tmp,'private.json'),path.join(root,'linked.json'));
    await fs.writeFile(path.join(root,'app.js'),"const v=await (await fetch('./info.json')).json();document.getElementById('go').onclick=()=>document.querySelector('output').textContent=String(v.value);document.body.dataset.ready='yes';");
    await fs.writeFile(path.join(root,'макет.html'),'<button id="go">Посчитать</button><output></output><script type="module" src="./app.js"></script>');
    require(path.join(base,'vpn.cjs')).vpnRelay=async()=>({close:async()=>{}});
    require(path.join(base,'browser-profile.cjs')).lookup=async()=>({ip:'192.0.2.1',country:'Тест',locale:'en-US',timeZone:'UTC'});
    require(path.join(base,'main.cjs'));await app.whenReady();
    const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
    const js=code=>panel.webContents.executeJavaScript(code);
    await until(()=>js("!el('draft').disabled && Boolean(state.project)"));
    await js("el('files').open=true");
    await until(()=>js("Boolean(el('tree').querySelector('[title=\"макет.html\"]'))"));
    await js("el('tree').querySelector('[title=\"макет.html\"]').click();el('file-play').click()");
    const preview=await until(async()=>{
      const error=await js("el('artifact-body').textContent");if(error.includes('Не удалось'))throw Error(error);
      return webContents.getAllWebContents().find(w=>/^https:\/\/[^/]+\.invalid\//.test(w.getURL()));
    });
    const page=s=>preview.executeJavaScript(s);
    assert.equal(await page("document.getElementById('go').textContent"),'Посчитать');
    await until(()=>page("document.body?.dataset.ready==='yes'"));
    await page("document.getElementById('go').click()");assert.equal(await page("document.querySelector('output').textContent"),'7');
    assert.equal(await page("typeof window.dock+' '+typeof require+' '+typeof RTCPeerConnection"),'undefined undefined undefined');
    assert.equal(await page("fetch('./linked.json').then(r=>r.status)"),404);
    assert.equal(await page("fetch("+JSON.stringify(external)+").then(()=>true,()=>false)"),false);
    assert.equal(server.hits,0);
    assert.ok(await js("!el('draft').disabled && !el('artifact-view').hidden"));
    panel.setSize(680,640);
    await js("el('artifact-expand').click()");
    assert.ok(await js("document.body.classList.contains('expanded-artifact') && el('artifact-view').getBoundingClientRect().width>=innerWidth-1"));
    await js("el('artifact-play').click(); el('artifact-expand').click()");
    assert.ok(await js("!document.body.classList.contains('expanded-artifact')"));
    await until(()=>preview.isDestroyed());
    await until(()=>js("Boolean(el('artifact-body').querySelector('iframe[sandbox]'))"));
    await js("el('artifact-play').click()");
    await until(()=>webContents.getAllWebContents().some(w=>w.getURL().includes('.invalid/')));
    await fs.writeFile(path.join(root,'макет.html'),'<button id="updated" onclick="this.textContent=2">1</button>');
    await until(async()=>{
      const active=webContents.getAllWebContents().find(w=>w.getURL().includes('.invalid/'));
      return active?.executeJavaScript("Boolean(document.getElementById('updated'))").catch(()=>false);
    });
    await js("el('artifact-close').click()");
    await until(()=>webContents.getAllWebContents().every(w=>!w.getURL().includes('.invalid/')));
    await fs.mkdir(path.join(root,'slides'));
    for(const n of [1,2])await fs.writeFile(path.join(root,'slides',n+'.html'),'<h1>Тема '+n+'</h1>');
    await fs.writeFile(path.join(root,'deck.json'),JSON.stringify({order:['1','2']}));
    await fs.writeFile(path.join(root,'canvas.json'),JSON.stringify({launch:{file:'макет.html'}}));
    await js("openArtifact({path:'deck.json'})");
    await until(()=>js("document.querySelector('.deck-pages iframe')?.srcdoc.includes('Тема 1')"));
    await js("document.querySelector('.deck-nav button:nth-of-type(2)').click()");
    assert.ok(await js("document.querySelector('.deck-pages iframe').srcdoc.includes('Тема 2')"));
    await fs.writeFile(path.join(root,'slides','2.html'),'<h1>Проверено</h1>');
    await until(()=>js("document.querySelector('.deck-pages iframe')?.srcdoc.includes('Проверено')"));
    await js("document.querySelector('.deck-nav button:last-child').click()");
    assert.equal(await js("document.querySelectorAll('.deck-pages iframe').length"),2);
    await js("openArtifact({path:'canvas.json'})");
    await until(()=>js("!el('artifact-play').hidden && artifact.launch?.path==='макет.html'"));
    await js("el('artifact-play').click()");
    await until(()=>webContents.getAllWebContents().some(w=>w.getURL().includes('.invalid/')));
    await js("el('artifact-close').click()");
    console.log('PASS local deck, slide navigation and overview, interactive canvas');
    await js("el('create-entry').click(); el('entry-name').value='заметка.txt'; el('entry-content').value='Проверка UTF-8'; el('entry-form').requestSubmit()");
    await until(()=>js("!el('entry-dialog').open && el('artifact-body').textContent.includes('Проверка UTF-8')"));
    assert.equal(await fs.readFile(path.join(root,'заметка.txt'),'utf8'),'Проверка UTF-8');
    let asked=0,opened;
    dialog.showMessageBox=async()=>({response:++asked===1?0:1});
    shell.openPath=async target=>{opened=target;return '';};
    const request="openProjectFile({path:'заметка.txt'});el('file-open').click()";
    await js(request);
    await until(()=>js("el('message').textContent==='Открытие отменено.'"));
    assert.equal(opened,undefined);
    await js(request);await until(()=>opened);
    assert.equal(opened,path.join(root,'заметка.txt'));
    await js("el('artifact-close').click()");
    const moved=path.join(work,'Новая папка');
    await fs.mkdir(moved);
    const other=path.join(work,'Другой проект');
    await fs.mkdir(other);
    dialog.showOpenDialog=async()=>({filePaths:[other],canceled:false});
    const otherId=require('node:crypto').createHash('sha256').update(other.toLowerCase()).digest('hex');
    await js("run('project')");
    assert.equal(await js("state.project"),other);
    await fs.mkdir(path.join(data,'profiles',otherId),{recursive:true});
    await fs.writeFile(path.join(data,'profiles',otherId,'conversations.json'),JSON.stringify([{id:'other',title:'Проверка общей истории',messages:[]}]));
    await js("run('recent',"+JSON.stringify(root)+")");
    await js("el('history-scope').value='all';el('history-scope').dispatchEvent(new Event('change'))");
    await until(()=>js("el('history').textContent.includes('Проверка общей истории')"));
    await js("el('history').querySelector('button').click()");
    await until(()=>js("!busy && selected==='other'"));
    assert.equal(await js('state.project'),other);
    await js("run('recent',"+JSON.stringify(root)+")");
    dialog.showOpenDialog=async()=>({filePaths:[moved],canceled:false});
    try{
      const changed=await js("window.dock('relocate-profile',state.project)");
      assert.equal(changed.project,moved);
      const settings=JSON.parse(await fs.readFile(path.join(data,'settings.json'),'utf8'));
      const original=require('node:crypto').createHash('sha256').update(root.toLowerCase()).digest('hex');
      assert.equal(settings.profilePaths[moved.toLowerCase()],original);
      assert.notEqual(settings.profilePaths[root.toLowerCase()],original);
      dialog.showOpenDialog=async()=>({filePaths:[other],canceled:false});
      const saved=await js("window.dock('relocate-profile',"+JSON.stringify(moved)+")");
      assert.equal(saved.archivedProfiles.length,1);
      assert.equal((await js("window.dock('history')")).length,0);
      const restored=await js("window.dock('relocate-profile',"+JSON.stringify(saved.archivedProfiles[0].key)+")");
      assert.equal(restored.project,other);
      assert.equal(restored.archivedProfiles.length,1);
      assert.equal((await js("window.dock('history')"))[0].id,'other');
      console.log('PASS cross-project search, switch, occupied profile relocation and restore');
    }finally{await fs.rmdir(moved);}
    console.log('PASS UTF-8 file via form, Windows confirmation with stub, profile relocation');
    assert.deepEqual(shown,[]);
    console.log('PASS real project tree, module and JSON, active button, fullscreen, stop, denied network and linked file, isolated renderer, no visible test windows');
  }finally{
    server.close();
    // The test runner exits after reporting its assertions.
    // Electron can keep session files locked until the test process exits.
    if(path.dirname(work)===os.homedir() && path.basename(work).startsWith('.rusich-preview-project-'))await fs.rm(work,{force:true,recursive:true,maxRetries:5});
  }
}
run().then(()=>app.exit(0),e=>{console.error(e.message);app.exit(1);});
