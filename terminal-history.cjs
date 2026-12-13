const path=require('node:path');
const {createHash}=require('node:crypto');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const files=require('./project-files.cjs');
const {saveImages}=require('./tool-images.cjs');
const sessionId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const pending=new Map();
async function transcripts(profile,session,revision){
  if(typeof profile!=='string' || !/^[a-f0-9]{64}$/.test(profile) || session!==undefined && (typeof session!=='string' || !sessionId.test(session)))throw Error('Неизвестная история проекта.');
  if(revision!==undefined && (!session || typeof revision!=='string' || !/^(?:new|[0-9-]{1,80})$/.test(revision)))throw Error('Некорректная версия истории.');
  const key=profile+'/'+(session || '')+'/'+(revision || '');
  if(pending.has(key))return pending.get(key);
  const task=read(profile,session,revision);
  pending.set(key,task);
  try{return await task;}finally{pending.delete(key);}
}
async function read(profile,session,revision){
  const wsl=path.join(process.env.SystemRoot,'System32','wsl.exe');
  const opts={windowsHide:true,timeout:15000,maxBuffer:20*1024*1024};
  try{
    const converted=await execute(wsl,['--cd','/','--exec','/usr/bin/wslpath','-a','-u',path.join(__dirname,'native','transcripts.py')],opts);
    const args=['--cd','/','--exec','/usr/bin/python3','-I',converted.stdout.trim(),profile];
    if(session)args.push(session);
    if(revision)args.push(revision);
    return JSON.parse((await execute(wsl,args,opts)).stdout);
  }catch{throw Error('Не удалось прочитать историю Claude Code в среде WSL этого проекта.');}
}
// The guest controls the transcript. Only accept inline raster blocks and project-relative file references.
async function importMessages(root,folder,rows,stillCurrent=()=>true){
  const messages=[];
  let remainingImages=32;
  for(const {imageBlocks,target,...row} of rows){
    if(!stillCurrent())throw Error('Проект изменился.');
    if(imageBlocks?.length && remainingImages){
      row.images=await saveImages(root,imageBlocks.slice(0,remainingImages));
      remainingImages-=row.images.length;
    }
    if(target && row.status==='Завершено'){
      const local=target.replace(/^\/project\//,'');
      if(local && !local.includes('\\') && !local.includes(':') && !local.split('/').some(part=>!part || part==='.' || part==='..')){
        try{
          const rel=files.relative(folder,local);
          row.files=[{path:rel,name:path.basename(rel)}];
        }catch{}
      }
    }
    if(!row.text && row.images?.length)row.text='Изображение';
    if(row.text || row.images?.length)messages.push(row);
  }
  return messages;
}
// A terminal may keep writing after "В чат". The index carries the exact
// revision used by import. Compare visible content only for legacy imports
// and changed logs, as CLI metadata alone can touch the file.
const inspected=new Map();
function transcriptDigest(rows){
  const hash=createHash('sha256');
  let remainingImages=32;
  for(const row of rows){
    if(row.key)break; // local continuation of an imported conversation
    const images=row.images?.map(image=>image.id) || (row.imageBlocks || []).slice(0,remainingImages)
      .map(block=>createHash('sha256').update(block.source.data,'base64').digest('hex'));
    remainingImages-=images.length;
    if(!row.text && !images.length)continue;
    hash.update(JSON.stringify([row.role,row.text || 'Изображение',row.status,images]));
  }
  return hash.digest('hex');
}
async function changedTranscript(profile,row,copies){
  if(row.revision && copies.some(item=>item.terminalRevision===row.revision))return false;
  const key=profile+'/'+row.session;
  let cached=inspected.get(key);
  if(!row.revision || cached?.revision!==row.revision){
    const messages=await transcripts(profile,row.session);
    if(!messages.length)return false;
    cached={revision:row.revision,digest:transcriptDigest(messages)};
    if(row.revision){
      inspected.set(key,cached);
      if(inspected.size>512)inspected.delete(inspected.keys().next().value);
    }
  }
  return !copies.some(item=>transcriptDigest(item.messages)===cached.digest);
}
async function discover(profile,saved,active=[]){
  const known=new Set(saved.flatMap(item=>[item.session,item.terminalSource]).filter(Boolean));
  const bySession=new Map();
  for(const row of await transcripts(profile)){
    if(!known.has(row.session)){bySession.set(row.session,row);continue;}
    const copies=saved.filter(item=>item.terminalSource===row.session);
    if(!copies.length)continue;
    try{
      if(await changedTranscript(profile,row,copies))bySession.set(row.session,{...row,updated:true});
    }catch{} // A transcript can disappear between scanning the directory and reading it.
  }
  for(const term of active){
    if(known.has(term.session) && !bySession.has(term.session))continue;
    const row=bySession.get(term.session) || {session:term.session,title:term.title,time:term.time};
    bySession.set(term.session,{...row,terminalId:term.id});
  }
  return [...bySession.values()].sort((a,b)=>b.time-a.time);
}
module.exports={transcripts,sessionId,importMessages,discover};
