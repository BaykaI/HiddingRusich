// Isolated QA only. No live routes, accounts or installer calls.
const fs=require('node:fs/promises'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'../../win-x64/resources/app');
const local=name=>require(path.join(root,name));
const prefix='rusich-settings-qa-';
async function run(){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),prefix)),dir=path.join(home,'PM-Dock');
 try {
  await fs.mkdir(dir);
  const project=path.join(home,'project');await fs.mkdir(project);
  const config={project,recent:[project],isolationVersion:1,wizardDone:true,cli:null};
  for(const phase of ['start','save','restart']){
   const env={...process.env,RUSICH_TEST_APPDATA:home,APPDATA:path.join(home,'Roaming'),LOCALAPPDATA:path.join(home,'Local')};
   delete env.ELECTRON_RUN_AS_NODE;
   for(const p of [env.APPDATA,env.LOCALAPPDATA])await fs.mkdir(p,{recursive:true});
   await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify({...config,cli:phase==='start'?path.join(home,'absent','claude.exe'):null}));
   const child=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+home,__filename,'--background-test',phase],{env,windowsHide:true,encoding:'utf8',timeout:33000});
   assert.equal(child.status,0,child.stderr.slice(-1100));
   assert.ok(child.stdout.includes('QA '),child.stdout);
   console.log(child.stdout.trim());
  }
 }finally{
  if(path.dirname(home)===os.tmpdir()&&path.basename(home).startsWith(prefix))await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
}
async function inspect(){
 const {app,session,dialog,BrowserWindow}=require('electron');
 const home=process.env.RUSICH_TEST_APPDATA,phase=process.argv.at(-1),dir=path.join(home,'PM-Dock');
 assert.equal(path.dirname(home),os.tmpdir());assert.ok(path.basename(home).startsWith(prefix));
 app.setPath('appData',home);app.setPath('userData',dir);app.setPath('sessionData',dir);
 app.disableHardwareAcceleration();
 app.commandLine.appendSwitch('disable-background-networking');
 app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
 app.on('browser-window-created',(_,win)=>win.on('show',()=>app.exit(2)));
 dialog.showErrorBox=()=>app.exit(3);
 await app.whenReady();
 session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,reply)=>reply({cancel:true}));
 local('onboarding.cjs').findClaude=async()=>null;
 local('environment.cjs').Environment.prototype.run=async()=>{};
 local('vpn.cjs').vpnRelay=async()=>{throw Error('Offline test');};
 const settings=path.join(dir,'settings.json'),workspace=path.join(dir,'workspace.json');
 const rename=fs.rename;
 let denied=phase==='start'?settings:null;
 fs.rename=async(a,b)=>{
  if(b===denied)throw Object.assign(Error('fixture EPERM'),{code:'EPERM'});
  return rename(a,b);
 };
 let failure=null;
 process.on('unhandledRejection',e=>{failure=e;});
 local('main.cjs');
 for(let i=0;i<130&&!failure&&!BrowserWindow.getAllWindows().length;i++)await delay(60);
 if(phase==='start'){
  await delay(450);
  console.log('QA '+JSON.stringify({phase,windows:BrowserWindow.getAllWindows().length,error:failure?.message,at:failure?.stack?.split('\n').filter(l=>l.includes('loadPreferences')).map(l=>l.split('main.cjs:').at(-1))}));return;
 }
 const win=BrowserWindow.getAllWindows()[0];
 assert.ok(win&&!win.isVisible());
 const js=code=>win.webContents.executeJavaScript(code);
 for(let i=0;i<120;i++){if(await js("typeof el==='function' && state.project && !busy").catch(()=>false))break;await delay(50);}
 const status=()=>js("window.dock('status')");
 if(phase==='save'){
  assert.equal(await fs.stat(workspace).catch(()=>null),null);
  denied=workspace;
  await js("perform('connector-add',{name:'calendar',url:'https://calendar.example.test/mcp'})");
  const notice=await js("el('connector-note').textContent");
  const report={phase,notice,activeMcp:(await status()).connectors.length,workspace:!!await fs.stat(workspace).catch(()=>null),backup:!!await fs.stat(workspace+'.bak').catch(()=>null)};
  const chosen=path.join(home,'claude.exe');await fs.writeFile(chosen,'empty fixture');
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[chosen]});
  denied=settings;
  await js("run('cli')");
  report.failedToSave=await js("el('message').textContent.includes('EPERM')");
  report.pathInMemory=(await status()).cli===chosen;
  denied=null;
  await js("window.dock('wizard-done')");
  report.pathOnDisk=JSON.parse(await fs.readFile(settings,'utf8')).cli===chosen;
  console.log('QA '+JSON.stringify(report));
 }else console.log('QA '+JSON.stringify({phase,activeMcp:(await status()).connectors.length,restored:!!await fs.stat(workspace).catch(()=>null)}));
}
if(process.versions.electron)inspect().then(()=>require('electron').app.exit(0),e=>{console.error(e);require('electron').app.exit(1);});
else run().catch(e=>{console.error(e);process.exitCode=1;});
