const {app,ipcMain,BrowserWindow}=require('electron');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const base=process.argv.includes('--source')?path.join(__dirname,'..'):path.join(__dirname,'..','win-x64','resources','app');
const files=require(path.join(base,'project-files.cjs'));
const chat=require(path.join(base,'conversations.cjs'));
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-chat-'));
  const win=new BrowserWindow({show:false,width:1200,height:800,webPreferences:{offscreen:process.argv.includes('--capture'),sandbox:true,preload:path.join(base,'preload.cjs')}});
  if(process.argv.includes('--capture'))win.webContents.setBackgroundThrottling(false);
  const state={project:root,cli:'test-cli',engineReady:true,recent:[root],endpoint:'Локальный тест'};
  const browserLinks=[],guestLinks=[];
  const activeRuns=new Map();
  ipcMain.handle('dock',async(e,action,value)=>{
    if(action==='browser-link'){browserLinks.push(value);return;}
    if(action==='guest-result'){guestLinks.push(value);return;}
    if(action==='terminal-attach' || action==='terminal-sessions')return [];
    if(action==='preview-fullscreen')return;
    if(action==='create-entry')return files.createEntry(root,value);
    if(action==='preview-stamp')return files.stamp(root,value.ref);
    if(action==='rename-chat')return chat.rename(root,value.id,value.title);
    if(action==='forget-approvals')return chat.forgetApprovals(root,value.id);
    if(action==='configure-task')return chat.configure(root,value);
    if(action==='account')return {loggedIn:true,method:'api_key'};
    if(action==='open-cst'){assert.equal(value.project,root);assert.equal(value.path,'antenna.cst');return {opened:false,message:'Запуск CST отменён.'};}
    if(action==='files')return files.list(root,value.path,value.since);
    if(action==='attach-project')return files.attachProject(root,root,value);
    if(action==='choose-attachments')return files.attachProject(root,root,{paths:['sample.pdf','image.png'],existing:value.existing});
    if(action==='preview')return files.preview(root,root,value.ref);
    if(action==='status'){
      const liveChats=[];
      for(const [run,job] of activeRuns){
        const snapshot=chat.snapshot(root,run);
        if(snapshot){job.reconnected=true;liveChats.push({...snapshot,project:root});}
      }
      return {...state,liveChats};
    }
    if(action==='region')return state;
    if(action==='follow-up')return chat.followUp(root,value);
    if(action==='history')return chat.history(root);
    if(action==='stop')return chat.stop(root,value.run);
    if(action==='permission')return chat.answer(root,value);
    if(action==='send'){
      const job={};
      activeRuns.set(value.run,job);
      try{
        const answer=await chat.send(root,value,async()=>({
          exe:process.execPath,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},cwd:root,prefixArgs:[path.join(__dirname,'chat-cli.cjs')]
        }),update=>e.sender.send('chat-update',update));
        if(job.reconnected)e.sender.send('chat-update',{type:'complete',run:value.run,item:answer.list.find(row=>row.id===answer.id)});
        return answer;
      }finally{activeRuns.delete(value.run);}
    }
    throw Error('unexpected IPC '+action);
  });
  const js=code=>win.webContents.executeJavaScript(code);
  async function until(code){
    for(let i=0;i<180;i++){if(await js(code))return;await new Promise(r=>setTimeout(r,50));}
    throw Error('UI timeout: '+code+' · '+await js('document.body.innerText'));
  }
  async function send(text){
    await js("document.querySelector('#draft').value="+JSON.stringify(text)+";document.querySelector('#draft').dispatchEvent(new Event('input'));document.querySelector('#send').click()");
  }
  async function inspectLayout(name){
    if(!process.argv.includes('--capture'))return;
    await js('document.fonts.ready.then(()=>true)');
    await new Promise(resolve=>setTimeout(resolve,1250));
    const image=await win.webContents.capturePage(undefined,{stayAwake:true});
    await fs.writeFile(path.join(__dirname,name+'.png'),image.toPNG());
  }
  let failed=false;
  try{
    await fs.writeFile(path.join(root,'example.txt'),'старое');
    await win.loadFile(path.join(base,'index.html'));
    await until("document.querySelector('#cli').textContent.includes('WSL 2') && !document.querySelector('#draft').disabled");
    for(const mode of ['отклонить','остановить','принудительно','разрешить']){
      await send(mode);
      await until("document.querySelector('#permissions').textContent.includes('Станет') && document.querySelector('#thread').textContent.includes('Проверяю файл.')");
      assert.equal(await fs.readFile(path.join(root,'example.txt'),'utf8'),'старое');
      const action=mode==='отклонить'?'#permissions button:last-child':mode==='разрешить'?'#permissions button':'#stop';
      await js("document.querySelector("+JSON.stringify(action)+").click()");
      await until("document.querySelector('#stop').hidden && !document.querySelector('#draft').disabled");
      const [convo]=await chat.history(root);
      assert.equal(convo.messages.at(-1).text,mode==='разрешить'?'Правка применена.':mode==='отклонить'?'Правка отклонена.':'Задача остановлена.');
      assert.equal(convo.messages.filter(m=>m.text==='Проверяю файл.').length,['отклонить','остановить','принудительно','разрешить'].indexOf(mode)+1);
    }
    assert.equal(await fs.readFile(path.join(root,'example.txt'),'utf8'),'новое');
    await js("document.querySelector('#task-model').value='sonnet';document.querySelector('#task-effort').value='high';document.querySelector('#task-mode').value='plan'");
    await send('продолжить');await until("document.querySelector('#thread').textContent.includes('Продолжение сессии.') && document.querySelector('#stop').hidden");
    await win.reload();await until("document.querySelector('#thread').textContent.includes('Продолжение сессии.')");
    await fs.copyFile(path.join(base,'rusich.png'),path.join(root,'image.png'));
    const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 140] /Resources << >> >>'];
    let pdf='%PDF-1.4\n';const offsets=[];
    objects.forEach((v,i)=>{offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+v+'\nendobj\n';});
    const xref=pdf.length;
    pdf+='xref\n0 4\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
    await fs.writeFile(path.join(root,'sample.pdf'),pdf);
    await fs.writeFile(path.join(root,'antenna.cst'),'test model');
    await js("document.querySelector('#files').open=true");
    await until("Boolean(document.querySelector('#tree button[title=\"antenna.cst\"]'))");
    await js("document.querySelector('#tree button[title=\"antenna.cst\"]').click()");
    await until("document.querySelector('#file-dialog').open && !document.querySelector('#file-cst').hidden");
    await js("document.querySelector('#file-cst').click()");
    await until("document.querySelector('#message').textContent.includes('отменён')");
    await until("Array.from(document.querySelectorAll('#tree button')).some(b=>b.title==='example.txt')");
    await js("document.querySelector('#tree button[title=\"example.txt\"]').click()");
    await until("document.querySelector('#file-body').innerText.includes('новое')");
    await js("document.querySelector('#file-add').click()");
    await until("document.querySelector('#chips').textContent.includes('example.txt')");
    await fs.writeFile(path.join(root,'example.txt'),'изменено после прикрепления');
    await js("document.querySelector('#attach').click()");
    await until("el('attachment-picker').open && el('picker-files').querySelector('input[value=\"sample.pdf\"]')");
    await js("el('picker-files').querySelector('input[value=\"sample.pdf\"]').click(); el('picker-files').querySelector('input[value=\"image.png\"]').click();el('picker-attach').click()");
    await until("document.querySelectorAll('#chips .chip').length===3");
    assert.deepEqual(await js("Array.from(document.querySelectorAll('#chips .delivery'),s=>s.textContent)"),['· текст','· целиком','· целиком']);
    await js("document.querySelector('#send').click()");
    await until("document.querySelector('#stop').hidden && Array.from(document.querySelectorAll('#thread summary')).some(e=>e.textContent.includes('report.html'))");
    await win.reload();await until("Array.from(document.querySelectorAll('#thread summary')).some(e=>e.textContent.includes('report.html'))");
    await js("Array.from(document.querySelectorAll('#thread summary')).find(e=>e.textContent.includes('report.html')).click()");
    await until("document.querySelector('#thread iframe')?.srcdoc.includes('Результат проверки')");
    assert.equal(await js("document.querySelector('#thread iframe').getAttribute('sandbox')"),'');
    assert.equal(await js("document.querySelector('#thread iframe').srcdoc.includes('window.unwanted')"),false);
    await js("Array.from(document.querySelectorAll('.file-card button')).find(e=>e.textContent==='Развернуть макет').click()");
    await until("document.querySelector('#file-dialog.wide-preview[open] iframe')?.srcdoc.includes('Результат проверки')");
    await js("document.querySelector('#file-close').click();document.querySelector('#history-search').value='несуществующий';document.querySelector('#history-search').dispatchEvent(new Event('input'))");
    assert.equal(await js("document.querySelectorAll('#history button').length"),0);
    await js("document.querySelector('#history-search').value='';document.querySelector('#history-search').dispatchEvent(new Event('input'))");
    await js("Array.from(document.querySelectorAll('#thread summary')).find(e=>e.textContent.includes('sample.pdf')).click()");
    await until("document.querySelector('#thread .pdf-nav')?.innerText.includes('1 / 1')");
    await assert.rejects(files.preview(root,root,{path:'../private.txt'}));
    await js("document.querySelector('#draft').value='черновик';document.querySelector('#draft').dispatchEvent(new Event('input'));document.querySelector('#new').click();");
    await js("document.querySelector('#history button').click()");
    assert.equal(await js("document.querySelector('#draft').value"),'черновик');
    console.log('PASS draft restored after switching chat');
    await js("el('rename-chat').click(); el('rename-title-input').value='Мой проект'; el('rename-form').requestSubmit()");
    await until("el('location').textContent.includes('Мой проект')");
    assert.equal((await chat.history(root))[0].title,'Мой проект');
    await js("el('create-entry').click();el('entry-kind').value='folder';el('entry-name').value='Итоги';el('entry-form').requestSubmit()");
    await until("!el('entry-dialog').open && el('message').textContent.includes('Создана папка')");
    await js("el('create-entry').click();el('entry-dir').value='Итоги';el('entry-name').value='план.md';el('entry-form').requestSubmit()");
    await until("!el('artifact-view').hidden && el('artifact-body').querySelector('iframe')");
    assert.ok((await fs.stat(path.join(root,'Итоги','план.md'))).isFile());
    for(const name of ['../away','file.txt:ads','nul.txt','bad.','x/y','план.md'])
      await assert.rejects(files.createEntry(root,{dir:'Итоги',name,kind:'file'}));
    await fs.symlink(os.tmpdir(),path.join(root,'redirect'),'junction');
    await assert.rejects(files.createEntry(root,{dir:'redirect',name:'test',kind:'file'}));
    await js("el('artifact-close').click();openArtifact({name:'report.html',path:'report.html'})");
    await until("el('artifact-body').querySelector('iframe')?.srcdoc.includes('Результат проверки')");
    const split=()=>js("(()=>{const pane=el('artifact-view').getBoundingClientRect(),form=el('composer').getBoundingClientRect();return Math.round(pane.width)>200 && form.right<=pane.left+1 && form.bottom<=innerHeight+1 && pane.right<=innerWidth+1;})()");
    assert.ok(await split(),'side preview and composer must both fit');
    win.setSize(680,640);await until("innerWidth<=680");assert.ok(await split(),'narrow split view');
    win.setSize(1200,800);await until("innerWidth>1000");
    await js("el('rail-toggle').click()");assert.equal(await js("el('rail-toggle').getAttribute('aria-expanded')"),'false');
    await js("el('rail-toggle').click()");
    await fs.writeFile(path.join(root,'report.html'),'<h1>Второй вариант</h1>');
    await until("el('artifact-body').querySelector('iframe')?.srcdoc.includes('Второй вариант')");
    await send('формат');
    await until("el('stop').hidden && el('thread').querySelector('.chat-markdown table strong')?.textContent==='Готов'");
    assert.ok(await js("!el('artifact-view').hidden && el('thread').querySelector('.code-block code')?.textContent==='const n = 7;'"));
    assert.equal(await js("el('thread').querySelectorAll('a[href^=javascript], img[onerror]').length"),0);
    await js("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedCode=text;}}});el('thread').querySelector('.code-block button').click()");
    assert.equal(await js("window.copiedCode"),'const n = 7;');
    await js("el('task-mode').value='default'");
    await send('настройки');await until("el('permissions').textContent.includes('Станет') && !el('task-model').disabled");
    await js("el('task-model').value='opus';el('task-model').dispatchEvent(new Event('change'))");
    await until("live?.settings.model==='opus' && !el('task-mode').disabled");
    await js("el('task-effort').value='medium';el('task-effort').dispatchEvent(new Event('change'))");
    await until("live?.settings.effort==='medium' && !el('task-mode').disabled");
    await js("el('task-mode').value='plan';el('task-mode').dispatchEvent(new Event('change'))");
    await until("live?.settings.mode==='plan' && !el('task-mode').disabled");
    await js("el('task-mode').value='default';el('task-mode').dispatchEvent(new Event('change'))");
    await until("live?.settings.mode==='default' && !el('task-mode').disabled");
    await js("Array.from(el('permissions').querySelectorAll('button')).find(b=>b.textContent.includes('в диалоге')).click()");
    await until("el('stop').hidden && !el('forget-approvals').hidden");
    const saved=(await chat.history(root))[0];
    assert.deepEqual(saved.settings,{model:'opus',effort:'medium',mode:'default'});
    assert.deepEqual(saved.fileApprovals,[['Edit','example.txt']]);
    await send('ещё');await until("el('stop').hidden && !el('draft').value");
    assert.equal((await chat.history(root))[0].messages.at(-1).text,'Правка применена.');
    await js("el('forget-approvals').click()");await until("el('forget-approvals').hidden");
    await js("el('new').click()");assert.ok(await js("el('artifact-view').hidden"));
    const newReady=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
    win.reload();await newReady;
    await until("!busy && selected===null && el('location').textContent.includes('Новый диалог')");
    await js("el('history').querySelector('button').click()");
    await until("el('location').textContent.includes('Мой проект')");
    await js("el('new').click()");
    await send('фоновая правка');
    await until("el('permissions').textContent.includes('Станет')");
    const first=await js('selected');
    await js("el('new').click()");
    await send('независимая правка');
    await until("jobs.size===2 && !el('pending-task').hidden && el('permissions').children.length===1");
    await inspectLayout('parallel-chats');
    assert.ok(await js("Array.from(el('permissions').querySelectorAll('button')).every(b=>b.getBoundingClientRect().bottom<=el('permissions').getBoundingClientRect().bottom+1)"));
    const second=await js('selected');
    assert.notEqual(first,second);
    await js("el('pending-task').click()");
    assert.equal(await js('selected'),first);
    await js("el('stop').click()");
    await until("jobs.size===1 && el('stop').hidden && !el('pending-task').hidden");
    await js("el('pending-task').click()");
    assert.equal(await js('selected'),second);
    await js("el('permissions').querySelector('button').click()");
    await until("!jobs.size && el('thread').textContent.includes('Правка применена.')");
    const history=await chat.history(root);
    assert.equal(history.find(item=>item.id===first).messages.at(-1).text,'Задача остановлена.');
    assert.equal(history.find(item=>item.id===second).messages.at(-1).text,'Правка применена.');
    console.log('PASS parallel chat UI, foreground permission alert, independent stop and confirmation');
    await js("el('new').click()");
    await send('сохранить при перезагрузке');
    await until("el('permissions').children.length===1 && !el('draft').disabled");
    const activeId=await js("selected");
    await js("el('draft').value='Уточняю';el('draft').dispatchEvent(new Event('input'))");
    const loaded=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
    win.reload();await loaded;
    await until("live?.ready && !busy && el('permissions').children.length===1 && el('draft').value==='Уточняю'");
    assert.equal(await js("selected"),activeId);
    await js("el('send').click()");
    await until("el('thread').textContent.includes('Уточняю') && !el('draft').value");
    assert.equal(await js("el('permissions').children.length"),1);
    await js("el('permissions').querySelector('button:last-child').click()");
    await until("jobs.size===0 && el('thread').textContent.includes('Правка отклонена.')");
    assert.equal((await chat.history(root)).find(item=>item.id===activeId).messages.filter(m=>m.text==='Уточняю').length,1);
    console.log('PASS foreground task, draft, follow-up, and permission survive window reload');
    await js("el('new').click()");
    await send('публикация');
    const sidePreview="!el('artifact-view').hidden && el('artifact-body').querySelector('iframe')?.srcdoc.includes('План на июль')";
    await until("!el('stop').hidden && el('permissions').children.length===1 && "+sidePreview);
    await inspectLayout('published-preview');
    assert.equal(await js("el('artifact-title').textContent"),'Календарь событий');
    assert.equal(await js("el('artifact-cloud').hidden"),false);
    assert.equal(await js("el('artifact-body').querySelector('iframe').srcdoc.includes('window.unwanted')"),false);
    await js("el('permissions').querySelector('button:last-child').click()");
    await until("!jobs.size && el('thread').textContent.includes('План опубликован.')");
    const published=await js('selected');
    const reloaded=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
    win.reload();
    await reloaded;
    await until("!busy && Array.from(el('history').querySelectorAll('button')).some(b=>b.textContent==='публикация')");
    await js("el('new').click()");
    assert.ok(await js("el('artifact-view').hidden && !el('thread').querySelector('.publication')"));
    await js("Array.from(el('history').querySelectorAll('button')).find(b=>b.textContent==='публикация').click()");
    await until("el('thread').querySelectorAll('.publication').length===1");
    assert.equal(await js('selected'),published);
    assert.equal(await js("el('thread').querySelector('.publication strong').textContent"),'Календарь событий');
    const cloud='https://claude.ai/public/artifacts/plan';
    assert.equal(await js("el('thread').querySelector('.publication a').href"),cloud);
    assert.equal(await js("el('thread').querySelectorAll('.file-card').length"),0);
    await js("el('thread').querySelector('.publication a').click();el('thread').querySelector('.publication button').click()");
    await until(sidePreview);
    assert.equal(browserLinks.length,1);
    assert.equal(browserLinks[0].project,root);
    assert.equal(browserLinks[0].url,cloud);
    await js("el('thread').querySelector('.publication .guest-result').click()");
    await until("!el('thread').querySelector('.publication .guest-result').disabled");
    assert.deepEqual(guestLinks,[{project:root,url:cloud}]);
    assert.ok(await js("!publicationCard({url:'https://claude.ai/chat/test'}).querySelector('.guest-result')"));
    console.log('PASS guest preview of restored artifact, no guest button for chat links');
    console.log('PASS published artifact preview during the task and local plus cloud actions restored from history');
    console.log('PASS project creation, collisions, junction boundary, chat renaming, Markdown, refreshed side preview during follow-up, live settings and revocable per-file approvals');
    console.log('PASS project tree, immutable attachments, image and PDF protocol blocks, persisted file cards, HTML and PDF preview');
    console.log('PASS streaming, action log, edit denied/allowed, graceful/forced stop, resume and persisted history');
  }catch(e){failed=true;console.error(e);}
  finally{
    win.destroy();
    if(path.dirname(root)===os.tmpdir() && path.basename(root).startsWith('rusich-chat-')){
      await fs.unlink(path.join(root,'redirect')).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:120});
    }
    app.exit(failed?1:0);
  }
});
