// The last valid configuration is kept beside the active file. No secrets go into UI notices.
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const object=o=>!!o && typeof o==='object' && !Array.isArray(o);
const text=v=>typeof v==='string';
const list=(v,ok)=>Array.isArray(v) && v.every(ok);
const map=(v,ok)=>object(v) && Object.values(v).every(ok);
function parse(raw,file){
  const o=JSON.parse(Buffer.isBuffer(raw)?new TextDecoder('utf-8',{fatal:true}).decode(raw):raw);
  if(!object(o) || Object.hasOwn(o,'__proto__'))throw Error('Неверные настройки.');
  const fields=file==='workspace.json'?{
    projects:v=>map(v,rows=>list(rows,r=>object(r)&&text(r.name)&&text(r.origin)&&text(r.data))),
    auto:v=>typeof v==='boolean',releaseDir:text,source:v=>['folder','github'].includes(v)
  }:{
    project:v=>v===null||text(v),cli:v=>v===null||text(v),
    recent:v=>list(v,text),projectLibrary:v=>list(v,text),profilePaths:v=>map(v,id=>text(id)&&/^[a-f0-9]{64}$/.test(id)),
    archivedProfiles:v=>list(v,r=>object(r)&&text(r.folder)&&text(r.key)&&text(r.id)&&/^[a-f0-9]{64}$/.test(r.id)),
    proxies:v=>map(v,r=>r===null||object(r)&&text(r.endpoint)&&(r.secret===undefined||text(r.secret))),
    browserProfiles:v=>map(v,r=>object(r)&&Number.isFinite(r.width)&&Number.isFinite(r.height))
  };
  if(Object.entries(fields).some(([k,check])=>Object.hasOwn(o,k)&&!check(o[k])))throw Error('Неверный формат настроек.');
  return o;
}
async function atomic(file,body){
  const tmp=file+'.'+randomUUID()+'.tmp';
  await fs.mkdir(path.dirname(file),{recursive:true});
  try{await fs.writeFile(tmp,body,{flag:'wx',mode:0o600});await fs.rename(tmp,file);}
  finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
}
class ConfigStore{
  constructor(dir,name){
    this.name=name;this.file=path.join(dir,name);this.backup=this.file+'.bak';
    this.pending=Promise.resolve();
  }
  async seedBackup(){
    // Copy only a committed primary. A missing primary may still have a valid
    // older backup, so never overwrite one here.
    try{await fs.copyFile(this.file,this.backup,fs.constants.COPYFILE_EXCL);}
    catch(e){if(e.code!=='EEXIST')this.problem={name:this.name,noBackup:true};}
  }
  async load(){
    this.problem=null;
    let raw;
    try{raw=await fs.readFile(this.file);}
    catch(e){
      if(e.code==='ENOENT')return this.restoreMissing();
      this.problem={name:this.name,blocked:true,unreadable:true};return {};
    }
    try{
      const data=parse(raw,this.name);
      // Protect pre-upgrade installations even before the first change.
      await this.seedBackup();
      return data;
    }catch{
      this.problem={name:this.name,blocked:true};
      try{
        const backup=await fs.readFile(this.backup);
        const restored=parse(backup,this.name);
        await this.replaceBroken(raw,backup);
        this.problem={name:this.name,restored:true};
        return restored;
      }catch{return {};}
    }
  }
  async restoreMissing(){
    // Missing primary + valid backup is a recovery, not a new installation.
    let raw;
    try{raw=await fs.readFile(this.backup);}
    catch(e){
      if(e.code==='ENOENT')return {};
      this.problem={name:this.name,blocked:true,missing:true,unreadable:true};return {};
    }
    this.problem={name:this.name,blocked:true,missing:true};
    let restored;
    try{restored=parse(raw,this.name);}catch{return {};}
    try{
      // Do not replace a primary repaired by the user while the backup was read.
      await fs.writeFile(this.file,raw,{flag:'wx',mode:0o600});
      this.problem={name:this.name,restored:true,missing:true};
      return restored;
    }catch{this.problem.unreadable=true;return {};}
  }
  async archive(file,raw){
    const archived=file+'.damaged-'+Date.now()+'-'+randomUUID().slice(0,8);
    await fs.writeFile(archived,raw,{flag:'wx',mode:0o600});
    if(!(await fs.readFile(file)).equals(raw))throw Error('Файл изменился. Повторите чтение.');
  }
  async replaceBroken(raw,body){
    await this.archive(this.file,raw);
    await atomic(this.file,body);
  }
  async reset(){
    if(!this.problem?.blocked || this.problem.unreadable || this.problem.writeFailed)return;
    const missing=this.problem.missing;
    const file=missing?this.backup:this.file;
    const raw=await fs.readFile(file);
    try{parse(raw,this.name);return;}catch{}
    if(missing){
      await this.archive(this.backup,raw);
      await fs.writeFile(this.file,'{}',{flag:'wx',mode:0o600});
      await atomic(this.backup,'{}');
    }else await this.replaceBroken(raw,'{}');
    this.problem=null;
  }
  save(data){
    const body=JSON.stringify(data);
    this.pending=this.pending.catch(()=>{}).then(async()=>{
      if(this.problem?.blocked)throw Error('Сначала восстановите настройки.');
      parse(body,this.name);
      let previous;
      try{previous=await fs.readFile(this.file);}
      catch(e){if(e.code!=='ENOENT')throw e;}
      if(previous!==undefined){
        try{parse(previous,this.name);}
        catch{throw Error('Настройки повреждены. Перезапустите Русич для восстановления.');}
        await atomic(this.backup,previous);
      }
      await atomic(this.file,body);
      if(previous===undefined)await this.seedBackup();
    });
    return this.pending;
  }
}
module.exports={ConfigStore,atomic};
