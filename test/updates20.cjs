// Offline by default. --manifest reads only GitHub's signed metadata via Amnezia.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const https=require('node:https');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const assert=require('node:assert/strict');
const releases=require('../releases.cjs');

async function installCached(dir,relay,key,info,data){
  // Capture the process boundary before loading the service. No executable runs.
  const child=require('node:child_process'),original=child.spawn;
  assert.ok(!require.cache[require.resolve('../workspace-services.cjs')]);
  const launches=[];
  child.spawn=(file,args,options)=>{
    assert.ok(options.windowsHide);launches.push({file,args});
    const handle=new EventEmitter();
    handle.unref=()=>{};
    queueMicrotask(()=>handle.emit('spawn'));
    return handle;
  };
  let WorkspaceServices;
  try{({WorkspaceServices}=require('../workspace-services.cjs'));}
  finally{child.spawn=original;}
  let offline=false,connections=0,quit=0,busy=false;
  const app={getPath:()=>dir,getVersion:()=>'0.20.0',quit:()=>quit++};
  const load=async()=>{
    const service=new WorkspaceServices({app,panel:()=>null,folder:()=>dir,profileId:()=>'abc',
      dialog:{showOpenDialog:async()=>({filePaths:[dir]})},
      canUpdate:()=>!busy,getRelay:async()=>{
        connections++;if(offline)throw Error('offline');return relay;
      }});
    service.releaseKey=async()=>key;
    await service.load();
    return service;
  };
  const first=await load();
  await first.action('release-github');
  assert.deepEqual(await first.action('release-check'),{available:true,version:info.version});
  offline=true;
  await assert.rejects(first.action('release-check'),/offline/);
  assert.equal(first.publicState().update,info.version);
  await first.action('release-install');
  assert.equal(launches.length,1);assert.equal(connections,2);
  const resumed=await load();
  assert.equal(resumed.publicState().update,info.version);
  assert.equal(launches[0].file,resumed.ready.local);
  assert.ok(launches[0].args.includes('/RESTART'));
  busy=true;
  await assert.rejects(resumed.action('release-install'),/задачи/);
  busy=false;
  await resumed.action('release-install');
  assert.equal(connections,2);
  assert.equal(launches.length,2);assert.equal(quit,2);
  const changed=await load();
  await changed.action('release-folder');
  assert.equal(changed.publicState().update,null);
  await changed.action('release-github');
  assert.equal(changed.publicState().update,info.version);
  const file=changed.ready.local;
  await fs.writeFile(file,Buffer.alloc(data.length));
  await assert.rejects(changed.action('release-install'),/изменился/);
  assert.equal(changed.publicState().update,null);
  await fs.writeFile(file,data);
  const corrupt=await load();
  const proof=path.join(corrupt.cache,(await fs.readdir(corrupt.cache)).find(f=>f.startsWith('ready-')));
  const raw=await fs.readFile(proof);
  raw[1]^=1;await fs.writeFile(proof,raw);
  await assert.rejects(corrupt.action('release-install'),/подпись/i);
  assert.equal(launches.length,2);assert.equal(quit,2);
  console.log('PASS offline installation with stubbed spawn, transient outage, restart, source switching, busy refusal, launch-time tampering');
}

async function checkRemote(cache){
  const key=await fs.readFile(path.join(__dirname,'..','release-public.pem'));
  const relay=await require('../vpn.cjs').vpnRelay(null);
  try{
    const info=await releases.githubManifest(cache,key,relay,AbortSignal.timeout(45000));
    assert.deepEqual(await fs.readdir(cache),[]);
    console.log('PASS GitHub release.json + release.sig through Amnezia, Ed25519',info.version,info.name,info.size);
  }finally{await relay.close();}
}
async function offline(cache){
  const {HttpsProxyAgent}=require('https-proxy-agent');
  const base='https://github.com/BaykaI/HiddingRusich/releases/';
  const json=base+'latest/download/release.json',sig=base+'latest/download/release.sig';
  const assets='https://release-assets.githubusercontent.com/';
  const relay={cliUrl:'http://dock:mock@127.0.0.1:7777'};
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const data=Buffer.from('fixture, not an installer');
  const info={version:'0.20.1',name:'Rusich-Setup-0.20.1-x64.exe',size:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')};
  const installer=base+'download/v'+info.version+'/'+info.name;
  const local=path.join(cache,info.name);
  const requests=[],responses=new Map();
  function sign(fields={}){
    const manifest=Buffer.from(JSON.stringify({...info,...fields}));
    responses.set(json,manifest);
    responses.set(sig,crypto.sign(null,manifest,privateKey));
  }
  const check=(current='0.19.6',route=relay,signal)=>releases.github(cache,publicKey,current,route,signal);
  const clean=async()=>assert.deepEqual(await fs.readdir(cache),[]);
  const original=https.get;
  https.get=(url,options,resolve)=>{
    assert.ok(options.agent instanceof HttpsProxyAgent);
    assert.equal(options.agent.proxy.href,new URL(relay.cliUrl).href);
    assert.ok(options.signal instanceof AbortSignal);
    requests.push(url.href);
    const body=responses.get(url.href);
    assert.ok(body,'Unexpected request '+url.href);
    const request=new EventEmitter();
    queueMicrotask(()=>{
      if(body instanceof Error)return request.emit('error',body);
      const response=Readable.from(Buffer.isBuffer(body)?[body]:[]);
      response.statusCode=body.status || 200;
      response.headers=body.location?{location:body.location}:{};
      resolve(response);
    });
    return request;
  };
  try{
    sign();
    for(const bad of [null,{}, {cliUrl:'http://proxy.example'}, {...relay,paused:true}]){
      await assert.rejects(check(undefined,bad),/Amnezia/);
    }
    await assert.rejects(check(undefined,relay,AbortSignal.abort()),/abort/i);
    assert.equal(requests.length,0);
    assert.equal(await check(info.version),null);
    assert.equal(await check('1.0.0'),null);
    assert.deepEqual(requests,[json,sig,json,sig]);
    await clean();
    responses.set(sig,Buffer.alloc(64));
    await assert.rejects(check(),/Подпись/);
    responses.set(sig,Buffer.alloc(65));
    await assert.rejects(check(),/допустимый размер/);
    responses.set(json,Buffer.alloc(8193));
    await assert.rejects(check(),/допустимый размер/);
    sign({name:'../other.exe'});
    await assert.rejects(check(),/описание/);
    sign({size:2**30+1});
    await assert.rejects(check(),/описание/);
    assert.ok(!requests.includes(installer));
    await clean();
    for(const location of ['https://github.com.example/file','http://github.com/file','https://user@github.com/file','https://github.com:444/file']){
      responses.set(json,{status:302,location});
      await assert.rejects(check(),/загрузки/);
      assert.equal(requests.at(-1),json);
    }
    responses.set(json,{status:302,location:json});
    await assert.rejects(check(),/перенаправлений/);
    responses.set(json,{status:404});
    await assert.rejects(check(),/HTTP 404/);
    responses.set(json,Error('Test route unavailable'));
    await assert.rejects(check(),/route unavailable/);
    await clean();
    sign({size:info.size+1});
    responses.set(installer,data);
    await assert.rejects(check(),/Размер/);
    sign();
    responses.set(installer,Buffer.alloc(info.size));
    await assert.rejects(check(),/контрольной суммы/);
    responses.set(installer,Buffer.alloc(info.size+1));
    await assert.rejects(check(),/допустимый размер/);
    await clean();
    requests.length=0;
    responses.set(assets+'manifest',responses.get(json));
    responses.set(json,{status:302,location:assets+'manifest'});
    responses.set(assets+'file',data);
    responses.set(installer,{status:307,location:assets+'file'});
    assert.deepEqual(await check(),{...info,local});
    assert.deepEqual(requests,[json,assets+'manifest',sig,installer,assets+'file']);
    const staged=await fs.readdir(cache);
    const record=staged.find(name=>/^ready-[a-f0-9]{64}\.bin$/.test(name));
    assert.ok(record);
    assert.deepEqual(staged.sort(),[info.name,record].sort());
    const cached=()=>releases.prepared(cache,null,publicKey,'0.20.0');
    assert.deepEqual(await cached(),{...info,local});
    assert.equal(await releases.prepared(cache,cache,publicKey,'0.20.0'),null);
    assert.equal(await releases.prepared(cache,null,publicKey,info.version),null);
    const proof=path.join(cache,record),signed=await fs.readFile(proof);
    const altered=Buffer.from(signed);altered[0]^=1;
    await fs.writeFile(proof,altered);
    await assert.rejects(cached(),/подпись/i);
    await fs.writeFile(proof,signed);
    assert.deepEqual(await fs.readFile(local),data);
    requests.length=0;
    assert.deepEqual(await check(),{...info,local});
    assert.ok(!requests.includes(installer));
    await fs.writeFile(local,Buffer.alloc(data.length));
    await assert.rejects(cached(),/изменился/);
    assert.deepEqual(await check(),{...info,local});
    assert.ok(requests.includes(installer));
    assert.deepEqual(await fs.readFile(local),data);
    assert.deepEqual((await fs.readdir(cache)).sort(),staged.sort());
    console.log('PASS GitHub cached manifest has source binding, signature, version and digest checks');
    await installCached(path.join(cache,'workspace'),relay,publicKey,info,data);
    console.log('PASS signed GitHub updates, relay only, restricted redirects, stale version, size + hash, tampered cache, clean staging');
  }finally{https.get=original;}
}
async function run(){
  const cache=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-gh-test-'));
  try{
    if(process.argv.includes('--manifest'))await checkRemote(cache);
    else await offline(cache);
  }finally{
    if(path.dirname(cache)===os.tmpdir() && path.basename(cache).startsWith('rusich-gh-test-'))
      await fs.rm(cache,{recursive:true,force:true,maxRetries:4});
  }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
