const https = require('node:https');
const {isIP} = require('node:net');
const {HttpsProxyAgent} = require('https-proxy-agent');

function makeProfile(id, existing) {
  // Use real window geometry and installed Windows fonts; keep the choice across launches.
  const occupied = new Set(existing.map(p => p.width + '/' + p.height));
  const start = parseInt(id.slice(0,8),16);
  const fonts = ['Segoe UI','Arial','Calibri','Verdana'];
  for (let n=0;n<100*96;n++) {
    const slot=(start+n)%(100*96), width=1024+2*(slot%100), height=660+2*Math.floor(slot/100);
    if(!occupied.has(width+'/'+height)) return {width,height,font:fonts[parseInt(id.slice(8,10),16)%fonts.length]};
  }
  throw Error('Закончились свободные размеры окна для профилей.');
}

function jsonThroughRelay(url,relay) {
  const agent=new HttpsProxyAgent(relay.cliUrl);
  return new Promise((resolve,reject)=>{
    const timeout=AbortSignal.timeout(9000);
    const req=https.get(url,{agent,signal:relay.signal?AbortSignal.any([relay.signal,timeout]):timeout,headers:{Accept:'application/json','Cache-Control':'no-cache'}},res=>{
      if(res.statusCode!==200){res.resume();reject(Error('HTTP '+res.statusCode));return;}
      let body='';
      res.setEncoding('utf8');
      res.on('data',part=>{
        body+=part;
        if(body.length>65536)req.destroy(Error('Ответ слишком большой.'));
      });
      res.on('error',reject);
      res.on('end',()=>{try{resolve(JSON.parse(body));}catch(e){reject(e);}});
    });
    req.on('error',reject);
  }).finally(()=>agent.destroy());
}

function region(ip,code,zone) {
  if(!isIP(ip) || !/^[A-Z]{2}$/.test(code) || typeof zone!=='string' || !zone)throw Error('Неполные данные о регионе.');
  const timeZone=new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone;
  const likely=new Intl.Locale('und-'+code).maximize();
  if(likely.language==='und')throw Error('Не удалось определить язык региона.');
  const locale=new Intl.Locale(likely.language+'-'+code).toString();
  return {ip,code,timeZone,locale,country:new Intl.DisplayNames(['ru'],{type:'region'}).of(code),checkedAt:Date.now()};
}
async function lookup(relay,request=jsonThroughRelay) {
  try {
    const info=await request('https://ipwho.is/?fields=success,ip,country_code,timezone',relay);
    if(info.success===true)return region(info.ip,info.country_code,info.timezone?.id);
  }catch{}
  try {
    const info=await request('https://ipinfo.io/json',relay);
    return region(info.ip,info.country,info.timezone);
  }catch{}
  try{
    const info=await request('https://ipapi.co/json/',relay);
    return region(info.ip,info.country_code,info.timezone);
  }catch{
    throw Error('Три сервиса не подтвердили IP и часовой пояс через AmneziaVPN. Нажмите «Проверить соединение» для повтора.');
  }
}
function languages(locale) {
  return [...new Set([locale,new Intl.Locale(locale).language])].join(',');
}
async function configureSession(ses,geo,relay){
  await ses.setProxy({mode:'fixed_servers',proxyRules:'http://127.0.0.1:'+relay.port,proxyBypassRules:'<-loopback>'});
  ses.setUserAgent(ses.getUserAgent(),languages(geo.locale));
  ses.setPermissionRequestHandler((_contents,_permission,answer)=>answer(false));
}
function device(id){
  const screens=[[1440,900],[1600,900],[1920,1080],[1920,1200],[2560,1440]];
  const n=parseInt(id.slice(10,18),16),[width,height]=screens[n%screens.length];
  return {width,height,cores:[4,8,12,16][Math.floor(n/screens.length)%4]};
}
async function configurePage(contents,geo,deviceInfo,nativePopup=false) {
  if(!nativePopup && !contents.getURL())await contents.loadURL('about:blank');
  const debug=contents.debugger;
  if(!debug.isAttached())debug.attach('1.3');
  // A native child can share the opener's process. Chromium already applies that
  // project's locale and timezone there and rejects a second process-wide override.
  async function applyRegion(method,params){
    try{await debug.sendCommand(method,params);}
    catch(error){
      if(!nativePopup || !/another (?:locale|timezone|time zone) override is already in effect/i.test(error.message))throw error;
    }
  }
  await applyRegion('Emulation.setLocaleOverride',{locale:geo.locale});
  await applyRegion('Emulation.setTimezoneOverride',{timezoneId:geo.timeZone});
  if(deviceInfo){
    await debug.sendCommand('Emulation.setHardwareConcurrencyOverride',{hardwareConcurrency:deviceInfo.cores});
    await debug.sendCommand('Emulation.setDeviceMetricsOverride',{width:0,height:0,deviceScaleFactor:0,mobile:false,screenWidth:deviceInfo.width,screenHeight:deviceInfo.height});
  }
  const languageOverride={userAgent:contents.getUserAgent(),acceptLanguage:languages(geo.locale)};
  await debug.sendCommand('Emulation.setUserAgentOverride',languageOverride);
  const frames=contents.frameSessions=new Map();
  // Chromium creates workers in their own debugging targets, with separate language preferences.
  debug.on('message',async(_event,method,params)=>{
    if(method==='Target.detachedFromTarget'){
      for(const [id,session] of frames)if(session===params.sessionId)frames.delete(id);
      return;
    }
    if(method!=='Target.attachedToTarget')return;
    const target=params.sessionId;
    if(params.targetInfo.type==='iframe')frames.set(params.targetInfo.targetId,target);
    try{
      await debug.sendCommand('Emulation.setUserAgentOverride',languageOverride,target);
      if(deviceInfo)await debug.sendCommand('Emulation.setHardwareConcurrencyOverride',{hardwareConcurrency:deviceInfo.cores},target);
      await debug.sendCommand('Target.setAutoAttach',attach,target);
    }catch{
      // A target can disappear before Chromium delivers its attachment notification.
    }finally{
      await debug.sendCommand('Runtime.runIfWaitingForDebugger',{},target).catch(()=>{});
    }
  });
  const attach={autoAttach:true,waitForDebuggerOnStart:true,flatten:true};
  await debug.sendCommand('Target.setAutoAttach',attach);
}
function windowOptions(ses,profile) {
  return {width:profile.width,height:profile.height,useContentSize:true,show:false,autoHideMenuBar:true,
    webPreferences:{session:ses,sandbox:true,contextIsolation:true,nodeIntegration:false,
      defaultFontFamily:{sansSerif:profile.font,standard:profile.font}}};
}
module.exports={device,makeProfile,region,lookup,configureSession,configurePage,windowOptions};
