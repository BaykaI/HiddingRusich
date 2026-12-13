const fs = require('node:fs/promises');
const {createWriteStream} = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const {pipeline} = require('node:stream/promises');
const {Transform} = require('node:stream');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {HttpsProxyAgent} = require('https-proxy-agent');

const releases = 'https://downloads.claude.ai/claude-code-releases';
const managedExe = data => path.join(data,'tools','Claude Code','claude.exe');
async function isExe(file) {
  if(typeof file!=='string' || path.basename(file).toLowerCase()!=='claude.exe')return false;
  try{return (await fs.stat(file)).isFile();}catch{return false;}
}
async function signedByAnthropic(file) {
  const cmd = [
    "$s=Get-AuthenticodeSignature -LiteralPath $env:RUSICH_VERIFY_FILE",
    "if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -notmatch '^Anthropic,? PBC$'){exit 1}"
  ].join(';');
  try{
    await exec(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',cmd],{env:{...process.env,PSModulePath:path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','Modules'),RUSICH_VERIFY_FILE:file},windowsHide:true,timeout:30000});
    return true;
  }catch{return false;}
}
async function children(dir,prefix) {
  try{return (await fs.readdir(dir,{withFileTypes:true})).filter(d=>d.isDirectory() && d.name.toLowerCase().startsWith(prefix)).map(d=>path.join(dir,d.name)).sort().reverse();}
  catch{return [];}
}
async function findClaude(data,env=process.env,verify=signedByAnthropic) {
  const home=env.USERPROFILE,local=env.LOCALAPPDATA;
  const candidates=[managedExe(data),path.join(home,'.local','bin','claude.exe'),
    path.join(local,'Microsoft','WinGet','Links','claude.exe')];
  for(const entry of (env.PATH||'').split(';')){
    const dir=entry.trim().replace(/^"|"$/g,'');
    if(/^[a-z]:[\\/]/i.test(dir))candidates.push(path.join(dir,'claude.exe'));
  }
  for(const dir of await children(path.join(local,'Microsoft','WinGet','Packages'),'anthropic.claudecode_'))candidates.push(path.join(dir,'claude.exe'));
  for(const dir of await children(path.join(home,'.vscode','extensions'),'anthropic.claude-code-'))candidates.push(path.join(dir,'resources','native-binary','claude.exe'));
  if(env.APPDATA)candidates.push(path.join(env.APPDATA,'npm','node_modules','@anthropic-ai','claude-code-win32-x64','claude.exe'),
    path.join(env.APPDATA,'npm','node_modules','@anthropic-ai','claude-code','node_modules','@anthropic-ai','claude-code-win32-x64','claude.exe'));
  if(env.ProgramFiles)candidates.push(path.join(env.ProgramFiles,'Matreshka','resources','vendor','win-x64','claude.exe'));
  for(const file of new Set(candidates))if(await isExe(file) && await verify(file))return file;
  return null;
}
function request(url,agent,timeout,signal) {
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{agent,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout)},res=>{
      if(res.statusCode!==200){res.resume();reject(Error('Сервер загрузки ответил HTTP '+res.statusCode));}
      else resolve(res);
    });
    req.on('error',reject);
  });
}
async function small(url,agent,signal) {
  const res=await request(url,agent,20000,signal);
  let text='';
  for await(const b of res){text+=b;if(text.length>1024*1024)throw Error('Слишком большой манифест.');}
  return text.trim();
}
async function stableManifest(agent,platform,binary,signal){
  const version=await small(releases+'/stable',agent,signal);
  if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Неверная версия в канале stable.');
  const manifest=JSON.parse(await small(releases+'/'+version+'/manifest.json',agent,signal));
  const item=manifest.platforms?.[platform];
  if(item?.binary!==binary || !/^[0-9a-f]{64}$/i.test(item.checksum) ||
     !Number.isSafeInteger(item.size) || item.size<1 || item.size>1024**3)throw Error('Некорректный манифест Claude Code.');
  return {version,item};
}
async function guestVersion(relay,signal){
  const agent=new HttpsProxyAgent(relay.cliUrl);
  try{return (await stableManifest(agent,'linux-x64','claude',signal)).version;}
  finally{agent.destroy();}
}
async function downloadEngine(dest,platform,binary,relay,progress,signal,verify) {
  const agent=new HttpsProxyAgent(relay.cliUrl);
  const tmp=path.join(path.dirname(dest),crypto.randomUUID()+'.exe');
  try{
    const {version,item}=await stableManifest(agent,platform,binary,signal);
    await fs.mkdir(path.dirname(dest),{recursive:true});
    const response=await request(releases+'/'+version+'/'+platform+'/'+binary,agent,600000,signal);
    const hash=crypto.createHash('sha256');let received=0,last=-1;
    const meter=new Transform({transform(chunk,_,done){
      received+=chunk.length;
      if(received>item.size){done(Error('Загрузка превысила размер из манифеста.'));return;}
      hash.update(chunk);
      const pct=Math.floor(received*100/item.size);
      if(last!==pct){last=pct;progress(pct);}
      done(null,chunk);
    }});
    await pipeline(response,meter,createWriteStream(tmp,{flags:'wx'}));
    if(received!==item.size || hash.digest('hex')!==item.checksum.toLowerCase())throw Error('Контрольная сумма Claude Code не совпала.');
    if(binary==='claude.exe' && !await signedByAnthropic(tmp))throw Error('Не удалось подтвердить подпись Anthropic.');
    signal?.throwIfAborted();
    if(verify)await activateGuest(tmp,dest,verify,signal,version);
    else await fs.rename(tmp,dest);
    return dest;
  }finally{agent.destroy();await fs.rm(tmp,{force:true});}
}
function installClaude(data,relay,progress=()=>{},signal) {
  return downloadEngine(managedExe(data),'win32-'+process.arch,'claude.exe',relay,progress,signal);
}
const guestExe = data => path.join(data,'tools','isolated-linux-x64','claude');
// Probe the candidate in the project sandbox before atomically replacing the working CLI.
async function activateGuest(candidate,dest,verify,signal,expected){
  const version=await verify(candidate);
  if(expected && version!==expected)throw Error('Версия CLI отличается от манифеста.');
  signal?.throwIfAborted();
  const backup=dest+'.previous',tmp=backup+'-'+crypto.randomUUID();
  try{
    const exists=await fs.stat(dest).then(()=>true,error=>{if(error.code!=='ENOENT')throw error;return false;});
    if(exists){
      await fs.copyFile(dest,tmp);
      signal?.throwIfAborted();
      await fs.rename(tmp,backup);
    }
    await fs.rename(candidate,dest);
  }finally{await fs.rm(tmp,{force:true});}
}
function installGuest(data,relay,progress=()=>{},signal,verify) {
  return downloadEngine(guestExe(data),'linux-x64','claude',relay,progress,signal,verify);
}
async function rollbackGuest(data,verify,signal){
  const dest=guestExe(data),backup=dest+'.previous';
  await verify(backup);
  signal?.throwIfAborted();
  await fs.rename(backup,dest);
}
module.exports={findClaude,installClaude,isExe,managedExe,guestExe,installGuest,guestVersion,rollbackGuest};
