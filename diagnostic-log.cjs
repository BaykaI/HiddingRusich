const fs=require('node:fs/promises');
const path=require('node:path');
const {atomic}=require('./config-store.cjs');

const limit=150;
// This list is also the boundary for data read from a previous installation.
// In particular, do not log arbitrary IPC method names, arguments or output.
const actions=new Set([
  'project','project-create','recent','relocate-profile','cli','wizard-done','discover-cli','install-cli',
  'recovery-folder','recovery-retry','recovery-reset',
  'environment-check','environment-wsl','environment-prepare','install-engine','engine-check','engine-rollback',
  'login','logout','cancel-login','login-confirm','login-reopen','login-copy','account',
  'proxy','network','region','tunnel-lost','tunnel-restored','login-tunnel-lost','login-reconnect',
  'firewall-check','firewall-repair','connector-add','connector-remove','connector-probe',
  'release-folder','release-auto','release-github','release-check','release-install','update-source','update',
  'chat','design','watch-browser','browser-link','guest-result','send','follow-up','stop','permission','configure-task',
  'terminal','terminal-open','terminal-close','import-session','terminal-transcript',
  'open-document','open-cst','explorer','create-entry','attach-project','choose-attachments','design-import',
  'interactive-open','preview','files','history','rename-chat','forget-approvals','diagnostics'
]);
const quiet=new Set(['account','region','release-check','files','preview','history','environment-check','engine-check']);
const outcomes=new Set(['ok','error','adapter-lost','proxy-lost','helper-signal','helper-eof','helper-exit',
  'verified','stale','timeout','cancelled','unavailable']);
const categories=new Set(['network','timeout','auth','access','storage','environment','cancelled','unknown']);

function classify(error){
  // Match locally against known error families. Never store the input text,
  // even when a third-party library puts a URL or credentials in its code.
  try{
    const message=typeof error?.message==='string'?error.message.slice(0,1000):'';
    const code=typeof error?.code==='string'?error.code:'';
    if(error?.name==='AbortError' || /^(ABORT_ERR|ECANCELED)$/.test(code) || /отмен[её]н/i.test(message))return 'cancelled';
    if(error?.name==='TimeoutError' || code==='ETIMEDOUT' || /timeout|timed out|истекло время|не ответил/i.test(message))return 'timeout';
    if(/^(EACCES|EPERM|EROFS)$/.test(code) || /нет доступа|отказано в доступе/i.test(message))return 'access';
    if(/^(ENOENT|ENOSPC|EDQUOT|EIO|ENOTDIR|EBUSY|EEXIST)$/.test(code) || /не удалось (?:записать|прочитать|сохранить)/i.test(message))return 'storage';
    if(/^(ECONN\w+|ENET\w+|EHOST\w+|ENOTFOUND|EAI_AGAIN|ERR_TLS_\w+)$/.test(code) || /Amnezia|прокси|маршрут|туннель|соединени|DNS|TLS/i.test(message))return 'network';
    if([401,403].includes(error?.statusCode) || /\b(?:401|403|OAuth)\b|авторизаци|войдите|вход[ауе]?\s/i.test(message))return 'auth';
    if(/WSL|Ubuntu|bubblewrap|изоляци|мастер[ае] настройки/i.test(message))return 'environment';
  }catch{}
  return 'unknown';
}
function allowed(action,outcome){
  return actions.has(action) && outcomes.has(outcome) && !(outcome==='ok' && quiet.has(action));
}
function clean(row){
  if(!row || !allowed(row.action,row.outcome))return;
  const {time,action,outcome,category}=row;
  if(typeof time!=='string' || time.length!==24 || !Number.isFinite(Date.parse(time)) ||
     new Date(time).toISOString()!==time)return;
  const event={time,action,outcome};
  if(outcome==='error')event.category=categories.has(category)?category:'unknown';
  return event;
}

class DiagnosticLog{
  constructor(dir){
    this.file=path.join(dir,'diagnostics.json');
    this.rows=[];
  }
  get events(){return this.rows.map(event=>({...event}));}
  load(){return this.loading??=this.read();}
  async read(){
    let raw,rows=[];
    try{
      if((await fs.stat(this.file)).size<=65536){
        raw=await fs.readFile(this.file,'utf8');
        const saved=JSON.parse(raw);
        if(Array.isArray(saved))rows=saved.slice(-limit).map(clean).filter(Boolean);
      }
    }catch(error){
      if(error.code==='ENOENT')return;
      if(!(error instanceof SyntaxError)){this.failed=true;return;}
    }
    this.rows=rows.concat(this.rows).slice(-limit);
    if(raw!==JSON.stringify(this.rows))this.schedule();
  }
  record(action,outcome,error){
    if(!allowed(action,outcome))return;
    const event={time:new Date().toISOString(),action,outcome};
    if(outcome==='error')event.category=classify(error);
    this.rows.push(event);
    if(this.rows.length>limit)this.rows.shift();
    this.schedule();
  }
  schedule(){
    // At most one atomic replacement in flight. Coalesce bursts while a
    // write is pending, including events that arrive during startup.
    this.dirty=true;
    if(this.writing)return;
    this.writing=this.load().then(async()=>{
      while(this.dirty){
        this.dirty=false;
        try{await atomic(this.file,JSON.stringify(this.rows));this.failed=false;}
        catch{this.failed=true;}
      }
      this.writing=null;
    });
  }
  async flush(){
    await this.load();
    while(this.writing)await this.writing;
    return !this.failed;
  }
}
module.exports={DiagnosticLog};
