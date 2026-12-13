// An opaque native child shields the whole client area, including embedded
// WebContentsViews. The panel and running tasks stay alive behind it.
const {app, BrowserWindow, WebContentsView, ipcMain, webContents}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {createHash,timingSafeEqual}=require('node:crypto');
const expected=Buffer.from('91ed7f70b4878246077a9d8f58e1f9d9ece6295a6330ce5fa78abc6d4bf2aee5','hex');
const url=pathToFileURL(path.join(__dirname,'lock.html')).href;
const shortcut=input=>input.type==='keyDown' && input.control && input.shift && !input.alt &&
  !input.meta && (input.code==='KeyL' || input.key?.toLowerCase()==='l');
class ScreenLock{
  constructor(panel,{backgroundTest=false}={}){
    this.panel=panel;
    this.background=backgroundTest;
    this.file=path.join(app.getPath('userData'),'screen.locked');
    this.hidden=new Set();
    this.failed=0;
    this.next=0;
    this.locked=false;
    const intercept=wc=>wc.on('before-input-event',(event,key)=>{
      if(shortcut(key)){
        event.preventDefault();
        if(!key.isAutoRepeat)this.lock();
      }else if(this.locked && wc!==this.view?.webContents)event.preventDefault();
      else if(this.locked && (key.key==='F12' || key.key==='F5' || (key.control && ['KeyR','KeyU','KeyP'].includes(key.code))))event.preventDefault();
    });
    this.onContents=(_,wc)=>intercept(wc);
    webContents.getAllWebContents().forEach(intercept);
    app.on('web-contents-created',this.onContents);
    this.onWindow=(_,win)=>{
      if(win===panel)return;
      win.on('show',()=>{if(this.deferShow(win))win.hide();});
      win.once('closed',()=>this.hidden.delete(win));
    };
    app.on('browser-window-created',this.onWindow);
    for(const win of BrowserWindow.getAllWindows())this.onWindow(null,win);
    for(const event of ['resize','resized','enter-full-screen','leave-full-screen','maximize','unmaximize','restore'])
      panel.on(event,()=>this.resize());
    panel.on('focus',()=>this.focus());
    panel.webContents.on('did-finish-load',()=>{if(this.locked)this.focus();});
    panel.on('closed',()=>this.dispose());
    ipcMain.handle('screen-unlock',(e,password)=>{
      if(!this.locked || e.sender!==this.view?.webContents || e.senderFrame!==e.sender.mainFrame || e.senderFrame.url!==url)
        throw Error('Недоступно.');
      return this.unlock(password);
    });
    if(fs.existsSync(this.file))this.lock(true);
  }
  deferShow(win){
    if(!this.locked || !win || win===this.panel || win.isDestroyed())return false;
    this.hidden.add(win);
    return true;
  }
  resize(){
    if(!this.view || this.panel.isDestroyed())return;
    const [width,height]=this.panel.getContentSize();
    this.view.setBounds({x:0,y:0,width,height});
  }
  focus(){
    const wc=this.view?.webContents;
    if(this.locked && wc && !wc.isDestroyed())wc.focus();
  }
  lock(restoring=false){
    if(this.locked){this.focus();return;}
    if(this.panel.isDestroyed())return;
    this.locked=true;
    const panel=this.panel;
    // Keep only a tiny palette of the window in memory. Never send the
    // original full-resolution screen or chat text to the lock renderer.
    const backdrop=restoring?null:panel.webContents.capturePage().then(image=>
      image.isEmpty()?null:image.resize({width:30,height:19,quality:'best'}).toDataURL()).catch(()=>null);
    try{fs.writeFileSync(this.file,'1',{mode:0o600});this.persisted=true;}
    catch{this.persisted=false;}
    for(const win of BrowserWindow.getAllWindows()){
      if(win===panel || win.isDestroyed())continue;
      if(win.isVisible() || win.isMinimized()){this.hidden.add(win);win.hide();}
    }
    for(const wc of webContents.getAllWebContents())if(!wc.isDestroyed() && wc.isDevToolsOpened())wc.closeDevTools();
    this.menuVisible=panel.isMenuBarVisible();
    panel.setMenuBarVisibility(false);
    panel.webContents.setIgnoreMenuShortcuts(true);
    this.create(backdrop);
    if(!this.background){
      if(panel.isMinimized())panel.restore();
      panel.show();panel.focus();this.focus();
    }
  }
  create(backdrop){
    const panel=this.panel;
    const view=new WebContentsView({webPreferences:{
      preload:path.join(__dirname,'lock-preload.cjs'),sandbox:true,contextIsolation:true,
      nodeIntegration:false,devTools:false,disableDialogs:true,navigateOnDragDrop:false,backgroundThrottling:false,
      partition:'rusich-screen-lock'
    }});
    this.view=view;
    view.setBackgroundColor('#482018');
    panel.contentView.addChildView(view);this.resize();
    const wc=view.webContents;
    wc.setIgnoreMenuShortcuts(true);
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('will-navigate',e=>e.preventDefault());
    wc.on('render-process-gone',()=>{
      if(this.view===view && this.locked && !panel.isDestroyed())wc.loadURL(url).catch(()=>{});
    });
    wc.on('did-finish-load',async()=>{
      this.focus();
      const colors=await backdrop;
      if(!wc.isDestroyed() && this.view===view)wc.send('lock-background',{colors,persisted:this.persisted});
    });
    wc.loadURL(url).catch(()=>{});
    this.focus();
  }
  unlock(password){
    const now=Date.now();
    if(now<this.next)return {error:'Подождите несколько секунд и повторите.'};
    if(typeof password!=='string' || password.length>128 ||
      !timingSafeEqual(expected,createHash('sha256').update(password).digest())){
      if(++this.failed%5===0)this.next=now+5000;
      return {error:'Неверный пароль'};
    }
    try{fs.unlinkSync(this.file);}
    catch(e){if(e.code!=='ENOENT')return {error:'Не удалось снять блокировку. Проверьте права на папку настроек.'};}
    this.failed=0;this.next=0;
    this.locked=false;
    const view=this.view;
    this.view=null;
    this.panel.contentView.removeChildView(view);
    this.panel.webContents.setIgnoreMenuShortcuts(false);
    this.panel.setMenuBarVisibility(this.menuVisible);
    for(const win of this.hidden)if(!this.background && !win.isDestroyed())win.showInactive();
    this.hidden.clear();
    if(!this.background)this.panel.focus();
    this.panel.webContents.focus();
    setImmediate(()=>{if(!view.webContents.isDestroyed())view.webContents.close({waitForBeforeUnload:false});});
    return {ok:true};
  }
  dispose(){
    app.off('browser-window-created',this.onWindow);
    app.off('web-contents-created',this.onContents);
    ipcMain.removeHandler('screen-unlock');
    if(this.locked)for(const win of BrowserWindow.getAllWindows())if(win!==this.panel && !win.isDestroyed())win.destroy();
    if(this.view && !this.view.webContents.isDestroyed())this.view.webContents.close({waitForBeforeUnload:false});
    this.view=null;this.hidden.clear();
  }
}
module.exports={ScreenLock};
