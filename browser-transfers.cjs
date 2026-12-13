const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const readline=require('node:readline');
const host=path.join(__dirname,'native','host.exe');
const sessions=new WeakSet(), tabs=new Map();

function bind(session){
  if(sessions.has(session))return;
  sessions.add(session);
  session.on('will-download',(event,item,wc)=>{
    const tab=tabs.get(wc);
    if(!tab?.current() || !item.getURLChain().every(url=>/^(https?:|blob:|data:)/i.test(url))){
      event.preventDefault();return;
    }
    try{tab.receive(item);}catch{event.preventDefault();}
  });
}
function downloadName(value){
  const name=path.win32.basename(value).replace(/[<>:"|?*\x00-\x1f]/g,'_').replace(/^[. ]+|[. ]+$/g,'');
  if(!name || /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])(?:\s*\.|$)/i.test(name))return 'download';
  const ext=path.extname(name).slice(0,20);
  return (name.slice(0,name.length-path.extname(name).length).slice(0,160)+ext).replace(/[. ]+$/g,'') || 'download';
}
function saveComplete(folder,name,source,current){
  return new Promise((resolve,reject)=>{
    const proc=spawn(host,['save',folder,name,source],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const lines=readline.createInterface({input:proc.stdout});
    let saved;
    lines.on('line',line=>{
      if(line==='ready' && !proc.stdin.writableEnded)proc.stdin.end(current()?'commit\n':'cancel\n');
      else saved=line;
    });
    proc.stdin.on('error',()=>{});
    proc.on('error',reject);
    proc.on('close',code=>{
      if(code===0 && saved)resolve(saved);
      else reject(Error('Не удалось сохранить файл в выбранный проект.'));
    });
  });
}
async function create(win,folder,base,isCurrent,onInterrupted=()=>{}){
  const wc=win.webContents;
  await fs.mkdir(base,{recursive:true});
  const dir=await fs.mkdtemp(path.join(base,'tab-'));
  const current=()=>!win.isDestroyed() && win.isProjectTab && isCurrent();
  let epoch=0;
  const records=[],items=new Set(),pending=new Set();
  const track=task=>{
    pending.add(task);
    task.then(()=>pending.delete(task),()=>pending.delete(task));
    return task;
  };
  const waiting=new Map();
  function recordFor(name,state){
    const record={id:crypto.randomUUID(),name,state,bytes:0};
    records.push(record);
    const old=records.findIndex(r=>['saved','cancelled','failed','interrupted'].includes(r.state));
    if(records.length>100 && old>=0)records.splice(old,1);
    return record;
  }
  function request(url){
    const rec=recordFor(downloadName(new URL(url).pathname)||'download','requested');
    const timer=setTimeout(()=>{waiting.delete(rec);rec.state='failed';rec.error='Сайт не начал загрузку.';},45000);
    waiting.set(rec,{url,timer});
    try{wc.downloadURL(url);}catch(error){clearTimeout(timer);waiting.delete(rec);rec.state='failed';throw error;}
    return {id:rec.id,state:rec.state};
  }
  function receive(item){
    const started=epoch,valid=()=>current() && epoch===started;
    const stage=path.join(dir,crypto.randomUUID());
    item.setSavePath(stage);
    const name=downloadName(item.getFilename());
    // Chromium may attribute webContents.downloadURL to the document origin.
    // Pending requests are local to this WebContents; correlate by the original URL.
    const original=item.getURLChain()[0]?.split('#')[0];
    const matching=[...waiting].find(([,w])=>w.url.split('#')[0]===original);
    const record=matching ? matching[0] : recordFor(name,'downloading');
    if(matching){clearTimeout(matching[1].timer);waiting.delete(record);}
    record.name=name;record.state='downloading';
    items.add(item);
    let interrupted=false;
    const markInterrupted=()=>{
      if(interrupted)return;
      interrupted=true;
      record.state='interrupted';
      record.error='Загрузка прервана. Проверьте соединение и скачайте файл заново.';
      onInterrupted();
    };
    const progress=(_,state)=>{
      if(!valid()){
        item.removeListener('updated',progress);
        setImmediate(()=>{if(items.has(item))try{item.cancel();}catch{}});
        return;
      }
      record.bytes=item.getReceivedBytes();
      if(state==='interrupted' || item.getState()==='interrupted'){
        // A resumable download need not emit done until cancelled by the client.
        markInterrupted();
        item.removeListener('updated',progress);
        setImmediate(()=>{if(items.has(item))try{item.cancel();}catch{}});
      }
    };
    item.on('updated',progress);
    const done=new Promise(resolve=>item.once('done',(_,state)=>resolve(state)));
    track((async()=>{
      try{
        const state=await done;
        items.delete(item);
        if(state==='interrupted' || interrupted){markInterrupted();return;}
        if(state!=='completed' || !valid()){record.state='cancelled';return;}
        record.state='saving';
        record.bytes=(await fs.stat(stage)).size;
        record.path=await saveComplete(folder,record.name,stage,valid);
        record.state='saved';
      }catch{record.state='failed';record.error='Не удалось записать файл. Проверьте свободное место и доступ к папке проекта.';}
      finally{await fs.rm(stage,{force:true}).catch(()=>{});}
    })());
  }
  async function stageFiles(paths,verify,signal){
    if(!Array.isArray(paths) || !paths.length || paths.some(p=>typeof p!=='string' || !p ||
       path.win32.isAbsolute(p) || p.split(/[\\/]/).some(s=>!s || s==='.' || s==='..' || /[<>:"|?*\x00-\x1f]/.test(s))))
      throw Error('Укажите относительные пути к файлам выбранного проекта.');
    const sub=await fs.mkdtemp(path.join(dir,'upload-'));
    const files=[];
    const discard=()=>fs.rm(sub,{recursive:true,force:true,maxRetries:5,retryDelay:120});
    try{
      for(const [index,p] of paths.entries()){
        verify();
        const destDir=path.join(sub,String(index));
        await fs.mkdir(destDir);
        const dest=path.join(destDir,path.win32.basename(p));
        await execute(host,['stage',folder,path.win32.normalize(p),dest],{windowsHide:true,signal}).catch(()=>{
          throw Error('Файл недоступен в выбранном проекте: '+p);
        });
        files.push(dest);
      }
      verify();
      return {files,discard};
    }catch(error){await discard();throw error;}
  }
  const transfer={current,receive,request,list:()=>records.map(r=>({...r})),stage:(...args)=>track(stageFiles(...args)),
    cancel:()=>{
      epoch++;
      for(const [record,w] of waiting){clearTimeout(w.timer);record.state='cancelled';}
      waiting.clear();
      for(const item of items){try{item.cancel();}catch{}}
    }};
  tabs.set(wc,transfer);
  const close=()=>{
    tabs.delete(wc);transfer.cancel();
    Promise.allSettled([...pending]).then(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120})).catch(()=>{});
  };
  if(win.isDestroyed())close();else win.once('closed',close);
  return transfer;
}
async function clean(base){
  // The single-instance lock is held before startup cleanup.
  for(const entry of await fs.readdir(base,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
    if(entry.isDirectory() && /^tab-[a-zA-Z0-9]{6}$/.test(entry.name))
      await fs.rm(path.join(base,entry.name),{recursive:true,force:true,maxRetries:2}).catch(()=>{});
  }
}
async function recording(base,folder,bytes,current){
  if(!Buffer.isBuffer(bytes) || bytes.length>20*1024*1024)throw Error('Размер записи превышает 20 МиБ.');
  await fs.mkdir(base,{recursive:true});
  const dir=await fs.mkdtemp(path.join(base,'tab-'));
  const temp=path.join(dir,'capture.gif');
  try{
    await fs.writeFile(temp,bytes,{flag:'wx'});
    const name='Запись '+new Date().toISOString().slice(0,19).replace(/[T:]/g,'-')+'.gif';
    const saved=await saveComplete(folder,name,temp,current);
    return {path:saved,name:saved};
  }finally{await fs.rm(dir,{recursive:true,force:true,maxRetries:3});}
}
module.exports={bind,create,clean,recording};
