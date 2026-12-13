const {app,BrowserWindow,session}=require('electron');
const {vpnRelay}=require('../vpn.cjs');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
app.whenReady().then(async()=>{
  let relay,origin;
  try {
    let hits=0;
    origin=http.createServer((q,s)=>{hits++;s.end('direct');});
    await new Promise(r=>origin.listen(0,'127.0.0.1',r));
    relay=await vpnRelay();
    const ses=session.fromPartition('test-vpn');
    await ses.setProxy({mode:'fixed_servers',proxyRules:'http://127.0.0.1:'+relay.port,proxyBypassRules:'<-loopback>'});
    const win=new BrowserWindow({show:false,webPreferences:{session:ses,sandbox:true}});
    win.webContents.on('login',(e,details,auth,cb)=>{e.preventDefault();if(auth.isProxy && auth.host==='127.0.0.1' && Number(auth.port)===relay.port)cb('dock',relay.secret);else cb();});
    await win.loadURL('https://example.com');
    if(!(await win.webContents.executeJavaScript('document.title')).includes('Example'))throw Error('wrong page');
    await relay.close(); relay=null;
    await ses.closeAllConnections();
    const addr='http://127.0.0.1:'+origin.address().port+'/';
    let failed=false;
    try{await win.loadURL(addr);}catch{failed=true;}
    if(!failed || hits!==0)throw Error('direct fallback');
    const res=await fetch(addr);
    if(await res.text()!=='direct' || hits!==1)throw Error('direct control failed');
    console.log('VPN HTTPS OK, relay-down denied, outside control reachable');
    app.exit(0);
  }catch(e){console.error(e.message);app.exit(1);}
  finally{if(relay)await relay.close();origin?.close();}
});
