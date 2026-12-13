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
  const other=path.join(home,'other');await fs.mkdir(other);
  const config={project,recent:[project,other],isolationVersion:1,wizardDone:true,cli:null};
  for(const phase of ['chat']){
   const env={...process.env,RUSICH_QA_NODE:process.execPath,RUSICH_TEST_APPDATA:home,APPDATA:path.join(home,'Roaming'),LOCALAPPDATA:path.join(home,'Local')};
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
 const node=process.env.RUSICH_QA_NODE;
 const crypto=require('node:crypto'),sid=crypto.randomUUID();
 const project=path.join(home,'project'),other=path.join(home,'other'),go=path.join(home,'go');
 const first={role:'Вы',text:'Question from terminal'};
 const log=[first];
 const cp=require('node:child_process'),exec=cp.execFile;
 cp.execFile=function(exe,args,opts,done){
  if(!exe.toLowerCase().endsWith('wsl.exe'))return exec(exe,args,opts,done);
  const stdout=args.includes('/usr/bin/wslpath')?'/fixture/script':JSON.stringify(args.includes(sid)?log:[{session:sid,title:first.text,time:Date.now()}]);
  done(null,{stdout});
 };
 local('terminal-history.cjs');
 cp.execFile=exec;
 local('onboarding.cjs').guestExe=()=>node;
 local('account.cjs').readAccount=async()=>({loggedIn:true,email:'qa@example.test',models:[]});
 local('vpn.cjs').vpnRelay=async()=>({port:9,secret:'fixture',close:async()=>{}});
 local('browser-profile.cjs').lookup=async()=>({locale:'en-US',timeZone:'UTC'});
 Object.defineProperty(local('environment.cjs').Environment.prototype,'ready',{get(){return true;}});
 const child=path.join(home,'fake.cjs');
 await fs.writeFile(child,"const fs=require('node:fs');process.stdin.once('data',()=>{const t=setInterval(()=>{if(fs.existsSync(process.env.QA_GO)){clearInterval(t);process.stdout.write(JSON.stringify({type:'result',subtype:'success',result:'ANSWER',session_id:require('node:crypto').randomUUID()})+(process.env.QA_EOL?'\\n':''),()=>process.exit(0))}},25)})");
 const spec=(end=true)=>({exe:node,cwd:project,env:{...process.env,QA_GO:go,QA_EOL:end?'yes':''},isolated:true,prefixArgs:[child],dispose(){}});
 local('isolation.cjs').session=async()=>spec();
 local('main.cjs');
 async function until(fn){for(let i=0;i<180;i++){if(await fn())return;await delay(40);}throw Error('timeout '+fn);}
 await until(()=>BrowserWindow.getAllWindows().length);
 const win=BrowserWindow.getAllWindows()[0];
 assert.ok(!win.isVisible());
 const js=code=>win.webContents.executeJavaScript(code);
 await until(()=>js("typeof el==='function' && state.project && !busy && !chatBlocked()").catch(()=>false));
 const originalList=await js("window.dock('terminal-sessions',{project:state.project})");
 assert.equal(originalList.length,1);
 await js("openTerminalHistory({session:'"+sid+"',project:state.project},true).then(()=>true)");
 await js("el('draft').value='Chat branch';el('draft').dispatchEvent(new Event('input'));el('send').click()");
 await until(()=>js("!!live?.ready"));
 const change=folder=>js("run('recent',"+JSON.stringify(folder)+")");
 await change(other);
 const rename=fs.rename,arrived=Promise.withResolvers(),resume=Promise.withResolvers();
 fs.rename=async(a,b)=>{
  if(b===path.join(dir,'settings.json')){arrived.resolve();await resume.promise;}
  return rename(a,b);
 };
 const pending=change(project);
 await Promise.race([arrived.promise,delay(2500).then(()=>{throw Error('switch not started')})]);
 await fs.writeFile(go,'ok');
 await until(()=>js("!jobs.size"));
 resume.resolve();await pending;fs.rename=rename;
 const state=()=>js("({answer:el('thread').innerText.includes('ANSWER'),active:jobs.size})");
 const report={firstVisit:await state()};
 const saved=await js("window.dock('history')");
 report.answerOnDisk=saved[0].messages.some(x=>x.text==='ANSWER');
 log.push({role:'Claude',text:'New terminal reply'});
 report.terminalRows=log.length;
 report.offeredAfterBranch=(await js("window.dock('terminal-sessions',{project:state.project})")).length;
 await change(other);await change(project);
 report.secondVisit=await state();
 const chat=local('conversations.cjs');
 for(const eol of [true,false]){
  const result=await chat.send(path.join(home,'eol'),{run:crypto.randomUUID(),text:'test'},async()=>spec(eol),()=>{});
  report[eol?'withLF':'withoutLF']=result.list[0].messages.at(-1).text;
 }
 console.log('QA '+JSON.stringify(report));
}
if(process.versions.electron)inspect().then(()=>require('electron').app.exit(0),e=>{console.error(e);require('electron').app.exit(1);});
else run().catch(e=>{console.error(e);process.exitCode=1;});
