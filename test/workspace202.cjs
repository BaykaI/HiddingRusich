// node test/workspace202.cjs [--packaged] · local fixtures only, no installer or network.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const vm=require('node:vm');
const root=path.resolve(__dirname,process.argv.includes('--packaged')?'../win-x64/resources/app':'..');
const {WorkspaceServices}=require(path.join(root,'workspace-services.cjs'));
const releases=require(path.join(root,'releases.cjs'));
const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');

async function publishLocal(dir,version){
  const name='Rusich-Setup-'+version+'-x64.exe',body=Buffer.from('fixture '+version);
  const bytes=Buffer.from(JSON.stringify({version,name,size:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex')}));
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,name),body);
  await fs.writeFile(path.join(dir,'release.sig'),crypto.sign(null,bytes,privateKey));
  await fs.writeFile(path.join(dir,'release.json'),bytes);
  return name;
}
async function checkConnectors(service,view){
  const save=service.store.save.bind(service.store);
  const disk=async()=>JSON.parse(await fs.readFile(service.store.file)).projects;
  const entry={project:'Demo',name:'calendar',url:'https://calendar.example.test/mcp'};
  const fail=async()=>{throw Error('ENOSPC');};
  service.store.save=fail;
  await view.perform('connector-add',entry);
  assert.match(view.el('connector-note').textContent,/не сохранены/);
  assert.equal(service.servers('Demo'),undefined);
  service.store.save=save;
  await service.action('release-auto',{enabled:false});
  assert.deepEqual(await disk(),{});
  await service.action('connector-add',entry);
  const before=await disk();
  service.store.save=fail;
  await assert.rejects(service.action('connector-remove',entry),/ENOSPC/);
  assert.equal(service.servers('Demo').calendar.url,entry.url);
  service.store.save=save;
  await service.action('release-auto',{enabled:true});
  assert.deepEqual(await disk(),before);
  await Promise.all(['notes','docs'].map(name=>service.action('connector-add',{...entry,name})));
  await service.action('connector-remove',entry);
  assert.deepEqual(Object.keys(service.servers('Demo')),['notes','docs']);
  assert.deepEqual((await disk()).demo.map(e=>e.name),['notes','docs']);
  console.log('PASS 4: failed MCP edits rolled back, successful concurrent edits persisted');
}

async function checkButton(service,view,feed){
  const button=view.el('release-install'),note=view.el('release-note');
  const absent=()=>{
    assert.equal(view.state.update,null);
    assert.equal(service.publicState().update,null);
    assert.equal(button.hidden,true);
    assert.match(note.textContent,/заново/);
    assert.doesNotMatch(note.textContent,/ENOENT|Доступна сохранённая/);
  };
  await publishLocal(feed,'0.20.2');
  await view.perform('release-check');
  assert.equal(view.state.update,'0.20.2');
  assert.equal(button.hidden,false);
  await fs.unlink(service.ready.local);
  await view.perform('release-install');
  absent();
  await view.perform('release-check');
  await fs.unlink(path.join(feed,'release.json'));
  await view.perform('release-check');
  assert.equal(button.hidden,false);
  assert.match(note.textContent,/Доступна сохранённая/);
  await fs.unlink(service.ready.local);
  await view.perform('release-check');
  absent();
  await publishLocal(feed,'0.20.2');
  await view.perform('release-check');
  await fs.writeFile(service.ready.local,'fixture 0.20.3');
  await view.checkSavedUpdate();
  absent();
  console.log('PASS 11: stale updates cleared on install, failed refresh and opening settings');
}

async function checkCache(service,home,feed,app){
  const {cache}=service,other=path.join(home,'other');
  const pending=await publishLocal(other,'0.20.10');
  await releases.stage(other,cache,publicKey,app.getVersion());
  const keep=['personal.exe','Rusich-Setup-0.1.1-arm64.exe','ready-'+'b'.repeat(64)+'.bin'];
  for(const name of keep)await fs.writeFile(path.join(cache,name),'unrelated');
  for(const version of ['0.20.2','0.20.3','0.20.4']){
    const name=await publishLocal(feed,version);
    assert.equal((await service.check()).available,true);
    await service.load(); // A restart before installation must retain the offline copy.
    assert.equal(service.ready.version,version);
    app.getVersion=()=>version;
    await service.load();
    assert.equal(service.ready,null);
    await fs.access(path.join(feed,name));
    assert.deepEqual((await fs.readdir(cache)).filter(n=>n.startsWith('Rusich-Setup-') && n.endsWith('-x64.exe')),[pending]);
    assert.equal((await releases.prepared(cache,other,publicKey,version)).version,'0.20.10');
    assert.equal((await fs.readdir(cache)).filter(n=>n.startsWith('ready-')).length,2);
  }
  for(const name of keep)assert.equal(await fs.readFile(path.join(cache,name),'utf8'),'unrelated');
  const selected=path.join(home,'customer'),source=path.join(selected,'updates');
  const name=await publishLocal(source,'0.1.1');
  await releases.cleanupInstalled(selected,app.getVersion(),publicKey);
  await fs.access(path.join(source,name));
  await fs.unlink(path.join(source,'release.json'));
  await fs.unlink(path.join(source,'release.sig'));
  await releases.cleanupInstalled(selected,app.getVersion(),publicKey,[source]);
  await fs.access(path.join(source,name));
  console.log('PASS 12: cleaned three installed packages, kept source files and another source’s offline package');
}

async function run(){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-workspace202-'));
  try{
    const app={getPath:()=>home,getVersion:()=>'0.20.1'};
    const safeStorage={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:v=>v.toString()};
    const service=new WorkspaceServices({app,safeStorage,folder:()=>'Demo',profileId:()=>'demo',canUpdate:()=>false});
    service.executable=path.join(home,'bin','dummy.exe');
    service.releaseKey=async()=>publicKey;
    await service.load();
    const feed=path.join(home,'source');
    await service.save({releaseDir:feed});
    const controls={'release-install':{},'release-note':{},'connector-note':{}};
    const view={state:{...service.publicState(),project:'Demo'},el:id=>controls[id],
      document:{getElementById:()=>({options:[]})},window:{dock:(action,params)=>service.action(action,params)}};
    vm.runInNewContext(await fs.readFile(path.join(root,'workspace-panel.js'),'utf8'),view);
    await checkConnectors(service,view);
    await checkButton(service,view,feed);
    await checkCache(service,home,feed,app);
  }finally{
    if(path.dirname(home)===os.tmpdir() && path.basename(home).startsWith('rusich-workspace202-'))
      await fs.rm(home,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
