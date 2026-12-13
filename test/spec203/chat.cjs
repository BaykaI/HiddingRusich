// node test/spec203/chat.cjs [--source] — hidden Electron with local fixtures only.
const fs=require('node:fs/promises'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'../..',process.argv.includes('--source')?'':'win-x64/resources/app');
const local=name=>require(path.join(root,name));
const prefix='rusich-chat-qa-';
async function run(){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),prefix)),dir=path.join(home,'PM-Dock');
 try {
  await fs.mkdir(dir);
  const project=path.join(home,'project');await fs.mkdir(project);
  const other=path.join(home,'other');await fs.mkdir(other);
  const config={project,recent:[project,other],isolationVersion:1,wizardDone:true,cli:null};
  const env={...process.env,RUSICH_QA_NODE:process.execPath,RUSICH_TEST_APPDATA:home,APPDATA:path.join(home,'Roaming'),LOCALAPPDATA:path.join(home,'Local')};
  delete env.ELECTRON_RUN_AS_NODE;
  for(const p of [env.APPDATA,env.LOCALAPPDATA])await fs.mkdir(p,{recursive:true});
  await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify(config));
  const child=require('node:child_process').spawnSync(require('electron'),['--user-data-dir='+home,__filename,'--background-test',...process.argv.slice(2)],{env,windowsHide:true,encoding:'utf8',timeout:33000});
  if(child.error)throw child.error;
  assert.equal(child.status,0,child.stderr.slice(-1600));
  assert.ok(child.stdout.includes('PASS '),child.stdout);
  console.log(child.stdout.trim());
 }finally{
  if(path.dirname(home)===os.tmpdir()&&path.basename(home).startsWith(prefix))await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
}
async function inspect(){
 const {app,session,dialog,BrowserWindow}=require('electron');
 const home=process.env.RUSICH_TEST_APPDATA,dir=path.join(home,'PM-Dock');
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
 let revision='1-1-1',reads=0;
 const cp=require('node:child_process'),exec=cp.execFile;
 cp.execFile=function(exe,args,opts,done){
  if(!exe.toLowerCase().endsWith('wsl.exe'))return exec(exe,args,opts,done);
  let stdout='/fixture/script';
  if(!args.includes('/usr/bin/wslpath')){
   if(args.includes(sid)){
    reads++;
    stdout=JSON.stringify(args.at(-1)===sid?log:{revision,rows:log});
   }else stdout=JSON.stringify([{session:sid,title:first.text,time:Date.now(),revision}]);
  }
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
 assert.deepEqual(await state(),{answer:true,active:0},'stale snapshot displaced the completed background answer');
 console.log('PASS returning to a project while its background answer completes');
 const saved=await js("window.dock('history')");
 assert.equal(saved.length,1);
 assert.ok(saved[0].messages.some(x=>x.text==='ANSWER'));
 assert.notEqual(saved[0].session,sid);
 assert.equal(saved[0].terminalSource,sid);
 const discover=()=>js("window.dock('terminal-sessions',{project:state.project})");
 assert.deepEqual(await discover(),[]);
 revision='1-2-2'; // CLI metadata changed, still the same visible messages.
 assert.deepEqual(await discover(),[]);
 const afterMetadata=reads;
 assert.deepEqual(await discover(),[]);
 assert.equal(reads,afterMetadata,'unchanged log was unnecessarily reread');
 log.push({role:'Claude',text:'New terminal reply'});
 revision='1-3-3';
 const offered=await discover();
 assert.equal(offered.length,1);
 assert.equal(offered[0].session,sid);
 assert.equal(offered[0].updated,true);
 await change(other);await change(project);
 assert.deepEqual(await state(),{answer:true,active:0});
 await until(()=>js("terminalHistoryRows().some(row=>row.session==="+JSON.stringify(sid)+")"));
 await js("el('terminal-sessions').click()");
 await until(()=>js("el('sessions-list').querySelector('button')!==null"));
 await js("el('sessions-list').querySelector('button').click()");
 await until(()=>js("!el('sessions-dialog').open && el('thread').innerText.includes('New terminal reply')"));
 const after=await js("window.dock('history')");
 assert.equal(after.length,2);
 assert.deepEqual(after.find(row=>row.id===saved[0].id).messages,saved[0].messages);
 assert.deepEqual(after[0].messages,log);
 assert.deepEqual(await discover(),[]);
 await js("openTerminalHistory({session:'"+sid+"',project:state.project},true).then(()=>true)");
 assert.equal((await js("window.dock('history')")).length,2);
 console.log('PASS updated closed terminal is discoverable, previous branch retained, no duplicate imports or repeated WSL work');
 const chat=local('conversations.cjs');
 for(const eol of [true,false]){
  const result=await chat.send(path.join(home,'eol'),{run:crypto.randomUUID(),text:'test'},async()=>spec(eol),()=>{});
  const latest=result.list[0];
  assert.equal(latest.messages.at(-1).text,'ANSWER');
  assert.equal(latest.modelAccess,'ok');
  assert.ok(latest.session);
  assert.equal(latest.messages.length,2);
 }
 console.log('PASS final JSON event with and without a trailing newline');
}
if(process.versions.electron)inspect().then(()=>require('electron').app.exit(0),e=>{console.error(e);require('electron').app.exit(1);});
else run().catch(e=>{console.error(e);process.exitCode=1;});
