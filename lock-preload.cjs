const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('screenLock',{
  unlock:password=>ipcRenderer.invoke('screen-unlock',password),
  backdrop:fn=>{ipcRenderer.on('lock-background',(_event,value)=>fn(value));}
});
