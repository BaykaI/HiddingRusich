const {app,session,BrowserWindow}=require('electron');
const http=require('node:http'),assert=require('node:assert/strict');
const path=require('node:path');
const profiles=require(path.resolve('win-x64/resources/app/browser-profile.cjs'));
app.whenReady().then(async()=>{
  const server=http.createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end('<title>Profile check</title><body>'+req.headers['accept-language']+'</body>');
  });
  const timer=setTimeout(()=>{console.error('timeout');app.exit(1);},15000);const windows=[];
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const relay={port:server.address().port};
    const settings=[];
    for(const [code,zone] of [['NL','Europe/Amsterdam'],['JP','Asia/Tokyo']]){
      const geo=profiles.region('192.0.2.1',code,zone);
      const id=(code==='NL'?'01':'21').repeat(32);
      const pref=profiles.makeProfile(id,settings);settings.push(pref);
      const ses=session.fromPartition('test-browser-'+code);
      await profiles.configureSession(ses,geo,relay);
      const win=new BrowserWindow(profiles.windowOptions(ses,pref));windows.push(win);
      const device=profiles.device(id);await profiles.configurePage(win.webContents,geo,device);
      console.log('configured '+code);await win.loadURL('http://127.0.0.1:'+relay.port+'/');
      assert.equal(await win.webContents.executeJavaScript("localStorage.getItem('project')"),null);
      await win.webContents.executeJavaScript("localStorage.setItem('project',"+JSON.stringify(code)+")");
      const seen=await win.webContents.executeJavaScript("({lang:navigator.language,langList:navigator.languages,header:document.body.innerText,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,locale:Intl.DateTimeFormat().resolvedOptions().locale,width:innerWidth,height:innerHeight,font:getComputedStyle(document.body).fontFamily})");
      const worker=await win.webContents.executeJavaScript(`new Promise(resolve=>{
        const url=URL.createObjectURL(new Blob(["postMessage([navigator.language,Intl.DateTimeFormat().resolvedOptions().timeZone])"],{type:'text/javascript'}));
        const w=new Worker(url);w.onmessage=e=>{w.terminate();URL.revokeObjectURL(url);resolve(e.data);};
      })`);
      console.log(code,JSON.stringify(seen),'worker',worker);

      assert.deepEqual(worker,[geo.locale,geo.timeZone]);
      assert.deepEqual(await win.webContents.executeJavaScript('[screen.width,screen.height,navigator.hardwareConcurrency]'),[device.width,device.height,device.cores]);
      assert.equal(seen.lang,geo.locale);
      assert.equal(seen.langList[0],geo.locale);assert.equal(seen.locale,geo.locale);assert.equal(seen.zone,geo.timeZone);
      assert.ok(seen.header.startsWith(geo.locale));assert.ok(Math.abs(seen.width-pref.width)<=1);assert.equal(seen.font,pref.font);
    }
    assert.equal(await windows[0].webContents.executeJavaScript("Intl.DateTimeFormat().resolvedOptions().timeZone"),'Europe/Amsterdam');
    assert.deepEqual(profiles.makeProfile('01'.repeat(32),[]),settings[0]);
    assert.notEqual(settings[0].width+'/'+settings[0].height,settings[1].width+'/'+settings[1].height);
    console.log('PASS concurrent browser profiles, language header, locale, time zone, separate storage and stable dimensions');
    app.exit(0);
  }catch(e){console.error(e.message);app.exit(1);}finally{clearTimeout(timer);server.close();}
});
