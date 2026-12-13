const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const root=path.resolve(__dirname,'../..'),feed=path.join(root,'releases');
const {stage,manifest}=require('../../releases.cjs');
const version=require('../../package.json').version;
const previous='0.19.6';
const opts={windowsHide:true,timeout:150000};
async function apply(install,settings){
  const app={getPath:()=>path.join(settings,'PM-Dock'),getVersion:()=>previous};
  const installed=path.join(install,'app-'+previous,'resources','app');
  const {WorkspaceServices}=require(path.join(installed,'workspace-services.cjs'));
  const service=new WorkspaceServices({app,folder:()=>null});
  service.executable=path.join(install,'app-'+previous,'Скрытный Русич.exe');
  await service.load();assert.ok(service.installed);assert.equal(service.dir,feed);
  assert.deepEqual(await service.check(),{version,available:true});await service.launchUpdate(false);
}
// Run the current updater against a disposable older installation. A separate
// updater instance must be able to install the signed cached copy after the
// feed goes offline. The no-integration marker also inhibits GUI restart.
async function applyCached(install,settings){
  const tmp=path.dirname(install);
  assert.equal(path.dirname(tmp),os.tmpdir());
  assert.ok(path.basename(tmp).startsWith('rusich-release-'));
  assert.equal(settings,path.join(tmp,'settings'));
  assert.ok((await fs.stat(path.join(install,'no-integration'))).isFile());
  const localFeed=path.join(tmp,'temporary-feed');
  await fs.mkdir(localFeed);
  for(const name of ['release.json','release.sig','Rusich-Setup-'+version+'-x64.exe']){
    await fs.copyFile(path.join(feed,name),path.join(localFeed,name));
  }
  const {WorkspaceServices}=require(path.join(root,'win-x64/resources/app/workspace-services.cjs'));
  let quit=false;
  async function load(){
    const app={getPath:()=>path.join(settings,'PM-Dock'),getVersion:()=>previous,quit:()=>{quit=true;}};
    const service=new WorkspaceServices({app,panel:()=>null,folder:()=>null,dialog:{showOpenDialog:async()=>({filePaths:[localFeed]})}});
    service.executable=path.join(install,'app-'+previous,'Скрытный Русич.exe');
    await service.load();
    assert.ok(service.installed);
    return service;
  }
  const first=await load();
  await first.action('release-folder');
  assert.deepEqual(await first.check(),{version,available:true});
  await fs.unlink(path.join(localFeed,'release.json'));
  await fs.unlink(path.join(localFeed,'Rusich-Setup-'+version+'-x64.exe'));
  const restarted=await load();
  assert.equal(restarted.ready?.version,version);
  await assert.rejects(restarted.check(),{code:'ENOENT'});
  assert.equal(restarted.ready?.version,version);
  await restarted.action('release-install');
  assert.ok(quit);
}
async function run(){
  if(process.argv[2]==='--apply-cached')return applyCached(process.argv[3],process.argv[4]);
  const offline=process.argv.includes('--offline');
  if(process.argv[2]==='--apply')return apply(process.argv[3],process.argv[4]);
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-release-'));
  const settings=path.join(tmp,'settings'),build=path.join(tmp,'Install'),appDir=path.join(build,'app-'+version);
  const pkg=path.join(feed,'Rusich-Setup-'+version+'-x64.exe');
  try{
    await fs.mkdir(settings,{recursive:true});
    const key=await fs.readFile(path.join(root,'release-public.pem'));
    assert.equal((await manifest(feed,key)).version,version);
    assert.deepEqual(await stage(feed,tmp,key,version),{version});
    const wrong=crypto.generateKeyPairSync('ed25519').publicKey;
    await assert.rejects(manifest(feed,wrong),/Подпись/);
    const testFeed=path.join(tmp,'bad');await fs.mkdir(testFeed);
    for(const f of ['release.json','release.sig'])await fs.copyFile(path.join(feed,f),path.join(testFeed,f));
    await fs.writeFile(path.join(testFeed,path.basename(pkg)),'truncated');
    await assert.rejects(stage(testFeed,tmp,key,'0.13.99'),/Размер/);
    const signing=crypto.generateKeyPairSync('ed25519'),file=path.basename(pkg);
    const fixture=Buffer.from(JSON.stringify({version,name:file,size:4,sha256:crypto.createHash('sha256').update('good').digest('hex')}));
    await fs.writeFile(path.join(testFeed,'release.json'),fixture);
    await fs.writeFile(path.join(testFeed,'release.sig'),crypto.sign(null,fixture,signing.privateKey));
    await fs.writeFile(path.join(testFeed,file),'evil');
    await assert.rejects(stage(testFeed,tmp,signing.publicKey,'0.13.99'),/сумма/);
    const previousDir=path.join(build,'app-'+previous);
    await execute(path.join(feed,'Rusich-Setup-'+previous+'-x64.exe'),['/S','/NOINTEGRATION','/D='+build],{...opts,windowsVerbatimArguments:true});
    assert.ok(await fs.stat(path.join(build,'no-integration')));
    assert.equal((await fs.readFile(path.join(build,'release-source.txt'),'utf16le')).replace(/^\uFEFF/,''),feed);
    const hash=require('../../releases.cjs').digest;
    const exe='Скрытный Русич.exe';
    assert.ok(await fs.stat(path.join(previousDir,exe)));
    await fs.mkdir(path.join(settings,'PM-Dock'),{recursive:true});
    await execute(path.join(previousDir,exe),['--smoke-test'],{...opts,env:{...process.env,RUSICH_TEST_APPDATA:settings}});
    await fs.writeFile(path.join(settings,'keep.txt'),'keep');
    await execute(process.execPath,[__filename,offline?'--apply-cached':'--apply',build,settings],opts);
    const limit=Date.now()+150000;
    while(true){
      if(await fs.stat(path.join(appDir,'rusich-package.id')).catch(()=>null))break;
      assert.ok(Date.now()<limit,'staged installer did not finish');await new Promise(r=>setTimeout(r,200));
    }
    const installedApp=path.join(appDir,'resources/app');
    assert.equal(await hash(path.join(appDir,exe)),await hash(path.join(root,'win-x64',exe)));
    const files=[];
    for(const dir of ['','native']){
      for(const entry of await fs.readdir(path.join(root,'win-x64/resources/app',dir),{withFileTypes:true})){
        if(entry.isFile())files.push(path.join(dir,entry.name));
      }
    }
    for(const f of [...files,'node_modules/gifenc/package.json','node_modules/gifenc/dist/gifenc.js'])
      assert.equal(await hash(path.join(installedApp,f)),await hash(path.join(root,f)),f);
    console.log('PASS package file comparison',files.length,'application/native files and GIF encoder');
    assert.equal(await fs.readFile(path.join(settings,'keep.txt'),'utf8'),'keep');
    const cache=path.join(settings,'PM-Dock','updates');
    const staged=path.join(cache,path.basename(pkg));
    assert.equal(await hash(staged),await hash(pkg));
    const adjacent=path.join(cache,'user-file.txt');
    await fs.writeFile(adjacent,'untouched');
    const launch=()=>execute(path.join(appDir,exe),['--smoke-test'],{...opts,env:{...process.env,RUSICH_TEST_APPDATA:settings}});
    await launch();
    // The setup process can hold a Windows file lock briefly at the end.
    if(await fs.stat(staged).catch(()=>null)){
      await new Promise(resolve=>setTimeout(resolve,1000));await launch();
    }
    assert.deepEqual(await fs.readdir(cache),['user-file.txt']);
    assert.equal(await fs.readFile(adjacent,'utf8'),'untouched');
    assert.ok((await fs.stat(pkg)).isFile());
    console.log('PASS installed application removed its cached installer and receipt, kept adjacent file and source');
    await execute(path.join(build,'uninstall.exe'),['/S','_?='+build],{...opts,windowsVerbatimArguments:true});
    assert.equal(await fs.stat(path.join(appDir,exe)).catch(()=>null),null);
    assert.equal(await fs.readFile(path.join(settings,'keep.txt'),'utf8'),'keep');
    console.log('PASS silent installation, local signed release, tamper rejection, staged update after exit, installed startup, uninstall and preserved data');
    if(offline)console.log('PASS new updater installed the signed package from cache after simulated restart and removal of the local source');
  }finally{
    if(path.dirname(tmp)===os.tmpdir() && path.basename(tmp).startsWith('rusich-release-'))await fs.rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
}
run().catch(e=>{console.error(e.stack);process.exitCode=1;});
