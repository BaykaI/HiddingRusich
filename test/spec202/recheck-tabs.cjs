// node test/browser-access.cjs [--packaged] [--out=...]
// Test the actual panel IPC and tab strip with a temporary profile and no remote pages.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'../../win-x64/resources/app');

async function run(){
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-tab-access-'));
  try{
    const env={...process.env,RUSICH_TEST_APPDATA:data};
    delete env.ELECTRON_RUN_AS_NODE;
    const args=['--user-data-dir='+data,__filename,'--background-test',...process.argv.slice(2)];
    const child=require('node:child_process').spawnSync(require('electron'),args,{env,windowsHide:true,stdio:'inherit',timeout:60000});
    if(child.error)throw child.error;
    process.exitCode=child.status??1;
  }finally{await fs.rm(data,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}
async function until(check){
  const limit=Date.now()+10000;
  while(Date.now()<limit){
    const value=await check();
    if(value)return value;
    await delay(50);
  }
  throw Error('Timed out waiting for '+check);
}
async function test(){
  const {app,BrowserWindow,session}=require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
  app.commandLine.appendSwitch('force-device-scale-factor','1');
  app.commandLine.appendSwitch('disable-background-networking');
  app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(1)));
  const data=process.env.RUSICH_TEST_APPDATA;
  assert.ok(data && path.basename(data).startsWith('rusich-tab-access-'));
  const config=path.join(data,'PM-Dock'),folder=path.join(data,'museum');
  const id=crypto.createHash('sha256').update(folder.toLowerCase()).digest('hex');
  const profile=path.join(config,'profiles',id);
  await fs.mkdir(profile,{recursive:true});await fs.mkdir(folder);
  await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({project:folder,recent:[folder],wizardDone:true,isolationVersion:1}));
  const chat={id:'museum',title:'Программа выставки',messages:[]};
  await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify([chat]));
  const local=name=>require(path.join(root,name));
  local('vpn.cjs').vpnRelay=async()=>({port:9,secret:'fixture',close:async()=>{}});
  local('browser-profile.cjs').lookup=async()=>({locale:'en-US',timeZone:'UTC'});
  local('onboarding.cjs').findClaude=async()=>null;
  // Hold a reference to the real project tab group so we can exercise busy and idle states.
  const tabs=local('project-tabs.cjs');
  let group;
  tabs.ProjectTabs=class extends tabs.ProjectTabs{
    constructor(...args){super(...args);group=this;}
  };
  local('terminal-history.cjs').transcripts=async()=>[{role:'Вы',text:'Задача из терминала'}];
  local('environment.cjs').Environment.prototype.run=async()=>{};
  app.setPath('appData',data);app.setPath('userData',config);app.setPath('sessionData',config);
  local('main.cjs');
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_req,reply)=>reply({cancel:true}));
  const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
  const main=code=>panel.webContents.executeJavaScript(code);
  await until(()=>main("typeof state==='object' && state.project && !busy"));
  await main("window.dock('watch-browser',{project:state.project,chatId:'museum'})");
  const win=group.window,page=win.webContents;
  const js=code=>page.executeJavaScript(code);
  await until(()=>js("document.querySelector('#assignment option[value=museum]')?.text==='Программа выставки'"));
  const profileSession=session.fromPartition('persist:pm-'+id);
  const fixture='https://museum.example.test/';
  let release,slow;
  const hold=new Promise(resolve=>release=resolve);
  profileSession.protocol.handle('https',async req=>{
    assert.equal(new URL(req.url).hostname,'museum.example.test');
    const page=new URL(req.url).pathname;
    if(page==='/slow'){slow=true;await hold;}
    return new Response('<title>'+page+'</title><p>'+page+'</p>',{headers:{'Content-Type':'text/html'}});
  });
  const result={};
  const type=address=>js("address.focus();address.value="+JSON.stringify(address)+";address.dispatchEvent(new Event('input'))");
  const submit=()=>js("document.getElementById('navigation').requestSubmit()");
  const click=name=>js("document.getElementById("+JSON.stringify(name)+").click()");
  const ready=async url=>{
    await until(()=>js("!newTab && currentAddress==="+JSON.stringify(url)+" && !current.loading && !editing"));
  };
  await click('new-tab');await type(fixture+'one');await submit();await ready(fixture+'one');
  await type(fixture+'two');await submit();await ready(fixture+'two');
  await type('not-submitted.example.test');
  await js("document.getElementById('back').focus();document.getElementById('back').click()");
  await until(()=>js("currentAddress.endsWith('/one') && !current.loading"));
  await delay(350);
  result.back=await js("({actual:currentAddress,displayed:address.value,focused:document.activeElement===address})");
  result.back.page=group.active.webContents.getURL();
  await js("resetAddress();true");
  await main("openTerminalHistory({session:'"+crypto.randomUUID()+"',project:state.project},true).then(()=>true)");
  await delay(400);
  const chatId=await main('selected');
  const menu=()=>js("Array.from(assignment.options,o=>o.value).includes("+JSON.stringify(chatId)+")");
  result.assignment={activeChat:await main("list.find(row=>row.id===selected).title"),before:await menu()};
  await main("el('watch-browser').click()");
  await until(menu);
  result.assignment.after=await menu();
  const before=group.tabs.size;
  await click('new-tab');await type(fixture+'slow');await submit();
  await until(()=>slow);
  result.pending=await js("({newTab,buttonEnabled:!document.querySelector('#navigation button[type=submit]').disabled,ad:address.value})");
  await submit();
  await delay(550);
  release();
  await until(()=>js("!newTab && currentAddress.endsWith('/slow') && !current.loading"));
  await delay(450);
  result.pending.created=group.tabs.size-before;
  result.pending.pages=group.list().map(t=>t.url);
  await click('new-tab');await type('museum.example.test:8443/path');await submit();
  await delay(400);
  result.port=await js("({newTab,notice:message.textContent,value:address.value})");
  console.log('QA '+JSON.stringify(result));
  assert.ok(!win.isVisible() && !panel.isVisible());
}
if(process.versions.electron){
  const {app}=require('electron');
  test().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}else run().catch(error=>{console.error(error);process.exitCode=1;});
