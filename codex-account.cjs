// Account operations stay in the profile's Codex process. Only identity,
// model names, quotas and a short-lived device prompt cross into the UI.
const rpc=require('./codex-rpc.cjs');
const clean=value=>typeof value==='string'?value.trim().slice(0,160):'';
const knownEfforts=new Set(['low','medium','high','xhigh','max']);
async function catalog(client){
  const models=new Map();
  let cursor;
  for(let page=0;page<6;page++){
    const result=await client.request('model/list',{limit:100,includeHidden:false,...(cursor?{cursor}:{})},15000);
    if(!Array.isArray(result?.data))throw Error('Нет списка моделей Codex.');
    for(const entry of result.data){
      const value=entry?.model || entry?.id;
      if(entry?.hidden || typeof value!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9.[\]_-]{0,100}$/.test(value))continue;
      const item={value,name:clean(entry.displayName) || value};
      if(Array.isArray(entry.supportedReasoningEfforts))
        item.effort=[...new Set(entry.supportedReasoningEfforts.map(e=>e?.reasoningEffort).filter(e=>knownEfforts.has(e)))];
      models.set(value,item);
    }
    if(typeof result.nextCursor!=='string' || !result.nextCursor || result.nextCursor===cursor)break;
    cursor=result.nextCursor;
  }
  return [...models.values()];
}
function meters(data){
  const limits=data?.rateLimitsByLimitId?.codex || data?.rateLimits;
  const list=[];
  for(const window of [limits?.primary,limits?.secondary]){
    const used=window?.usedPercent,mins=window?.windowDurationMins;
    if(!Number.isFinite(used) || used<0 || used>100)continue;
    const label=!Number.isInteger(mins) || mins<=0?(window===limits.primary?'Основной лимит':'Дополнительный лимит'):
      mins===300?'5 часов':mins===10080?'7 дней':mins%1440===0?mins/1440+' дн.':mins%60===0?mins/60+' ч':mins+' мин';
    const reset=Number.isFinite(window.resetsAt) && window.resetsAt>0 && window.resetsAt<8640000000000?window.resetsAt*1000:null;
    list.push({label,remaining:Math.round((100-used)*10)/10,reset});
  }
  return list;
}
async function account(client){
  const result=await client.request('account/read',{refreshToken:false});
  if(result?.account===null)return {loggedIn:false,models:[]};
  const item=result?.account;
  if(!['chatgpt','apiKey','chatgptAuthTokens'].includes(item?.type))throw Error('Не удалось определить состояние входа в Codex.');
  const info={loggedIn:true,method:item.type,email:clean(item.email) || null,plan:clean(item.planType) || null,
    checkedAt:Date.now(),models:[],meters:[]};
  const [models,usage]=await Promise.allSettled([catalog(client),
    item.type==='apiKey'?null:client.request('account/rateLimits/read',{},18000)]);
  if(models.status==='fulfilled')info.models=models.value;
  info.meters=meters(usage.value);
  for(const entry of info.meters){
    if(entry.label==='5 часов')info.five=entry;
    if(entry.label==='7 дней')info.week=entry;
  }
  const notes=[];
  if(!info.meters.length)notes.push(item.type==='apiKey'?'Лимиты подписки недоступны для API.':'Не удалось получить лимиты Codex.');
  if(!info.models.length)notes.push('Список моделей пока недоступен.');
  if(notes.length)info.note=notes.join(' ');
  return info;
}
async function readAccount(spec,logout=false){
  const client=await rpc.connect(spec);
  try{
    if(logout)await client.request('account/logout',{});
    const result=await account(client);
    if(logout && result.loggedIn)throw Error('Codex не подтвердил выход.');
    return result;
  }finally{client.close();}
}
class DeviceLogin{
  constructor(folder,open,phase){
    this.folder=folder;this.open=open;this.phase=phase;
    this.abort=new AbortController();this.signal=this.abort.signal;
  }
  cancel(reason='Вход в Codex отменён.'){
    if(this.signal.aborted)return;
    if(this.client && this.loginId)this.client.request('account/login/cancel',{loginId:this.loginId},2000).catch(()=>{});
    this.abort.abort(Error(reason));
    this.cleanup();
  }
  cleanup(){
    this.code=null;this.url=null;
    this.client?.close();
    if(this.win && !this.win.isDestroyed())this.win.destroy();
    this.win=null;
  }
  async reopen(){
    if(!this.code || this.signal.aborted)throw Error('Код входа недоступен.');
    if(this.opening)return this.opening;
    const old=this.win;
    this.win=null;
    if(old && !old.isDestroyed())old.destroy();
    this.opening=this.open(this.url,this.signal).then(win=>{
      if(!this.code || this.signal.aborted){if(!win.isDestroyed())win.destroy();return;}
      this.win=win;
    }).finally(()=>{this.opening=null;});
    return this.opening;
  }
  async run(spec){
    let timer;
    try{
      const events=Promise.withResolvers(),early=[];
      const receive=(method,params)=>{
        if(method!=='account/login/completed')return;
        if(!this.loginId){if(early.length<8)early.push(params);return;}
        if(params.loginId===this.loginId)events.resolve(params);
      };
      this.client=await rpc.connect(spec,{signal:this.signal,onNotification:receive});
      const start=await this.client.request('account/login/start',{type:'chatgptDeviceCode'});
      if(start?.type!=='chatgptDeviceCode' || start.verificationUrl!=='https://auth.openai.com/codex/device' ||
         !clean(start.loginId) || typeof start.userCode!=='string' || !/^[a-z0-9-]{4,32}$/i.test(start.userCode))
        throw Error('Codex не предоставил действительный код входа ChatGPT.');
      this.loginId=start.loginId;this.code=start.userCode;this.url=start.verificationUrl;
      const show=note=>this.phase({phase:'codex-device',code:this.code,url:this.url,note});
      show('Введите код на странице входа ChatGPT. Не сообщайте его другим людям.');
      for(const params of early)receive('account/login/completed',params);
      timer=setTimeout(()=>this.cancel('Время входа в Codex истекло. Запросите новый код.'),15*60*1000);
      this.reopen().catch(()=>{if(this.code)show('Не удалось открыть страницу. Проверьте подключение и откройте её снова.');});
      const result=await Promise.race([events.promise,this.client.closed.then(({error})=>{throw error || Error('Вход в Codex прерван.');})]);
      this.signal.throwIfAborted();
      if(result.success!==true)throw Error('ChatGPT не подтвердил вход. Проверьте разрешение на вход по коду устройства и повторите.');
      this.loginId=null;this.code=null;
      if(this.win && !this.win.isDestroyed())this.win.destroy();
      this.win=null;
      const info=await account(this.client);
      if(!info.loggedIn)throw Error('Codex не подтвердил сохранение сеанса. Проверьте вход ещё раз.');
      return info;
    }finally{clearTimeout(timer);this.cleanup();}
  }
}
module.exports={DeviceLogin,readAccount,meters};
