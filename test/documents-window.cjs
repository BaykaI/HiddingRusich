// Run with Node. The Electron renderer uses the source tree, a disposable profile and a hidden offscreen window.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const base=path.resolve(__dirname,'..');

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
  const files=require('../project-files.cjs'),{zip}=require('./design-results.cjs');
  app.disableHardwareAcceleration();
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
    if(action==='attach-project')return files.attachProject(temp,root,value);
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
    await js("window.savedEdits=0;window.originalSave=saveDrafts;saveDrafts=()=>{savedEdits++;return originalSave()};true");
    await js("el('files').open=true;el('attach').click()");
    await until("el('attachment-picker').open && el('picker-files').querySelector('.picker-folder')!==null");
    assert.ok(!await js("el('picker-files').textContent.includes('outside.txt')"));
    await js("el('picker-files').querySelector('.picker-folder').click()");
    await until("el('picker-files').textContent.includes('показ.json')");
    await js("el('picker-explorer').click()");
    await put('demo/заметка.txt','Старая');
    await until("el('picker-files').textContent.includes('заметка.txt')");
    await js("el('picker-files').querySelector('[value=\"demo/заметка.txt\"]').click(); el('picker-breadcrumbs').firstElementChild.click()");
    await until("el('picker-files').textContent.includes('отчёт.xlsx')");
    await js("el('picker-files').querySelector('[value=\"отчёт.xlsx\"]').click();el('picker-attach').click()");
    await until("!el('attachment-picker').open && attachments.length===2");
    assert.deepEqual(await js('attachments.map(a=>a.source)'),['demo/заметка.txt','отчёт.xlsx']);
    assert.equal(await js('savedEdits'),1);
    assert.equal(await js('drafts.get(draftKey(state.project,selected)).files.length'),2);
    assert.deepEqual(writes.at(-1).items[0][1].files,await js('attachments'));
    const savedCount=writes.length;
    await js("restoreDraft(selected);restoreDraft(selected)");
    assert.equal(await js("savedEdits"),1,'restoring an existing draft must not save it again');
    assert.equal(writes.length,savedCount);
    assert.equal(await js("el('chips').children.length"),2);
    await js("el('tree').querySelector('details').open=true");
    await until("el('tree').textContent.includes('заметка.txt')");
    await put('demo/новый.txt','Новый');
    await until("el('tree').textContent.includes('новый.txt')");
    await js("openProjectFile({path:'demo/заметка.txt'})");
    await until("el('file-body').textContent.includes('Старая')");
    await put('demo/заметка.txt','Новая версия');
    await until("el('file-body').textContent.includes('Новая версия')");
    assert.equal(await js("window.dock('preview',{project:state.project,ref:attachments[0]}).then(r=>r.body)"),'Старая');
    await js("el('file-add').click()");
    await until("!el('file-dialog').open && savedEdits===2");
    assert.equal(await js("window.dock('preview',{project:state.project,ref:attachments[0]}).then(r=>r.body)"),'Новая версия');
    assert.equal(await js("el('chips').children.length"),2);
    assert.deepEqual(await js("drafts.get(draftKey(state.project,selected)).files"),await js("attachments"));
    await js("el('chips').querySelector('button').click()");
    assert.equal(await js('savedEdits'),3);
    assert.deepEqual(await js("drafts.get(draftKey(state.project,selected)).files.map(r=>r.source)"),['отчёт.xlsx']);
    await js("el('chips').querySelector('button').click();restoreDraft(selected)");
    assert.equal(await js('savedEdits'),4);
    assert.equal(await js("attachments.length"),0);
    assert.deepEqual(writes.at(-1).items,[]);
    console.log('PASS attachment edits persist immediately, repeat attach replaces the previous copy, restore performs no write');
    await js("openArtifact({path:'demo/показ.json'})");
    await until("document.querySelector('.slide-stage iframe')?.style.transform.startsWith('scale(')");
    const frame=await js("(()=>{const f=document.querySelector('.slide-stage iframe'),rect=f.getBoundingClientRect();return [f.offsetWidth,f.offsetHeight,rect.width/rect.height,f.srcdoc,f.getAttribute('sandbox')];})()");
    assert.deepEqual(frame.slice(0,2),[1080,810]);
    assert.ok(Math.abs(frame[2]-4/3)<0.01);
    assert.match(frame[3],/#bc3000/);
    assert.doesNotMatch(frame[3],/Скрытая заметка|bad\(\)/);
    assert.equal(frame[4],'');
    assert.equal(await js("document.querySelector('.slide-notes p').textContent"),'Скрытая заметка');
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
    assert.ok(await js("document.querySelector('.sheet-pages').textContent.includes('CW–GR')"));
    await step('row-prev');
    await rendered('10101');
    await step('column-prev');
    await rendered('456');
    await jump('row',2098);
    await rendered('В этом диапазоне нет');
    await jump('column',164);
    await rendered('max-cell');
    assert.ok(await js("document.querySelector('[data-sheet-step=column-next]').disabled && document.querySelector('[data-sheet-step=row-next]').disabled"));
    await jump('row',2);
    await rendered('В этом диапазоне нет');
    await jump('column',2);
    await rendered('501101-456');
    await js("document.querySelector('.sheet-tabs button:first-child').click()");
    await rendered('123');
    await js("document.querySelector('.sheet-tabs button:last-child').click()");
    await rendered('501101-456');
    await put('отчёт.xlsx',book(789));
    await rendered('501101-789');
    assert.equal(await js("document.querySelector('.sheet-tabs [aria-selected=true]').textContent"),'Второй');
    await fs.copyFile(path.join(base,'rusich.png'),path.join(root,'снимок.png'));
    await js("el('thread').replaceChildren(browserShot({text:'Результат',tool:'Инструмент',screenshot:{path:'снимок.png'}}))");
    await until("document.querySelector('.browser-shot button:enabled img')!==null");
    await js("document.querySelector('.browser-shot button').click()");
    await until("el('shot-dialog').open && el('shot-dialog').offsetWidth===innerWidth");
    assert.equal(await js("document.querySelector('.browser-shot figcaption').textContent"),'Инструмент');
    await js("el('shot-close').click()");
    await delay(100);
    assert.deepEqual(fullscreen,[true,false]);
    assert.deepEqual(explorer,['demo']);
    await put('заметка.txt','Новая версия');
    await put('archive.bin','');
    await fs.truncate(path.join(root,'archive.bin'),20*1024*1024+1);
    await js("closeArtifact();clearAttachments();el('attach').click()");
    await until("el('picker-files').textContent.includes('заметка.txt')");
    await js("el('picker-files').querySelector('[value=\"заметка.txt\"]').click();el('picker-files').querySelector('.picker-folder').click()");
    await until("el('picker-files').textContent.includes('показ.json')");
    await js("el('picker-files').querySelector('[value=\"demo/заметка.txt\"]').click();el('picker-attach').click()");
    await until("!el('attachment-picker').open && attachments.length===2");
    const copies=await js('attachments');
    assert.equal(copies[0].id,copies[1].id);
    assert.deepEqual(copies.map(ref=>ref.source),['заметка.txt','demo/заметка.txt']);
    assert.deepEqual(await js("Array.from(el('chips').querySelectorAll('button'),b=>b.getAttribute('aria-label'))"),
      ['Убрать заметка.txt','Убрать demo/заметка.txt']);
    await put('заметка.txt','Третья версия');
    await js("el('attach').click()");
    await until("el('picker-files').textContent.includes('заметка.txt')");
    await js("el('picker-files').querySelector('[value=\"заметка.txt\"]').click();el('picker-attach').click()");
    await until("!el('attachment-picker').open");
    const updated=await js('attachments');
    assert.equal(updated.length,2);
    assert.notEqual(updated[0].id,copies[0].id);
    assert.deepEqual(updated[1],copies[1]);
    const text=await files.payload(temp,updated,'Проверка',root);
    assert.equal(text.content[1].text,'Третья версия');
    assert.equal(text.content[3].text,'Новая версия');
    await js("addAttachments(Array.from({length:8},(_,i)=>({source:'file'+i,name:'file'+i,id:'copy'+i,size:1})));el('attach').click()");
    await until("el('picker-files').textContent.includes('заметка.txt')");
    await js("el('picker-files').querySelector('[value=\"заметка.txt\"]').click();el('picker-link').click()");
    await until("!el('attachment-picker').open");
    assert.equal(await js("attachments.length"),10);
    assert.ok(await js("attachments[0].link===true && attachments[0].path==='заметка.txt'"));
    await js("clearAttachments();addAttachments("+JSON.stringify(updated)+")");
    console.log('PASS picker replaces only the selected source and allows changing delivery when all 10 slots are used');
    await js("el('attach').click()");
    await until("el('picker-files').textContent.includes('archive.bin')");
    await js("el('picker-files').querySelector('[value=\"archive.bin\"]').click();el('picker-attach').click()");
    await until("el('picker-note').textContent.includes('Только путь') && !el('picker-link').disabled");
    assert.equal(await js('attachments.length'),2);
    await js("el('picker-link').click()");
    await until("!el('attachment-picker').open && attachments.length===3");
    const payload=await files.payload(temp,await js('attachments'),'Тест',root);
    assert.equal(payload.refs[2].path,'archive.bin');
    await js("el('thread').replaceChildren(rowNode({role:'Вы',text:'Тест',attachments}),publicationCard({title:'Доклад',path:'demo/показ.json'}))");
    assert.ok(await js("el('thread').querySelector('.publication small').textContent==='demo/показ.json'"));
    assert.ok(await js("el('thread').querySelectorAll('.file-card summary')[1].textContent.includes('demo/заметка.txt')"));
    await js("el('thread').querySelector('.publication .reveal-file').click(); el('thread').querySelector('.publication button').click()");
    await until("!el('artifact-view').hidden && el('artifact-title').textContent==='Доклад'");
    assert.deepEqual(revealed,['demo/показ.json']);
    await js("for(let i=0;i<5;i++)el('artifact-divider').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))");
    assert.equal(await js("el('artifact-divider').getAttribute('aria-valuenow')"),'49');
    await win.loadFile(path.join(base,'index.html'));
    await until("state.project && el('artifact-divider').getAttribute('aria-valuenow')==='49'");
    await until("!busy && attachments.length===3");
    assert.deepEqual(await js('attachments'),payload.refs);
    assert.equal(await js("document.body.style.getPropertyValue('--artifact-width')"),'49vw');
    console.log('PASS hidden nested Explorer target, equal attachments, explicit path-only, Design actions and persisted preview width');
    assert.equal(win.isVisible(),false);
    console.log('PASS XLSX sparse page navigation across CW501 and XFD1048576, range preserved across tabs and file reload');
    console.log('PASS hidden project picker, external refresh, immutable attachment, deck dimensions, notes, shared CSS, canvas, formatted DOCX, sheet tabs, fullscreen image');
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
