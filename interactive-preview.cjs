const path=require('node:path');
const crypto=require('node:crypto');
const {session,WebContentsView}=require('electron');
const files=require('./project-files.cjs');

const types={'.html':'text/html','.htm':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript',
  '.json':'application/json','.png':'image/png','.jpeg':'image/jpeg','.jpg':'image/jpeg','.webp':'image/webp',
  '.gif':'image/gif','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.otf':'font/otf'};
const {readAsset}=files;
class InteractivePreview {
  constructor(panel,current){
    this.panel=panel;this.current=current;
    this.session=session.fromPartition('rusich-local-previews',{cache:false});
    this.session.setPermissionRequestHandler((_wc,_name,reply)=>reply(false));
    this.session.setPermissionCheckHandler(()=>false);
    this.session.setDevicePermissionHandler(()=>false);
    this.session.on('will-download',event=>event.preventDefault());
    this.session.webRequest.onBeforeRequest((request,reply)=>{
      const local=this.active;
      const allowed=local && this.current()===local.folder && request.webContentsId===local.view.webContents.id &&
        (request.url.startsWith(local.origin+'/') || request.url.startsWith('data:image/'));
      reply({cancel:!allowed});
    });
    this.session.protocol.handle('https',request=>this.resource(request));
    this.ready=this.session.setProxy({mode:'fixed_servers',proxyRules:'http://127.0.0.1:9',proxyBypassRules:'<-loopback>'});
  }
  async resource(request){
    const item=this.active,url=new URL(request.url);
    if(!item || this.current()!==item.folder || url.origin!==item.origin || request.method!=='GET')return new Response(null,{status:403});
    try{
      const names=url.pathname.slice(1).split('/').map(decodeURIComponent);
      if(names.some(n=>!n || n==='.' || n==='..' || /[\\/:]/.test(n)))return new Response(null,{status:403});
      const rel=names.join('/'),type=types[path.extname(rel).toLowerCase()];
      if(!type || item.snapshot && rel!==item.rel)return new Response(null,{status:404});
      if(item.inflight>=12 || item.total>=128*1024*1024)return new Response(null,{status:429});
      item.inflight++;
      let data;
      try{data=rel===item.rel?item.html:await readAsset(item.root,files.relative(item.root,rel));}
      finally{item.inflight--;}
      if(this.active!==item || this.current()!==item.folder)return new Response(null,{status:410});
      item.total+=data.length;
      const origin=item.origin;
      const policy=["sandbox allow-scripts allow-forms","default-src 'none'","script-src 'unsafe-inline' "+origin,
        "style-src 'unsafe-inline' "+origin,"img-src data: "+origin,"font-src data: "+origin,"connect-src "+origin,
        "base-uri 'none'","frame-src 'none'","worker-src 'none'","form-action 'none'","frame-ancestors 'none'"].join('; ');
      return new Response(data,{headers:{'Content-Type':type+(/^(?:text\/|application\/json)/.test(type)?'; charset=utf-8':''),'Content-Security-Policy':policy,'Cache-Control':'no-store',
        'Access-Control-Allow-Origin':'*','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
    }catch{return new Response(null,{status:404});}
  }
  close(id){
    const item=this.active;
    if(!item || id && id!==item.id)return;
    this.active=null;
    if(!this.panel.isDestroyed())this.panel.contentView.removeChildView(item.view);
    if(!item.view.webContents.isDestroyed())item.view.webContents.close({waitForBeforeUnload:false});
  }
  place(id,rect){
    const item=this.active;
    if(!item || item.id!==id)return;
    if(!rect || this.current()!==item.folder){item.view.setVisible(false);return;}
    const zoom=this.panel.webContents.getZoomFactor(),[width,height]=this.panel.getContentSize();
    const [x,y,w,h]=['x','y','width','height'].map(k=>Math.round(Number(rect[k])*zoom));
    if(![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<1 || h<1 || x>=width || y>=height){item.view.setVisible(false);return;}
    item.view.setBounds({x,y,width:Math.min(w,width-x),height:Math.min(h,height-y)});
    item.view.setVisible(true);
  }
  async open(folder,profile,ref,id){
    if(typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id))throw Error('Закройте макет и повторите.');
    const snapshot=Boolean(ref.id);
    const saved=snapshot && files.storage(profile,ref);
    const root=snapshot?path.dirname(saved):folder;
    const rel=snapshot?ref.name:files.relative(root,ref.path);
    if(!/\.html?$/i.test(rel))throw Error('Выберите HTML-файл.');
    this.close();
    const view=new WebContentsView({webPreferences:{session:this.session,sandbox:true,nodeIntegration:false,contextIsolation:true,
      webSecurity:true,webviewTag:false,plugins:false,devTools:false,navigateOnDragDrop:false,disableDialogs:true,
      disableBlinkFeatures:'WebRTC,WebTransport,DirectSockets,FileSystemAccessLocal'}});
    const wc=view.webContents,origin='https://'+crypto.randomUUID()+'.invalid';
    const item={id,folder,root,rel,snapshot,origin,view,total:0,inflight:0};
    this.active=item;
    view.setVisible(false);this.panel.contentView.addChildView(view);
    const address=origin+'/'+rel.split('/').map(encodeURIComponent).join('/');
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const event of ['will-navigate','will-frame-navigate','will-redirect'])wc.on(event,e=>e.preventDefault());
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    try{
      await this.ready;
      item.html=await readAsset(root,rel);
      if(snapshot && crypto.createHash('sha256').update(item.html).digest('hex')!==ref.id)throw Error('Вложение изменилось.');
      if(this.active!==item || this.current()!==folder)throw Error('Проект изменился.');
      await wc.loadURL('about:blank');
      wc.debugger.attach('1.3');
      await wc.debugger.sendCommand('Page.enable');
      await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog',{enabled:true});
      await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:
        "for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','showOpenFilePicker','showDirectoryPicker','showSaveFilePicker'])Object.defineProperty(globalThis,k,{value:undefined,configurable:false});"});
      await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument',{worldName:'rusich-preview-input',source:
        "for(const name of ['drop','dragover','dragenter','paste'])window.addEventListener(name,e=>{if(Array.from((e.dataTransfer||e.clipboardData)?.types||[]).includes('Files')){e.preventDefault();e.stopImmediatePropagation();}},true);"});
      wc.debugger.once('detach',()=>{if(this.active===item)this.close(id);});
      await wc.loadURL(address);
    }catch(error){this.close(id);throw Error('Не удалось запустить локальный макет. '+error.message);}
  }
}
module.exports={InteractivePreview};
