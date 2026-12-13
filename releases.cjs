const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {atomic}=require('./config-store.cjs');

function parts(version){
  if(typeof version!=='string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version))throw Error('Некорректная версия релиза.');
  return version.split('.').map(Number);
}
function newer(a,b){
  const left=parts(a),right=parts(b);
  for(let i=0;i<3;i++)if(left[i]!==right[i])return left[i]>right[i];
  return false;
}
async function signedManifest(dir,key){
  const file=path.join(dir,'release.json');
  if((await fs.stat(file)).size>8192)throw Error('Манифест релиза слишком велик.');
  if((await fs.stat(path.join(dir,'release.sig'))).size!==64)throw Error('Некорректная подпись релиза.');
  const bytes=await fs.readFile(file),signature=await fs.readFile(path.join(dir,'release.sig'));
  return {bytes,signature,info:verifyManifest(bytes,signature,key)};
}
async function manifest(dir,key){
  return (await signedManifest(dir,key)).info;
}
function verifyManifest(bytes,signature,key){
  if(bytes.length>8192 || signature.length!==64)throw Error('Некорректная подпись или размер манифеста.');
  const pub=key?.type==='public'?key:crypto.createPublicKey(key);
  if(pub.asymmetricKeyType!=='ed25519' || !crypto.verify(null,bytes,pub,signature))throw Error('Подпись релиза не совпала.');
  const info=JSON.parse(bytes);
  parts(info.version);
  if(info.name!=='Rusich-Setup-'+info.version+'-x64.exe' || typeof info.sha256!=='string' || !/^[a-f0-9]{64}$/.test(info.sha256) ||
     !Number.isSafeInteger(info.size) || info.size<1 || info.size>2**30)throw Error('Некорректное описание установщика.');
  return info;
}
async function digest(file){
  const hash=crypto.createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');
}
// Keep the exact signed bytes. The local executable path is always derived from
// the verified version, never accepted from a local metadata file.
function receipt(cache,dir){
  const source=dir===null?githubBase:'folder:'+path.resolve(dir);
  const hash=crypto.createHash('sha256').update(source).digest('hex');
  return path.join(cache,'ready-'+hash+'.bin');
}
async function remember(cache,dir,{signature,bytes}){
  await atomic(receipt(cache,dir),Buffer.concat([signature,bytes]));
}
async function readReceipt(file,key){
  let stat;
  try{stat=await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!stat.isFile() || stat.nlink!==1 || stat.size>8256)throw Error('Некорректный сохранённый манифест.');
  const raw=await fs.readFile(file);
  return verifyManifest(raw.subarray(64),raw.subarray(0,64),key);
}
async function prepared(cache,dir,key,current){
  const info=await readReceipt(receipt(cache,dir),key);
  if(!info || !newer(info.version,current))return null;
  const local=path.join(cache,info.name);
  const installer=await fs.lstat(local);
  if(!installer.isFile() || installer.nlink!==1 || installer.size!==info.size ||
     await digest(local)!==info.sha256)throw Error('Установщик изменился. Проверьте релиз ещё раз.');
  return {...info,local};
}
// Run on startup, never when staging: an interrupted installation still needs
// the newer package. The private cache is shared by all update sources.
async function cleanupInstalled(userData,current,key,releaseDirs=[]){
  parts(current);
  const cache=path.resolve(userData,'updates');
  const stat=await fs.lstat(cache).catch(()=>null);
  if(!stat?.isDirectory() || stat.isSymbolicLink())return;
  const root=await fs.realpath(cache);
  const same=(a,b)=>path.relative(a,b)==='';
  if(!same(root,path.join(await fs.realpath(userData),'updates')))return;
  if(releaseDirs.some(dir=>dir && (same(dir,cache) || same(dir,root))))return;
  const entries=await fs.readdir(root,{withFileTypes:true});
  // An explicitly selected release folder is user data even inside the cache.
  if(entries.some(entry=>/^release\.(json|sig)$/i.test(entry.name)))return;
  for(const entry of entries){
    if(!entry.isFile())continue;
    const file=path.join(root,entry.name);
    const pkg=/^Rusich-Setup-(\d{1,6}\.\d{1,6}\.\d{1,6})-x64\.exe$/.exec(entry.name);
    let version=pkg?.[1];
    if(!version && /^ready-[a-f0-9]{64}\.bin$/.test(entry.name)){
      const signed=await readReceipt(file,key).catch(()=>null);
      version=signed?.version;
    }
    if(!version || newer(version,current))continue;
    const details=await fs.lstat(file).catch(()=>null);
    if(!details?.isFile() || details.nlink!==1)continue;
    if(!same(await fs.realpath(file),file))continue;
    // Windows can still hold the installer open; retry on the next launch.
    await fs.unlink(file).catch(()=>{});
  }
}
async function stage(dir,cache,key,current){
  const signed=await signedManifest(dir,key),{info}=signed;
  if(!newer(info.version,current)){
    await fs.rm(receipt(cache,dir),{force:true});
    return {version:info.version};
  }
  const source=path.join(dir,info.name);
  if((await fs.stat(source)).size!==info.size)throw Error('Размер установщика не совпал с релизом.');
  await fs.mkdir(cache,{recursive:true});
  const local=path.join(cache,info.name);
  const cached=await fs.lstat(local).catch(()=>null);
  if(!cached?.isFile() || cached.nlink!==1 || cached.size!==info.size || await digest(local)!==info.sha256){
    const tmp=local+'.'+crypto.randomUUID()+'.tmp';
    try{
      await fs.copyFile(source,tmp);
      if(await digest(tmp)!==info.sha256)throw Error('Контрольная сумма установщика не совпала.');
      await fs.rename(tmp,local);
    }finally{await fs.rm(tmp,{force:true});}
  }
  await remember(cache,dir,signed);
  return {...info,local};
}
const githubBase='https://github.com/BaykaI/HiddingRusich/releases/';
const githubHosts=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com']);
async function githubRelease(cache,key,relay,signal,current){
  // Only the authenticated local project relay may originate these requests.
  let endpoint;
  try{endpoint=new URL(relay?.cliUrl);}catch{}
  if(!endpoint || endpoint.protocol!=='http:' || endpoint.hostname!=='127.0.0.1' || !endpoint.port ||
     endpoint.username!=='dock' || !endpoint.password || relay.paused)
    throw Error('Для обновления с GitHub подключите Amnezia.');
  const {download}=require('./environment.cjs');
  const route={cliUrl:endpoint.href};
  const cancel=AbortSignal.any([signal,relay.signal].filter(Boolean));
  cancel.throwIfAborted();
  const root=path.resolve(cache);
  await fs.mkdir(root,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(root,'.github-'));
  try{
    const meta=AbortSignal.any([cancel,AbortSignal.timeout(60000)]);
    for(const [name,limit] of [['release.json',8192],['release.sig',64]]){
      await download(route,githubBase+'latest/download/'+name,path.join(tmp,name),meta,limit,null,githubHosts);
    }
    const signed=await signedManifest(tmp,key),{info}=signed;
    cancel.throwIfAborted();
    if(current===undefined)return info;
    if(!newer(info.version,current)){
      await fs.rm(receipt(root,null),{force:true});
      return null;
    }
    const local=path.join(root,info.name);
    const cached=await fs.lstat(local).catch(()=>null);
    if(!cached?.isFile() || cached.nlink!==1 || cached.size!==info.size || await digest(local)!==info.sha256){
      // Pin the verified tag even if another version becomes latest while downloading.
      const installer=path.join(tmp,info.name);
      const url=githubBase+'download/v'+info.version+'/'+info.name;
      await download(route,url,installer,cancel,info.size,info.sha256,githubHosts);
      const stat=await fs.lstat(installer);
      if(!stat.isFile() || stat.nlink!==1 || stat.size!==info.size)throw Error('Размер установщика не совпал с релизом.');
      if(await digest(installer)!==info.sha256)throw Error('Контрольная сумма установщика не совпала.');
      cancel.throwIfAborted();
      await fs.rename(installer,local);
    }
    cancel.throwIfAborted();
    await remember(root,null,signed);
    return {...info,local};
  }finally{
    if(path.dirname(tmp)===root && path.basename(tmp).startsWith('.github-'))
      await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});
  }
}
function githubManifest(cache,key,relay,signal){
  return githubRelease(cache,key,relay,signal);
}
async function github(cache,key,current,relay,signal){
  parts(current);
  return githubRelease(cache,key,relay,signal,current);
}
module.exports={digest,newer,stage,manifest,github,githubManifest,prepared,cleanupInstalled};
