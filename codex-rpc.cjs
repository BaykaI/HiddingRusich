// Codex app-server uses newline delimited JSON-RPC over the isolated guest's
// stdio. Client and server request IDs belong to separate namespaces.
const {spawn}=require('node:child_process');
const {version}=require('./package.json');
const maxLine=48*1024*1024;
async function connect(spec,{signal,onRequest,onNotification}={}){
  signal?.throwIfAborted();
  if(!spec?.isolated)throw Error('Для Codex нужна изолированная среда проекта.');
  const proc=spawn(spec.exe,[...(spec.prefixArgs || []),'app-server'],{
    cwd:spec.cwd,env:spec.env,windowsHide:true,stdio:['pipe','pipe','pipe']
  });
  const pending=new Map();
  let next=0,ended=false,resolveClosed,buffer='',killTimer;
  const closed=new Promise(resolve=>{resolveClosed=resolve;});
  function finish(error){
    if(ended)return;
    ended=true;
    signal?.removeEventListener('abort',abort);
    for(const entry of pending.values()){
      clearTimeout(entry.timer);
      entry.reject(error || Error('Сеанс Codex закрыт.'));
    }
    pending.clear();
    resolveClosed(error?{error}:{});
    proc.stdin.end();
    if(proc.exitCode===null && !proc.signalCode){
      killTimer=setTimeout(()=>proc.kill(),1200);
      killTimer.unref();
    }
  }
  const abort=()=>finish(signal.reason || Error('Задача остановлена.'));
  function send(message){
    if(ended)return;
    if(!proc.stdin.writable)return finish(Error('Codex закрыл канал ввода.'));
    try{proc.stdin.write(JSON.stringify(message)+'\n');}
    catch{finish(Error('Не удалось передать сообщение Codex.'));}
  }
  function request(method,params={},timeoutMs=30000){
    return new Promise((resolve,reject)=>{
      if(ended)return reject(Error('Сеанс Codex закрыт.'));
      const id=++next;
      const timer=setTimeout(()=>{
        pending.delete(id);
        reject(Error('Codex не ответил на запрос '+method+'.'));
      },timeoutMs);
      pending.set(id,{resolve,reject,timer});
      send({id,method,params});
    });
  }
  async function respond({id,method,params}){
    if(!onRequest)return send({id,error:{code:-32601,message:'Unsupported request'}});
    try{
      const result=await onRequest(method,params || {},id);
      if(result===undefined)return send({id,error:{code:-32601,message:'Unsupported request'}});
      send({id,result});
    }catch{send({id,error:{code:-32603,message:'Request declined by client'}});}
  }
  function receive(message){
    if(typeof message.method==='string'){
      if(message.id!==undefined)void respond(message);
      else onNotification?.(message.method,message.params || {});
      return;
    }
    const entry=pending.get(message.id);
    if(!entry)return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if(message.error){
      const error=Error(String(message.error.message || 'Ошибка Codex.').slice(0,2000));
      error.code=message.error.code;
      entry.reject(error);
    }else if('result' in message)entry.resolve(message.result);
    else entry.reject(Error('Неполный ответ Codex.'));
  }
  function consume(chunk){
    if(ended)return;
    buffer+=chunk;
    let end;
    while(!ended && (end=buffer.indexOf('\n'))!==-1){
      if(end>maxLine)return finish(Error('Слишком большое сообщение Codex.'));
      const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);
      if(!line)continue;
      try{receive(JSON.parse(line));}
      catch{return finish(Error('Не удалось обработать событие Codex.'));}
    }
    if(buffer.length>maxLine)finish(Error('Слишком большое сообщение Codex.'));
  }
  proc.stderr.resume(); // Diagnostics can contain credentials. Never forward raw stderr to chat.
  proc.stdin.on('error',()=>finish(Error('Codex закрыл канал ввода.')));
  proc.stdout.on('error',()=>finish(Error('Не удалось прочитать ответ Codex.')));
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data',consume);
  proc.stdout.once('end',()=>{
    if(buffer)consume('\n');
    finish(Error('Codex завершился до окончания запроса.'));
  });
  proc.once('error',()=>finish(Error('Не удалось запустить Codex. Проверьте установку в мастере.')));
  proc.once('close',()=>{finish(Error('Канал Codex закрылся.'));clearTimeout(killTimer);});
  signal?.addEventListener('abort',abort,{once:true});
  try{
    await request('initialize',{clientInfo:{name:'rusich',title:'Скрытный Русич',version},capabilities:{}});
    if(ended)throw Error('Codex завершился во время запуска.');
    send({method:'initialized',params:{}});
    return {request,close:()=>finish(),closed};
  }catch(error){finish(error);throw error;}
}
module.exports={connect};
