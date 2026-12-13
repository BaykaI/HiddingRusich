const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {sessionId}=require('./terminal-history.cjs');

const maxSessions=8, replayBytes=1024*1024;
const terminalMode=mode=>mode==='plan'?'plan':'default';
function cliSettings({model='',effort='',mode='default'}={}){
  if(typeof model!=='string' || (model && !/^[a-zA-Z0-9][a-zA-Z0-9.[\]_-]{0,100}$/.test(model)) ||
     !['','low','medium','high','xhigh','max'].includes(effort))
    throw Error('Проверьте модель и усилие терминала.');
  if(!['default','plan','acceptEdits'].includes(mode))throw Error('Проверьте режим терминала.');
  // An interactive shell must request its own permissions, even when resuming an existing chat.
  return ['--permission-mode',terminalMode(mode),...(model?['--model',model]:[]),...(effort?['--effort',effort]:[])];
}
class PanelTerminal{
  constructor(){this.sessions=new Map();}
  get size(){return this.sessions.size;}
  get active(){return this.sessions.values().next().value;}
  list(folder,replay=false){
    const rows=[];
    for(const t of this.sessions.values()){
      if(t.folder!==folder)continue;
      const row={...t.info};
      if(replay){row.output=Buffer.concat(t.chunks,t.bytes);row.sequence=t.sequence;}
      rows.push(row);
    }
    return rows;
  }
  find(folder,chatId,source){
    if(!source)return;
    return this.list(folder).find(t=>t.session===source || t.chatId===chatId && t.source===source);
  }
  async open(spec,panel,folder,resume,options={}){
    const {chatId,title,settings,provider='claude',otherTasks=0}=options;
    const id=randomUUID();
    let proc,info;
    try{
      const existing=this.find(folder,chatId,resume);
      if(existing){spec.dispose();return existing;}
      if(this.size+otherTasks>=maxSessions)throw Error('Одновременно можно запустить до 8 сеансов.');
      const args=[];
      // A chat may be resumed independently, so the interactive CLI must never write to its source.
      if(resume && !sessionId.test(resume))throw Error('Сеанс не найден.');
      if(provider==='codex'){
        if(!spec.isolated || spec.provider!=='codex')throw Error('Для терминала Codex нужна изолированная среда.');
        cliSettings(settings);
        const plan=settings?.mode==='plan';
        if(plan && !spec.readOnly)throw Error('Для режима плана нужна папка только для чтения.');
        args.push('--no-daemon','--ask-for-approval',plan?'never':'on-request','--sandbox','read-only');
        if(settings?.model)args.push('--model',settings.model);
        if(settings?.effort)args.push('-c','model_reasoning_effort='+JSON.stringify(settings.effort));
        if(resume)args.push('fork',resume);
      }else{
        if(spec.hasConnectors)args.push('--mcp-config','/opt/rusich-browser.json');
        if(resume)args.push('--resume',resume,'--fork-session');
        args.push('--session-id',id,...cliSettings(settings));
        args.push('--append-system-prompt','To request opening a CST project on Windows, run rusich-cst with its project-relative .cst path. The desktop asks for confirmation.');
      }
      const taken=new Set(this.list(folder).map(t=>t.title));
      let label=title || 'Терминал';
      for(let n=2;taken.has(label);n++)label=(title || 'Терминал')+' '+n;
      info={id,session:id,title:label,chatId,source:resume,time:Date.now(),model:settings?.model,effort:settings?.effort,mode:terminalMode(settings?.mode)};
      if(provider==='codex')info.provider=provider;
      proc=spawn(spec.exe,[...spec.prefixArgs,...args],{env:spec.env,cwd:spec.cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
    }catch(error){spec.dispose();throw error;}
    const publish=update=>{
      if(!this.sessions.has(id))return;
      if(update.data){
        term.chunks.push(update.data);term.bytes+=update.data.length;
        while(term.bytes>replayBytes)term.bytes-=term.chunks.shift().length;
      }
      term.sequence++;
      if(!panel.isDestroyed() && !panel.webContents.isDestroyed())
        panel.webContents.send('terminal-output',{id,sequence:term.sequence,...update});
    };
    const term={id,info,folder,proc,chunks:[],bytes:0,sequence:0,finish:code=>{
      if(!this.sessions.has(id))return;
      publish({ended:true,code});
      this.sessions.delete(id);
      spec.dispose();
    }};
    this.sessions.set(id,term);
    proc.stdout.on('data',data=>publish({data}));proc.stderr.on('data',data=>publish({data}));
    proc.stdin.on('error',()=>{});
    proc.on('error',()=>publish({data:Buffer.from('Не удалось запустить терминал.\r\n')}));
    proc.once('close',term.finish);
    return info;
  }
  write(folder,id,input){
    const t=this.sessions.get(id);
    if(!t || folder!==t.folder || !t.proc.stdin.writable)throw Error('Терминал закрыт.');
    if(typeof input.data==='string' && Buffer.byteLength(input.data)<=32768){
      // Resolve IPC only when the stream accepts the write, including the
      // case where the process exits between the writable check and flush.
      const line=JSON.stringify({data:Buffer.from(input.data).toString('base64')})+'\n';
      return new Promise((resolve,reject)=>{
        t.proc.stdin.write(line,error=>error?reject(Error('Терминал не принял сообщение.')):resolve());
      });
    }
    else if(Number.isInteger(input.cols) && Number.isInteger(input.rows))
      t.proc.stdin.write(JSON.stringify({cols:input.cols,rows:input.rows})+'\n');
    else throw Error('Некорректный ввод терминала.');
  }
  close(folder,id){
    for(const term of this.sessions.values()){
      if((folder && term.folder!==folder) || (id!==undefined && term.id!==id))continue;
      term.finish(null);
      term.proc.stdin.end();
      term.proc.kill();
    }
  }
}
module.exports={PanelTerminal,cliSettings};
