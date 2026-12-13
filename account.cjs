const {spawn,execFile} = require('node:child_process');
const execute = require('node:util').promisify(execFile);
const {randomUUID} = require('node:crypto');

function meter(source){
  if(typeof source?.utilization!=='number' || !Number.isFinite(source.utilization) ||
    source.utilization<0 || source.utilization>100)return null;
  const value=source.utilization===100?100:(source.utilization_precise??source.utilization);
  if(!Number.isFinite(value)||value<0||value>100)return null;
  const reset=typeof source.resets_at==='string'?Date.parse(source.resets_at):null;
  return {remaining:Math.round((100-value)*10)/10,reset:Number.isFinite(reset)?reset:null};
}
function modelList(items){
  if(!Array.isArray(items))return [];
  return items.filter(item=>typeof item?.value==='string' && item.value.length<=100).map(item=>({
    value:item.value,
    name:typeof item.displayName==='string' && item.displayName?item.displayName.slice(0,100):item.value,
    ...(Array.isArray(item.supportedEffortLevels)?{effort:item.supportedEffortLevels.filter(level=>['low','medium','high','xhigh','max'].includes(level))}:{})
  }));
}
// A control request is enough; never submit a model prompt merely to refresh a meter.
function usage(spec,limits=true,onModels){
  const args=[...(spec.prefixArgs||[]),'-p','--verbose','--input-format','stream-json','--output-format','stream-json',
    '--no-session-persistence','--strict-mcp-config','--setting-sources',''];
  return new Promise((resolve,reject)=>{
    const proc=spawn(spec.exe,args,{env:spec.env,cwd:spec.cwd,windowsHide:true,stdio:['pipe','pipe','ignore']});
    const id=randomUUID(),init=randomUUID();let buf='',done=false,identity,models;
    const finish=(err,data)=>{
      if(done)return;done=true;clearTimeout(timer);proc.stdin.end();proc.kill();
      if(err)reject(err);else resolve(data);
    };
    const timer=setTimeout(()=>finish(Error('Claude Code не ответил на запрос лимитов.')),20000);
    proc.on('error',()=>finish(Error('Не удалось запустить Claude Code.')));
    proc.on('close',()=>finish(Error('Версия CLI не вернула лимиты.')));
    proc.stdin.on('error',()=>{});
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data',chunk=>{
      if(done)return;
      buf+=chunk;
      if(buf.length>2*1024*1024){finish(Error('Слишком большой ответ CLI.'));return;}
      let end;
      while((end=buf.indexOf('\n'))!==-1){
        const line=buf.slice(0,end);buf=buf.slice(end+1);
        let m;try{m=JSON.parse(line);}catch{continue;}
        if(m?.type!=='control_response')continue;
        if(m.response?.request_id===init && !models){
          if(m.response.subtype!=='success'){finish(Error('CLI не поддерживает проверку лимитов.'));return;}
          identity=m.response.response?.account;
          // A missing model list is valid for older CLI versions. A malformed one must not discard usable limits.
          const items=m.response.response?.models;
          models=modelList(items);
          onModels?.(models,items!==undefined && !Array.isArray(items));
          if(!limits){finish(null,{identity,models});return;}
          proc.stdin.write(JSON.stringify({type:'control_request',request_id:id,request:{subtype:'get_usage',skip_behaviors:true}})+'\n');
          continue;
        }
        if(m.response?.request_id!==id)continue;
        if(m.response.subtype!=='success')finish(Error('Эта версия CLI не предоставила лимиты.'));
        else finish(null,{...m.response.response,identity,models});
        return;
      }
    });
    proc.stdin.write(JSON.stringify({type:'control_request',request_id:init,request:{subtype:'initialize'}})+'\n');
  });
}
async function readAccount(spec,onIdentity){
  let raw;
  try{
    raw=(await execute(spec.exe,[...(spec.prefixArgs||[]),'auth','status'],{env:spec.env,cwd:spec.cwd,windowsHide:true,timeout:20000,maxBuffer:120000})).stdout;
  }catch(e){if(e.code===1 && e.stdout)raw=e.stdout;else throw Error('Не удалось проверить вход через Claude Code.');}
  let info;try{info=JSON.parse(raw);}catch{throw Error('Версия CLI не вернула статус аккаунта в JSON.');}
  if(typeof info?.loggedIn!=='boolean')throw Error('Неизвестный ответ Claude Code.');
  if(!info.loggedIn)return {loggedIn:false};
  const account={loggedIn:true,email:typeof info.email==='string'?info.email:null,
    method:info.authMethod,plan:typeof info.subscriptionType==='string'?info.subscriptionType:null,checkedAt:Date.now()};
  const limits=['claude.ai','oauth_token'].includes(account.method);
  onIdentity?.({...account,note:limits?'Загружаем лимиты…':'Проверяем доступные модели…'});
  try{
    const u=await usage(spec,limits,(models,malformed)=>{
      account.models=models;
      if(malformed)account.note='Не удалось прочитать список моделей Claude Code.';
    });
    if(!limits){account.note||='Для этого способа входа лимиты подписки недоступны.';return account;}
    if(typeof u?.subscription_type==='string' && u.subscription_type)account.plan=u.subscription_type;
    if(!account.email && typeof u?.identity?.email==='string')account.email=u.identity.email;
    account.models=u.models;
    account.five=meter(u?.rate_limits?.five_hour);
    account.week=meter(u?.rate_limits?.seven_day);
    if(!account.five && !account.week)account.note='Сервис не предоставил данные о лимитах.';
  }catch(e){account.note=e.message;}
  return account;
}
module.exports={readAccount,meter,usage};
