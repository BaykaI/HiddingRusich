const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const {digest}=require('./releases.cjs');
const root=__dirname, bin=path.join(root,'win-x64');
const release=path.join(root,'releases'),version=require('./package.json').version;
const opts={windowsHide:true,cwd:root,maxBuffer:2**20};
const wsl=(...args)=>execute('wsl.exe',['--cd','/','--exec',...args],opts);
const linux=async name=>(await wsl('/usr/bin/wslpath','-a','-u',name)).stdout.trim();
async function prepare(destination=bin,sign=false){
  const app=path.join(destination,'resources/app');
  for(const entry of await fs.readdir(root,{withFileTypes:true})){
    if(!entry.isFile() || entry.name==='build-release.cjs' || !/\.(?:cjs|js|css|html|ico|ps1)$|^package(?:-lock)?\.json$|^(?:lubok|rusich)\.png$/.test(entry.name))continue;
    await fs.copyFile(path.join(root,entry.name),path.join(app,entry.name));
  }
  await fs.cp(path.join(root,'native'),path.join(app,'native'),{recursive:true,filter:f=>!f.includes('__pycache__')});
  const gif='node_modules/gifenc';
  await fs.cp(path.join(root,gif),path.join(app,gif),{recursive:true});
  for(const name of ['xterm','addon-fit']){
    const rel='node_modules/@xterm/'+name;await fs.cp(path.join(root,rel),path.join(app,rel),{recursive:true});
  }
  const {rcedit}=await import('rcedit');
  await rcedit(path.join(destination,'Скрытный Русич.exe'),{'file-version':version,'product-version':version});
  if(!sign){
    await fs.copyFile(path.join(root,'release-public.pem'),path.join(app,'release-public.pem'));
    return;
  }
  const store=path.join(process.env.LOCALAPPDATA,'RusichPublisher'),privateFile=path.join(store,'release-key.pem');
  await fs.mkdir(store,{recursive:true});
  let key;
  try{key=await fs.readFile(privateFile);}catch(e){
    if(e.code!=='ENOENT')throw e;
    if(await fs.stat(path.join(root,'release-public.pem')).catch(()=>null))throw Error('Для этого проекта нужен исходный закрытый ключ выпуска.');
    const pair=crypto.generateKeyPairSync('ed25519');
    key=pair.privateKey.export({format:'pem',type:'pkcs8'});await fs.writeFile(privateFile,key,{flag:'wx',mode:0o600});
  }
  const pub=crypto.createPublicKey(key).export({format:'pem',type:'spki'});
  const existing=await fs.readFile(path.join(root,'release-public.pem'),'utf8').catch(()=>null);
  if(existing && existing!==pub)throw Error('Ключ выпуска отличается от ключа проекта.');
  await fs.writeFile(path.join(root,'release-public.pem'),pub);
  await fs.writeFile(path.join(app,'release-public.pem'),pub);
  return key;
}
async function removal(folder,rel=''){
  const lines=[];
  for(const file of await fs.readdir(folder,{withFileTypes:true})){
    const sub=path.join(rel,file.name),ns=sub.replaceAll('$','$$$');
    if(file.isDirectory()){lines.push(...await removal(path.join(folder,file.name),sub));lines.push('RMDir "$3\\'+ns+'"');}
    else lines.push('Delete "$3\\'+ns+'"');
  }
  return lines;
}
async function main(){
  if(process.argv.includes('--prepare'))return prepare();
  const key=await prepare(bin,true);
  await fs.mkdir(release,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-package-'));
  const name='Rusich-Setup-'+version+'-x64.exe',stage=path.join(tmp,name),remove=path.join(tmp,'remove.nsh');
  try{
    await fs.writeFile(remove,'\uFEFF'+(await removal(bin)).join('\r\n'));
    const flags=['-V2','-DVERSION='+version,'-DROOT='+await linux(root),'-DREMOVE='+await linux(remove),'-DOUTPUT='+await linux(stage),await linux(path.join(root,'installer.nsi'))];
    if(process.env.RUSICH_NSIS_ROOT){
      const nsis=process.env.RUSICH_NSIS_ROOT;await wsl('/usr/bin/env','NSISDIR='+nsis+'/usr/share/nsis',nsis+'/usr/bin/makensis',...flags);
    }else{
      const cached='if command -v makensis >/dev/null; then exec makensis "$@"; fi; d="$HOME/.cache/rusich/nsis-3.09"; export NSISDIR="$d/usr/share/nsis"; exec "$d/usr/bin/makensis" "$@"';
      await wsl('/bin/sh','-c',cached,'makensis',...flags);
    }
    const info={version,name,size:(await fs.stat(stage)).size,sha256:await digest(stage)};
    const bytes=Buffer.from(JSON.stringify(info,null,2)+'\n');
    await fs.copyFile(stage,path.join(release,name+'.tmp'));await fs.rename(path.join(release,name+'.tmp'),path.join(release,name));
    for(const [file,body] of [['release.sig',crypto.sign(null,bytes,key)],['release.json',bytes]]){
      const dest=path.join(release,file);await fs.writeFile(dest+'.tmp',body);await fs.rename(dest+'.tmp',dest);
    }
    console.log(name,info.size,info.sha256);
  }finally{if(path.dirname(tmp)===os.tmpdir() && path.basename(tmp).startsWith('rusich-package-'))await fs.rm(tmp,{recursive:true,force:true});}
}
module.exports={prepare};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
