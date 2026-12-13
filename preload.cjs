const {contextBridge,ipcRenderer} = require('electron');
window.addEventListener('DOMContentLoaded',()=>{
  document.getElementById('lock-app')?.addEventListener('click',()=>{
    ipcRenderer.invoke('dock','screen-lock').catch(()=>{});
  });
});
contextBridge.exposeInMainWorld('dock', (action,value) => ipcRenderer.invoke('dock',action,value));

contextBridge.exposeInMainWorld('onChatUpdate',callback=>{
  const listener=(_event,update)=>callback(update);
  ipcRenderer.on('chat-update',listener);
  return ()=>ipcRenderer.removeListener('chat-update',listener);
});

contextBridge.exposeInMainWorld('onRouteUpdate',callback=>{
  const listener=(_event,update)=>callback(update);
  ipcRenderer.on('route-update',listener);
  return ()=>ipcRenderer.removeListener('route-update',listener);
});

contextBridge.exposeInMainWorld('onCliProgress',fn=>{
  const listener=(_event,percent)=>fn(percent);
  ipcRenderer.on('cli-progress',listener);
  return ()=>ipcRenderer.removeListener('cli-progress',listener);
});

contextBridge.exposeInMainWorld('onLoginPhase',callback=>{
  const listener=(_event,phase)=>callback(phase);
  ipcRenderer.on('login-phase',listener);
  return ()=>ipcRenderer.removeListener('login-phase',listener);
});

contextBridge.exposeInMainWorld('onTerminalOutput',callback=>{
  const listener=(_event,data)=>callback(data);
  ipcRenderer.on('terminal-output',listener);
  return ()=>ipcRenderer.removeListener('terminal-output',listener);
});

contextBridge.exposeInMainWorld('onReleaseReady',callback=>{
  const listener=(_event,data)=>callback(data);
  ipcRenderer.on('release-ready',listener);
  return ()=>ipcRenderer.removeListener('release-ready',listener);
});
