const {app, BrowserWindow, clipboard, dialog, ipcMain, session, safeStorage, shell} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const {pathToFileURL} = require('node:url');
const page = pathToFileURL(path.join(__dirname, 'index.html')).href;
const onboarding = require('./onboarding.cjs');
const {readAccount} = require('./account.cjs');
const {ProjectLogin,guardCallbacks}=require('./login.cjs');
const codexEngine=require('./codex-engine.cjs');
const codexAccount=require('./codex-account.cjs');
let activeLogin,deviceLogin,codexInstalled=false,codexVersion,codexNote;
const loggingIn=()=>Boolean(activeLogin || deviceLogin);
const codexReady=()=>codexInstalled && environment.info.step==='ready' && !codexNote;
const codexSignedOut=new Set();
function providerOf(value){
  const provider=value?.provider ?? 'claude';
  if(provider!=='claude' && provider!=='codex')throw Error('Неизвестный помощник.');
  return provider;
}
const browserTransfers=require('./browser-transfers.cjs');
const transferBase=()=>path.join(app.getPath('userData'),'browser-transfers');
const {ProjectTabs}=require('./project-tabs.cjs');
const projectBrowser = require('./project-browser.cjs');
const browserProfile = require('./browser-profile.cjs');
const {vpnRelay} = require('./vpn.cjs');
const {parseProxy} = require('./proxy.cjs');
const files = require('./project-files.cjs');
const terminalHistory=require('./terminal-history.cjs');
const conversations = require('./conversations.cjs');
const isolation = require('./isolation.cjs');
const backgroundTest=process.argv.includes('--background-test') || process.argv.includes('--smoke-test');
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy','disable_non_proxied_udp');
if(backgroundTest && process.env.RUSICH_TEST_APPDATA){
  app.setPath('appData',process.env.RUSICH_TEST_APPDATA);
  app.setPath('userData',path.join(process.env.RUSICH_TEST_APPDATA,'PM-Dock'));
}
if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.setPath('userData',path.join(app.getPath('appData'),'PM-Dock'));
const tasks=new Map();
const hasTasks=folder=>Array.from(tasks.values()).some(task=>task.folder===folder);
let installing, installController, wizardDone=false, isolationVersion=0;
const accountChecks=new Map();
const signedOutProfiles=new Set();
const draftStore=new (require('./draft-store.cjs').DraftStore)(app.getPath('userData'),safeStorage);
let signingOut=false;
let interactive,guestResult;
function closeGuest(folder){
  if(!guestResult || folder && folder!==guestResult.folder)return;
  const {win}=guestResult;
  guestResult=null;
  if(win && !win.isDestroyed())win.destroy();
}
async function viewGuestResult(folder,url){
  const guest=require('./guest-result.cjs');
  if(!guest.guestResultUrl(url))throw Error('Для просмотра нужна ссылка на результат Claude.');
  closeGuest();
  const view=guestResult={folder};
  const id=profileId(folder);
  try{
    const geo=await checkRegion(folder),relay=relays.get(id);
    const current=()=>guestResult===view && !panel.isDestroyed() && project===folder &&
      profileId(folder)===id && relay && relays.get(id)===relay && !relay.paused;
    if(!current())throw Error('Проект или маршрут изменился.');
    view.win=await guest.openGuestResult({url,relay,geo,current,parent:panel,backgroundTest});
    if(!current()){
      if(!view.win.isDestroyed())view.win.destroy();
      throw Error('Проект или маршрут изменился.');
    }
    view.win.once('closed',()=>{if(guestResult===view)guestResult=null;});
  }catch(e){if(guestResult===view)closeGuest();throw e;}
}
let panel, project, cli, proxies = {}, recent = [], browserProfiles = {};
const locked=()=>Boolean(panel?.rusichLock?.locked);
const routes = new Map();
const serviceChecks=new WeakMap();
const checking = new Map();
const lastRouteRetry=new WeakMap();
function retryRoute(folder,relay){
  if(relay.paused || relays.get(profileId(folder))!==relay || Date.now()-(lastRouteRetry.get(relay)||0)<15000)return;
  lastRouteRetry.set(relay,Date.now());
  checkRegion(folder).catch(()=>{});
}
const startingRelays = new Map();
const relays = new Map();
const chatWindows = new Map();
const projectTabs = new Map();
let profilePaths={},projectLibrary=[],archivedProfiles=[];
function knownProjects(){
  const seen=new Set(),folders=[];
  for(const name of [project,...recent,...projectLibrary]){
    if(typeof name!=='string' || !name || seen.has(name.toLowerCase()))continue;
    seen.add(name.toLowerCase());folders.push(name);
  }
  return folders;
}
async function otherHistory(includeTerminal){
  const current=project,rows=[],errors=[];
  for(const folder of knownProjects()){
    if(folder===current)continue;
    const root=path.join(app.getPath('userData'),'profiles',profileId(folder));
    try{
      const conversationsHere=await conversations.history(root);
      for(const {id,title,updatedAt,provider} of conversationsHere)rows.push({id,title,updatedAt,folder,...(provider?{provider}:{})});
      if(includeTerminal && environment.ready){
        const sessions=await terminalHistory.discover(profileId(folder),conversationsHere,terminal.list(folder).filter(t=>t.provider!=='codex'));
        for(const row of sessions)rows.push({...row,folder,terminal:true,project:folder,id:'terminal:'+row.session});
      }
    }catch{errors.push(folder);}
  }
  return {rows,errors};
}
const profileId=folder=>profilePaths[folder.toLowerCase()] || crypto.createHash('sha256').update(folder.toLowerCase()).digest('hex');
const services=new (require('./workspace-services.cjs').WorkspaceServices)({app,dialog,safeStorage,panel:()=>panel,folder:()=>project,profileId,status,prepare:prepareClaude,getRelay,
  canUpdate:()=>!tasks.size && !installing && !loggingIn() && !signingOut && !terminal.size});
const terminal=new (require('./panel-terminal.cjs').PanelTerminal)();
const settingsStore=new (require('./config-store.cjs').ConfigStore)(app.getPath('userData'),'settings.json');
const recoveryProblems=()=>[settingsStore.problem,services.store.problem].filter(Boolean);
const needsRecovery=()=>recoveryProblems().some(p=>p.blocked);
async function save(nextProject=project,nextRecent=recent,{cli:nextCli=cli,wizardDone:nextWizardDone=wizardDone}={}) {
  let profiles=browserProfiles;
  if(nextProject && !profiles[profileId(nextProject)]) {
    const id=profileId(nextProject);
    profiles={...profiles,[id]:browserProfile.makeProfile(id,Object.values(profiles))};
  }
  const library=knownProjects();
  if(nextProject && !library.includes(nextProject))library.unshift(nextProject);
  await settingsStore.save({project:nextProject,cli:nextCli,proxies,recent:nextRecent,browserProfiles:profiles,profilePaths,projectLibrary:library,archivedProfiles,wizardDone:nextWizardDone,isolationVersion});
  cli=nextCli;
  wizardDone=nextWizardDone;
  browserProfiles=profiles;
  projectLibrary=library;
}
function status() {
  const entry = project && proxies[profileId(project)];
  return {...services.publicState(),...environment.state(),project,cli,engineReady:environment.ready,recent,
    codexReady:codexReady(),codexInstalled,codexVersion,codexNote,
    durableDrafts:true,recoveryProblems:recoveryProblems(),autoCheckEnvironment:!process.argv.includes('--smoke-test'),
    profileKey:project && profileId(project),projectLibrary:knownProjects(),
    archivedProfiles:archivedProfiles.map(({key,folder,when})=>({key,folder,when})),
    wizard:!wizardDone || environment.pending,route:project && routes.get(profileId(project)),browser:project && browserProfiles[profileId(project)],endpoint:project ? entry?.endpoint || 'AmneziaVPN' : ''};
}
async function configureProxy(value) {
  const id = profileId(project);
  const url = value ? parseProxy(value) : null;
  if (url && !safeStorage.isEncryptionAvailable()) throw Error('Хранилище паролей Windows недоступно.');
  const entry = url ? {endpoint:'AmneziaVPN → ' + url.protocol + '//' + url.host,
    secret:safeStorage.encryptString(url.href).toString('base64')} : {endpoint:'AmneziaVPN'};
  activeLogin?.cancel('Маршрут проекта изменился. Начните вход снова.');
  deviceLogin?.cancel('Маршрут проекта изменился. Начните вход снова.');
  closeGuest(project);
  terminal.close(project);
  isolation.endSessions(project);
  const old = proxies[id];
  proxies[id] = entry;
  try { await save(); } catch (e) { proxies[id] = old; throw e; }
  for (const win of chatWindows.get(id) || []) win.destroy();
  checking.delete(id);startingRelays.delete(id);publishRoute(project,{});
  const relay = relays.get(id);
  if (relay) { relays.delete(id); await relay.close(); }
}
function publishRoute(folder,route) {
  routes.set(profileId(folder),route);
  if(folder===project && panel && !panel.isDestroyed()) panel.webContents.send('route-update',{folder,route});
}
function closeBrowserWindows(id,keep) {
  if(guestResult && profileId(guestResult.folder)===id)closeGuest();
  const group=projectTabs.get(id);
  if(group)group.watching=false;
  for(const win of chatWindows.get(id) || [])if(win!==keep && !win.isDestroyed())win.destroy();
  if(group && !group.window.isDestroyed())group.window.destroy();
}
function interruptRoute(folder,id,relay,reason){
  if(!relay || relays.get(id)!==relay)return false;
  if(deviceLogin?.folder===folder)deviceLogin.cancel('Соединение с Amnezia прервано. Повторите вход в Codex.');
  const login=activeLogin?.folder===folder && !activeLogin.signal.aborted?activeLogin:null;
  const cause=['adapter-lost','helper-signal','helper-eof','proxy-lost'].includes(reason)?reason:'helper-exit';
  services.record(login?'login-tunnel-lost':'tunnel-lost',cause);
  closeGuest(folder);
  for(const task of tasks.values())if(task.folder===folder)task.routeInterrupted=true;
  checking.delete(id);
  terminal.close(folder);
  const drop=outcome=>{
    if(relays.get(id)!==relay || profileId(folder)!==id)return;
    relays.delete(id);
    if(outcome)services.record('login-reconnect',outcome);
    isolation.endSessions(folder);
    closeBrowserWindows(id);
    relay.close().catch(()=>{});
    publishRoute(folder,{error:'Туннель отключён',interrupted:true});
  };
  const current=()=>profileId(folder)===id && relays.get(id)===relay &&
    (login ? activeLogin===login && !login.signal.aborted && project===folder :
      (project===folder && !panel.isDestroyed()) || projectTabs.has(id));
  const verify=async candidate=>{
    if(!current())throw Error('Проект изменился.');
    await require('./vpn.cjs').probe(candidate);
    const geo=await browserProfile.lookup(candidate);
    if(!current())throw Error('Проект изменился.');
    return geo;
  };
  const restored=geo=>{
    if(!geo || !current()){
      drop(login?'stale':null);
      login?.cancel('Маршрут проекта изменился. Начните вход снова.');
      return;
    }
    services.record(login?'login-reconnect':'tunnel-restored','verified');
    serviceChecks.delete(relay);
    lastRouteRetry.delete(relay);
    projectTabs.get(id)?.setRegion(geo);
    publishRoute(folder,{...geo,restored:true});
    if(!login){
      projectTabs.get(id)?.update('Соединение с Amnezia восстановлено. Страницы не перезагружались.');
      return;
    }
    const win=login.win;
    if(!login.received && win && !win.isDestroyed() && login.pageFailed){
      login.pageFailed=false;
      // Start only the original authorization GET after a failed navigation.
      // Do not reload a working form or replay a submitted POST.
      win.webContents.loadURL(login.auth.url).catch(()=>{});
    }
  };
  const recovering={error:'Восстанавливаем соединение с Amnezia…',recovering:true,interrupted:true};
  if(!login && relay.paused && relay.restore && current()){
    // Keep live DOM state in Chromium. No form values leave the tab, and
    // the bridge rejects all traffic until verification finishes.
    isolation.endSessions(folder);
    publishRoute(folder,recovering);
    projectTabs.get(id)?.update('Связь с Amnezia прервалась. Восстанавливаем соединение…');
    require('./vpn.cjs').restoreWhenOnline(relay,verify,current).then(restored,()=>drop());
    return 'recover';
  }
  if(login?.recover(relay,verify,restored,drop)){
    isolation.endSessions(folder,{keepLogin:true});
    closeBrowserWindows(id,login.win);
    publishRoute(folder,recovering);
    return true;
  }
  login?.cancel('Соединение с Amnezia прервано. Повторите вход после подключения.');
  drop();
  return false;
}
async function getRelay(folder) {
  const id=profileId(folder);
  if(routes.get(id)?.recovering || relays.get(id)?.paused)throw Error('Дождитесь восстановления соединения с Amnezia.');
  if(relays.has(id))return relays.get(id);
  if(startingRelays.has(id))return startingRelays.get(id);
  const entry=proxies[id];
  const pending=(async()=>{
    const value=entry?.secret && safeStorage.decryptString(Buffer.from(entry.secret,'base64'));
    let relay;
    relay=await vpnRelay(value,reason=>interruptRoute(folder,id,relay,reason));
    if(proxies[id]!==entry){await relay.close();throw Error('Маршрут изменился.');}
    relays.set(id,relay);
    return relay;
  })();
  startingRelays.set(id,pending);
  try{return await pending;}finally{if(startingRelays.get(id)===pending)startingRelays.delete(id);}
}
async function checkRegion(folder) {
  const id=profileId(folder);
  if(routes.get(id)?.recovering)throw Error('Дождитесь восстановления соединения с Amnezia.');
  if(checking.has(id))return checking.get(id);
  publishRoute(folder,{checking:true});
  const pending=(async()=>{
    const relay=await getRelay(folder);
    const current=()=>relays.get(id)===relay && checking.get(id)===pending && !relay.paused;
    let geo;
    try{geo=await browserProfile.lookup(relay);}
    catch(error){
      // A broken upstream may leave the adapter helper alive. A region
      // provider failure alone is not enough to interrupt a running task.
      if(current() && relay.pause && activeLogin?.folder!==folder){
        try{await require('./vpn.cjs').probe(relay);}
        catch{if(current() && activeLogin?.folder!==folder)relay.pause();}
      }
      throw error;
    }
    if(!current())throw Error('Маршрут изменился.');
    // Existing documents keep their settings. New tabs use the new region.
    projectTabs.get(id)?.setRegion(geo);
    const last=serviceChecks.get(relay);
    publishRoute(folder,last?.ip===geo.ip?{...geo,diagnosis:last}:geo);
    return geo;
  })();
  checking.set(id,pending);
  try{return await pending;}catch(e){
    if(checking.get(id)===pending)publishRoute(folder,{error:e.message});
    throw e;
  }finally{if(checking.get(id)===pending)checking.delete(id);}
}
function changeProject(folder){
  if(folder===project)return;
  closeGuest();
  interactive?.close();
  activeLogin?.cancel('Проект изменился.');
  deviceLogin?.cancel('Проект изменился.');
  if(project)isolation.endSessions(project,{keepChats:true,keepTerminals:true});
  project=folder;
}
async function loadProjectHistory(id){
  try{return await conversations.history(path.join(app.getPath('userData'),'profiles',id));}
  catch{throw Error('Не удалось прочитать историю проекта. Проверьте файл conversations.json и повторите попытку.');}
}
async function createFirstProject(){
  const home=backgroundTest?path.dirname(app.getPath('userData')):app.getPath('home');
  const root=path.join(home,'RusichProjects');
  await fs.mkdir(root,{recursive:true});
  await isolation.checkFolder(root,app.getPath('userData'));
  for(let n=1;n<=1000;n++){
    const folder=path.join(root,'Первый проект'+(n>1?' '+n:''));
    if(knownProjects().some(dir=>dir.toLowerCase()===folder.toLowerCase()))continue;
    try{await fs.mkdir(folder);}catch(e){if(e.code==='EEXIST')continue;throw e;}
    return openProject(folder,true);
  }
  throw Error('Выберите другую папку проекта.');
}
async function openProject(folder,fromPicker=false){
  await isolation.checkFolder(folder,app.getPath('userData'));
  // Commit only after the history can be read. The panel uses this very snapshot.
  const projectHistory=await loadProjectHistory(profileId(folder));
  const nextRecent=fromPicker?[folder,...recent.filter(f=>f!==folder)].slice(0,10):recent;
  await save(folder,nextRecent);
  recent=nextRecent;
  changeProject(folder);
  return {...status(),projectHistory};
}
async function relocateProfile(source){
  const archive=archivedProfiles.find(item=>item.key===source);
  if(typeof source!=='string' || !source)throw Error('Выберите исходный профиль.');
  if(!archive && !knownProjects().includes(source)){
    if(!path.isAbsolute(source) || !browserProfiles[profileId(path.resolve(source))])throw Error('По этому пути нет сохранённого профиля.');
    source=path.resolve(source);
  }
  const available=()=>!tasks.size && !installing && !loggingIn() && !terminal.active;
  if(!available())throw Error('Завершите задачи и терминал перед переносом.');
  const result=await dialog.showOpenDialog(panel,{title:'Куда перемещена папка проекта?',properties:['openDirectory']});
  if(result.canceled)return status();
  const target=await fs.realpath(result.filePaths[0]);
  await isolation.checkFolder(target,app.getPath('userData'));
  const id=archive?.id || profileId(source),next=profileId(target);
  if(id===next)return status();
  if(!archive && archivedProfiles.some(item=>item.id===id))throw Error('Выберите этот профиль из архива.');
  const occupied=Boolean(browserProfiles[next] || proxies[next] || services.settings.projects[next] ||
     await fs.stat(path.join(app.getPath('userData'),'profiles',next)).catch(()=>null));
  const choice=await dialog.showMessageBox(panel,{type:'question',title:'Перенести профиль проекта?',
    message:'Открывать историю, аккаунт Claude и браузер в новой папке?',
    detail:(archive?.folder || source)+'\n→ '+target+'\nОкна этих профилей закроются. Файлы должны уже находиться в новой папке.'+
      (occupied?'\n\nТекущий профиль папки назначения будет перемещён в архив без объединения данных. Для возврата выберите его в «Перенести профиль».':''),
    buttons:['Отмена','Перенести профиль'],defaultId:0,cancelId:0});
  if(choice.response!==1)return status();
  const projectHistory=await loadProjectHistory(id);
  if(!available() || (archive?!archivedProfiles.includes(archive):profileId(source)!==id) ||
    next!==profileId(target) || (!occupied && browserProfiles[next]))throw Error('Состояние проекта изменилось.');
  await isolation.checkFolder(target,app.getPath('userData'));
  const before={recent,project,profilePaths,projectLibrary,archivedProfiles};
  if(!archive)isolation.endSessions(source);
  if(occupied)isolation.endSessions(target);
  for(const affected of [id,next]){
    closeBrowserWindows(affected);
    const relay=relays.get(affected);
    checking.delete(affected);routes.delete(affected);relays.delete(affected);
    if(relay)await relay.close();
  }
  changeProject(target);
  // A new project created at the old location must receive a fresh profile.
  profilePaths={...profilePaths,[target.toLowerCase()]:id};
  if(!archive)profilePaths[source.toLowerCase()]=crypto.randomBytes(32).toString('hex');
  archivedProfiles=archivedProfiles.filter(item=>item!==archive);
  if(occupied)archivedProfiles.unshift({key:'archive:'+crypto.randomUUID(),id:next,folder:target,when:Date.now()});
  const keep=f=>f.toLowerCase()!==source.toLowerCase() && f.toLowerCase()!==target.toLowerCase();
  projectLibrary=projectLibrary.filter(keep);
  recent=[target,...recent.filter(keep)].slice(0,10);
  try{await save();}
  catch(error){
    ({recent,project,profilePaths,projectLibrary,archivedProfiles}=before);
    throw error;
  }
  return {...status(),projectHistory};
}
async function select(kind) {
  const folder = kind === 'project';
  const options = folder ? {properties:['openDirectory']} :
    {properties:['openFile'], filters:[{name:'Claude Code',extensions:['exe']}]};
  const result = await dialog.showOpenDialog(panel, options);
  if (!result.canceled) {
    const value = await fs.realpath(result.filePaths[0]);
    if(folder)return openProject(value,true);
    if (path.basename(value).toLowerCase() !== 'claude.exe') throw Error('Выберите claude.exe.');
    await save(project,recent,{cli:value});
  }
  return status();
}
async function confirmCst(exe,file,signal) {
  if(locked())return false;
  const result=await dialog.showMessageBox(panel,{type:'question',title:'Разрешить открытие в CST?',
    message:'Открыть файл проекта в CST Studio Suite?',detail:file+'\n\nПрограмма: '+exe+'\nCST будет работать с правами вашей учётной записи Windows.',
    buttons:['Отмена','Открыть один раз'],defaultId:0,cancelId:0,noLink:true,signal});
  return !locked() && result.response===1;
}
const environment=new (require('./environment.cjs').Environment)({
  data:()=>app.getPath('userData'),getRelay,profileId,
  progress:value=>{if(!panel.isDestroyed())panel.webContents.send('cli-progress',value);}
});
async function prepareClaude(folder,mode='chat',publishShot,chat,signal,provider=providerOf(chat),settings=chat?.settings) {
  signal?.throwIfAborted();
  const codex=provider==='codex';
  if(codex){
    if(!codexReady())throw Error('Проверьте запуск Codex в мастере настройки.');
  }else if(!environment.ready)throw Error('Проверьте запуск Claude Code в мастере настройки.');
  const data=app.getPath('userData');
  await isolation.checkFolder(folder,data);
  const id=profileId(folder),engine=codex?codexEngine.exe(data):onboarding.guestExe(data);
  if(!await fs.stat(engine).then(s=>s.isFile(),()=>false)) {
    if(codex){codexInstalled=false;throw Error('Установите Codex в мастере настройки.');}
    environment.installed=false;
    if(mode==='account')throw Error('Для первого запуска откройте мастер и установите изолированный Claude Code.');
    throw Error('Установите изолированный Claude Code в мастере настройки.');
  }
  signal?.throwIfAborted();
  const relay=await getRelay(folder);
  signal?.throwIfAborted();
  const root=path.join(data,'profiles',id);
  const isCurrent=()=>(chat || mode==='panel-terminal' || project===folder) && relays.get(id)===relay && (mode==='login' || !relay.paused) && !panel.isDestroyed();
  const readOnly=codex && settings?.mode==='plan';
  const browser=!readOnly && publishShot && ((name,args,signal,taskSignal)=>{
    const check=()=>{
      signal.throwIfAborted();
      if(!isCurrent())throw Error('Сеанс браузера проекта завершён.');
    };
    check();projectTabs.get(id)?.activity(name,chat.id);
    return projectBrowser.operate(name,args,{
      check,signal,taskSignal,
      group:()=>projectTabs.get(id)?.forChat(chat.id,chat.title),
      open:url=>openProjectBrowser(folder,{url,check,signal,chat}),
      saveGif:async(bytes,title,url,verify)=>{
        verify();
        const saved=await browserTransfers.recording(transferBase(),folder,Buffer.from(bytes),()=>isCurrent() && !taskSignal.aborted && !signal.aborted);
        verify();
        publishShot(saved,title || 'Запись браузера',url);
        return saved;
      },
      saveShot:async(bytes,title,url,verify)=>{
        verify();
        const ref=await files.storeBytes(root,'Снимок вкладки.jpg',bytes);
        verify();
        publishShot(ref,title,url);
      }
    });
  });
  const confirm=mode==='panel-terminal'?async(...args)=>project===folder && await confirmCst(...args) && project===folder:confirmCst;
  const spec=await isolation.session({folder,id,engine,provider,oldConfig:codex?undefined:path.join(root,'claude'),relay,mode,signal,
    readOnly,confirm:readOnly?async()=>false:confirm,isCurrent,browser,
    connectors:!codex && ['chat','probe-mcp','panel-terminal','terminal'].includes(mode)?services.servers(folder):undefined});
  spec.hasConnectors=!codex && services.rows(folder).length>0;
  if(browser)spec.tabInfo=tabId=>{
    if(!isCurrent())return;
    return projectTabs.get(id)?.forChat(chat.id,chat.title).info(tabId);
  };
  return spec;
}
async function launchClaude(folder,settings) {
  const flags=require('./panel-terminal.cjs').cliSettings(settings);
  const spec=await prepareClaude(folder,'terminal');
  try{
    // Start-Process creates an interactive console. Pass the launcher's argument array without shell evaluation.
    const quote=s=>'"'+s.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
    const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    await execFile(ps,['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:RUSICH_WSL -ArgumentList $env:RUSICH_WSL_ARGS -WorkingDirectory $env:SystemRoot"],
      {windowsHide:true,env:{...spec.env,RUSICH_WSL:spec.exe,RUSICH_WSL_ARGS:[...spec.prefixArgs,...flags,...(spec.hasConnectors?['--mcp-config','/opt/rusich-browser.json']:[]),'--append-system-prompt','To request opening a project file in Windows CST Studio Suite, run rusich-cst with its project-relative .cst path. The desktop asks for confirmation.'].map(quote).join(' ')}});
  }catch(e){spec.dispose();throw e;}
}
// Keep an already-open handoff menu in sync without creating a browser
// or changing which conversation owns the current tab.
function registerBrowserChat(profileKey,chat){
  const group=projectTabs.get(profileKey);
  if(chat?.id && group && !group.window.isDestroyed())group.forChat(chat.id,chat.title);
}
function browserWindowFor(folder){
  const id=profileId(folder);
  let group=projectTabs.get(id);
  if(group && !group.window.isDestroyed())return group;
  const profile=session.fromPartition('persist:pm-'+id);
  const options=browserProfile.windowOptions(profile,browserProfiles[id]);
  options.icon=path.join(__dirname,'rusich.ico');
  const navigate=async(action,address,owner={})=>{
    if(projectTabs.get(id)!==group || group.window.isDestroyed() || profileId(folder)!==id)
      throw Error('Окно проекта закрыто.');
    if(action==='new' || !group.active){
      if(owner.chat)group.follow=owner.chat.id;
      return openProjectBrowser(folder,{url:projectBrowser.webUrl(address),sourceGroup:group,...owner}).then(()=>{});
    }
    const tab=group.active;
    if(!tab.currentRoute?.() || tab.loadingInitial)throw Error('Маршрут вкладки недоступен.');
    await require('./tab-navigation.cjs').runNavigation(tab.webContents,action,address,AbortSignal.timeout(45000));
  };
  group=new ProjectTabs(options,'Скрытный Русич · '+path.basename(folder),backgroundTest,navigate);
  group.locked=()=>panel.rusichLock?.deferShow(group.window);
  projectTabs.set(id,group);
  // Populate the handoff menu even for conversations which have not used a
  // browser yet. Only IDs and titles are sent to the trusted tab strip.
  conversations.history(path.join(app.getPath('userData'),'profiles',id)).then(rows=>{
    if(projectTabs.get(id)===group && profileId(folder)===id)group.registerChats(rows);
  }).catch(()=>group.update('Не удалось загрузить список диалогов проекта.'));
  group.window.once('closed',()=>{if(projectTabs.get(id)===group)projectTabs.delete(id);});
  return group;
}
async function signOut(folder){
  if(!folder || folder!==project || !environment.ready)throw Error('Выберите текущий проект.');
  const available=()=>folder===project && !panel.isDestroyed() && !hasTasks(folder) && !loggingIn() && !installing && !terminal.list(folder).length;
  if(!available())throw Error('Завершите задачи проекта, вход и встроенный терминал.');
  signingOut=true;
  try{
    const choice=await dialog.showMessageBox(panel,{type:'question',title:'Выйти из Claude Code?',
      message:'Завершить сеанс Claude Code в проекте «'+path.basename(folder)+'»?',
      detail:'История чатов и файлы останутся. При очистке браузера закроются все вкладки этого проекта.',
      checkboxLabel:'Также удалить данные сайтов Claude в браузере проекта',checkboxChecked:false,
      buttons:['Отмена','Выйти'],defaultId:0,cancelId:0});
    if(choice.response!==1)return status();
    closeGuest(folder);
    await Promise.allSettled([...accountChecks.values()]);
    if(!available())throw Error('Состояние проекта изменилось.');
    const spec=await prepareClaude(folder,'account');
    try{
      if(!available())throw Error('Состояние проекта изменилось.');
      try{
        await execFile(spec.exe,[...spec.prefixArgs,'auth','logout'],{env:spec.env,cwd:spec.cwd,windowsHide:true,timeout:30000,maxBuffer:120000});
      }catch{throw Error('Не удалось выйти из Claude Code. Проверьте подключение и повторите.');}
    }finally{spec.dispose();}
    signedOutProfiles.add(profileId(folder));
    if(choice.checkboxChecked){
      const id=profileId(folder);
      closeBrowserWindows(id);
      try{
        await session.fromPartition('persist:pm-'+id).clearData({
          origins:['https://claude.ai','https://claude.com','https://platform.claude.com','https://console.anthropic.com'],
          dataTypes:['cookies','localStorage','indexedDB','cache','serviceWorkers']
        });
      }catch{throw Error('Вы вышли из Claude Code. Очистить данные браузера не удалось.');}
    }
    return status();
  }finally{signingOut=false;}
}
async function openProjectBrowser(folder,{url,login,chat,manualOnly=false,sourceGroup,phase=()=>{},signal=login?.signal,check=()=>{}}={}) {
  const id=profileId(folder);
  let relay;
  function validate(){
    signal?.throwIfAborted();
    if(profileId(folder)!==id || (folder!==project && !chat && !sourceGroup))throw Error('Проект изменился.');
    if(sourceGroup && (sourceGroup.window.isDestroyed() || projectTabs.get(id)!==sourceGroup))
      throw Error('Окно проекта закрыто.');
    if(relay && (relays.get(id)!==relay || (!login && relay.paused)))throw Error('Маршрут изменился.');
    check();
  }
  validate();
  let geo;
  if(login)await login.connected();
  const interruptions=login?.interruptions;
  try{geo=await checkRegion(folder);}
  catch(error){
    if(!login || interruptions===login.interruptions)throw error;
    await login.connected();
    geo=routes.get(id);
    if(!geo?.ip)throw error;
  }
  relay=relays.get(id);
  if(!relay)throw Error('Маршрут изменился.');
  const profile=session.fromPartition('persist:pm-'+id);
  validate();
  browserTransfers.bind(profile);
  guardCallbacks(profile,()=>activeLogin);
  await browserProfile.configureSession(profile,geo,relay);
  validate();
  const options=browserProfile.windowOptions(profile,browserProfiles[id]);
  const title='Скрытный Русич · '+path.basename(folder);
  options.icon=path.join(__dirname,'rusich.ico');
  const startURL=login?login.auth.url:(url || 'https://claude.ai');
  let group,win;
  if(login)win=new BrowserWindow({...options,title});
  else{
    group=browserWindowFor(folder);
    win=group.add(options.webPreferences,startURL,chat?.id,chat?.title,undefined,manualOnly);
  }
  if(login){
    login.attach(win);
    win.once('close',()=>{if(login.win===win && !login.received)login.cancel();});
  }
  return attachProjectPage(win,{folder,id,geo,profile,relay,options,group,login,phase,signal,validate,startURL});
}
async function attachProjectPage(win,{folder,id,geo,profile,relay,options,group,login,phase,signal,validate,startURL,nativePopup=false}){
  if(win.webContents.session!==profile){win.destroy();throw Error('Профиль окна изменился.');}
  win.browserRegion=geo.locale+'/'+geo.timeZone;
  win.projectFolder=folder;
  win.documentRevision=0;
  if(!chatWindows.has(id))chatWindows.set(id,new Set());
  const windows=chatWindows.get(id),wc=win.webContents;
  // The trusted owner is this browser window and its relay, not the project
  // currently selected in the chat panel. Never retarget a transfer.
  const currentRoute=()=>group && !win.isDestroyed() && !group.window.isDestroyed() &&
    profileId(folder)===id && projectTabs.get(id)===group && group.tabs.get(win.tabId)===win &&
    wc.session===profile && relays.get(id)===relay && !relay.paused;
  if(!login)win.currentRoute=currentRoute;
  windows.add(win);
  win.once('closed',()=>{windows.delete(win);if(!windows.size)chatWindows.delete(id);});
  wc.on('did-start-navigation',event=>{if(event.isMainFrame)win.documentRevision++;});
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  wc.on('did-fail-load',(_event,code,reason,_url,mainFrame)=>{
    if(mainFrame && code!==-3 && /PROXY|CONNECTION|NETWORK|INTERNET|TUNNEL|TIMED_OUT|EMPTY_RESPONSE/.test(reason)){
      if(login)login.pageFailed=true;
      if(!login?.recovery)retryRoute(folder,relay);
    }
  });
  if(login)wc.on('did-navigate',(_e,url,status)=>{if(status>0 && url.startsWith('https://'))login.pageFailed=false;});
  wc.on('login',(e,details,auth,callback)=>{
    e.preventDefault();
    if(auth.isProxy && auth.host==='127.0.0.1' && Number(auth.port)===relay.port)callback('dock',relay.secret);
    else callback();
  });
  wc.setWindowOpenHandler(({url:target})=>{
    if(login){
      if(target.startsWith('https://') && !login.signal.aborted){
        setImmediate(()=>{if(!win.isDestroyed())win.loadURL(target).catch(()=>{});});
      }
      return {action:'deny'};
    }
    // Only the site itself may bootstrap a child with an empty document.
    // The address bar, Claude and the login flow still require web URLs.
    if(target!=='about:blank'){
      try{target=projectBrowser.webUrl(target);}catch{return {action:'deny'};}
    }
    if(group.region && win.browserRegion!==group.region){
      // Native popups can share the opener's renderer and its process-wide timezone.
      group.update('Регион изменился. Сохраните форму и откройте сайт в новой вкладке.');
      return {action:'deny'};
    }
    if(win.popupPending || group.tabs.size>=32 || !currentRoute()){
      group.update('Новое окно заблокировано. Проверьте проект и открытые вкладки.');
      return {action:'deny'};
    }
    // Adopt the Chromium child in the same project so sites can return a login
    // with postMessage. Never forward a form body or a callback through IPC.
    const prefs={...options.webPreferences,backgroundThrottling:false,...(backgroundTest?{offscreen:true}:{})};
    return {
      action:'allow',overrideBrowserWindowOptions:{show:false,webPreferences:prefs},
      createWindow:popup=>{
        const owner=group.chats.get(win.chatId);
        const child=group.add(prefs,target,owner?.id,owner?.title,popup.webContents,win.manualOnly);
        win.popupPending=true;
        const validateChild=()=>{
          if(!child.currentRoute?.())throw Error('Окно закрыто.');
        };
        attachProjectPage(child,{folder,id,geo,profile,relay,options,group,validate:validateChild,startURL:target,nativePopup:true})
          .catch(()=>{if(!child.isDestroyed())child.destroy();})
          .finally(()=>{win.popupPending=false;});
        return child.webContents;
      }
    };
  });
  const navigate=(e,target)=>{
    const dest=e.url || target;
    if(login && dest.startsWith('https://'))return;
    if(!login && currentRoute()){
      if(nativePopup && startURL==='about:blank' && dest==='about:blank' && !wc.getURL())return;
      try{projectBrowser.webUrl(dest);return;}catch{}
    }
    e.preventDefault();
    if(login && e.isMainFrame!==false && dest.startsWith('http://'))login.receive(dest);
  };
  wc.on('will-navigate',navigate);
  wc.on('will-redirect',navigate);
  const abort=()=>{if(!win.isDestroyed())win.destroy();};
  if(!login)signal?.addEventListener('abort',abort,{once:true});
  try {
    if(group && !nativePopup)await group.ready;
    validate();
    const configure=()=>browserProfile.configurePage(wc,geo,browserProfile.device(id),nativePopup);
    if(nativePopup)await configure();
    if(!login)win.transfers=await browserTransfers.create(win,folder,transferBase(),currentRoute,()=>retryRoute(folder,relay));
    if(!nativePopup)await configure();
    wc.debugger.once('detach',()=>{if(!win.isDestroyed())win.destroy();});
    validate();
    if(relays.get(id)!==relay)throw Error('Маршрут изменился.');
    if(login){await login.connected();validate();if(!backgroundTest && !panel.rusichLock.deferShow(win))win.show();phase('Подтвердите вход в окне Claude.');}
    if(!nativePopup)await wc.loadURL(startURL);
    validate();
    if(relays.get(id)!==relay || win.isDestroyed())throw Error('Вкладка закрыта.');
    if(group){
      win.loadingInitial=false;
      if(!nativePopup && group.active===win && project===folder)group.select(win.tabId);
      else group.update();
    }else if(!backgroundTest && !panel.rusichLock.deferShow(win))win.show();
    return win;
  } catch (error) {
    if(login?.received || (login?.recovery && login.pageFailed))return;
    if(login)login.closeWindow();else abort();
    throw Error('Браузер проекта недоступен через Amnezia.');
  } finally {signal?.removeEventListener('abort',abort);}
}
async function signIn(folder,phase) {
  if(loggingIn())throw Error('Вход уже выполняется.');
  const login=activeLogin=new ProjectLogin(folder,phase);
  try{
    const spec=await prepareClaude(folder,'login');
    try{
      await login.connected();
      await login.authenticate(spec,job=>openProjectBrowser(folder,{login:job,phase}),phase);
    }
    finally{spec.dispose();}
    // Account status and usage are safe to read again. Never repeat the OAuth exchange.
    for(;;){
      await login.connected();
      const before=login.interruptions;
      phase('Проверяем аккаунт и лимиты…');
      let accountSpec;
      try{
        accountSpec=await prepareClaude(folder,'account');
        login.signal.throwIfAborted();
        if(before!==login.interruptions)continue;
        const account=await readAccount(accountSpec,identity=>{
          if(before===login.interruptions && !login.signal.aborted)phase('Загружаем лимиты…',identity);
        });
        login.signal.throwIfAborted();
        if(before!==login.interruptions)continue;
        if(!account.loggedIn)throw Error('Claude Code ещё не подтвердил аккаунт проекта. Повторите проверку.');
        signedOutProfiles.delete(profileId(folder));
        return account;
      }catch(error){
        if(login.signal.aborted || before===login.interruptions)throw error;
      }finally{accountSpec?.dispose();}
    }
  }catch(e){throw login.signal.aborted?login.signal.reason:e;}
  finally{login.dispose();if(activeLogin===login)activeLogin=null;}
}

async function codexSetup(action,folder,signal){
  const data=app.getPath('userData');
  if(environment.info.step!=='ready')throw Error('Сначала подготовьте WSL 2 в мастере настройки.');
  await isolation.checkFolder(folder,data);
  const relay=await getRelay(folder);
  const progress=message=>{if(!panel.isDestroyed())panel.webContents.send('cli-progress',message);};
  if(action==='install-codex')await codexEngine.install({data,relay,signal,progress});
  codexInstalled=await codexEngine.installed(data);
  codexNote=undefined;codexVersion=undefined;
  if(!codexInstalled)throw Error('Установите Codex в мастере настройки.');
  progress('Проверяем Codex в изолированной среде…');
  let spec;
  try{
    spec=await prepareClaude(folder,'account',null,null,signal,'codex');
    const {stdout}=await execFile(spec.exe,[...spec.prefixArgs,'--version'],
      {cwd:spec.cwd,env:spec.env,windowsHide:true,timeout:25000,maxBuffer:64000,signal});
    codexVersion=/\bcodex(?:-cli)?\s+(\d+\.\d+\.\d+)\b/i.exec(stdout)?.[1];
    if(!codexVersion)throw Error('Codex не вернул версию.');
  }catch(error){
    signal.throwIfAborted();
    codexNote='Не удалось запустить Codex. Проверьте WSL 2, подключение и повторите проверку.';
  }finally{spec?.dispose();}
}
async function codexIdentity(action,folder){
  if(!folder || folder!==project)throw Error('Выберите текущий проект.');
  if(action==='codex-cancel-login'){
    if(deviceLogin?.folder===folder)deviceLogin.cancel();
    return;
  }
  if(action==='codex-copy-code' || action==='codex-reopen'){
    if(deviceLogin?.folder!==folder || !deviceLogin.code)throw Error('Код входа недоступен.');
    if(action==='codex-copy-code')clipboard.writeText(deviceLogin.code);
    else await deviceLogin.reopen();
    return;
  }
  if(!codexReady())throw Error('Проверьте запуск Codex в мастере настройки.');
  if(signingOut || loggingIn() || installing)throw Error('Дождитесь окончания настройки и входа.');
  const id=profileId(folder),key='codex:'+id;
  const current=()=>project===folder && profileId(folder)===id && !panel.isDestroyed();
  const keep=account=>{
    if(!current())throw Error('Проект изменился.');
    if(account.loggedIn)codexSignedOut.delete(id);
    else codexSignedOut.add(id);
    return account;
  };
  if(action==='codex-account'){
    if(accountChecks.has(key))return accountChecks.get(key);
    const check=(async()=>{
      const spec=await prepareClaude(folder,'account',null,null,undefined,'codex');
      try{return keep(await codexAccount.readAccount(spec));}
      finally{spec.dispose();}
    })();
    accountChecks.set(key,check);
    try{return await check;}finally{accountChecks.delete(key);}
  }
  if(hasTasks(folder) || terminal.list(folder).some(t=>t.provider==='codex'))throw Error('Сначала завершите задачи и терминал Codex.');
  if(action==='codex-logout'){
    signingOut=true;
    try{
      const choice=await dialog.showMessageBox(panel,{type:'question',title:'Выйти из Codex?',
        message:'Выйти из Codex в проекте «'+path.basename(folder)+'»?',
        detail:'История, файлы и вход в ChatGPT в браузере проекта сохранятся.',
        buttons:['Отмена','Выйти'],defaultId:0,cancelId:0});
      if(choice.response!==1 || locked())return status();
      await accountChecks.get(key)?.catch(()=>{});
      if(!current())throw Error('Проект изменился.');
      const spec=await prepareClaude(folder,'account',null,null,undefined,'codex');
      try{keep(await codexAccount.readAccount(spec,true));}
      finally{spec.dispose();}
      return status();
    }finally{signingOut=false;}
  }
  const login=deviceLogin=new codexAccount.DeviceLogin(folder,
    (url,signal)=>openProjectBrowser(folder,{url,manualOnly:true,signal}),
    event=>{if(current())panel.webContents.send('login-phase',{project:folder,...event});});
  let spec;
  try{
    await accountChecks.get(key)?.catch(()=>{});
    login.signal.throwIfAborted();
    spec=await prepareClaude(folder,'login',null,null,login.signal,'codex');
    return keep(await login.run(spec));
  }finally{
    login.cleanup();spec?.dispose();
    if(deviceLogin===login)deviceLogin=null;
  }
}
async function loadPreferences(){
  await services.load();
  const data=await settingsStore.load();
  if(needsRecovery())return;
  ({project,cli,proxies={},recent=[],browserProfiles={},profilePaths={},projectLibrary=[],archivedProfiles=[],wizardDone=Boolean(project && cli),isolationVersion=0}=data);
  projectLibrary=knownProjects();
  const migrated=isolationVersion!==1;
  if(migrated && !environment.installed && !codexInstalled)wizardDone=false;
  isolationVersion=1;
  const savedCli=cli;
  if(!await onboarding.isExe(savedCli)) {
    cli=await onboarding.findClaude(app.getPath('userData'));
    if(savedCli && !cli && !environment.installed && !codexInstalled)wizardDone=false;
  }
  if(migrated || cli!==savedCli || (project && !browserProfiles[profileId(project)])){
    try{await save();}
    catch(error){
      // The settings may be readable even if Windows cannot replace them.
      // Keep the original and let the recovery dialog retry from disk.
      settingsStore.problem={name:settingsStore.name,blocked:true,writeFailed:true,full:error.code==='ENOSPC'};
    }
  }
}
app.whenReady().then(async () => {
  await environment.init();
  codexInstalled=await codexEngine.installed(app.getPath('userData'));
  await browserTransfers.clean(transferBase());
  await loadPreferences();
  let recovering;
  panel = new BrowserWindow({show:false,icon:path.join(__dirname,'rusich.ico'),width:1240,height:800,minWidth:660,minHeight:520,autoHideMenuBar:true,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  panel.rusichLock=new (require('./screen-lock.cjs').ScreenLock)(panel,{backgroundTest});
  if(!backgroundTest && !locked())panel.show();
  // Keep the lock owner alive as long as a live browser still needs it.
  panel.on('close',event=>{
    if(quitting || backgroundTest)return;
    const others=BrowserWindow.getAllWindows().filter(win=>win!==panel && !win.isDestroyed());
    if(locked() && (others.length || tasks.size || terminal.size)){
      event.preventDefault();panel.minimize();return;
    }
    if(!locked() && others.some(win=>win.isVisible() && !win.getParentWindow())){
      event.preventDefault();panel.minimize();
    }
  });
  app.on('second-instance',()=>{
    if(backgroundTest || panel.isDestroyed())return;
    if(panel.isMinimized())panel.restore();
    panel.show();panel.focus();
  });
  panel.on('focus',()=>panel.flashFrame(false));
  panel.on('closed',()=>{closeGuest();for(const group of projectTabs.values())if(!group.tabs.size && !group.window.isDestroyed())group.window.destroy();interactive?.close();terminal.close();activeLogin?.cancel();deviceLogin?.cancel();conversations.stopAll();});
  let lastReload=0;
  panel.webContents.on('render-process-gone',()=>{
    interactive?.close();activeLogin?.cancel();deviceLogin?.cancel();
    if(!panel.isDestroyed() && !quitting && Date.now()-lastReload>10000){
      lastReload=Date.now();panel.loadURL(page).catch(()=>{});
    }
  });
  panel.webContents.on('did-start-navigation',(_e,_url,inPlace,mainFrame)=>{
    if(mainFrame && !inPlace){interactive?.close();activeLogin?.cancel();deviceLogin?.cancel();}
  });
  panel.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  panel.webContents.on('will-navigate',e => e.preventDefault());
  async function handle(event,action,value) {
    if (event.sender !== panel.webContents || event.senderFrame !== panel.webContents.mainFrame || event.senderFrame.url !== page) throw Error('Источник запроса неизвестен.');
    if(action==='screen-lock'){panel.rusichLock.lock();return;}
    // Keep progress, draft autosave and background status checks running.
    // New actions and prompts require the independent unlock surface.
    if(locked() && !['status','drafts-save','drafts-load','references','preview','preview-stamp','history','other-history','terminal-attach','terminal-sessions','terminal-transcript','release-status','region','account','codex-account','files','interactive-close','interactive-bounds','terminal-size','environment-check','firewall-check'].includes(action))
      throw Error('Русич заблокирован.');
    if(needsRecovery() || recovering){
      if(action==='status')return {recoveryOnly:true,problems:recoveryProblems()};
      if(action==='recovery-folder')return shell.openPath(app.getPath('userData'));
      if(action!=='recovery-retry' && action!=='recovery-reset')throw Error('Сначала восстановите настройки.');
      if(!recovering)recovering=(async()=>{
        if(action==='recovery-reset'){
          await settingsStore.reset();
          await services.store.reset();
        }
        await loadPreferences();
      })().finally(()=>{recovering=null;});
      await recovering;
      return;
    }
    if(action==='status'){
      const liveChats=[];
      for(const [run,job] of tasks){
        const snapshot=conversations.snapshot(job.root,run);
        if(snapshot){
          job.reconnected=true;
          liveChats.push({...snapshot,project:job.folder,settings:job.settings,provider:job.provider});
        }
      }
      return {...status(),liveChats};
    }
    if(signingOut && ['logout','account','login','project','project-create','recent','proxy','send','terminal','terminal-open','chat','design','browser-link','guest-result','relocate-profile','install-cli','install-engine','engine-rollback','environment-prepare','environment-wsl','release-install'].includes(action))throw Error('Дождитесь выхода из Claude Code.');
    if(['codex-account','codex-login','codex-logout','codex-cancel-login','codex-reopen','codex-copy-code'].includes(action))
      return codexIdentity(action,value?.project);
    if(action==='logout')return signOut(value?.project);
    if(action==='drafts-load'){
      if(!project || value?.profile!==profileId(project))throw Error('Проект изменился.');
      return draftStore.load(value.profile);
    }
    if(action==='drafts-save'){
      // A late save belongs to the original profile even if the user has switched projects.
      return draftStore.save(value.profile,value);
    }
    if(action==='interactive-close'){interactive?.close(value?.id);return;}
    if(action==='interactive-bounds'){interactive?.place(value?.id,value?.rect);return;}
    if(action==='interactive-open'){
      if(!project || project!==value?.project)throw Error('Выберите текущий проект.');
      interactive ||= new (require('./interactive-preview.cjs').InteractivePreview)(panel,()=>project);
      return interactive.open(project,path.join(app.getPath('userData'),'profiles',profileId(project)),value.ref,value.id);
    }
    if(action==='preview-fullscreen'){if(!backgroundTest)panel.setFullScreen(value===true);return;}
    if(['release-folder','release-github','release-auto','release-check','release-status','release-install','diagnostics','diagnostic-events','firewall-check','firewall-repair',
        'connector-add','connector-remove','connector-probe'].includes(action)){
      if((tasks.size || installing || loggingIn() || action==='release-install' && terminal.size) && ['release-install','connector-add','connector-remove'].includes(action))throw Error('Дождитесь завершения задачи.');
      return services.action(action,value);
    }
    if(['terminal-open','terminal-input','terminal-size','terminal-close','terminal-attach'].includes(action)){
      if(!project || value?.project!==project)throw Error('Проект изменился.');
      if(action==='terminal-attach')return terminal.list(project,true);
      if(action==='terminal-open'){
        const folder=project;
        const provider=providerOf(value),codex=provider==='codex';
        if(codex && codexSignedOut.has(profileId(folder)))throw Error('Сначала войдите в Codex.');
        let resume,item;
        if(value.chatId){
          const root=path.join(app.getPath('userData'),'profiles',profileId(folder));
          item=(await conversations.history(root)).find(row=>row.id===value.chatId);
          if(!item || providerOf(item)!==provider)throw Error('Проверьте выбранный диалог и помощника.');
          resume=codex?item.codexThreadId:item.session;
          if(!codex && !item.isolated || !terminalHistory.sessionId.test(resume))throw Error('Для этого диалога нет доступного сеанса.');
          const current=terminal.find(folder,item.id,resume);
          if(current)return current;
          if(item.running)throw Error('Дождитесь завершения ответа в этом диалоге.');
        }
        if(terminal.size+tasks.size>=8)throw Error('Одновременно можно запустить до 8 сеансов.');
        if(folder!==project || installing || loggingIn() || signingOut)throw Error('Дождитесь окончания настройки проекта.');
        const settings=value.settings || item?.settings;
        const spec=await prepareClaude(folder,'panel-terminal',null,null,undefined,provider,settings);
        if(folder!==project || panel.isDestroyed() || installing || loggingIn() || signingOut || locked()){spec.dispose();throw Error('Проект изменился.');}
        return terminal.open(spec,panel,folder,resume,{chatId:item?.id,title:item?.title,settings,provider,otherTasks:tasks.size});
      }
      if(action==='terminal-close'){
        if(typeof value.id!=='string')throw Error('Неизвестный терминал.');
        terminal.close(project,value.id);return;
      }
      return terminal.write(project,value.id,value);
    }
    const chatRoot = project && path.join(app.getPath('userData'),'profiles',profileId(project));
    if(['login','cancel-login','login-confirm','login-focus','login-reopen','login-copy'].includes(action)){
      if(!project || value?.project!==project || !environment.ready)throw Error('Выберите проект и проверьте запуск Claude Code в мастере настройки.');
      const folder=project;
      if(['login-confirm','login-focus','login-reopen','login-copy'].includes(action)){
        if(activeLogin?.folder!==folder || !activeLogin.win || activeLogin.win.isDestroyed())throw Error('Окно входа ещё не открыто.');
        if(action==='login-confirm')return activeLogin.confirm(value.confirmation);
        const current=activeLogin;
        if(!current.auth || current.signal.aborted || current.received)throw Error('Ссылка входа уже недоступна.');
        if(action==='login-copy'){clipboard.writeText(current.auth.url);return;}
        if(action==='login-reopen'){
          if(current.recovery)throw Error('Дождитесь восстановления соединения с Amnezia.');
          try{await current.win.loadURL(current.auth.url);}
          catch{if(current.received)return;throw Error('Не удалось открыть страницу входа. Проверьте соединение.');}
        }
        if(!backgroundTest && current===activeLogin && current.win && !current.win.isDestroyed()){current.win.show();current.win.focus();}return;
      }
      if(action==='cancel-login'){
        if(activeLogin?.folder===folder)activeLogin.cancel();
        return;
      }
      if(installing || hasTasks(folder))throw Error('Дождитесь завершения текущей задачи.');
      return signIn(folder,(note,account)=>{
        if(folder===project && !panel.isDestroyed())panel.webContents.send('login-phase',{project:folder,note,account});
      });
    }
    if(action==='terminal-sessions' || action==='import-session' || action==='terminal-transcript'){
      const folder=project;
      if(!folder || value?.project!==folder)throw Error('Выберите текущий проект.');
      const id=profileId(folder);
      const current=()=>project===folder && profileId(folder)===id && !panel.isDestroyed();
      if(action==='terminal-sessions'){
        const saved=await conversations.history(chatRoot);
        const rows=await terminalHistory.discover(id,saved,value.includeLive?terminal.list(folder).filter(t=>t.provider!=='codex'):[]);
        if(!current())return [];
        return rows;
      }
      if(typeof value.session!=='string' || !terminalHistory.sessionId.test(value.session))throw Error('Выберите сеанс из списка.');
      const reading=action==='terminal-transcript';
      const rows=await terminalHistory.transcripts(id,value.session,reading && value.revision || 'new');
      if(reading && !current())return {};
      if(!current())throw Error('Проект изменился.');
      if(reading && !rows.rows)return {revision:rows.revision};
      const messages=await terminalHistory.importMessages(chatRoot,folder,rows.rows || rows,current);
      if(!current())throw Error('Проект изменился.');
      if(reading)return {revision:rows.revision,messages};
      if(!messages.length)throw Error('В терминале пока нет переписки для импорта.');
      const result=await conversations.importTerminal(chatRoot,value.session,messages,rows.revision);
      registerBrowserChat(id,result.list.find(row=>row.id===result.id));
      return result;
    }
    if(action==='account'){
      if(!project || !environment.ready || value?.project!==project)throw Error('Выберите проект и проверьте запуск Claude Code.');
      const folder=project;
      const key=JSON.stringify([folder,cli,Boolean(value.manual)]);
      if(accountChecks.has(key))return accountChecks.get(key);
      const task=(async()=>{
        const id=profileId(folder);
        const spec=await prepareClaude(folder,'account');
        try{
          const account=await readAccount(spec);
          if(account.loggedIn)signedOutProfiles.delete(id);
          else signedOutProfiles.add(id);
          return account;
        }finally{spec.dispose();}

      })();
      accountChecks.set(key,task);
      try{return await task;}finally{accountChecks.delete(key);}
    }
    if(installing && action!=='region')throw Error('Идёт настройка среды. Дождитесь завершения.');
    if(action==='install-codex' || action==='codex-check'){
      if(!project || project!==value?.project)throw Error('Выберите текущий проект.');
      if(loggingIn() || signingOut || tasks.size || terminal.active)throw Error('Перед настройкой Codex завершите задачи, вход и встроенный терминал.');
      installController=new AbortController();
      installing=codexSetup(action,project,installController.signal);
      try{await installing;return status();}
      finally{installing=null;installController=null;}
    }
    if(action==='wizard-done'){
      await save(project,recent,{wizardDone:true});return status();
    }
    if(action==='discover-cli'){
      const found=await onboarding.findClaude(app.getPath('userData'));
      const nextCli=found || (await onboarding.isExe(cli)?cli:null);
      await save(project,recent,{cli:nextCli});return status();
    }
    if(['environment-check','environment-wsl','environment-prepare','install-engine','engine-check','engine-rollback'].includes(action)){
      const folder=project;
      if(action!=='environment-check' && (!folder || value?.project!==folder))throw Error('Выберите папку проекта.');
      if((tasks.size || loggingIn() || terminal.active) && !['engine-check','environment-check'].includes(action))
        throw Error('Перед изменением среды завершите задачи, вход и встроенный терминал.');
      installController=new AbortController();
      installing=environment.run(action,folder,installController.signal,providerOf(value));
      try{await installing;}
      finally{installing=null;installController=null;}
      return status();
    }
    if(action==='open-document'){
      const folder=project;
      if(!folder || value?.project!==folder)throw Error('Выберите текущий проект.');
      await isolation.checkFolder(folder,app.getPath('userData'));
      return files.openDocument(folder,value.path,async absolute=>{
        const choice=await dialog.showMessageBox(panel,{type:'question',title:'Открыть файл в Windows?',
          message:'Передать файл стандартному приложению Windows?',
          detail:absolute+'\n\nВнешнее приложение работает с вашими правами Windows. На него не распространяются ограничения Русича на файлы и сеть.',
          buttons:['Отмена','Открыть'],defaultId:0,cancelId:0});
        return choice.response===1;
      },()=>project===folder && !panel.isDestroyed());
    }
    if(action==='open-cst'){
      const folder=project;
      if(!folder || value?.project!==folder)throw Error('Выберите текущий проект.');
      await isolation.checkFolder(folder,app.getPath('userData'));
      return isolation.openCst(folder,value.path,confirmCst,()=>project===folder && !panel.isDestroyed());
    }
    if(action==='install-cli'){
      if(!project || value?.project!==project)throw Error('Сначала выберите папку проекта.');
      const folder=project;
      installController=new AbortController();
      installing=(async()=>{
        const relay=await getRelay(folder);
        const installedCli=await onboarding.installClaude(app.getPath('userData'),relay,percent=>{
          if(!panel.isDestroyed()) panel.webContents.send('cli-progress',percent);
        },installController.signal);
        await save(project,recent,{cli:installedCli});
      })();
      try{await installing;return status();}finally{installing=null;installController=null;}
    }
    if(action==='region'){
      if(!project || project!==value?.project)throw Error('Проект изменился.');
      await checkRegion(project);return status();
    }
    if(action==='watch-browser'){
      const folder=project;
      if(!folder || value?.project!==folder)throw Error('Выберите текущий проект.');
      const task=value.chatId && Array.from(tasks.values()).find(item=>item.folder===folder && item.chatId===value.chatId);
      const chat=task?{id:task.chatId,title:task.title}:value.chatId && (await conversations.history(chatRoot)).find(item=>item.id===value.chatId);
      if(value.chatId && !chat)throw Error('Диалог недоступен в этом проекте.');
      if(folder!==project)throw Error('Проект изменился.');
      const group=browserWindowFor(folder);
      await group.ready;
      if(folder!==project || group.window.isDestroyed())throw Error('Окно проекта закрыто.');
      if(chat)group.forChat(chat.id,chat.title);
      group.show(chat?.id);return;
    }
    if(action==='guest-result'){
      if(!project || project!==value?.project)throw Error('Выберите текущий проект.');
      return viewGuestResult(project,value.url);
    }
    if(action==='browser-link'){
      const folder=project;
      if(!folder || value?.project!==folder)throw Error('Выберите текущий проект.');
      await openProjectBrowser(folder,{url:projectBrowser.webUrl(value.url)});
      return;
    }
    if(['stop','configure-task','permission','follow-up'].includes(action)){
      const job=tasks.get(value.run);
      if(!job || job.folder!==project)throw Error('Задача этого проекта уже закрыта.');
      if(action==='stop')return conversations.stop(job.root,value.run);
      if(action==='follow-up'){
        if(value.project!==project || value.id!==job.chatId)throw Error('Диалог изменился.');
        return conversations.followUp(job.root,value);
      }
      if(action==='configure-task')return conversations.configure(job.root,value);
      return conversations.answer(job.root,value);
    }
    if(['files','preview','preview-stamp','reveal-file','create-entry','rename-chat','forget-approvals','references','attach-project','choose-attachments','design-import'].includes(action)){
      const folder=project;
      if(!folder || value?.project!==folder)throw Error('Выберите текущий проект.');
      if(action==='references')return files.mentions(folder,String(value.text).slice(0,200000));
      if(action==='files')return files.list(folder,value.path,value.since);
      if(action==='preview-stamp')return files.stamp(folder,value.ref);
      if(action==='reveal-file'){
        const target=await files.resolveLocal(folder,value.path);
        if(folder!==project)throw Error('Проект изменился.');
        shell.showItemInFolder(target);return;
      }
      if(action==='preview')return files.preview(folder,chatRoot,value.ref);
      if(['rename-chat','forget-approvals'].includes(action) &&
          Array.from(tasks.values()).some(t=>t.folder===folder && t.chatId===value.id))throw Error('Дождитесь окончания задачи.');
      if(action==='forget-approvals')return conversations.forgetApprovals(chatRoot,value.id);
      if(action==='rename-chat'){
        const id=profileId(folder);
        const rows=await conversations.rename(chatRoot,value.id,value.title);
        const renamed=rows.find(row=>row.id===value.id);
        if(profileId(folder)===id)registerBrowserChat(id,renamed);
        return rows;
      }
      if(action==='create-entry')return files.createEntry(folder,value);
      if(action==='attach-project')return files.attachProject(chatRoot,folder,value);
      const design=action==='design-import';
      const options=design?{title:'Макет Claude Design из папки проекта',filters:[{name:'Экспорт Claude Design',extensions:['html','htm','pdf','pptx','png','jpg','webp'] }]}:{title:'Прикрепить файлы'};
      const picked=await dialog.showOpenDialog(panel,{...options,defaultPath:folder,properties:['openFile','multiSelections']});
      if(project!==folder)throw Error('Проект изменился.');
      if(picked.canceled)return [];
      return files.attachProject(chatRoot,folder,{paths:picked.filePaths.map(file=>files.relative(folder,file)),existing:value.existing});
    }
    if(action==='proxy' && hasTasks(project))throw Error('Сначала остановите задачи этого проекта.');
    if(action==='relocate-profile')return relocateProfile(value);
    if(action==='other-history')return otherHistory(Boolean(value?.terminals));
    if (action === 'recent' && (knownProjects().includes(value) || hasTasks(value))) {
      if (!(await fs.stat(value)).isDirectory()) throw Error('Папка недоступна.');
      return openProject(value);
    }
    if(action==='project-create')return createFirstProject();
    if (action === 'project' || action === 'cli') return select(action);
    if (!project) throw Error('Выберите папку проекта.');
    if (action === 'send') {
      const provider=providerOf(value);
      if(provider==='codex'){
        if(codexSignedOut.has(profileId(project)) || deviceLogin?.folder===project)throw Error('Сначала войдите в Codex.');
        if(!codexReady())throw Error('Проверьте запуск Codex в мастере настройки.');
      }else{
        if(signedOutProfiles.has(profileId(project)) || activeLogin?.folder===project)throw Error('Сначала войдите в Claude Code.');
        if(!environment.ready)throw Error('Проверьте запуск Claude Code в мастере настройки.');
      }
      const folder = project, sender = event.sender;
      if(value.project && value.project!==folder)throw Error('Проект изменился.');
      if(tasks.has(value.run) || tasks.size+terminal.size>=8)throw Error('Одновременно можно запустить до 8 сеансов.');
      const ownerProfile=profileId(folder);
      const job={folder,root:chatRoot,chatId:value.id,settings:value.settings,provider};
      const post=update=>{
        if(!sender.isDestroyed() && !sender.isCrashed() && sender.getURL()===page)sender.send('chat-update',update);
      };
      tasks.set(value.run,job);
      try{
        job.done=conversations.send(chatRoot,{...value,project:folder,routeInterrupted:()=>job.routeInterrupted},async (publishShot,chat,signal)=>{
          if(!(await fs.stat(folder)).isDirectory())throw Error('Папка проекта недоступна.');
          return prepareClaude(folder,'chat',publishShot,chat,signal);
        },update=>{
          if(update.type==='started'){
            job.chatId=update.id;job.title=update.title;
            registerBrowserChat(ownerProfile,update);
          }
          post(update);
          if(update.type==='permission' && !backgroundTest && !panel.isDestroyed() && !panel.isFocused())panel.flashFrame(true);
        });
        const answer=await job.done;
        if(job.reconnected)post({type:'complete',run:value.run,item:answer.list.find(item=>item.id===answer.id)});
        return answer;
      }catch(error){
        if(job.reconnected)post({type:'complete',run:value.run,error:error.message});
        throw error;
      }finally{
        tasks.delete(value.run);
      }
    }
    if (!(await fs.stat(project)).isDirectory()) throw Error('Выберите существующую папку проекта.');
    if (action === 'history') return loadProjectHistory(profileId(project));
    if (action === 'network') {
      const folder=project,id=profileId(folder),vpn=require('./vpn.cjs');
      const geo=await checkRegion(folder);
      const relay=relays.get(id);
      if(!relay || project!==folder)throw Error('Маршрут проекта изменился.');
      let diagnosis;
      try{
        await vpn.probe(relay);
        diagnosis=await vpn.checkServices(relay);
      }catch{diagnosis={ok:false,note:'Сайт Claude недоступен через маршрут проекта.'};}
      if(project!==folder || relays.get(id)!==relay || routes.get(id)?.ip!==geo.ip)throw Error('Маршрут проекта изменился.');
      const feedback={...diagnosis,ip:geo.ip,time:Date.now()};
      serviceChecks.set(relay,feedback);
      publishRoute(folder,{...geo,diagnosis:feedback});
      return status();
    }
    if (action === 'proxy') await configureProxy(value);
    else if (action === 'chat') await openProjectBrowser(project,providerOf(value)==='codex'?{url:'https://chatgpt.com/',manualOnly:true}:{});
    else if (action === 'design') await openProjectBrowser(project,{url:'https://claude.ai/artifacts'});
    else if (action === 'explorer') {
      const folder=project;
      if(value!=null && value.project!==folder)throw Error('Проект изменился.');
      const target=await files.resolveLocal(folder,value?.path || '');
      if(!(await fs.stat(target)).isDirectory() || folder!==project)throw Error('Папка проекта недоступна.');
      const err=await shell.openPath(target);if(err)throw Error(err);
    }
    else if (action === 'terminal'){
      if(value?.project && value.project!==project)throw Error('Проект изменился.');
      await launchClaude(project,value?.settings);
    }
    else throw Error('Неизвестная команда.');
    return status();
  }
  ipcMain.handle('dock',async(event,action,value)=>{
    try{
      const result=await handle(event,action,value);
      const answer=action==='send' && result?.list?.find(item=>item.id===result.id);
      if(answer?.interrupted)services.record(action,'error',Error(answer.interruptionReason==='network'?'Amnezia':'Незавершённое уточнение'));
      else if(answer?.modelAccess==='refused')services.record(action,'error',Error('Нет доступа'));
      else services.record(action,'ok');
      return result;
    }
    catch(error){services.record(action,'error',error);throw error;}
  });
  if(!backgroundTest){
    const checkUpdates=()=>{if(!needsRecovery() && services.installed && services.settings.auto && (services.github?project:services.dir))services.check().then(result=>{
      if(!panel.isDestroyed())panel.webContents.send('release-ready',result.available?result.version:null);
    }).catch(error=>{
      services.record('update-source','unavailable',error);
      if(!panel.isDestroyed() && !services.ready)panel.webContents.send('release-ready',null);
    });};
    panel.webContents.once('did-finish-load',checkUpdates);
    setInterval(checkUpdates,30*60*1000).unref();
  }
  const refreshTimer=setInterval(()=>{
    const folders=new Set();
    if(project && !panel.isDestroyed() && panel.isVisible())folders.add(project);
    for(const windows of chatWindows.values())for(const win of windows)if(!win.isDestroyed())folders.add(win.projectFolder);
    for(const folder of folders)checkRegion(folder).catch(()=>{});
  },5*60*1000);
  refreshTimer.unref();
  await panel.loadURL(page);
  if (process.argv.includes('--smoke-test')) {
    const ok = await panel.webContents.executeJavaScript("window.dock('status').then(() => document.title === 'Скрытный Русич')");
    app.exit(ok ? 0 : 1);
  }
});
app.on('window-all-closed',() => app.quit());

let finishingUpdate=false,quitting=false,logFlushed=false;
app.on('before-quit',e=>{
  quitting=true;
  if(!logFlushed && !tasks.size && !installing){
    e.preventDefault();
    services.controller?.abort();
    Promise.allSettled([draftStore.flush(),services.log.flush(),services.settingsWrite,settingsStore.pending]).then(()=>{logFlushed=true;app.quit();});return;
  }
  if(!backgroundTest && !needsRecovery() && services.installed && services.settings.auto && services.ready && !finishingUpdate && !tasks.size && !installing){
    e.preventDefault();finishingUpdate=true;
    services.launchUpdate(false).catch(()=>services.record('update','error')).finally(()=>app.quit());return;
  }
  terminal.close();
  activeLogin?.cancel();
  deviceLogin?.cancel();
  isolation.endSessions();
  if(!tasks.size && !installing)return;
  e.preventDefault();
  conversations.stopAll();
  installController?.abort();
  Promise.allSettled([...Array.from(tasks.values(),job=>job.done),installing]).then(()=>app.quit());
});
