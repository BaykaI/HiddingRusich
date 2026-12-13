const {spawn}=require('node:child_process');

function authorize(raw){
  const url=new URL(raw);
  const known=(url.origin==='https://claude.com' && url.pathname==='/cai/oauth/authorize') ||
    (url.origin==='https://claude.ai' && url.pathname==='/oauth/authorize');
  const q=url.searchParams;
  if(!known || url.username || url.password || url.hash || q.getAll('redirect_uri').length!==1 ||
    q.getAll('state').length!==1 || !q.get('state') || q.get('code_challenge_method')!=='S256' || !q.get('code_challenge'))
    throw Error('Claude Code вернул неизвестную ссылку входа.');
  const target=new URL(q.get('redirect_uri'));
  if(target.protocol!=='http:' || !['localhost','127.0.0.1'].includes(target.hostname) || !target.port ||
    target.pathname!=='/callback' || target.username || target.password || target.search || target.hash)
    throw Error('Claude Code вернул неизвестный адрес подтверждения.');
  return {url:url.href,callback:target.href,state:q.get('state')};
}
class ProjectLogin {
  constructor(folder,phase=()=>{}){
    this.folder=folder;
    this.phase=phase;
    this.interruptions=0;
    this.controller=new AbortController();
    this.signal=this.controller.signal;
    this.timeout=setTimeout(()=>this.cancel('Время входа истекло. Начните вход снова.'),10*60*1000);
  }
  cancel(message='Вход отменён.'){
    this.pendingConfirmation=null;
    this.controller.abort(Error(message));
  }
  async connected(){
    while(this.recovery)await this.recovery;
    this.signal.throwIfAborted();
  }
  // Keep the original CLI process, OAuth state and callback listener alive.
  // Never reuse a code that has already been passed to the CLI.
  recover(relay,verify,ready,failed,{limit=45000,delay=750}={}){
    if(this.recovery || this.signal.aborted || !relay.restore)return false;
    const timer=AbortSignal.timeout(limit);
    const signal=AbortSignal.any([this.signal,timer]);
    const abort=()=>{
      const expired=!this.signal.aborted;
      if(expired)this.cancel('За 45 секунд соединение с Amnezia не восстановилось. Проверьте VPN и повторите вход.');
      failed(expired?'timeout':'cancelled');
    };
    signal.addEventListener('abort',abort,{once:true});
    this.interruptions++;
    this.phase('Восстанавливаем соединение с Amnezia… Вход приостановлен. Прямое соединение заблокировано.');
    const wait=require('node:timers/promises').setTimeout;
    const recover=async()=>{
      let pause=delay;
      while(!signal.aborted){
        try{await wait(pause,undefined,{signal});}catch{return;}
        let geo;
        try{geo=await relay.restore(verify,signal);}
        catch{pause=Math.min(3000,pause*2);continue;}
        if(signal.aborted)return;
        signal.removeEventListener('abort',abort);
        this.recovery=null;
        ready(geo);
        if(this.signal.aborted)return;
        this.phase('Соединение с Amnezia восстановлено. '+(this.received?'Завершаем вход…':'Продолжите вход в окне Claude.'));
        const data=this.pendingConfirmation;
        this.pendingConfirmation=null;
        if(data && !this.signal.aborted)this.send?.(data);
        return;
      }
    };
    this.recovery=recover().catch(()=>{
      if(!this.signal.aborted)this.cancel('Не удалось продолжить вход. Повторите вход через Amnezia.');
    }).finally(()=>{if(signal.aborted)this.recovery=null;});
    return true;
  }
  attach(win){
    this.signal.throwIfAborted();
    this.win=win;
    // The consent page can close as soon as the callback is delivered. Give the
    // CLI time to exchange the code and persist the session before checking it.
    win.once('closed',()=>{if(this.win===win && !this.received)this.cancel();});
  }
  closeWindow(){
    const win=this.win;this.win=null;
    if(win && !win.isDestroyed())win.destroy();
  }
  dispose(){clearTimeout(this.timeout);this.cancel();this.closeWindow();this.auth=null;}
  receive(raw){
    if(!this.auth || this.received || !this.send || this.signal.aborted)return;
    const url=new URL(raw),q=url.searchParams;
    if(url.origin+url.pathname!==this.auth.callback || url.username || url.password || url.hash ||
      q.getAll('state').length!==1 || q.get('state')!==this.auth.state)return;
    if(q.has('error')){this.cancel('Сервис Claude не подтвердил вход.');return;}
    const code=q.get('code');
    if(q.getAll('code').length!==1 || !code || code.length>8192)return;
    this.received=true;
    const data={state:this.auth.state,code};
    if(this.recovery)this.pendingConfirmation=data;
    else this.send(data);
  }
  confirm(value){
    const invalid=()=>Error('Подтверждение не подошло к текущему входу.');
    if(typeof value!=='string' || value.length>16384 || !this.auth || this.received || !this.send || this.signal.aborted)throw invalid();
    const text=value.trim();
    let callback;
    try{
      if(text.startsWith('http://'))callback=new URL(text);
      else{
        const parts=text.split('#');
        if(parts.length!==2 || !parts[0] || parts[1]!==this.auth.state)throw invalid();
        callback=new URL(this.auth.callback);callback.searchParams.set('code',parts[0]);callback.searchParams.set('state',parts[1]);
      }
    }catch{throw invalid();}
    if(callback.searchParams.has('error'))throw invalid();
    this.receive(callback.href);
    if(!this.received)throw invalid();
  }
  async authenticate(spec,open,phase){
    this.signal.throwIfAborted();
    const proc=spawn(spec.exe,[...spec.prefixArgs,'auth','login','--claudeai'],{
      cwd:spec.cwd,env:spec.env,windowsHide:true,stdio:['pipe','pipe','ignore']});
    try{
      await new Promise((resolve,reject)=>{
        const aborted=()=>reject(this.signal.reason);
        this.signal.addEventListener('abort',aborted,{once:true});
        proc.once('close',code=>{
          this.signal.removeEventListener('abort',aborted);
          if(this.received && code===0)resolve();
          else {
            const reason={
              31:'Claude Code завершил ожидание до подтверждения. Начните вход заново.',
              32:'Claude Code не принял подтверждение в WSL. Начните вход заново.',
              33:'Claude Code не успел завершить вход за минуту. Обновите статус аккаунта.',
              34:'Сервис отклонил код подтверждения. Начните вход заново.',
              35:'Сервис отклонил запрос Claude Code после подтверждения (HTTP 403).',
              36:'Ошибка сети при завершении входа Claude Code. Проверьте Amnezia.',
              37:'Claude Code не смог сохранить вход в профиле проекта.',
              38:'Слишком много попыток входа в Claude. Повторите позже (HTTP 429).'
            }[code];
            reject(Error(reason || (this.received?'Claude Code не завершил вход. Проверьте соединение и повторите.':'Claude Code не смог начать вход. Проверьте Amnezia и повторите.')));
          }
        });
        proc.once('error',()=>reject(Error('Не удалось запустить Claude Code для входа.')));
        proc.stdin.on('error',()=>reject(Error('Claude Code закрыл сеанс входа.')));
        this.send=data=>{phase('Подтверждение получено. Claude Code завершает вход…');proc.stdin.end(JSON.stringify(data)+'\n');};
        let buffer='';
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data',chunk=>{
          if(this.auth || this.signal.aborted)return;
          buffer+=chunk;
          if(buffer.length>16384){reject(Error('Слишком длинный ответ Claude Code.'));return;}
          if(!buffer.includes('\n'))return;
          try{this.auth=authorize(JSON.parse(buffer.split('\n')[0]).authorize);}
          catch{reject(Error('Не удалось получить ссылку входа от Claude Code.'));return;}
          Promise.resolve().then(()=>open(this)).catch(()=>{if(!this.received)reject(Error('Не удалось открыть вход в браузере проекта через Amnezia.'));});
        });
      });
    }finally{
      this.send=null;
      this.closeWindow();
      if(proc.exitCode===null && proc.signalCode===null)proc.kill();
    }
  }
}

const protectedSessions=new WeakSet();
function guardCallbacks(session,active){
  if(protectedSessions.has(session))return;
  protectedSessions.add(session);
  session.webRequest.onBeforeRequest({urls:['http://*/*']},(details,answer)=>{
    const url=new URL(details.url);
    const host=url.hostname.replace(/\.$/,'');
    if(host!=='localhost' && host!=='[::1]' && !host.startsWith('127.')){answer({});return;}
    // Loopback belongs to the guest. Never send these requests to Windows or the upstream proxy.
    answer({cancel:true});
    const login=active();
    if(login?.win && !login.win.isDestroyed() && details.webContentsId===login.win.webContents.id &&
      details.method==='GET' && ['mainFrame','xhr'].includes(details.resourceType))login.receive(details.url);
  });
}
module.exports={ProjectLogin,guardCallbacks};
