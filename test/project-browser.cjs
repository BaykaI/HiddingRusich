const {app,BrowserWindow,session}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),sync=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto'),http=require('node:http');
const {promisify}=require('node:util');
const execute=promisify(require('node:child_process').execFile);
const base=path.resolve(__dirname,process.argv.includes('--source')?'..':'../win-x64/resources/app');
const local=name=>require(path.join(base,name));
const data=sync.mkdtempSync(path.join(os.tmpdir(),'rusich-browser-ui-'));
const appData=path.join(data,'PM-Dock');
sync.mkdirSync(appData);
app.setPath('appData',data);
app.setPath('userData',appData);
app.setPath('sessionData',appData);
process.argv.push('--background-test');
const shown=[];
app.on('browser-window-created',(_,win)=>{
  if(win.isVisible())shown.push(win.id);
  win.on('show',()=>shown.push(win.id));
});
app.disableHardwareAcceleration();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check){
  const limit=Date.now()+55000;
  while(Date.now()<limit){const result=await check();if(result)return result;await delay(80);}
  throw Error('Timed out waiting for '+check);
}
async function test(){
  const live=process.argv.includes('--live');
  const root=await fs.mkdtemp(path.join(os.homedir(),'.rusich-browser-test-'));
  const other=path.join(root,'second'),folders=[root,other];
  const id=p=>crypto.createHash('sha256').update(p.toLowerCase()).digest('hex');
  await fs.mkdir(other);
  await fs.mkdir(path.join(root,'данные'));
  await fs.writeFile(path.join(root,'данные','пример.bin'),Buffer.from([0,255,42,10]));
  await fs.writeFile(path.join(root,'пустой.txt'),'');
  await fs.writeFile(path.join(root,'итог.bin'),'original');
  const outside=path.join(data,'outside.txt');
  await fs.writeFile(outside,'OUTSIDE');
  await fs.link(outside,path.join(root,'hard.txt'));
  await fs.symlink(data,path.join(root,'away'),'junction');
  await fs.writeFile(path.join(appData,'settings.json'),JSON.stringify({project:root,recent:folders,wizardDone:true,isolationVersion:1}));
  const bin=local('onboarding.cjs').guestExe(appData);
  await fs.mkdir(path.dirname(bin),{recursive:true});
  await fs.writeFile(bin,(await fs.readFile(path.join(__dirname,'browser-guest.py'),'utf8')).replaceAll('\r\n','\n'));
  let proxy,disconnect,online=true,realRelay,multipart=false,slowClosed=false,finishSlow;
  const firstRegion={locale:'en-US',timeZone:'UTC'};
  let region=firstRegion;
  if(!live){
    proxy=http.createServer((req,s)=>{
      if(req.url==='http://files.example.test/interrupted'){s.destroy();return;}
      if(req.url==='http://files.example.test/redirect'){
        s.writeHead(302,{Location:'http://files.example.test/final'});s.end();return;
      }
      if(req.url==='http://files.example.test/final'){
        s.writeHead(200,{'Content-Type':'text/html'});s.end('<title>Final</title>');return;
      }
      if(req.url==='http://files.example.test/slow'){
        s.writeHead(200,{'Content-Disposition':'attachment; filename="unfinished.bin"','Content-Length':1048576});
        s.write(Buffer.alloc(1024,7));
        finishSlow=()=>s.end(Buffer.alloc(1048576-1024,7));
        s.on('close',()=>{slowClosed=true;});
        return;
      }
      if(req.url==='http://files.example.test/result'){
        s.writeHead(200,{'Content-Disposition':'attachment; filename="via-proxy.bin"','Content-Type':'application/octet-stream'});
        s.end(Buffer.from([1,0,254]));return;
      }
      s.writeHead(502);s.end();
    });
    await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
    local('vpn.cjs').vpnRelay=async(_,onExit)=>{
      if(!online)throw Error('Amnezia offline');
      const relay={port:proxy.address().port,secret:'fixture',close:async()=>{}};
      if(!disconnect)disconnect=onExit;
      return relay;
    };
    local('browser-profile.cjs').lookup=async()=>region;
  }else{
    const original=local('vpn.cjs').vpnRelay;
    local('vpn.cjs').vpnRelay=async(...args)=>(realRelay=await original(...args));
  }
  try{
    require(path.join(base,'main.cjs'));
    await app.whenReady();
    const profile=session.fromPartition('persist:pm-'+id(root));
    let chapterRequests=0;
    if(!live)profile.protocol.handle('https',async request=>{
      if(new URL(request.url).pathname==='/oauth-example')return new Response(`<!doctype html><meta charset="utf-8"><title>Войти</title>
        <button id="proceed">Войти</button><script>proceed.onclick=()=>{opener.postMessage('signed-in','https://browser.example.test');window.close()};</script>`,
        {headers:{'Content-Type':'text/html; charset=utf-8'}});
      if(new URL(request.url).pathname==='/form')return new Response(`<!doctype html><meta charset="utf-8"><title>Форма</title>
        <form><label>Город<select id="city"><option>Москва</option><optgroup disabled label="Архив"><option>Архивный</option></optgroup>
        ${Array.from({length:60},(_,i)=>'<option value="'+i+'">Город '+i+'</option>').join('')}</select></label>
        <select multiple aria-label="Дни"><option selected>Среда</option><option>Четверг</option></select>
        <label><input type="checkbox" id="partial">Частичный</label><label><input id="agree" type="checkbox">Согласие</label><input id="nameField" aria-label="Имя">
        <button type="submit">Готово</button></form><output id="report"></output>
        <script>
        partial.indeterminate=true;
        let changes=0, checks=0;
        city.onchange=()=>{changes++};
        agree.onchange=e=>{if(e.isTrusted)checks++};
        document.querySelector('form').onsubmit=e=>{e.preventDefault();report.textContent=[city.value,changes,checks,agree.checked,nameField.value].join('|');};
        </script>`,{headers:{'Content-Type':'text/html; charset=utf-8'}});
      if(new URL(request.url).search==='?chapter'){
        return new Response(`<title>Глава</title><p>Запрос ${++chapterRequests}</p><label>Поле<input></label>`,
          {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
      }
      if(new URL(request.url).pathname==='/receive'){
        const data=await request.formData();
        const blobs=data.getAll('projectFiles');
        multipart=blobs.length===2 && blobs[0].name==='пример.bin' && blobs[1].size===0 &&
          Buffer.from(await blobs[0].arrayBuffer()).equals(Buffer.from([0,255,42,10]));
        return new Response('ok');
      }
      const html=`<!doctype html><meta charset="utf-8"><title>Fixture article</title>
        <article>Article text</article><p hidden>PRIVATE</p><input type="password" value="PRIVATE">
        <label>Заметка <input id="note"></label><button id="save">Записать</button>
        <button id="section">Сменить раздел</button><button disabled>Недоступно</button><button hidden>Скрыта</button><output id="result"></output>
        <div contenteditable="true" aria-label="Редактор">Старое значение</div>
        <div style="height:42px;overflow:auto"><button>Внутри списка</button><div style="height:400px"></div></div>
        <label>Материалы <input id="upload" type="file" multiple></label>
        <button id="choose">Выбрать вложение</button><button id="exportFile">Скачать результат</button>
        <a target="_blank" href="/popup">Новая страница</a>
        <output id="filesSeen"></output>
        <p>${'Sample '.repeat(3800)}</p><button>Нижняя кнопка</button><p>The end</p>
        <script>
        let received;
        async function inspectFiles(input) {
          received=Array.from(input.files);
          const parts=await Promise.all(received.map(async f=>f.name+'='+Array.from(new Uint8Array(await f.arrayBuffer())).join(',')));
          if(received.length===2){
            const form=new FormData();
            for(const f of received)form.append('projectFiles',f);
            await fetch('/receive',{method:'POST',body:form});
          }
          filesSeen.textContent=parts.join('|');
        }
        upload.onchange=()=>inspectFiles(upload);
        choose.onclick=()=>{
          const input=document.createElement('input');input.type='file';input.hidden=true;
          document.body.append(input);input.onchange=()=>inspectFiles(input);input.click();
        };
        exportFile.onclick=()=>{
          const a=document.createElement('a');a.download='итог.bin';
          a.href=URL.createObjectURL(new Blob(received));a.click();
        };
        if(location.search==='?guard'){
          const guard=document.createElement('button');guard.textContent='Изменить форму';
          document.body.prepend(guard);
          guard.onclick=()=>{window.onbeforeunload=window.onbeforeunload?null:e=>{e.preventDefault();e.returnValue='';};};
        }
        let changed=false, typed=false;
        section.onclick=()=>history.pushState({},'','#updated');
        note.oninput=()=>{typed=true}; note.onchange=()=>{changed=true};
        save.onclick=e=>{
          if(e.isTrusted && changed && typed)result.textContent='Записано: '+note.value;
          save.remove();
        };
        </script>`;
      return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8'}});
    });
    if(!live)session.fromPartition('persist:pm-'+id(other)).protocol.handle('https',()=>
      new Response('<title>Второй проект</title>',{headers:{'Content-Type':'text/html'}}));
    const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
    const js=code=>panel.webContents.executeJavaScript(code);
    const ready=async()=>{
      const state=await js("({ready:!el('draft').disabled && el('cli').textContent.includes('WSL 2'),error:!busy && !state.engineReady && (state.environment?.engineNote || el('message').textContent),step:state.environment?.step})");
      if(state.error)throw Error('Test CLI: '+state.step+' '+state.error);
      return state.ready;
    };
    const send=async text=>{
      await js("el('draft').value="+JSON.stringify(text)+";el('draft').dispatchEvent(new Event('input'))");
      await until(()=>js("!el('send').disabled && !accountLoading"));
      assert.equal(await js("el('draft').value"),text);
      await js("el('send').click()");
    };
    await until(ready);
    if(!live){
      const report=path.join(data,'diagnostics.json');
      const dialogs=require('electron').dialog;
      const saveDialog=dialogs.showSaveDialog;
      dialogs.showSaveDialog=async()=>({canceled:false,filePath:report});
      try{
        await js("document.querySelector('#diagnostics').click()");
        await until(()=>js("document.querySelector('#diagnostic-note').textContent.includes('сохранён')"));
        const text=await fs.readFile(report,'utf8'),info=JSON.parse(text);
        assert.equal(info.projectSelected,true);assert.equal(info.firewall.length,3);assert.ok(!text.includes(root));
      }finally{dialogs.showSaveDialog=saveDialog;}
      await js("document.querySelector('#connector-name').value='demo';document.querySelector('#connector-url').value='https://service.example.test/mcp';document.querySelector('#connector-token').value='fixture-secret';document.querySelector('#connector-add').click()");
      await until(()=>js("document.querySelector('#connector-list').textContent.includes('demo')"));
      assert.ok(!(await fs.readFile(path.join(appData,'workspace.json'),'utf8')).includes('fixture-secret'));
      await js("window.onTerminalOutput(v=>{window.testTerminalId=v.id;window.testTerminalText=(window.testTerminalText||'')+new TextDecoder().decode(v.data||new Uint8Array());});document.querySelector('#terminal-open').click()");
      await until(()=>js("document.querySelector('#terminal-dialog').open && window.testTerminalText?.includes('PTY READY')"));
      const termId=await js("window.testTerminalId");
      await js("el('terminal-minimize').click()");
      await until(()=>js("!el('terminal-dialog').open && !el('terminal-restore').hidden"));
      await js("el('new').click(); el('terminal-restore').click()");
      await until(()=>js("el('terminal-dialog').open"));
      assert.equal(await js("window.testTerminalId"),termId);
      await js("window.dock('terminal-input',{id:window.testTerminalId,project:state.project,data:'проверено\\r'})");
      await until(async()=>await fs.readFile(path.join(root,'pty-result.txt'),'utf8').catch(()=>null)==='проверено');
      await js("document.querySelector('#terminal-close').click(); el('terminal-sessions').click()");
      await until(()=>js("el('sessions-list').querySelector('button')?.textContent.includes('Ранее в терминале')"));
      await js("el('sessions-list').querySelector('button').click()");
      await until(()=>js("el('thread').textContent.includes('Ранее в терминале') && !el('sessions-dialog').open"));
      await send('resume terminal conversation');
      await until(()=>js("el('thread').textContent.includes('Контекст терминала получен') && el('stop').hidden"));
      await js("el('terminal-resume').click()");
      await until(()=>js("window.testTerminalText.includes('RESUMED TERMINAL')"));
      await js("el('terminal-close').click();el('new').click()");
      const create=await js("window.dock('create-entry',{project:state.project,dir:'данные',name:'новая.txt',kind:'file'})");
      assert.equal(create.path,'данные/новая.txt');
      const shell=require('electron').shell,oldReveal=shell.showItemInFolder;let revealed;
      try{
        shell.showItemInFolder=target=>{revealed=target;};
        await js("window.dock('reveal-file',{project:state.project,path:'данные/новая.txt'})");
        assert.equal(revealed,path.join(root,'данные','новая.txt'));
      }finally{shell.showItemInFolder=oldReveal;}
      assert.deepEqual(await js("window.dock('terminal-sessions',{project:state.project})"),[]);
      console.log('PASS isolated terminal-to-chat and chat-to-terminal branches, project history deduplication, file creation and reveal');
    }
    let cstRequested=false;
    if(process.argv.includes('--cst')){
      await fs.writeFile(path.join(root,'request-cst.cst'),'test model');
      require('electron').dialog.showMessageBox=async(owner,options)=>{
        assert.equal(owner,panel);assert.ok(options.detail.includes(path.join(root,'request-cst.cst')));
        assert.match(options.detail,/CST DESIGN ENVIRONMENT\.exe/i);cstRequested=true;return {response:0};
      };
    }
    const watchHost=()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/browser-tabs.html'));
    await js("el('watch-browser').click()");
    const watching=await until(watchHost);
    assert.equal(watching.contentView.children.filter(view=>view.webContents).length,0);
    if(!live){
      const inBar=code=>watching.webContents.executeJavaScript(code);
      await until(()=>inBar("document.getElementById('assignment')?.options.length>=2"));
      await inBar("document.getElementById('assignment').value=':manual';document.getElementById('assignment').dispatchEvent(new Event('change'))");
      await inBar("document.getElementById('address').value='https://browser.example.test/article#manual';document.getElementById('navigation').requestSubmit()");
      await until(()=>inBar("document.querySelector('.tab.active button')?.textContent==='Fixture article' && document.getElementById('address').value.endsWith('#manual') && !document.getElementById('reload').disabled"));
      const manual=watching.contentView.children.find(v=>v.webContents?.getURL().endsWith('#manual'));
      assert.equal(await inBar("document.getElementById('assignment').value"),':manual');
      await assert.rejects(inBar("window.projectTabs.navigate('new','about:blank')"));
      await assert.rejects(inBar("window.projectTabs.navigate('new','http://localhost/')"));
      await manual.webContents.executeJavaScript("window.child=window.open('about:blank','empty');void 0",true);
      const empty=await until(()=>watching.contentView.children.find(v=>v.webContents?.getURL()==='about:blank'));
      assert.equal(empty.webContents.session,profile);
      await until(()=>inBar("document.querySelectorAll('.tab').length===2 && !document.getElementById('reload').disabled"));
      assert.equal(await inBar("document.getElementById('assignment').value"),':manual');
      assert.equal(await empty.webContents.executeJavaScript("typeof require+' '+typeof window.dock"),'undefined undefined');
      for(const invalid of ['http://localhost:17777/','https://demo:pass@browser.example.test/']){
        await manual.webContents.executeJavaScript("window.child.location="+JSON.stringify(invalid)+";void 0",true);
        await delay(120);
        assert.equal(empty.webContents.getURL(),'about:blank');
      }
      await manual.webContents.executeJavaScript("window.child.location='https://browser.example.test/child';void 0",true);
      await until(()=>inBar("document.getElementById('address').value.endsWith('/child') && !document.getElementById('reload').disabled"));
      assert.equal(empty.webContents.session,profile);
      assert.equal(await empty.webContents.executeJavaScript("Boolean(window.opener && document.getElementById('note'))"),true);
      await inBar("document.querySelector('.tab.active button:last-child').click()");
      await until(()=>inBar("document.querySelectorAll('.tab').length===1 && document.getElementById('address').value.endsWith('#manual')"));
      console.log('PASS site-created blank child, inherited private ownership, local/credential navigation blocked and protected web transition');
      await manual.webContents.executeJavaScript("window.addEventListener('message',e=>{if(e.origin==='https://login.example.test' && e.source===window.signIn)window.resultFromPopup=e.data});window.signIn=window.open('https://login.example.test/oauth-example','login');void 0",true);
      const popup=await until(()=>watching.contentView.children.find(v=>v.webContents?.getURL().endsWith('/oauth-example')));
      assert.equal(popup.webContents.session,profile);
      await until(()=>popup.webContents.executeJavaScript("Boolean(document.getElementById('proceed') && window.opener)"));
      assert.equal(await popup.webContents.executeJavaScript("typeof require+' '+typeof window.dock"),'undefined undefined');
      await popup.webContents.executeJavaScript("document.getElementById('proceed').click()",true).catch(()=>{});
      await until(()=>manual.webContents.executeJavaScript("window.resultFromPopup==='signed-in'"));
      await until(()=>inBar("document.querySelectorAll('.tab').length===1 && document.getElementById('address').value.endsWith('#manual')"));
      console.log('PASS isolated sign-in popup, cross-origin postMessage to opener and automatic return');
      await manual.webContents.executeJavaScript("document.querySelector('a[target]').click()",true);
      await until(()=>inBar("document.querySelectorAll('.tab').length===2 && document.getElementById('address').value.endsWith('/popup') && !document.getElementById('reload').disabled"));
      await inBar("document.querySelector('.tab.active button:last-child').click()");
      await until(()=>inBar("document.querySelectorAll('.tab').length===1 && document.getElementById('address').value.endsWith('#manual')"));
      await manual.webContents.executeJavaScript("note.value='Unsent draft'");
      region={locale:'de-DE',timeZone:'Europe/Berlin'};
      await js("window.dock('region',{project:state.project})");
      await until(()=>inBar("document.getElementById('region').title.includes('Europe/Berlin')"));
      await inBar("window.projectTabs.navigate('new','https://browser.example.test/article#berlin',':manual')");
      const changed=watching.contentView.children.find(v=>v.webContents?.getURL().endsWith('#berlin'));
      const locale="[navigator.language,Intl.DateTimeFormat().resolvedOptions().timeZone]";
      assert.deepEqual(await changed.webContents.executeJavaScript(locale),['de-DE','Europe/Berlin']);
      assert.deepEqual(await manual.webContents.executeJavaScript(locale),['en-US','UTC']);
      assert.equal(await manual.webContents.executeJavaScript('note.value'),'Unsent draft');
      await inBar("document.querySelector('.tab.active button:last-child').click()");
      await until(()=>inBar("document.querySelectorAll('.tab').length===1 && document.getElementById('region').title.includes('Europe/Berlin')"));
      region=firstRegion;
      await js("window.dock('region',{project:state.project})");
      await until(()=>inBar("!document.getElementById('region').textContent"));
      console.log('PASS changed exit locale and timezone preserve old form and language, warn and apply new region to new tabs');
      await inBar("document.querySelector('.tab.active button:last-child').click()");
      await until(()=>inBar("!document.getElementById('waiting').hidden"));
      assert.equal(watching.isDestroyed(),false);
    }
    await send(live?'live':'capture');
    if(!live)for(const suffix of ['?chapter','?third']){
      const address='browser.example.test/article'+suffix;
      await until(async()=>{
        if(await js("document.querySelector('#permissions').textContent.includes("+JSON.stringify(address)+")"))return true;
        const err=await js("document.querySelector('#message').textContent || document.querySelector('.bubble.notice')?.innerText");
        if(err)throw Error(err);
      });
      if(suffix==='?chapter'){
        const original=await js('selected');
        await js("el('recent').querySelectorAll('button')[1].click()");
        await until(()=>js("!busy && !el('pending-task').hidden && el('permissions').children.length===0 && el('running-projects').children.length===1"));
        assert.equal(await js("state.project"),other);
        await js("el('pending-task').click()");
        await until(()=>js("!busy && el('permissions').children.length===1 && !el('stop').hidden"));
        assert.equal(await js('selected'),original);
        assert.equal(await js('state.project'),root);
        console.log('PASS project switch with pending approval and return to the right task');
      }
      const tabCount=watching.contentView.children.length;
      await js("if(el('watch-browser').disabled)throw Error('Watch disabled during run');window.dock('watch-browser',{project:state.project})");
      assert.equal(watchHost(),watching);assert.equal(watching.contentView.children.length,tabCount);
      const card=await js("document.querySelector('#permissions').textContent");
      assert.match(card,/Fixture article/);
      if(suffix==='?chapter'){assert.match(card,/Куда перейти/);assert.ok(card.includes('article?second'));}
      await js("document.querySelector('#permissions button').click()");
    }
    await until(async()=>{
      if(await js("Boolean(document.querySelector('.browser-shot img[src^=\"data:image/jpeg\"]')?.naturalWidth)"))return true;
      const err=await js("document.querySelector('#message').textContent || document.querySelector('.bubble.notice')?.innerText");
      if(err)throw Error(err);
    });
    const hosts=()=>BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('/browser-tabs.html'));
    assert.equal(hosts().length,1);
    const host=hosts()[0],bar=code=>host.webContents.executeJavaScript(code);
    assert.equal(host.isVisible(),false);
    const pages=host.contentView.children.map(v=>v.webContents).filter(wc=>wc?.session===profile);
    assert.equal(pages.length,live?1:2);
    if(!live){
      await js("Array.from(document.querySelectorAll('.file-card summary')).find(node=>node.textContent.includes('.gif')).click()");
      await until(()=>js("Boolean(document.querySelector('.file-card img[src^=\"data:image/gif\"]')?.naturalWidth)"));
      console.log('PASS project popups from user and chat, GIF save in project and in-chat playback');
      const ids=await bar("Array.from(document.querySelectorAll('button[aria-pressed]'),b=>b.dataset.id)");
      assert.equal(ids.length,2);
      assert.equal(await bar("document.querySelector('[aria-pressed=true]').dataset.id"),ids[1]);
      await fs.writeFile(path.join(other,'foreign-id.txt'),ids[0]);
      await bar("document.querySelector('button[aria-pressed]').click()");
      await until(()=>bar("document.querySelector('[aria-pressed=true]').dataset.id==="+JSON.stringify(ids[0])));
      await bar("document.querySelector('.tab:not(.active) button:last-child').click()");
      await until(()=>bar("document.querySelectorAll('.tab').length===1"));
    }
    assert.ok(await js("!document.querySelector('#stop').hidden"));
    await js("document.querySelector('.browser-shot button').click()");
    await until(()=>js("document.querySelector('#shot-dialog').open && document.querySelector('#shot-image').naturalWidth>100"));
    await js("document.querySelector('#shot-close').click()");
    await fs.writeFile(path.join(root,'continue'),'ok');
    await until(()=>js("document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('Verified project browser')"));
    panel.reload();
    await until(()=>js("Boolean(document.querySelector('.browser-shot img')?.naturalWidth)").catch(()=>false));
    console.log('PASS chat -> WSL MCP -> project tab, visible page text, screenshot to MCP and chat, zoom and persisted history');
    if(live){
      console.log('PASS external page and public download into the project over the real Amnezia tunnel');
      return;
    }
    const pinnedChat=await js("selected");
    const pinnedTab=await bar("document.querySelector('[aria-pressed=true]').dataset.id");
    assert.equal(await bar("document.getElementById('assignment').value"),pinnedChat);
    await fs.writeFile(path.join(root,'pinned-id.txt'),pinnedTab);
    await bar("window.projectTabs.navigate('new','https://browser.example.test/private',':manual')");
    for(const same of [true,false]){
      const input={run:crypto.randomUUID(),id:same?pinnedChat:undefined,project:root,text:same?'pinned-tab':'other-dialog'};
      const response=await js("window.dock('send',"+JSON.stringify(input)+")");
      const item=response.list.find(conversation=>conversation.id===response.id);
      assert.ok(item.messages.some(row=>row.text==='Verified '+input.text),JSON.stringify(item.messages.slice(-1)));
    }
    await js("el('watch-browser').click()");
    await until(()=>bar("document.querySelector('[aria-pressed=true]').dataset.id==="+JSON.stringify(pinnedTab)));
    console.log('PASS tabs stay pinned between replies, another conversation has no access, watch button returns to the selected chat');
    await js("document.querySelectorAll('#recent button')[1].click()");
    await until(()=>js("document.querySelector('#project').textContent.endsWith('second') && !document.querySelector('#draft').disabled"));
    assert.equal(await js("document.querySelector('#connector-list').textContent"),'');
    await assert.rejects(js("window.dock('watch-browser',{project:state.project,chatId:"+JSON.stringify(pinnedChat)+"})"));
    await bar("window.projectTabs.navigate('new','https://browser.example.test/away',':manual')");
    await bar("window.projectTabs.navigate('navigate','https://browser.example.test/away#next')");
    assert.ok(host.contentView.children.some(v=>v.webContents?.getURL().endsWith('/away#next') && v.webContents?.session===profile));
    await bar("window.projectTabs.navigate('go_back')");
    assert.equal(await bar("document.getElementById('address').value"),'https://browser.example.test/away');
    assert.equal(await js("state.project"),other);
    await send('second');
    await until(()=>js("document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('Verified project browser')"));
    assert.equal(await js("document.querySelectorAll('.browser-shot').length"),0);
    if(process.argv.includes('--cst'))assert.ok(cstRequested);
    assert.ok(multipart,'fixture website received the submitted file bytes');
    assert.equal(slowClosed,false);
    finishSlow();
    await until(()=>slowClosed);
    await until(async()=>await fs.stat(path.join(root,'unfinished.bin')).then(file=>file.size===1048576,()=>false));
    assert.deepEqual(await fs.readFile(path.join(root,'unfinished.bin')),Buffer.alloc(1048576,7));
    assert.ok(!(await fs.readdir(other)).some(name=>name==='unfinished.bin' || name.endsWith('.part')));
    assert.ok(!(await fs.readdir(root)).some(name=>name.endsWith('.part')));
    console.log('PASS independent navigation and pending download saved only to the original project after switching');
    await js("document.querySelectorAll('#recent button')[0].click()");
    await until(()=>js("document.querySelector('#project').textContent==="+JSON.stringify(root)+" && !document.querySelector('#draft').disabled"));
    const {shell}=require('electron');
    const originalOpen=shell.openPath;
    try{
      let folderOpened;
      shell.openPath=async folder=>{folderOpened=folder;return '';};
      await js("window.dock('explorer')");
      assert.equal(folderOpened,root);
      const design=path.join(root,'export.html');
      await fs.writeFile(design,'<h1>Макет</h1>');
      await js("document.querySelector('#design-import').click()");
      await until(()=>js("el('attachment-picker').open && Boolean(el('picker-files').querySelector('input[value=\"export.html\"]'))"));
      assert.equal(await js("el('picker-files').textContent.includes('unfinished.bin')"),false);
      await js("el('picker-files').querySelector('input[value=\"export.html\"]').click(); el('picker-attach').click()");
      await until(()=>js("document.querySelector('#chips').textContent.includes('export.html')"));
      await js("window.dock('design')");
      assert.ok(host.contentView.children.some(v=>v.webContents?.getURL()==='https://claude.ai/artifacts' && v.webContents?.session===profile));
    }finally{shell.openPath=originalOpen;}
    online=false;
    disconnect();
    await until(()=>host.isDestroyed() && pages.every(wc=>wc.isDestroyed()));
    await assert.rejects(js("window.dock('browser-link',{project:state.project,url:'https://example.com/'})"),/Amnezia|регион|маршрут|offline/i);
    console.log('PASS in-tab navigation, redirect, reload, history and fragment traversal, stale handles, unsaved forms and approval');
    console.log('PASS embedded project PTY and encrypted, project-scoped MCP configuration');
    console.log('PASS long and multiple selects, disabled options, idempotent checkboxes, native Tab and Enter form submission');
    console.log('PASS one hidden tabbed window, stable IDs, switch without reload, inactive/active/last close, manual selection and cross-project isolation');
    console.log('PASS project uploads and file chooser, exact download bytes, collision preservation, safe paths and project proxy');
    console.log('PASS hidden windows, trusted click, text inputs, nested and page scroll, stale target rejection, project separation and route loss');
  }finally{
    local('isolation.cjs').endSessions();
    await realRelay?.close();
    proxy?.close();
    const cleanup="import pathlib,re,shutil,sys; root=pathlib.Path.home()/'.local/share/rusich/projects'; assert all(re.fullmatch('[a-f0-9]{64}',x) and (root/x).resolve()==root/x for x in sys.argv[1:]); [shutil.rmtree(root/x,ignore_errors=True) for x in sys.argv[1:]]";
    await execute('wsl.exe',['--cd','/','--exec','/usr/bin/python3','-I','-c',cleanup,...folders.map(id)],{windowsHide:true});
    if(path.dirname(root)===os.homedir() && path.basename(root).startsWith('.rusich-browser-test-'))await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  }
}
test().then(()=>assert.deepEqual(shown,[],'test windows must stay hidden')).then(()=>app.exit(0),err=>{console.error(err.message);app.exit(1);});
