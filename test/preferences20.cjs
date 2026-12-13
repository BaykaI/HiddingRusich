// Local configuration, recovery and update-source routing. No external traffic.
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {ConfigStore}=require('../config-store.cjs');
const {WorkspaceServices}=require('../workspace-services.cjs');
const releases=require('../releases.cjs');
async function checkbox(){
  const toggle={dataset:{}},note={};
  const view={state:{installed:true},document:{getElementById:()=>({options:[]})},
    el:name=>name==='release-auto'?toggle:note,
    window:{dock:async()=>{throw Error('Disk full');}}};
  require('node:vm').runInNewContext(await fs.readFile(path.join(__dirname,'../workspace-panel.js'),'utf8'),view);
  for(const enabled of [true,false]){
    view.state.auto=!enabled;toggle.checked=enabled;
    const request=view.perform('release-auto',{enabled});
    assert.equal(toggle.disabled,true);
    await request;
    assert.equal(toggle.disabled,false);
    assert.equal(toggle.checked,!enabled);
    assert.match(note.textContent,/не сохранено/);
  }
  console.log('PASS settings UI disables pending switch and restores both auto checkbox states on disk failure');
}
async function preferences(dir){
  const name='settings.json',data=new ConfigStore(dir,name);
  const p=path.join(dir,'Работа');
  const first={project:p,recent:[p],profilePaths:{[p.toLowerCase()]:'a'.repeat(64)}};
  assert.deepEqual(await data.load(),{});
  await data.save(first);
  await data.save({...first,recent:[p,'Old']});
  assert.deepEqual(JSON.parse(await fs.readFile(data.backup)),first);
  const broken=Buffer.from([123,0xff,0x80,0x22,10]);
  await fs.writeFile(data.file,broken);
  await assert.rejects(data.save({}),/повреждены/);
  assert.deepEqual(await fs.readFile(data.file),broken);
  assert.deepEqual(await data.load(),first);
  assert.ok(data.problem.restored);
  const archive=(await fs.readdir(dir)).find(name=>name.startsWith('settings.json.damaged-'));
  assert.deepEqual(await fs.readFile(path.join(dir,archive)),broken);
  await fs.writeFile(data.backup,'{}!');
  await fs.writeFile(data.file,'{"profilePaths":{"bad":"."}}');
  assert.deepEqual(await data.load(),{});
  assert.ok(data.problem.blocked);
  await assert.rejects(data.save(first),/восстановите/);
  await fs.writeFile(data.file,JSON.stringify(first));
  await data.reset(); // User repaired the file while the prompt was open.
  assert.deepEqual(await data.load(),first);
  await Promise.all([data.save(first),data.save({...first,wizardDone:true})]);
  assert.equal((await data.load()).wizardDone,true);
  const intact=await fs.readFile(data.backup);
  await fs.unlink(data.file);
  const reboot=new ConfigStore(dir,name);
  assert.deepEqual(await reboot.load(),first);
  assert.ok(reboot.problem.restored && reboot.problem.missing);
  assert.deepEqual(await fs.readFile(reboot.file),intact);
  // Loss between startup and save must not overwrite the last good backup.
  await fs.unlink(data.file);
  await reboot.save({isolationVersion:1});
  assert.deepEqual(await fs.readFile(reboot.backup),intact);
  await fs.unlink(data.file);
  await fs.writeFile(data.backup,broken);
  assert.deepEqual(await reboot.load(),{});
  assert.ok(reboot.problem.blocked && reboot.problem.missing);
  await assert.rejects(reboot.save(first),/восстановите/);
  assert.deepEqual(await fs.readFile(reboot.backup),broken);
  await reboot.reset();
  const damaged=(await fs.readdir(dir)).find(name=>name.startsWith('settings.json.bak.damaged-'));
  assert.deepEqual(await fs.readFile(path.join(dir,damaged)),broken);
  assert.deepEqual(await reboot.load(),{});
  assert.equal(reboot.problem,null);
  console.log('PASS missing settings restored, deletion before save preserves backup, damaged backup blocked and archived on explicit reset');
  console.log('PASS byte-exact archive, no clobber, binding and recent projects restored, manual repair and queued saves');
}
async function routing(dir){
  const version='0.20.0',update='0.20.1',relay={id:'mock'};
  let folder,attempts=0,local=0,remote=0,deny=true;
  const app={getVersion:()=>version,getPath:()=>dir};
  const source=()=>new WorkspaceServices({
    app,folder:()=>folder,profileId:()=> 'a'.repeat(64),panel:()=>null,
    dialog:{showOpenDialog:async()=>({filePaths:[dir]})},
    getRelay:async project=>{
      assert.equal(project,folder);attempts++;
      if(deny)throw Error('offline');
      return relay;
    }
  });
  const a=source();await a.load();
  assert.equal(a.publicState().releaseSource,'folder');
  const {stage,github}=releases;
  try{
    releases.stage=async input=>{assert.equal(input,dir);local++;return {version};};
    releases.github=async(cache,key,current,r,signal)=>{
      assert.equal(current,version);assert.equal(r,relay);signal.throwIfAborted();remote++;
      return {local:'fixture',version:update};
    };
    await a.action('release-github');
    await a.action('release-auto',{enabled:false});
    await a.save({});
    await fs.unlink(a.store.file);
    const restored=source();
    await restored.load();
    assert.ok(restored.store.problem.restored && restored.store.problem.missing);
    assert.equal(restored.publicState().releaseSource,'github');
    assert.equal(restored.publicState().auto,false);
    const save=restored.store.save.bind(restored.store);
    for(const enabled of [true,false]){
      restored.store.save=async()=>{throw Error('Disk full');};
      await assert.rejects(restored.action('release-auto',{enabled}),/Disk full/);
      assert.equal(restored.publicState().auto,!enabled);
      assert.equal(JSON.parse(await fs.readFile(a.store.file)).auto,!enabled);
      restored.store.save=save;
      await restored.action('release-auto',{enabled});
      assert.equal(restored.publicState().auto,enabled);
    }
    console.log('PASS workspace restored with original source and auto flag, failed auto toggles leave disk and runtime unchanged');
    await assert.rejects(a.check(),/проект/);
    folder=dir;
    await assert.rejects(a.check(),/offline/);
    assert.deepEqual([attempts,remote,local],[1,0,0]);
    deny=false;
    const b=source();await b.load();
    assert.equal(b.publicState().releaseSource,'github');
    assert.deepEqual(await b.check(),{version:update,available:true});
    await b.action('release-folder');
    assert.equal(b.ready,null);
    assert.deepEqual(await b.check(),{version,available:false});
    assert.deepEqual([attempts,remote,local],[2,1,1]);
    const c=source();await c.load();
    assert.equal(c.publicState().releaseSource,'folder');
    c.record('login','error',Error('403 private'));
    assert.equal(await c.log.flush(),true);
    const d=source();await d.load();
    const events=await d.action('diagnostic-events');
    assert.equal(events.at(-1).action,'login');
    assert.ok(!JSON.stringify(events).includes('private'));
    console.log('PASS GitHub opt-in survives restart, no project or tunnel means no download, source changes clear pending install, diagnostics restored');
  }finally{Object.assign(releases,{stage,github});}
}
(async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-prefs-'));
  try{await preferences(dir);await routing(dir);await checkbox();}
  finally{if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('rusich-prefs-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:5});}
})().catch(error=>{console.error(error);process.exitCode=1;});
