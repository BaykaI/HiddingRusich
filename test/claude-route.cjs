// Compare the anonymous HTTPS probe and the browser on the same Amnezia relay.
// Run with Electron. No persisted profile, saved accounts, prompts or project files.
const {app,BrowserWindow,session}=require('electron');
const crypto=require('node:crypto');
const vpn=require('../vpn.cjs');
const browser=require('../browser-profile.cjs');
const {watch}=require('./claude-page.cjs');
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy','disable_non_proxied_udp');
async function check(){
  await app.whenReady();
  const relay=await vpn.vpnRelay();
  let win;
  try{
    const geo=await browser.lookup(relay);
    const id=crypto.randomBytes(32).toString('hex');
    const profile=session.fromPartition('claude-check-'+id);
    await browser.configureSession(profile,geo,relay);
    const outcome=watch(profile);
    const diagnosis=await vpn.checkServices(relay);
    console.log('Anonymous HTTPS via Amnezia',geo.code,diagnosis.note);
    win=new BrowserWindow(browser.windowOptions(profile,browser.makeProfile(id,[])));
    win.once('show',()=>app.exit(1));
    const wc=win.webContents;
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('login',(e,_details,auth,callback)=>{
      e.preventDefault();
      if(auth.isProxy && auth.host==='127.0.0.1' && Number(auth.port)===relay.port)callback('dock',relay.secret);
      else callback();
    });
    await browser.configurePage(wc,geo,browser.device(id));
    await wc.loadURL('https://claude.ai/');
    const doc=await outcome(wc);
    console.log('Anonymous browser',JSON.stringify(doc));
    if(doc.status!==200 || doc.challenge || doc.screen!=='sign-in')throw Error('Sign-in screen unavailable');
    console.log('PASS Claude browser sign-in page, same relay, no visible windows');
  }finally{
    await relay.close();
    if(win && !win.isDestroyed())win.destroy();
  }
}
check().then(()=>app.exit(0),()=>{console.log('FAIL browser route check');app.exit(1);});
