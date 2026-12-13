const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile,spawn}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const readline=require('node:readline');
const formats=require('./file-formats.cjs');
const {localChatRef}=require('./chat-markdown.js');
const host=path.join(__dirname,'native','host.exe');
const MAX=20*1024*1024, MAX_FILES=10;
const images={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp'};
const bad=name=>/[<>:"|?*\x00-\x1f]/.test(name) || /[ .]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name);
function relative(folder,input) {
  if(typeof input!=='string' || input.includes('\0'))throw Error('Недопустимый путь.');
  const rel=path.relative(folder,path.resolve(folder,input));
  if(path.isAbsolute(rel) || rel==='..' || rel.startsWith('..'+path.sep) || rel.split(path.sep).some(bad))throw Error('Файл за пределами проекта.');
  return rel.split(path.sep).join('/');
}
async function resolveLocal(folder,input) {
  const rel=relative(folder,input);
  let current=folder;
  for(const name of rel.split('/').filter(Boolean)){
    current=path.join(current,name);
    if((await fs.lstat(current)).isSymbolicLink())throw Error('Переход по ссылке недоступен.');
  }
  relative(folder,await fs.realpath(current));
  const st=await fs.stat(current);
  if(st.isFile() && st.nlink!==1)throw Error('Файл с несколькими жёсткими ссылками недоступен.');
  return current;
}
async function list(folder,dir='',since) {
  const root=await resolveLocal(folder,dir);
  let version;
  if(typeof since==='string'){
    const stat=await fs.stat(root,{bigint:true});
    if(!stat.isDirectory())throw Error('Папка недоступна.');
    version=[stat.ino,stat.mtimeNs,stat.ctimeNs].join('/');
    if(since===version)return {version};
  }
  const entries=await fs.readdir(root,{withFileTypes:true});
  const rows=entries.filter(e=>!e.isSymbolicLink() && (e.isFile() || e.isDirectory())).map(e=>({
    dir:e.isDirectory(),name:e.name,path:relative(folder,path.join(root,e.name))
  })).sort((a,b)=>Number(b.dir)-Number(a.dir)||a.name.localeCompare(b.name,'ru',{numeric:true}));
  return version?{version,entries:rows}:rows;
}
const documentTypes=new Set(['.txt','.md','.markdown','.csv','.tsv','.pdf','.docx','.xlsx','.pptx',
  '.odt','.ods','.odp','.png','.jpg','.jpeg','.gif','.webp','.bmp']);
function canOpenDocument(rel){
  return typeof rel==='string' && rel.length<=4096 && !path.isAbsolute(rel) && !/[\u202a-\u202e\u2066-\u2069]/.test(rel) &&
    documentTypes.has(path.extname(rel).toLowerCase()) && rel.split(/[\\/]/).every(part=>part && !bad(part));
}
async function openDocument(folder,rel,confirm,isCurrent,openPath=file=>require('electron').shell.openPath(file)){
  if(!canOpenDocument(rel))throw Error('Выберите документ или изображение внутри проекта.');
  if(!isCurrent())throw Error('Проект изменился.');
  const file=await resolveLocal(folder,rel);
  const child=spawn(host,['hold-document',folder,path.normalize(rel)],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});
  const lines=readline.createInterface({input:child.stdout});
  const closed=new Promise(resolve=>child.once('close',resolve));
  const ready=new Promise(resolve=>{
    lines.once('line',line=>resolve(line==='ready'));
    child.once('error',()=>resolve(false));
    child.once('close',()=>resolve(false));
  });
  try{
    if(!await ready)throw Error('Документ недоступен или занят другой программой.');
    if(!isCurrent() || !await confirm(file))return {opened:false,message:'Открытие отменено.'};
    if(!isCurrent() || child.exitCode!==null || child.signalCode)throw Error('Проект или файл изменился.');
    const error=await openPath(file);
    if(error)throw Error('Windows не удалось открыть документ. '+error);
    return {opened:true,message:'Документ передан приложению Windows.'};
  }finally{
    lines.close();
    child.stdin.end('done\n');
    await closed;
  }
}
async function createEntry(folder,{name,dir='',kind,content}) {
  if(typeof name!=='string' || name.length>255 || !name.trim() || /[\\/]/.test(name) || bad(name) ||
     !['file','folder'].includes(kind))throw Error('Введите допустимое имя файла или папки.');
  const parent=await resolveLocal(folder,dir);
  const target=path.join(parent,name),rel=relative(folder,target);
  if(content!==undefined && (kind!=='file' || typeof content!=='string' || content.includes('\0') || Buffer.byteLength(content)>1024*1024))
    throw Error('Для нового файла укажите текст до 1 МиБ.');
  try{
    const args=content===undefined?['create',folder,path.normalize(rel),kind]:
      ['create-text',folder,path.normalize(rel),String(Buffer.byteLength(content))];
    const result=execute(host,args,{windowsHide:true,timeout:10000});
    if(content!==undefined){
      result.child.stdin.on('error',()=>{});
      result.child.stdin.end(content,'utf8');
    }
    await result;
  }catch{
    if(await fs.lstat(target).catch(()=>null))throw Error('Такое имя уже занято.');
    throw Error('Не удалось создать файл или папку в проекте.');
  }
  return {name,path:rel,dir:kind==='folder'};
}
function revision(st){
  if(!st.isFile())throw Error('Выберите файл.');
  return [st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
}
async function stamp(folder,ref){
  const read=async file=>revision(await fs.stat(await resolveLocal(folder,file),{bigint:true}));
  const main=await read(ref.path);
  if(!Array.isArray(ref.related) || !ref.related.length)return main;
  const related=ref.related.slice(0,128);
  const versions=await Promise.all(related.map(file=>read(file).catch(()=>'missing')));
  return [main,...versions].join('|');
}
async function bounded(file){
  const handle=await fs.open(file,'r');
  try{
    const st=await handle.stat();
    if(!st.isFile() || st.size>MAX)throw Error('Можно открыть обычный файл размером до 20 МиБ.');
    const chunks=[];let total=0;
    for await(const b of handle.createReadStream({autoClose:false})){
      if((total+=b.length)>MAX)throw Error('Файл превысил 20 МиБ.');chunks.push(b);
    }
    return Buffer.concat(chunks,total);
  }finally{await handle.close();}
}
async function readAsset(root,rel){
  const result=await execute(host,['preview',root,path.normalize(relative(root,rel))],
    {encoding:'buffer',windowsHide:true,maxBuffer:MAX+1024,timeout:10000});
  return result.stdout;
}
function storage(profile,ref){
  if(typeof ref?.name!=='string' || !ref.name || ref.name!==path.basename(ref.name) || bad(ref.name) ||
     !/^[a-f0-9]{64}$/.test(ref.id))throw Error('Некорректное вложение.');
  return path.join(profile,'attachments',ref.id,ref.name);
}
async function link(folder,input){
  if(typeof folder!=='string' || !path.isAbsolute(folder) || !input || relative(folder,input)!==input)
    throw Error('Укажите относительный путь к файлу проекта.');
  const file=await resolveLocal(folder,input);
  const stat=await fs.lstat(file);
  if(!stat.isFile() || stat.nlink!==1)throw Error('Выберите обычный файл проекта.');
  return {name:path.basename(file),path:input,link:true,delivery:'path',size:stat.size};
}
async function snapshot(profile,file,project){
  if(project)return attachProject(profile,project,{path:relative(project,file)});
  const bytes=await bounded(file);
  const ref=await storeBytes(profile,path.basename(file),bytes);
  ref.delivery=delivery(ref.name,bytes);
  return ref;
}
// Validate the whole selection before writing any snapshots. A project path
// replaces its previous copy or link in the composer, never in saved history.
async function attachProject(profile,folder,{path:single,paths,link:onlyPath,existing=[]}){
  const batch=paths!==undefined;
  const selection=batch?paths:[single];
  if(!Array.isArray(selection) || !selection.length || !Array.isArray(existing))
    throw Error('Выберите файлы проекта.');
  if(selection.length>MAX_FILES || existing.length>MAX_FILES)throw Error('До 10 вложений на сообщение.');
  const chosen=new Set(selection);
  const keep=existing.filter(ref=>!chosen.has(ref.link?ref.path:ref.source));
  if(keep.length+chosen.size>MAX_FILES)throw Error('До 10 вложений на сообщение.');
  const selected=[];
  for(const name of chosen)selected.push(await link(folder,name));
  if(onlyPath===true)return batch?selected:selected[0];
  let retained=0;
  for(const ref of keep){
    if(!ref.link)retained+=(await fs.stat(storage(profile,ref))).size;
  }
  const limit=()=>Error('Копии занимают больше 20 МиБ. Для крупных файлов выберите «Только путь».');
  if(selected.some(ref=>ref.size>MAX))
    throw Error('Файл больше 20 МиБ. Выберите «Только путь», чтобы передать его без копирования.');
  if(selected.reduce((total,ref)=>total+ref.size,retained)>MAX)throw limit();
  // A file can grow or disappear after stat. Keep at most one message in
  // memory and check the actual bytes before committing the first copy.
  const pending=[];
  let total=retained;
  for(const item of selected){
    const bytes=await readAsset(folder,item.path);
    if((total+=bytes.length)>MAX)throw limit();
    pending.push({name:item.name,source:item.path,bytes,delivery:delivery(item.name,bytes)});
  }
  const refs=await storeCopies(profile,pending);
  return batch?refs:refs[0];
}
// A failed multi-file write must not remove a copy reused by history or a
// concurrent screenshot. Serialize commits per profile, leave reads parallel.
const copyWrites=new Map();
async function storeCopies(profile,items){
  const previous=copyWrites.get(profile) || Promise.resolve();
  const task=previous.catch(()=>{}).then(async()=>{
    const refs=[],created=[],folders=new Set();
    try{
      for(const {name,bytes,...meta} of items){
        const ref=await writeCopy(profile,name,bytes,created,folders);
        refs.push({...ref,...meta});
      }
      return refs;
    }catch(error){
      for(const file of created)await fs.rm(file,{force:true}).catch(()=>{});
      // Remove only new, empty hash directories. A hash can contain other names.
      for(const dir of folders)await fs.rmdir(dir).catch(()=>{});
      throw error;
    }
  });
  copyWrites.set(profile,task);
  try{return await task;}
  finally{if(copyWrites.get(profile)===task)copyWrites.delete(profile);}
}
async function storeBytes(profile,name,bytes){
  return (await storeCopies(profile,[{name,bytes}]))[0];
}
async function writeCopy(profile,name,bytes,created,folders){
  const ref={name,id:crypto.createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
  const dest=storage(profile,ref);
  const dir=path.dirname(dest);
  if(await fs.mkdir(dir,{recursive:true}))folders.add(dir);
  const prior=await fs.lstat(dest).catch(error=>{if(error.code!=='ENOENT')throw error;});
  const tmp=dest+'.'+crypto.randomUUID()+'.tmp';
  try{
    await fs.writeFile(tmp,bytes);
    try{
      await fs.rename(tmp,dest);
      if(!prior)created.push(dest);
    }
    catch(error){
      // On Windows a transcript preview can hold the same image open during import.
      // Accept the existing attachment only after checking its location and exact bytes.
      if(!['EPERM','EACCES','EBUSY','EEXIST'].includes(error.code))throw error;
      const existing=await resolveLocal(profile,dest).then(bounded).catch(()=>null);
      if(!existing?.equals(bytes))throw error;
    }
  }finally{await fs.rm(tmp,{force:true});}
  return ref;
}
function textOf(bytes){
  if(bytes[0]===255 && bytes[1]===254)return bytes.subarray(2).toString('utf16le');
  if(bytes.includes(0))return null;
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return null;}
}
function delivery(name,bytes){
  const ext=path.extname(name).toLowerCase();
  if((images[ext] || ext==='.pdf') && bytes.length<=5*1024*1024)return 'full';
  if(['.docx','.xlsx','.pptx'].includes(ext))return 'office';
  const text=textOf(bytes);
  return text!==null && text.length<=100000?'text':'path';
}
async function markupPreview(folder,file,html,layout){
  let remaining=(layout?20:5)*1024*1024;
  const related=new Map();
  function withAssets(preview){
    return {...preview,related:[...related.keys()],revisions:[...related.values()]};
  }
  async function load(base,url,tag){
    if(typeof url!=='string' || url.length>1024)return;
    try{
      const name=decodeURIComponent(url.split(/[?#]/)[0]);
      if(!name || path.isAbsolute(name) || name.includes(':'))return;
      const rel=relative(folder,path.resolve(path.dirname(base),name));
      const ext=path.extname(rel).toLowerCase();
      if(tag==='link' && ext!=='.css' || tag==='slide' && !['.htm','.html'].includes(ext) || tag==='img' && !images[ext])return;
      // Templates are often written before their slides, styles or images.
      // Keep the missing path in the same stamp that tracks existing assets.
      if(related.size<128 && !related.has(rel))related.set(rel,'missing');
      const target=await resolveLocal(folder,rel);
      const st=await fs.stat(target,{bigint:true});
      if(related.has(rel))related.set(rel,revision(st));
      if(st.size>remaining)return;
      const data=await readAsset(folder,rel);
      if(data.length>remaining)return;
      remaining-=data.length;
      if(tag==='img')return 'data:'+images[ext]+';base64,'+data.toString('base64');
      const source=textOf(data);
      if(tag==='slide')return source===null?null:{target,source};
      return source;
    }catch{return;}
  }
  const clean=(source,base,notes)=>formats.cleanMarkup(source,(url,tag)=>load(base,url,tag),notes);
  if(!layout)return withAssets({kind:'html',body:await clean(html,file)});
  const {manifest,kind}=layout;
  const title=typeof manifest.title==='string'?manifest.title:path.basename(file);
  const entries=kind==='canvas'?manifest.boards:manifest.slides;
  const order=Array.isArray(manifest.order)?manifest.order:Array.isArray(entries)?entries:[];
  const shared=manifest.format?.shared;
  let styles='';
  const stylesheets=Array.isArray(shared)?shared.slice(0,20):shared?[shared]:[];
  if(kind==='deck' && !stylesheets.includes('deck.css'))stylesheets.unshift('deck.css');
  for(const name of stylesheets){
    let css=await load(file,name,'link');
    if(!css && name==='deck.css' && kind==='deck')
      css=await load(file,'../deck.css','link') || await load(file,'slides/deck.css','link');
    if(css)styles+='<style>'+css.replaceAll('<','\\3c ')+'</style>';
  }
  function lookup(value){
    if(typeof value!=='string' || !entries)return value;
    const match=Array.isArray(entries)?entries.find(row=>row?.id===value):Object.hasOwn(entries,value)?entries[value]:null;
    return match || value;
  }
  async function slide(value){
    const entry=lookup(value);
    const name=typeof entry==='string'?entry:entry?.file || entry?.path || entry?.id;
    if(typeof name!=='string' || !name || name.length>1024 || path.isAbsolute(name))return;
    const local=/\.html?$/i.test(name)?name:name+'.html';
    const candidate=kind==='deck' && !/^slides[\\/]/i.test(local)?'slides/'+local:local;
    const item=await load(file,candidate,'slide') || (candidate!==local && await load(file,local,'slide'));
    if(!item)return;
    const ref={path:relative(folder,item.target),name:path.basename(item.target)};
    const notes=[];
    const body=styles+await clean(item.source,item.target,kind==='deck'?notes:null);
    if(typeof entry?.notes==='string')notes.unshift(entry.notes);
    return {body,ref,notes:notes.join('\n\n').trim()};
  }
  if(kind==='canvas'){
    const boards=Array.isArray(manifest.boards)?manifest.boards:[];
    for(const entry of [manifest.launch,...order.slice(0,30),...boards.slice(0,30)]){
      const item=await slide(entry);
      if(item)return withAssets({kind:'html',title,body:item.body,launch:item.ref});
    }
    return withAssets({kind:'html',title,body:'<p>В проекте не найден стартовый HTML-файл макета.</p>'});
  }
  const slides=[];
  const size=manifest.format?.size || manifest.format || manifest.size || manifest;
  function dimension(value,fallback){
    const number=Number(value);
    return Number.isFinite(number) && number>=64 && number<=8192?Math.round(number):fallback;
  }
  const width=dimension(size.width ?? manifest.width,1280);
  const height=dimension(size.height ?? manifest.height,720);
  let output=0;
  for(const value of order.slice(0,100)){
    const entry=lookup(value),item=await slide(value);
    const slideTitle=typeof entry?.title==='string'?entry.title:'Слайд '+(slides.length+1);
    const body=item?.body ?? '<p>Файл слайда недоступен.</p>';
    output+=Buffer.byteLength(body);
    if(output>24*1024*1024)break;
    slides.push({title:slideTitle,body,notes:item?.notes || '',width:dimension(entry?.width,width),height:dimension(entry?.height,height)});
  }
  if(slides.length<order.length)slides.push({title:'Ограничение просмотра',body:'<p>Показаны первые '+slides.length+' слайдов.</p>'});
  if(slides.length)return withAssets({kind:'deck',title,width,height,slides,body:slides[0].body});
  return {kind:'html',title,body:'<p>В презентации нет слайдов.</p>'};
}
async function preview(folder,profile,ref){
  const file=ref.id?storage(profile,ref):await resolveLocal(folder,ref.path);
  if(!ref.id && (await fs.stat(file)).size>MAX)
    throw Error('Предпросмотр доступен до 20 МиБ. Для больших файлов можно передать только путь в проекте.');
  const ext=path.extname(file).toLowerCase();
  const bytes=ref.id?await bounded(file):await readAsset(folder,file);
  const info={name:path.basename(file),size:bytes.length};
  if(images[ext] || ext==='.svg')return {...info,kind:'image',url:'data:'+(images[ext]||'image/svg+xml')+';base64,'+bytes.toString('base64')};
  if(ext==='.pdf')return {...info,kind:'pdf',bytes};
  if(ext==='.xlsx')return {...info,kind:'sheets',sheets:await formats.office(bytes,ext,{workbook:true,page:ref.sheetPage})};
  if(['.docx','.pptx'].includes(ext))return {...info,kind:'html',body:await formats.office(bytes,ext)};
  const text=textOf(bytes);
  if(text===null)return {...info,kind:'unknown'};
  const truncated=text.length>400000,body=text.slice(0,400000);
  if(!truncated){
    if(!ref.id && ext==='.json'){
      let manifest;
      try{manifest=JSON.parse(text);}catch{}
      const canvas=Array.isArray(manifest?.boards) || typeof manifest?.launch==='string' || typeof manifest?.launch?.file==='string';
      const deck=Array.isArray(manifest?.slides) || (Array.isArray(manifest?.order) &&
        manifest.order.every(item=>typeof item==='string' || item?.file || item?.id || item?.path));
      if(canvas || deck){
        const kind=canvas || /(?:^|\.)canvas\.json$/i.test(info.name)?'canvas':'deck';
        const result=await markupPreview(folder,file,null,{kind,manifest});
        if(result.launch || result.related?.some((name,i)=>/\.html?$/i.test(name) && result.revisions[i]!=='missing') ||
           /(?:^|\.)(deck|canvas)\.json$/i.test(info.name))return {...info,...result};
        return {...info,kind:'text',body,truncated,related:result.related,revisions:result.revisions};
      }
    }
    if(['.htm','.html','.md','.markdown'].includes(ext)){
      const html=/^\.m/.test(ext)?await (await import('marked')).marked.parse(text):text;
      if(ref.id)return {...info,kind:'html',body:await formats.cleanMarkup(html)};
      return {...info,...await markupPreview(folder,file,html)};
    }
    if(['.csv','.tsv'].includes(ext))return {...info,kind:'html',body:formats.csv(text,ext)};
  }
  return {...info,kind:'text',body,truncated};
}
async function payload(profile,refs,prompt,folder){
  if(!refs?.length)return {content:prompt,refs:[]};
  if(!Array.isArray(refs)||refs.length>MAX_FILES)throw Error('До 10 вложений на сообщение.');
  const result=[],blocks=[];let size=0;
  // Drafts from previous versions may contain multiple revisions of the same
  // project file. Keep the last selected version without changing old messages.
  const latest=new Map();
  for(const [index,ref] of refs.entries()){
    const source=ref?.link===true?ref.path:ref?.source;
    latest.set(typeof source==='string' && source?source:index,ref);
  }
  for(const ref of latest.values()){
    if(ref?.link===true){
      // Recheck the live project path at send time. Never trust renderer metadata.
      const current=await link(folder,ref.path);
      result.push(current);
      blocks.push({type:'text',text:'Путь в проекте: '+current.path});
      continue;
    }
    const file=storage(profile,ref);
    const st=await fs.stat(file);
    if((size+=st.size)>MAX)throw Error('Общий размер вложений превышает 20 МиБ.');
    const bytes=await bounded(file);
    if(crypto.createHash('sha256').update(bytes).digest('hex')!==ref.id)throw Error('Копия вложения изменилась.');
    const how=delivery(ref.name,bytes);
    const saved={name:ref.name,id:ref.id,size:bytes.length,delivery:how};
    if(ref.source){
      if(relative(folder||profile,ref.source)!==ref.source || path.basename(ref.source)!==ref.name)
        throw Error('Неверный путь вложения.');
      if(how==='path' && folder)await link(folder,ref.source);
      saved.source=ref.source;
    }
    result.push(saved);
    const ext=path.extname(ref.name).toLowerCase(),mime=images[ext];
    blocks.push({type:'text',text:'Вложение: '+ref.name+(ref.source?'\nПуть в проекте: '+ref.source:'')});
    if(how==='full' && mime)blocks.push({type:'image',source:{type:'base64',media_type:mime,data:bytes.toString('base64')}});
    else if(how==='full')blocks.push({type:'document',source:{type:'base64',media_type:'application/pdf',data:bytes.toString('base64')}});
    else if(how==='office'){
      const text=await formats.office(bytes,ext,{plainText:true});
      blocks.push({type:'text',text:text.slice(0,100000)+(text.length>100000?'\n[Извлечение сокращено]':'')});
    }else if(how==='text')blocks.push({type:'text',text:textOf(bytes)});
  }
  blocks.push({type:'text',text:prompt||'Посмотри приложенные файлы.'});
  return {content:blocks,refs:result};
}
async function mentions(folder,text){
  const refs=[],candidates=new Set();
  if(!/[\x60\[]/.test(text))return refs;
  try{
    const {marked}=await import('marked');
    marked.walkTokens(marked.lexer(String(text)),token=>{
      if(candidates.size>=80)return;
      let candidate;
      if(token.type==='link' || token.type==='image')candidate=localChatRef(token.href)?.path;
      else if(token.type==='codespan')candidate=token.text.replace(/^\/project\//,'');
      if(candidate && candidate.length<=1000 && path.extname(candidate))candidates.add(candidate);
    });
  }catch{return refs;}
  for(const candidate of candidates){
    if(refs.length>=20)break;
    try{const file=await resolveLocal(folder,candidate);
      const rel=relative(folder,file);
      if(!refs.some(x=>x.path===rel) && (await fs.stat(file)).isFile())refs.push({path:rel,name:path.basename(file)});
    }catch{}
  }
  return refs;
}
module.exports={storage,createEntry,canOpenDocument,openDocument,stamp,list,relative,resolveLocal,snapshot,attachProject,link,storeBytes,preview,payload,mentions,readAsset,MAX_FILES};
