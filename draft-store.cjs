// Drafts contain local prompts and references to profile attachments. Only the
// trusted panel can access these files. Never store them in the project tree.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {atomic}=require('./config-store.cjs');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

const identifier=id=>id===null || typeof id==='string' && id.length>0 && id.length<=128;
function check(profile,data){
  if(data?.profile!==profile || !identifier(data.selected) || !Array.isArray(data.items) ||
    !data.items.every(row=>Array.isArray(row) && row.length===2 && identifier(row[0]) &&
      typeof row[1]?.text==='string' && Array.isArray(row[1].files) && row[1].files.length<=10 &&
      row[1].files.every(file=>typeof file?.name==='string' && (typeof file.id==='string' || (file.link===true && typeof file.path==='string')))))
    throw Error('Некорректный черновик.');
  return data;
}
class DraftStore{
  constructor(dir,crypto){
    this.dir=dir;
    this.crypto=crypto;
    this.opened=new Set();
    this.pending=new Map();
    this.damaged=new Map();
  }
  file(profile){
    if(!/^[a-f0-9]{64}$/.test(profile))throw Error('Профиль недоступен.');
    return path.join(this.dir,'profiles',profile,'drafts.bin');
  }
  async load(profile){
    const file=this.file(profile);
    await this.pending.get(profile)?.done;
    let bytes;
    try{bytes=await fs.readFile(file);}
    catch(e){if(e.code!=='ENOENT')throw Error('Не удалось прочитать черновики проекта.');}
    this.damaged.delete(profile);
    let data;
    if(bytes){
      if(!this.crypto.isEncryptionAvailable())throw Error('Хранилище Windows недоступно.');
      try{
        const {selected,items}=check(profile,JSON.parse(this.crypto.decryptString(bytes)));
        data={profile,selected,items};
      }catch{
        // Merely opening the project must not change any damaged file.
        this.damaged.set(profile,{hash:digest(bytes)});
        data={profile,selected:null,items:[],damaged:true};
      }
    }
    this.opened.add(profile);
    return data || null;
  }
  save(profile,value){
    if(!this.opened.has(profile))throw Error('Сначала откройте проект.');
    const data=check(profile,value);
    const queued=this.pending.get(profile);
    if(queued){queued.latest=data;return queued.done;}
    const task={latest:data};
    this.pending.set(profile,task);
    // Keep at most one pending snapshot while a disk write is running.
    task.done=Promise.resolve().then(async()=>{
      try{
        while(task.latest){
          const snapshot=task.latest;
          task.latest=null;
          const file=this.file(profile);
          const damaged=this.damaged.get(profile);
          if(!snapshot.items.length){
            if(!damaged)await fs.rm(file,{force:true});
            continue;
          }
          if(!this.crypto.isEncryptionAvailable())throw Error('Хранилище Windows недоступно.');
          const cipher=this.crypto.encryptString(JSON.stringify(snapshot));
          if(damaged){
            const original=await fs.readFile(file);
            if(digest(original)!==damaged.hash)throw Error('Файл черновиков изменился.');
            if(!damaged.archived){
              const archive=file+'.damaged-'+randomUUID();
              await fs.writeFile(archive,original,{flag:'wx',mode:0o600});
              damaged.archived=true;
            }
          }
          await atomic(file,cipher);
          this.damaged.delete(profile);
        }
      }catch{throw Error('Не удалось сохранить черновик. Проверьте место на диске и хранилище Windows.');}
      finally{this.pending.delete(profile);}
    });
    return task.done;
  }
  async flush(){
    while(this.pending.size)await Promise.allSettled(Array.from(this.pending.values(),task=>task.done));
  }
}
module.exports={DraftStore};
