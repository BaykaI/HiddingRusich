const {app,session}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ProjectTabs}=require('../project-tabs.cjs');
const {operate,webUrl}=require('../project-browser.cjs');
const profiles=require('../browser-profile.cjs');

const data=fs.mkdtempSync(path.join(os.tmpdir(),'rusich-browser-parallel-'));
app.setPath('userData',data);
app.disableHardwareAcceleration();
const shown=[];
app.on('browser-window-created',(_,win)=>{
  if(win.isVisible())shown.push(win.id);
  win.on('show',()=>shown.push(win.id));
});

async function test(){
  for(const url of ['about:blank','file:///local','data:text/plain,test','https://user:pass@demo.test/',
    'https://localhost../','http://[::1]/','http://127.0.0.1/','http://[::ffff:127.0.0.1]/','http://0.0.0.0/'])
    assert.throws(()=>webUrl(url));
  await app.whenReady();
  const profile=session.fromPartition('browser-parallel');
  await profiles.configureSession(profile,{locale:'en-US'},{port:9});
  profile.protocol.handle('https',request=>{
    const url=new URL(request.url);
    const html=url.pathname==='/nested'
      ? '<iframe width="450" height="280" title="Local" src="/middle"></iframe>'
      : url.pathname==='/middle'
      ? '<iframe width="400" height="230" title="Remote" src="https://another.test/embed"></iframe>'
      : url.pathname==='/components'
      ? `<title>Components</title><div id="form"></div><div id="hidden"></div>
        <script>
        const outer=document.getElementById('form').attachShadow({mode:'open'});
        outer.innerHTML='<div>Visible shadow text</div><div hidden>PRIVATE</div><div id="panel"></div>';
        const panel=outer.getElementById('panel').attachShadow({mode:'open'});
        panel.innerHTML='<span id="label">When</span><input type="date" aria-labelledby="label" min="2025-01-01" value="2025-06-07">'+
          '<input type="number" aria-label="Amount" max="50" step="0.5"><input type="time" aria-label="Time">'+
          '<input type="date" aria-label="Fixed" readonly><input aria-label="Title"><button>Confirm</button>'+
          '<label><input type="checkbox">Verify</label><div><iframe title="Inside" src="/embed"></iframe></div>';
        window.changes=[];
        panel.addEventListener('change',e=>changes.push(e.target.value));
        panel.querySelector('button').onclick=()=>window.clicked=true;
        document.getElementById('hidden').attachShadow({mode:'closed'}).innerHTML='<button>PRIVATE</button>';
        </script>`
      : `<title>Test</title><input aria-label="Name"><button onclick="this.textContent='OK'">Test</button>
        <div draggable="true" ondragstart="event.dataTransfer.setData('text/plain','dragged')">Item</div>
        <div ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent=event.dataTransfer.getData('text/plain')">Zone</div>
        <script>console.error('test error');</script>`;
    return new Response(html,{headers:{'Content-Type':'text/html'}});
  });
  const options=profiles.windowOptions(profile,{width:960,height:660,font:'Arial'});
  const group=new ProjectTabs(options,'Test',true);
  await group.ready;
  group.show('first');
  const open=async(chatId,url)=>{
    const tab=group.add(options.webPreferences,url,chatId,chatId);
    tab.documentRevision=0;
    tab.transfers={list:()=>[]};
    await profiles.configurePage(tab.webContents,{locale:'en-US',timeZone:'UTC'},profiles.device('ab'.repeat(32)));
    await tab.webContents.loadURL(url);
    if(tab.webContents.isLoadingMainFrame())await require('node:events').once(tab.webContents,'did-stop-loading');
    tab.loadingInitial=false;
    return tab;
  };
  const controller=new AbortController();
  let clip;
  const action=id=>async(name,args={})=>{
    const result=await operate(name,args,{
      group:()=>group.forChat(id),open:url=>open(id,url),check:()=>controller.signal.throwIfAborted(),
      saveGif:async(bytes,title,url,verify)=>{verify();clip=bytes;return {path:'result.gif'};},
      signal:AbortSignal.timeout(10000),taskSignal:controller.signal
    });
    return JSON.parse(result.content[0].text);
  };
  const first=action('first'),second=action('second');
  const [left,right]=await Promise.all([first('open_url',{url:'https://demo.test/one'}),second('open_url',{url:'https://demo.test/two'})]);
  assert.equal(group.active.tabId,left.tabId);
  const [a,b]=await Promise.all([first('read_tab'),second('read_tab')]);
  assert.equal(a.tabId,left.tabId);
  assert.equal(b.tabId,right.tabId);
  assert.deepEqual((await second('list_tabs')).tabs.map(t=>t.tabId),[right.tabId]);
  await assert.rejects(second('switch_tab',{tabId:a.tabId}));
  await assert.rejects(first('close_tab',{tabId:b.tabId}));
  await assert.rejects(first('click',{target:b.controls[1].target}));
  await Promise.all([first('fill',{target:a.controls[0].target,text:'one'}),second('fill',{target:b.controls[0].target,text:'two'})]);
  await Promise.all([first('click',{target:a.controls[1].target}),second('click',{target:b.controls[1].target})]);
  for(const [tab,name] of [[left,'one'],[right,'two']]){
    const actual=await group.find(tab.tabId).webContents.executeJavaScript("[document.querySelector('input').value,document.querySelector('button').textContent]");
    assert.deepEqual(actual,[name,'OK']);
  }
  group.show('second');
  assert.equal(group.active.tabId,right.tabId);
  assert.equal((await first('read_tab')).tabId,left.tabId);
  const extra=Array.from({length:6},(_,index)=>'extra-'+index);
  await Promise.all(extra.map(async id=>{
    const url='https://demo.test/'+id;
    const opened=await action(id)('open_url',{url});
    const page=await action(id)('read_tab');
    assert.equal(page.tabId,opened.tabId);
    assert.equal(page.url,url);
    assert.equal((await action(id)('list_tabs')).tabs.length,1);
  }));
  assert.equal(group.chats.size,8);
  assert.equal(group.active.tabId,right.tabId);
  for(const id of extra){
    await group.forChat(id).active.close();
  }
  const manual=await open(null,'https://demo.test/manual');
  await second('switch_tab',{tabId:manual.tabId});
  await assert.rejects(first('switch_tab',{tabId:manual.tabId}));
  await group.window.webContents.executeJavaScript("document.querySelector('#assignment').value='first';document.querySelector('#assignment').dispatchEvent(new Event('change'))");
  await group.window.webContents.executeJavaScript("window.projectTabs.select("+JSON.stringify(manual.tabId)+")");
  assert.equal((await first('read_tab')).tabId,manual.tabId);
  await assert.rejects(second('switch_tab',{tabId:manual.tabId}));
  // A new reply for the same conversation keeps the page. Other chats still
  // cannot use it until the operator explicitly changes ownership.
  group.show('second');
  assert.equal(group.active.tabId,right.tabId);
  assert.equal((await action('first')('read_tab')).tabId,manual.tabId);
  await assert.rejects(second('switch_tab',{tabId:a.tabId}));
  group.show('first');
  assert.equal(group.active.tabId,manual.tabId);
  const chrome=code=>group.window.webContents.executeJavaScript(code);
  await chrome('window.projectTabs.assign('+JSON.stringify(manual.tabId)+',":manual")');
  assert.equal(await chrome('document.getElementById("assignment").selectedOptions[0].text'),'Только для меня');
  for(const owner of [first,second]){
    assert.ok(!(await owner('list_tabs')).tabs.some(t=>t.tabId===manual.tabId));
    await assert.rejects(owner('switch_tab',{tabId:manual.tabId}));
    await assert.rejects(owner('close_tab',{tabId:manual.tabId}));
  }
  await second('switch_tab',{tabId:b.tabId});
  assert.equal(group.active.tabId,manual.tabId);
  await chrome('window.projectTabs.assign('+JSON.stringify(manual.tabId)+',"")');
  assert.equal((await second('switch_tab',{tabId:manual.tabId})).active,true);
  await chrome('window.projectTabs.select('+JSON.stringify(a.tabId)+')');
  await chrome('window.projectTabs.assign('+JSON.stringify(a.tabId)+',"second")');
  assert.equal((await second('switch_tab',{tabId:a.tabId})).active,true);
  assert.deepEqual(shown,[]);
  console.log('PASS eight independent conversations, returning to pinned tabs, manual-only mode and explicit transfer without visible windows');
  const errors=await second('console_errors');
  assert.ok(errors.errors.some(item=>item.message.includes('test error')));
  const componentTab=await second('open_url',{url:'https://demo.test/components'});
  const widgets=await second('read_tab');
  assert.ok(widgets.text.includes('Visible shadow text') && !widgets.text.includes('PRIVATE'));
  const controls=Object.fromEntries(widgets.controls.map(c=>[c.name,c]));
  assert.equal(controls.PRIVATE,undefined);
  assert.equal(controls.When.format,'YYYY-MM-DD');
  assert.equal(controls.Amount.editable,true);
  assert.equal(controls.Amount.step,'0.5');
  assert.equal(controls.Fixed.editable,false);
  const fill=(name,text)=>second('fill',{target:controls[name].target,text});
  const componentWC=group.find(componentTab.tabId).webContents;
  const inForm=expression=>componentWC.executeJavaScript("document.getElementById('form').shadowRoot.getElementById('panel').shadowRoot."+expression);
  await assert.rejects(fill('When','2025-02-29'));
  await assert.rejects(fill('When','2024-12-31'));
  assert.equal(await inForm("querySelector('input').value"),'2025-06-07');
  await assert.rejects(fill('Fixed','2026-01-02'));
  await fill('When','2028-02-29');
  await fill('Amount','12.5');
  await assert.rejects(fill('Amount','13.1'));
  await assert.rejects(fill('Amount','NaN'));
  await assert.rejects(fill('Amount','51'));
  assert.equal(await inForm("querySelector('[type=number]').value"),'12.5');
  await fill('Time','12:30');
  await fill('Title','sample');
  assert.deepEqual(await componentWC.executeJavaScript('changes'),['2028-02-29','12.5','12:30','sample']);
  await second('press_key',{target:controls.Title.target,key:'Tab'});
  assert.equal(await inForm('activeElement.textContent'),'Confirm');
  assert.ok((await second('click',{target:controls.Confirm.target})).releasedOnTarget);
  assert.equal(await componentWC.executeJavaScript('window.clicked'),true);
  assert.equal((await second('set_checked',{target:controls.Verify.target,checked:true})).checked,true);
  const embedded=await second('read_tab',{frameId:widgets.frames[0].frameId});
  assert.ok((await second('click',{target:embedded.controls[1].target})).releasedOnTarget);
  assert.equal(await componentWC.mainFrame.frames[0].executeJavaScript("document.querySelector('button').textContent"),'OK');
  console.log('PASS open nested shadow controls, keyboard and iframe, validated dates, time and decimal input preserving previous values');
  const nested=await second('open_url',{url:'https://demo.test/nested'});
  const readChild=async owner=>second('read_tab',{frameId:owner.frames[0].frameId});
  const outer=await second('read_tab');
  const inner=await readChild(outer);
  const page=await readChild(inner);
  const [field,button,item,zone]=page.controls;
  assert.equal(page.tabId,nested.tabId);
  await second('start_recording');
  await second('fill',{target:field.target,text:'sample'});
  await second('press_key',{target:field.target,key:'Ctrl+A'});
  await second('press_key',{target:field.target,key:'Backspace'});
  const wc=group.find(nested.tabId).webContents;
  const child=wc.mainFrame.frames[0].frames[0];
  assert.equal(await child.executeJavaScript("document.querySelector('input').value"),'');
  const clicked=await second('click',{target:button.target});
  assert.ok(clicked.releasedOnTarget);
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await child.executeJavaScript("document.querySelector('button').textContent"),'OK');
  await second('drag',{source:item.target,target:zone.target});
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await child.executeJavaScript("document.querySelector('div:last-of-type').textContent"),'dragged');
  const saved=await second('stop_recording');
  assert.equal(saved.path,'result.gif');
  assert.ok(saved.frames>=2);
  assert.equal(clip.subarray(0,6).toString(),'GIF89a');
  assert.equal(clip.at(-1),59);
  await second('start_recording');
  controller.abort();
  assert.equal(group.find(nested.tabId).recording,null);
  assert.deepEqual(shown,[]);
  console.log('PASS nested local and remote frames, keyboard combinations, real drag and drop, console errors, GIF capture and cancellation');
  group.window.destroy();
}
test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
