const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {webUrl}=require('./tab-navigation.cjs');
const browserProfile=require('./browser-profile.cjs');

const origins=new Set(['https://claude.ai','https://www.claude.ai']);
const route=/^\/(?:(?:public|code)\/)?(artifacts?|design|share)\/([A-Za-z0-9_-]+)\/?$/i;
function guestResultUrl(raw){
  try{
    const url=new URL(webUrl(raw));
    if(origins.has(url.origin) && route.test(url.pathname))return url.href;
  }catch{}
}
function sameResult(raw,expected){
  const url=guestResultUrl(raw);
  if(!url)return false;
  const [,kind,id]=route.exec(new URL(url).pathname);
  return id===expected[2] && kind.toLowerCase().replace(/s$/,'')===expected[1].toLowerCase().replace(/s$/,'');
}
function requiresLogin(raw){
  try{
    const url=new URL(raw);
    return origins.has(url.origin) && /^\/(?:login|signin|auth|oauth)(?:\/|$)/i.test(url.pathname);
  }catch{return false;}
}
function asset(raw){
  try{
    const url=new URL(webUrl(raw));
    return url.protocol==='https:' && !url.port && /(^|\.)(claude\.ai|claudeusercontent\.com)$/.test(url.hostname) &&
      !/^\/(?:login|signin|auth|oauth|chat)(?:\/|$)/i.test(url.pathname);
  }catch{return false;}
}
function childFrame(raw,expected){
  return sameResult(raw,expected) || (asset(raw) && !origins.has(new URL(raw).origin));
}
const lost='Проект или соединение Amnezia изменились. Откройте гостевой просмотр ещё раз.';
const unavailable='Гостевой просмотр недоступен. Проверьте ссылку и подключение к Amnezia.';
const login='Для просмотра этой ссылки Claude требует вход. Гостевой просмотр недоступен.';
async function openGuestResult({url,relay,geo,current,parent,backgroundTest=false}){
  const target=guestResultUrl(url);
  if(!target)throw Error('Для гостевого просмотра нужна ссылка на результат Claude.');
  const expected=route.exec(new URL(target).pathname);
  function active(){
    try{
      return !parent?.isDestroyed() && !relay.paused && !relay.signal?.aborted && Boolean(current());
    }catch{return false;}
  }
  if(!Number.isInteger(relay?.port) || relay.port<1 || relay.port>65535 || !relay.secret || !active())throw Error(lost);
  const {BrowserWindow,session}=require('electron');
  // Random nonpersistent partitions never share the user's Claude session or HTTP credentials.
  const guest=session.fromPartition('guest-result-'+randomUUID(),{cache:false});
  let win,reason='';
  try{
    await browserProfile.configureSession(guest,geo,relay);
    guest.setPermissionCheckHandler(()=>false);
    guest.setDevicePermissionHandler(()=>false);
    guest.on('will-download',event=>event.preventDefault());
    if(!active())throw Error(lost);
    win=new BrowserWindow({parent,show:false,skipTaskbar:backgroundTest,width:1100,height:780,autoHideMenuBar:true,
      icon:path.join(__dirname,'rusich.ico'),title:'Просмотр без входа · Claude · Скрытный Русич',
      webPreferences:{session:guest,sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,
        disableDialogs:true,devTools:false,webSecurity:true,allowRunningInsecureContent:false}});
    const wc=win.webContents;
    if(wc.session!==guest || guest.isPersistent())throw Error(unavailable);
    let rejectLoad,loaded=false;
    const interrupted=new Promise((_,reject)=>{rejectLoad=reject;});
    const close=()=>{if(!win.isDestroyed())win.destroy();};
    const stop=()=>{reason=lost;close();};
    const denied=raw=>{
      if(loaded)return;
      reason=requiresLogin(raw)?login:'Claude перенаправил на другую страницу. Гостевой просмотр остановлен.';
      rejectLoad();
    };
    const watch=setInterval(()=>{if(!active())stop();},500);
    watch.unref();
    parent?.once('closed',stop);
    relay.signal?.addEventListener('abort',stop,{once:true});
    win.once('closed',()=>{
      clearInterval(watch);
      parent?.removeListener('closed',stop);
      relay.signal?.removeEventListener('abort',stop);
      guest.webRequest.onBeforeRequest((_request,reply)=>reply({cancel:true}));
      Promise.allSettled([guest.closeAllConnections(),guest.clearAuthCache(),guest.clearStorageData()]);
      if(!loaded)rejectLoad();
    });
    win.on('page-title-updated',e=>e.preventDefault());
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('will-attach-webview',e=>e.preventDefault());
    wc.on('login',(e,_details,auth,callback)=>{
      e.preventDefault();
      if(active() && auth.isProxy && auth.host==='127.0.0.1' && Number(auth.port)===relay.port)callback('dock',relay.secret);
      else callback();
    });
    const navigate=(e,url)=>{
      const dest=e.url || url;
      const main=e.isMainFrame!==false;
      if(!active() || !(main?sameResult(dest,expected):childFrame(dest,expected))){
        e.preventDefault();
        if(main)denied(dest);
      }
    };
    for(const event of ['will-navigate','will-frame-navigate','will-redirect'])wc.on(event,navigate);
    wc.on('did-navigate-in-page',(_event,dest,main)=>{
      if(main && !sameResult(dest,expected)){denied(dest);close();}
    });
    guest.webRequest.onBeforeRequest((request,reply)=>{
      const main=request.resourceType==='mainFrame';
      const allowedUrl=main?sameResult:request.resourceType==='subFrame'?childFrame:asset;
      const allowed=active() && request.webContentsId===wc.id && ['GET','HEAD','OPTIONS'].includes(request.method) &&
        allowedUrl(request.url,expected);
      if(!allowed && main)denied(request.url);
      reply({cancel:!allowed});
    });
    const timer=setTimeout(()=>rejectLoad(),45000);
    try{
      await Promise.race([interrupted,(async()=>{
        await browserProfile.configurePage(wc,geo);
        await wc.debugger.sendCommand('Page.enable');
        await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog',{enabled:true});
        await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:
          "for(const k of ['showOpenFilePicker','showDirectoryPicker','showSaveFilePicker','RTCPeerConnection','webkitRTCPeerConnection'])Object.defineProperty(globalThis,k,{value:undefined,configurable:false});"});
        await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument',{worldName:'rusich-guest-files',source:
          "for(const name of ['drop','dragover','dragenter','paste'])window.addEventListener(name,e=>{if(Array.from((e.dataTransfer||e.clipboardData)?.types||[]).includes('Files')){e.preventDefault();e.stopImmediatePropagation();}},true);"});
        wc.debugger.once('detach',close);
        if(!active() || win.isDestroyed())throw Error(lost);
        await wc.loadURL(target);
      })()]);
    }finally{clearTimeout(timer);}
    if(!active() || win.isDestroyed() || !sameResult(wc.getURL(),expected))throw Error(lost);
    loaded=true;
    if(!backgroundTest && !parent?.rusichLock?.deferShow(win))win.show();
    return win;
  }catch{
    if(win && !win.isDestroyed())win.destroy();
    // Never echo a redirect, a signed URL, a proxy secret or a server's response body.
    throw Error(reason || (active()?unavailable:lost));
  }
}
module.exports={openGuestResult,guestResultUrl};
