const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('projectTabs',{
  select:id=>ipcRenderer.invoke('tab-action','switch',id),
  close:id=>ipcRenderer.invoke('tab-action','close',id),
  assign:(id,chatId)=>ipcRenderer.invoke('tab-action','assign',id,chatId),
  layout:(draft,height)=>ipcRenderer.invoke('tab-action','layout',draft,height),
  navigate:(action,url,owner)=>ipcRenderer.invoke('tab-action',action,url,owner),
  onAddressFocus:fn=>ipcRenderer.on('address-focus',fn),
  onActivity:fn=>ipcRenderer.on('browser-activity',(_,name)=>fn(name)),
  onChange:fn=>{ipcRenderer.on('project-tabs',(_,tabs,notice,chats)=>fn(tabs,notice,chats));}
});
