// Explicit, opt-in manual integration test. Runs the packaged app with its actual profile.
// Only a human can approve the sign-in. Never read credentials, cookies or redirect parameters.
const {app,BrowserWindow,session,dialog,webContents}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const {watch}=require('./claude-page.cjs');
const dir=path.resolve(__dirname,'../../Проверка Claude');
const base=path.resolve(__dirname,'../win-x64/resources/app');
const data=path.join(process.env.APPDATA,'PM-Dock');
const manual=process.argv.includes('--manual-login');
if(!manual && !process.argv.includes('--check-existing'))throw Error('Explicit profile selection required');
if(process.env.RUSICH_TEST_APPDATA)throw Error('Unexpected temporary profile');
app.setPath('userData',data);
if(!process.argv.includes('--default-storage'))app.setPath('sessionData',data);
process.argv.push('--background-test');
let allowedWindow,stage='startup';
app.on('browser-window-created',(_,win)=>win.on('show',()=>{
  if(win!==allowedWindow){win.hide();console.log('Unexpected window blocked');app.exit(1);}
}));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,timeout=65000){
  const limit=Date.now()+timeout;
  do{const result=await fn();if(result)return result;await wait(250);}while(Date.now()<limit);
  throw Error('timeout');
}
function report(account){
  const safeMeter=m=>typeof m?.remaining==='number'?{remaining:m.remaining,reset:m.reset}:null;
  console.log('ACCOUNT',JSON.stringify({loggedIn:account.loggedIn,method:account.method,plan:account.plan,
    five:safeMeter(account.five),week:safeMeter(account.week),note:account.note||undefined}));
}
async function run(){
  stage='profile';
  const settings=JSON.parse(await fs.readFile(path.join(data,'settings.json'),'utf8'));
  if(settings.project && settings.project!==dir)throw Error('Other project');
  if(!settings.project && !manual)throw Error('No profile');
  if(!settings.project)await fs.mkdir(dir);
  if((await fs.realpath(dir))!==dir || (await fs.readdir(dir)).length)throw Error('Expected an empty, dedicated test folder');
  dialog.showOpenDialog=async(_owner,options)=>options?.properties?.includes('openDirectory')?
    {canceled:false,filePaths:[dir]}:{canceled:true,filePaths:[]};
  require(path.join(base,'main.cjs'));
  await app.whenReady();
  stage='startup';
  const panel=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html')));
  const js=source=>panel.webContents.executeJavaScript(source);
  const inactive=()=>js("typeof state==='object' && !!state?.environment && !busy").catch(()=>false);
  await until(inactive);
  stage='environment';
  if(!settings.project)await js("run('project')");
  await until(inactive);
  const state=await js("({ready:state.engineReady,project:state.project,profile:state.profileKey,version:state.environment.version,step:state.environment.step})");
  if(state.project!==dir)throw Error('wrong project');
  console.log('ENVIRONMENT',state.step,state.version);
  if(!state.ready)throw Error('CLI unavailable');
  const profile=session.fromPartition('persist:pm-'+state.profile);
  const outcome=watch(profile);
  if(manual){
    const Login=require(path.join(base,'login.cjs')).ProjectLogin;
    const original=Login.prototype.authenticate;
    Login.prototype.authenticate=async function(spec,open,phase){
      try{
        return await original.call(this,spec,open,note=>{
          if(note.startsWith('Подтверждение получено'))console.log('CALLBACK_ACCEPTED');
          phase(note);
        });
      }catch(error){
        const detail=String(error.message||'');
        const reason=['до подтверждения','не принял','за минуту','отклонил код','HTTP 403','Ошибка сети','сохранить вход','HTTP 429','не завершил вход','не смог начать вход','Вход отменён','Время входа','Amnezia прервано','не подтвердил вход','закрыл сеанс'].find(s=>detail.includes(s));
        console.log('CLI_PHASE',reason||'unknown','received',!!this.received,'cancelled',this.signal.aborted);
        throw error;
      }
    };
  }
  const account=()=>js("window.dock('account',{project:state.project,manual:true})");
  stage='account';
  let result=await account();
  report(result);
  if(!result.loggedIn && manual){
    stage='login';
    await js("document.getElementById('setup-login').click()");
    const win=await until(()=>BrowserWindow.getAllWindows().find(w=>w!==panel && w.webContents.session===profile && w.webContents.getURL().startsWith('https://')));
    const page=await outcome(win.webContents);
    console.log('LOGIN',JSON.stringify(page));
    if(!win.isDestroyed()){
      const origin=new URL(win.webContents.getURL()).origin;
      if(!['https://claude.ai','https://claude.com','https://www.claude.com','https://platform.claude.com'].includes(origin) ||
       !(page.challenge || (page.status>=200 && page.status<300 && ['sign-in','consent'].includes(page.screen)))){
        win.close();throw Error('Login not ready');
      }
      allowedWindow=win;
      win.show();win.focus();
      await until(()=>win.isVisible(),4000);
      console.log('WAITING_FOR_USER');
    }
    await until(()=>js("!loginProject && !busy"),630000);
    console.log('FINAL_PHASE',await js(`(()=>{
      const message=el('setup-note').textContent;
      return ['отменён','Время входа','Amnezia прервано','не подтвердил вход','не завершил вход','не смог начать','не удалось открыть','закрыл сеанс','ещё не подтвердил','Вход выполнен'].find(m=>message.toLowerCase().includes(m.toLowerCase())) || (message?'other':'empty');
    })()`));
    stage='after confirmation';
    result=await account();report(result);
  }
  if(!result.loggedIn)console.log('SIGN_IN_REQUIRED');
  stage='limits';
  console.log('SIDEBAR',await js("document.getElementById('account-limits').querySelectorAll('progress').length"));
  stage='artifacts';
  await js("window.dock('design').then(()=>true)");
  const wc=webContents.getAllWebContents().find(w=>w.session===profile && w.getURL().startsWith('https://claude.ai/'));
  if(!wc)throw Error('No artifact page');
  const screen=await outcome(wc,6500);
  console.log('ARTIFACTS',JSON.stringify(screen));
  if(screen.status===200 && !screen.challenge && screen.screen==='artifacts' && process.argv.includes('--inspect-artifacts')){
    await require('./claude-artifacts.cjs').inspect(wc);
  }
  await profile.cookies.flushStore();
  return result.loggedIn || (process.argv.includes('--inspect-artifacts') && screen.screen==='artifacts' && screen.status===200 && !screen.challenge)?0:2;
}
run().then(code=>app.exit(code),()=>{console.log('STOP',stage);app.exit(1);});
