const {historyState}=require('./tab-navigation.cjs');
const {BrowserWindow,WebContentsView}=require('electron');
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

const barHeight=82;
const chromeFile=path.join(__dirname,'browser-tabs.html');
const chromeURL=pathToFileURL(chromeFile).href;

class ProjectTab extends EventEmitter {
  constructor(webPreferences,url,webContents){
    super();
    this.tabId=randomUUID();
    this.view=new WebContentsView({webPreferences,...(webContents?{webContents}:{})});
    this.webContents=this.view.webContents;
    this.errors=[];
    this.webContents.on('did-start-navigation',event=>{
      if(event.isMainFrame && !event.isSameDocument)this.errors.length=0;
    });
    this.webContents.on('console-message',event=>{
      if(event.level!=='error')return;
      this.errors.push({message:event.message.slice(0,2000),line:event.lineNumber,
        source:event.sourceId.split(/[?#]/)[0].slice(0,512)});
      if(this.errors.length>50)this.errors.shift();
    });
    this.initialURL=url;
    this.loadingInitial=true;
    this.isProjectTab=true;
    this.lastSelected=0;
    this.webContents.once('destroyed',()=>this.emit('closed'));
  }
  isDestroyed(){return this.disposed || this.webContents.isDestroyed();}
  destroy(){
    if(this.isDestroyed())return;
    this.disposed=true;
    this.webContents.close({waitForBeforeUnload:false});
  }
  describe(active){
    const wc=this.webContents,url=wc.getURL();
    return {tabId:this.tabId,title:wc.getTitle().slice(0,512),url:/^https?:\/\//i.test(url)?url:this.initialURL,
      active,loading:this.loadingInitial || wc.isLoadingMainFrame(),...historyState(wc)};
  }
  close(){
    if(this.isDestroyed())return Promise.resolve();
    if(this.pendingClose)return this.pendingClose;
    const wc=this.webContents;
    this.pendingClose=new Promise((resolve,reject)=>{
      const cleanup=()=>{this.off('closed',closed);wc.off('will-prevent-unload',veto);};
      const closed=()=>{cleanup();resolve();};
      const veto=()=>{cleanup();reject(Error('Страница запросила остаться открытой. Проверьте несохранённые изменения.'));};
      this.once('closed',closed);wc.once('will-prevent-unload',veto);
      try{wc.close({waitForBeforeUnload:true});}catch(error){cleanup();reject(error);}
    }).finally(()=>{this.pendingClose=null;});
    return this.pendingClose;
  }
}

// A chat's selected page is independent of the page the user is watching.
// Claim a manual tab synchronously, before dispatching any browser command.
class ChatTabs {
  constructor(group,id,title){
    this.group=group;
    this.id=id;
    this.title=title;
  }
  available(tab){
    return !tab.isDestroyed() && !tab.manualOnly && ((!tab.chatId && !tab.busy) || tab.chatId===this.id);
  }
  get active(){
    const current=this.group.active;
    const selected=this.group.latest(tab=>tab.chatId===this.id && !tab.manualOnly);
    if(selected)return selected;
    if(current && this.available(current))return current;
    return null;
  }
  get watching(){
    return this.group.watching && this.group.active===this.active;
  }
  list(){
    const active=this.active;
    return [...this.group.tabs.values()].filter(tab=>this.available(tab)).map(tab=>tab.describe(tab===active));
  }
  info(id){
    const tab=this.group.tabs.get(id);
    if(tab && this.available(tab))return tab.describe(tab===this.active);
  }
  find(id){
    const tab=this.group.find(id);
    if(!this.available(tab) || this.group.chats.get(this.id)!==this)
      throw Error('Вкладка закреплена за другим диалогом. Выберите доступную вкладку.');
    if(!tab.chatId){
      tab.chatId=this.id;
      this.group.update();
    }
    return tab;
  }
  select(id){
    return this.group.selectForChat(this.find(id));
  }
}

class ProjectTabs {
  constructor(options,title,background,navigate){
    this.tabs=new Map();
    this.chats=new Map();
    this.active=null;
    this.sequence=0;
    this.drafting=false;
    this.accessHeight=0;
    this.background=background;
    this.title=title;
    this.window=new BrowserWindow({...options,height:options.height+barHeight,title,show:false,
      webPreferences:{partition:'rusich-tab-strip',preload:path.join(__dirname,'tabs-preload.cjs'),
        sandbox:true,contextIsolation:true,nodeIntegration:false}});
    const win=this.window,chrome=win.webContents;
    chrome.setWindowOpenHandler(()=>({action:'deny'}));
    chrome.on('will-navigate',e=>e.preventDefault());
    chrome.ipc.handle('tab-action',async(event,action,id,chatId)=>{
      if(event.senderFrame!==chrome.mainFrame || event.senderFrame.url!==chromeURL)throw Error('Источник запроса неизвестен.');
      if(action==='switch'){
        const tab=this.find(id);
        this.follow=tab.manualOnly?':manual':tab.chatId;
        this.select(id);
      }
      else if(action==='assign')this.assign(id,chatId);
      else if(action==='layout'){
        if(typeof id!=='boolean' || !Number.isInteger(chatId) || chatId<0 || chatId>300)
          throw Error('Некорректный размер панели вкладок.');
        this.setPanel(id,chatId);
      }
      else if(action==='close')await this.find(id).close();
      else if(action==='new')await navigate(action,id,this.owner(chatId));
      else if(['navigate','go_back','go_forward','reload'].includes(action))await navigate(action,id);
      else throw Error('Неизвестная команда.');
    });
    chrome.on('did-finish-load',()=>{this.setPanel(false,0);this.update();});
    win.on('resize',()=>{for(const tab of this.tabs.values())this.layout(tab);});
    win.on('close',event=>{
      if(!this.tabs.size)return;
      event.preventDefault();
      if(!this.closingWindow)this.closeWindow();
    });
    win.once('closed',()=>{for(const tab of this.tabs.values())tab.destroy();});
    this.ready=win.loadFile(chromeFile);
  }
  registerChats(rows){
    for(const {id,title} of rows){
      if(id && !this.chats.has(id))this.chats.set(id,new ChatTabs(this,id,title || 'Диалог '+(this.chats.size+1)));
    }
    this.update();
  }
  forChat(id,title){
    if(!id)return this;
    let chat=this.chats.get(id);
    if(!chat){
      chat=new ChatTabs(this,id,title || 'Диалог '+(this.chats.size+1));
      this.chats.set(id,chat);
      this.update();
    }else if(title && title!==chat.title){
      chat.title=title;
      this.update();
    }
    return chat;
  }
  // Ownership belongs to the conversation, independent of individual Claude runs.
  // Only trusted browser chrome can transfer a tab or make it unavailable to all chats.
  owner(id){
    if(id===':manual')return {manualOnly:true};
    if(!id)return {};
    const chat=this.chats.get(id);
    if(!chat)throw Error('Диалог недоступен в этом проекте.');
    return {chat};
  }
  assign(id,chatId){
    const tab=this.find(id);
    if(tab!==this.active)throw Error('Вкладка уже сменилась.');
    const {chat,manualOnly}=this.owner(chatId);
    if(tab.recording)throw Error('Сначала завершите запись GIF в этой вкладке.');
    if(tab.pendingClose || tab.busy || tab.loadingInitial)
      throw Error('Дождитесь окончания действия во вкладке.');
    tab.endChooser?.();
    tab.documentRevision=(tab.documentRevision || 0)+1;
    tab.chatId=chat?.id || null;
    tab.manualOnly=Boolean(manualOnly);
    this.follow=chatId || null;
    tab.lastSelected=++this.sequence;
    this.update();
  }
  latest(predicate){
    let selected=null;
    for(const tab of this.tabs.values()){
      if(!tab.isDestroyed() && predicate(tab) && (!selected || tab.lastSelected>selected.lastSelected))selected=tab;
    }
    return selected;
  }
  selectForChat(tab){
    if(!this.follow || this.follow===tab.chatId || !this.active || this.active===tab)return this.select(tab.tabId,false);
    tab.lastSelected=++this.sequence;
    tab.view.setVisible(false);
    this.update();
    return tab.describe(true);
  }
  async closeWindow(){
    this.closingWindow=true;
    try{
      const order=new Set([this.active,...this.tabs.values()]);
      for(const tab of order){
        if(!tab || tab.isDestroyed())continue;
        try{await tab.close();}
        catch(error){
          if(!tab.isDestroyed() && !this.window.isDestroyed()){
            this.select(tab.tabId,false);
            this.update(error.message);
          }
          break;
        }
      }
    }finally{this.closingWindow=false;}
  }
  setPanel(drafting,height){
    if(this.drafting===drafting && this.accessHeight===height)return;
    this.drafting=drafting;
    this.accessHeight=height;
    if(this.active && !this.active.isDestroyed()){
      this.layout(this.active);
      this.active.view.setVisible(!drafting);
    }
  }
  layout(tab){
    const [width,height]=this.window.getContentSize();
    // The guest is a native child above the HTML toolbar. Make room without
    // resizing its viewport or changing the coordinates of automated actions.
    tab.view.setBounds({x:0,y:barHeight+this.accessHeight,width,height:Math.max(1,height-barHeight)});
  }
  setRegion(geo){
    const region=geo.locale+'/'+geo.timeZone;
    if(this.region===region)return;
    this.region=region;
    this.update();
  }
  list(){
    return [...this.tabs.values()].filter(tab=>!tab.isDestroyed()).map(tab=>({
      ...tab.describe(tab===this.active),chatId:tab.chatId,manualOnly:tab.manualOnly,
      regionNotice:this.region && tab.browserRegion && tab.browserRegion!==this.region?
        'В этой вкладке остались прежние язык и часовой пояс ('+tab.browserRegion+'). Сохраните изменения. Новые вкладки используют '+this.region+'.':'',
      recording:Boolean(tab.recording),paused:tab.recording?.paused
    }));
  }
  find(id){
    const tab=this.tabs.get(id);
    if(!tab || tab.isDestroyed())throw Error('Вкладка закрыта или недоступна в этом проекте. Обновите список вкладок.');
    return tab;
  }
  update(notice){
    if(this.window.isDestroyed())return;
    const tabs=this.list();
    const current=tabs.find(tab=>tab.active);
    this.window.setTitle(current?.title?current.title+' · '+this.title:this.title);
    const chats=Array.from(this.chats.values(),({id,title})=>({id,title}));
    if(this.window.webContents.getURL()===chromeURL)this.window.webContents.send('project-tabs',tabs,notice,chats);
  }
  add(webPreferences,url,chatId,title,webContents,manualOnly=false){
    if(manualOnly)chatId=null;
    if(chatId)this.forChat(chatId,title);
    const prefs={...webPreferences,backgroundThrottling:false};
    if(this.background)prefs.offscreen=true;
    const tab=new ProjectTab(prefs,url,webContents);
    tab.chatId=chatId || null;
    tab.manualOnly=manualOnly;
    this.tabs.set(tab.tabId,tab);
    tab.on('recording',()=>this.update());
    this.window.contentView.addChildView(tab.view);
    this.layout(tab);
    tab.webContents.on('before-input-event',(event,input)=>{
      if(input.type==='keyDown' && input.control && !input.alt && input.key.toLowerCase()==='l'){
        event.preventDefault();this.window.webContents.focus();this.window.webContents.send('address-focus');
      }
    });
    tab.once('closed',()=>{
      this.tabs.delete(tab.tabId);
      if(this.window.isDestroyed())return;
      this.window.contentView.removeChildView(tab.view);
      if(this.active===tab){
        this.active=null;
        const next=this.latest(t=>t.chatId===tab.chatId && t.manualOnly===tab.manualOnly) || this.latest(()=>true);
        if(next){
          this.follow=next.manualOnly?':manual':next.chatId;
          this.select(next.tabId,false);
        }else this.follow=null;
      }
      if(!this.tabs.size && (!this.watching || this.closingWindow))this.window.destroy();else this.update();
    });
    for(const event of ['page-title-updated','did-start-loading','did-stop-loading','did-navigate-in-page']){
      tab.webContents.on(event,()=>this.update());
    }
    if(chatId)this.selectForChat(tab);
    else{
      this.follow=manualOnly?':manual':null;
      this.select(tab.tabId,false);
    }
    return tab;
  }
  show(chatId){
    this.watching=true;
    this.follow=chatId || (this.active?.manualOnly?':manual':null);
    const tab=chatId && this.latest(item=>item.chatId===chatId);
    if(tab)this.select(tab.tabId,false);
    if(this.background || this.window.isDestroyed() || this.locked?.())return;
    if(this.window.isMinimized())this.window.restore();
    this.window.show();
    this.window.focus();
    if(!this.drafting && !this.accessHeight)this.active?.webContents.focus();
  }
  activity(name,chatId){
    if(this.active?.manualOnly || (chatId && this.active?.chatId && chatId!==this.active.chatId))return;
    if(!this.window.isDestroyed())this.window.webContents.send('browser-activity',name);
  }
  select(id,foreground=true){
    const tab=this.find(id);
    if(this.active!==tab){
      if(this.active && !this.active.isDestroyed())this.active.view.setVisible(false);
      this.active=tab;
      this.layout(tab);
      tab.view.setVisible(!this.drafting);
    }
    tab.lastSelected=++this.sequence;
    if(foreground && !this.background && !this.locked?.()){
      if(this.window.isMinimized())this.window.restore();
      this.window.show();
      if(!this.drafting && !this.accessHeight)tab.webContents.focus();
    }
    this.update();
    return tab.describe(true);
  }
}

module.exports={ProjectTabs};
