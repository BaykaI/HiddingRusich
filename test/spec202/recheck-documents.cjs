// Run with Node. The Electron renderer uses the packaged build, a disposable profile and a hidden offscreen window.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const base=path.resolve(__dirname,'../../win-x64/resources/app');

async function launch(){
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-files-window-'));
  try{
    const env={...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const run=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+profile,__filename],{
      env,windowsHide:true,stdio:'inherit',timeout:65000
    });
    if(run.error)throw run.error;
    process.exitCode=run.status ?? 1;
  }finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
}

async function test(){
  const {app,ipcMain,BrowserWindow}=require('electron');
  const files=require(path.join(base,'project-files.cjs')),{zip}=require('../design-results.cjs');
  app.disableHardwareAcceleration();app.commandLine.appendSwitch('disable-background-networking');app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  await app.whenReady();
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-docs-'));
  const root=path.join(temp,'Папка');
  const state={project:root,engineReady:true,recent:[root],endpoint:'Локальный тест',profileKey:'a'.repeat(64),durableDrafts:true};
  const writes=[];
  const fullscreen=[],explorer=[],revealed=[];
  const win=new BrowserWindow({show:false,skipTaskbar:true,width:940,height:680,useContentSize:true,
    webPreferences:{offscreen:true,backgroundThrottling:false,preload:path.join(base,'preload.cjs'),sandbox:true}});
  win.on('show',()=>assert.fail('Unexpected visible window'));
  const js=code=>win.webContents.executeJavaScript(code);
  const errors=[];
  win.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message);});
  async function until(code){
    for(let n=0;n<140;n++){if(await js(code))return;await delay(60);}
    throw Error('Timed out: '+code+' · '+errors.join(', ')+' · '+await js("document.body.innerText.slice(-600)"));
  }
  ipcMain.handle('dock',async(_event,action,value)=>{
    if(action==='status' || action==='region')return state;
    if(action==='account')return {loggedIn:false};
    if(action==='drafts-load' || action==='drafts-save'){
      assert.equal(value.profile,state.profileKey);
      if(action==='drafts-load')return writes.at(-1) || null;
      writes.push(value);return;
    }
    if(['history','terminal-attach','terminal-sessions'].includes(action))return [];
    if(action==='preview-fullscreen'){fullscreen.push(value);return;}
    assert.equal(value.project,root);
    if(action==='files')return files.list(root,value.path,value.since);
    if(action==='attach-project')return value.link?files.link(root,value.path):files.snapshot(temp,await files.resolveLocal(root,value.path),root);
    if(action==='explorer'){explorer.push(value.path);return;}
    if(action==='reveal-file'){revealed.push(value.path);return;}
    if(action==='preview')return files.preview(root,temp,value.ref);
    if(action==='preview-stamp')return files.stamp(root,value.ref);
    throw Error('Unexpected request: '+action);
  });
  const put=(name,data)=>fs.writeFile(path.join(root,name),data);
  try{
    await fs.mkdir(path.join(root,'demo','slides'),{recursive:true});
    await fs.writeFile(path.join(temp,'outside.txt'),'Посторонний файл');
    await put('demo/slides/title.html','<h1>Проверка</h1><aside>Скрытая заметка</aside><script>bad()</script>');
    await put('deck.css','h1{color:#bc3000}');
    await put('demo/показ.json',JSON.stringify({order:['title'],format:{width:1080,height:810}}));
    await put('demo/холст.json',JSON.stringify({boards:[],launch:{file:'slides/title.html'}}));
    await put('demo/данные.json',JSON.stringify({order:['unrelated']}));
    const file=name=>files.preview(root,temp,{path:name});
    assert.equal((await file('demo/холст.json')).launch.path,'demo/slides/title.html');
    assert.equal((await file('demo/данные.json')).kind,'text');
    await assert.rejects(file('../outside.txt'));
    await put('письмо.docx',zip({
      'word/styles.xml':'<w:styles><w:style w:styleId="title"><w:name w:val="Heading 2"/><w:rPr><w:b/></w:rPr></w:style></w:styles>',
      'word/document.xml':'<w:document><w:body><w:p><w:pPr><w:pStyle w:val="title"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:i/><w:u w:val="single"/><w:color w:val="AABBCC"/></w:rPr><w:t>&lt;пример&gt;</w:t></w:r></w:p></w:body></w:document>'
    }));
    const word=(await file('письмо.docx')).body;
    assert.match(word,/<h2 .*text-align:center/);
    assert.match(word,/color:#AABBCC/);
    assert.match(word,/<u><em><strong>&lt;пример&gt;<\/strong><\/em><\/u>/);
    const book=value=>zip({
      'xl/workbook.xml':'<workbook><sheets><sheet name="Первый" r:id="a"/><sheet name="Второй" r:id="b"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml':'<worksheet><row><c r="A1"><v>123</v></c></row></worksheet>',
      'xl/worksheets/sheet2.xml':'<worksheet><row><c r="B1"><v>'+value+'</v></c><c r="CW1"><v>10101</v></c></row>'+
        '<row r="501"><c r="B501"><v>50102</v></c><c r="CW501"><v>501101-'+value+'</v></c></row>'+
        '<row r="1048576"><c r="XFD1048576"><v>max-cell</v></c></row></worksheet>'
    });
    await put('отчёт.xlsx',book(456));
    await win.loadFile(path.join(base,'index.html'));
    await until("!busy && state.project && !el('attach').disabled");
    await js("openArtifact({path:'отчёт.xlsx'})");
    await until("document.querySelectorAll('.sheet-tabs button').length===2");
    await js("document.querySelector('.sheet-tabs button:last-child').click()");
    await until("document.querySelector('.workbook iframe')?.srcdoc.includes('456')");
    assert.ok(!await js("document.querySelector('.workbook iframe').srcdoc.includes('501101-')"));
    const step=key=>js("document.querySelector('[data-sheet-step="+key+"]').click()");
    const rendered=value=>until("document.querySelector('.workbook iframe')?.srcdoc.includes("+JSON.stringify(value)+")");
    const jump=(axis,value)=>js("(()=>{const n=document.querySelector('[data-sheet-step="+axis+"]');n.value="+value+";n.dispatchEvent(new Event('change'));})()");
    await step('row-next');
    await rendered('50102');
    await step('column-next');
    await rendered('501101-456');

    const info={};
    const sheet=host=>js("(()=>{const w=el('"+host+"');return [w.querySelector('.sheet-tabs [aria-selected=true]')?.textContent,w.querySelector('.workbook iframe')?.srcdoc.includes('501101-456')]})()");
    info.before=await sheet('artifact-body');
    await js("el('artifact-expand').click()");
    await until("el('file-dialog').open && el('file-body').querySelector('.workbook iframe')!==null");
    info.expanded=await sheet('file-body');
    await js("el('file-side').click()");
    await until("!el('file-dialog').open && el('artifact-body').querySelector('.workbook iframe')!==null");
    info.side=await sheet('artifact-body');
    await put('late.html','<link rel="stylesheet" href="new.css"><h2>Late asset</h2>');
    await js("openArtifact({path:'late.html'})");
    await until("el('artifact-body').querySelector('iframe')?.srcdoc.includes('Late asset')");
    await put('new.css','h2{color:#694020}');
    await delay(3100);
    const styled=()=>js("el('artifact-body').querySelector('iframe')?.srcdoc.includes('#694020')");
    info.autoStyle=await styled();
    await js("el('artifact-refresh').click()");
    await delay(550);
    info.manualStyle=await styled();
    await put('large1.txt',Buffer.alloc(11*1024*1024,65));
    await put('large2.txt',Buffer.alloc(11*1024*1024,66));
    await js("closeArtifact();clearAttachments();el('attach').click()");
    await until("el('picker-files').textContent.includes('large2.txt')");
    await js("el('picker-files').querySelector('[value=\"large1.txt\"]').click();el('picker-files').querySelector('[value=\"large2.txt\"]').click();el('picker-attach').click()");
    await until("el('picker-note').textContent.includes('20 МиБ')");
    info.attachmentCount=await js('attachments.length');
    const storage=path.join(temp,'attachments');
    const copied=(await fs.readdir(storage,{recursive:true})).filter(n=>n.endsWith('.txt'));
    info.storedBytes=(await Promise.all(copied.map(f=>fs.stat(path.join(storage,f))))).reduce((n,r)=>n+r.size,0);
    console.log("QA "+JSON.stringify(info));
    assert.ok(!win.isVisible());
  }finally{
    win.destroy();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:5});
  }
}

if(process.versions.electron){
  const {app}=require('electron');
  // Keep the process alive through cleanup so a failed assertion cannot exit 0.
  app.on('window-all-closed',()=>{});
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else launch().catch(error=>{console.error(error);process.exitCode=1;});
