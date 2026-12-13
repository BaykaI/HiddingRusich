let attachments=[];
function fileMessage(error){
  el('message').textContent=String(error?.message||error).replace(/^Error invoking remote method 'dock': Error: /,'');
}
function clearAttachments(){attachments=[];el('chips').replaceChildren();}
const deliveryLabels={full:'целиком',pdfText:'текст PDF',office:'извлечённый текст до 100 тыс. знаков',text:'текст',path:'только путь'};
function commitAttachments(refs){
  addAttachments(refs);
  saveDrafts();
}
function attachmentKey(ref){
  // One choice per project path, including a switch between snapshot and link.
  const path=ref.link?ref.path:ref.source;
  return path?'project:'+path:JSON.stringify([ref.id,ref.name]);
}
function addAttachments(refs){
  // May also run during draft restoration. Only explicit user edits persist.
  const merged=new Map([...attachments,...refs].map(ref=>[attachmentKey(ref),ref]));
  const next=[...merged.values()];
  if(next.length>10)throw Error('До 10 файлов на сообщение.');
  if(next.reduce((n,f)=>n+(f.link?0:f.size),0)>20*1024*1024)
    throw Error('Копии занимают больше 20 МиБ. Для крупных файлов выберите «Только путь».');
  attachments=next;
  el('chips').replaceChildren(...attachments.map(ref=>{
    const chip=document.createElement('span');chip.className='chip';
    const path=ref.source || ref.path || ref.name;
    chip.append(document.createTextNode(path));
    const delivery=provider==='codex' && ref.delivery==='full' && /\.pdf$/i.test(ref.name)?'pdfText':ref.delivery;
    if(deliveryLabels[delivery]){
      const how=document.createElement('span');
      how.className='delivery '+delivery;how.textContent='· '+deliveryLabels[delivery];chip.append(how);
      chip.title=path+'\n'+(delivery==='pdfText'?'Codex получит текст PDF без изображений. Для сканов выберите «Только путь».':
        delivery==='path'?'По пути доступна текущая версия файла из проекта.':'В чат отправится содержимое из сохранённой копии вложения.');
    }
    const remove=button('×',()=>{attachments=attachments.filter(x=>x!==ref);commitAttachments([]);});
    remove.type='button';remove.setAttribute('aria-label','Убрать '+path);chip.append(remove);return chip;
  }));
  controls();
}
async function pdfPreview(container,bytes){
  const pdfjs=await import('./node_modules/pdfjs-dist/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('./node_modules/pdfjs-dist/build/pdf.worker.mjs',location.href).href;
  const task=pdfjs.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:true,useWasm:false});
  const doc=await task.promise;
  if(!container.isConnected){await task.destroy();return;}
  const nav=document.createElement('div'),pageLabel=document.createElement('span'),canvas=document.createElement('canvas');
  let number=1;
  const prev=button('Назад',()=>render(number-1)),next=button('Далее',()=>render(number+1));
  prev.type=next.type='button';nav.className='pdf-nav';nav.append(prev,pageLabel,next);container.replaceChildren(nav,canvas);
  const cleanup=new MutationObserver(()=>{if(!container.isConnected){cleanup.disconnect();task.destroy().catch(()=>{});}});
  cleanup.observe(document.body,{subtree:true,childList:true});
  async function render(n){
    prev.disabled=next.disabled=true;
    try{
      const page=await doc.getPage(n);number=n;
      const base=page.getViewport({scale:1});
      const view=page.getViewport({scale:Math.min(1.75,1400/base.width,2200/base.height)});
      canvas.width=Math.ceil(view.width);canvas.height=Math.ceil(view.height);
      await page.render({canvas,viewport:view}).promise;
      pageLabel.textContent=n+' / '+doc.numPages;
    }catch(e){if(container.isConnected)pageLabel.textContent='Не удалось отобразить страницу.';}
    finally{prev.disabled=n<=1;next.disabled=n>=doc.numPages;}
  }
  await render(1);
}
function staticFrame(title,html){
  const frame=document.createElement('iframe');
  frame.title=title;frame.setAttribute('sandbox','');frame.referrerPolicy='no-referrer';
  frame.srcdoc=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <style>body{margin:18px;font:15px/1.5 system-ui;color:#392b21;overflow-wrap:anywhere}table{border-collapse:collapse}td,th{border:1px solid #d5c7b2;padding:4px 8px}img{max-width:100%}pre{white-space:pre-wrap}</style>`+html;
  return frame;
}
function slidePage(slide){
  const stage=document.createElement('div'),width=slide.width || 1280,height=slide.height || 720;
  stage.className='slide-stage';
  stage.style.aspectRatio=width+'/'+height;
  stage.style.maxWidth=(72*width/height)+'vh';
  const frame=staticFrame(slide.title,'<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>'+slide.body);
  frame.style.width=width+'px';
  frame.style.height=height+'px';
  frame.style.minHeight='0';
  frame.loading='lazy';
  stage.append(frame);
  const resize=new ResizeObserver(([entry])=>{
    frame.style.transform='scale('+entry.contentRect.width/width+')';
  });
  resize.observe(stage);
  return stage;
}
function showDeck(area,slides,view){
  const nav=document.createElement('nav'),pages=document.createElement('div'),label=document.createElement('span');
  area.classList.add('deck');nav.className='deck-nav';pages.className='deck-pages';
  const prev=button('←',()=>move(-1)),next=button('→',()=>move(1));
  const all=button('Все слайды',()=>{view.all=!view.all;draw();});
  prev.title='Предыдущий слайд';next.title='Следующий слайд';
  for(const b of [prev,next,all])b.type='button';
  nav.append(prev,label,next,all);area.replaceChildren(nav,pages);
  function move(delta){
    view.index=Math.max(0,Math.min(view.index+delta,slides.length-1));draw();
  }
  function draw(){
    view.index=Math.min(view.index||0,slides.length-1);
    label.textContent=view.all?'Всего '+slides.length:(view.index+1)+' / '+slides.length;
    label.title=slides[view.index].title;
    prev.disabled=view.all || view.index===0;
    next.disabled=view.all || view.index===slides.length-1;
    all.textContent=view.all?'Один слайд':'Все слайды';
    pages.replaceChildren();
    for(const [index,slide] of slides.entries()){
      if(!view.all && index!==view.index)continue;
      if(view.all){
        const pick=button((index+1)+' · '+slide.title,()=>{view.index=index;view.all=false;draw();});
        pick.type='button';pages.append(pick);
      }
      pages.append(slidePage(slide));
      if(slide.notes){
        const note=document.createElement('details'),title=document.createElement('summary'),text=document.createElement('p');
        note.className='slide-notes';
        title.textContent='Заметки к слайду';
        text.textContent=slide.notes;
        note.open=Boolean(view.notes);
        note.ontoggle=()=>{if(note.isConnected)view.notes=note.open;};
        note.append(title,text);
        pages.append(note);
      }
    }
    area.scrollTop=0;
  }
  nav.onkeydown=event=>{
    if(!view.all && ['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();move(event.key==='ArrowRight'?1:-1);
    }
  };
  draw();
}
function showSheets(area,sheets,view,load,focus){
  const active=sheets.findIndex(item=>item.body!==undefined),sheet=sheets[active];
  if(!sheet){area.textContent='В книге нет доступных листов.';return;}
  const tabs=document.createElement('div'),body=document.createElement('div'),nav=document.createElement('nav');
  tabs.setAttribute('role','tablist');
  tabs.setAttribute('aria-label','Листы книги');
  tabs.className='sheet-tabs';
  body.setAttribute('role','tabpanel');
  body.setAttribute('aria-label',sheet.name);
  nav.className='sheet-pages';
  nav.setAttribute('aria-label','Диапазон листа');
  area.classList.add('workbook');
  area.replaceChildren(tabs,body,nav);
  view.sheetPage={name:sheet.name,row:sheet.row,column:sheet.column};
  (view.sheetPositions ||= new Map()).set(sheet.name,view.sheetPage);
  async function display(page,restore){
    if(area.hasAttribute('aria-busy'))return;
    area.setAttribute('aria-busy','true');
    try{
      const result=await load(page);
      if(!area.isConnected)return;
      if(result.kind!=='sheets')throw Error('Формат файла изменился. Откройте его заново.');
      showSheets(area,result.sheets,view,load,restore);
    }catch(error){
      body.textContent=error.message.replace(/^Error invoking remote method 'dock': Error: /,'');
    }finally{area.removeAttribute('aria-busy');}
  }
  const choose=index=>display(view.sheetPositions.get(sheets[index].name) || {name:sheets[index].name},'tab');
  for(const [index,sheet] of sheets.entries()){
    const tab=button(sheet.name,()=>choose(index));
    tab.type='button';
    tab.setAttribute('role','tab');
    tab.tabIndex=index===active?0:-1;
    tab.setAttribute('aria-selected',String(index===active));
    tab.onkeydown=event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      event.preventDefault();
      const next=index+(event.key==='ArrowLeft'?-1:1);
      if(event.key==='Home')choose(0);
      else if(event.key==='End')choose(sheets.length-1);
      else choose((next+sheets.length)%sheets.length);
    };
    tabs.append(tab);
  }
  function controls(axis,label,previous,next){
    const count=sheet[axis+'Count'],current=sheet[axis];
    if(count<=1)return;
    const group=document.createElement('div'),range=document.createElement('span');
    range.textContent=label+' '+sheet[axis+'Label'];
    function jump(page,key){display({...view.sheetPage,[axis]:page},key);}
    function arrow(icon,target,key,title){
      const b=button(icon,()=>jump(target,key));
      b.type='button';b.disabled=target<0 || target>=count;
      b.title=title;b.setAttribute('aria-label',title);b.dataset.sheetStep=key;
      return b;
    }
    group.append(arrow(axis==='row'?'↑':'←',current-1,axis+'-prev',previous),range,
      arrow(axis==='row'?'↓':'→',current+1,axis+'-next',next));
    if(count>2){
      const field=document.createElement('input');
      field.type='number';field.min='1';field.max=String(count);field.value=String(current+1);
      field.dataset.sheetStep=axis;
      field.setAttribute('aria-label',axis==='row'?'Страница по строкам':'Страница по столбцам');
      field.onchange=()=>{
        if(!field.checkValidity() || !field.value){field.value=String(current+1);return;}
        jump(field.valueAsNumber-1,axis);
      };
      field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();field.blur();}};
      group.append(field,'из '+count);
    }
    nav.append(group);
  }
  controls('row','Строки','Предыдущие строки','Следующие строки');
  controls('column','Столбцы','Предыдущие столбцы','Следующие столбцы');
  nav.hidden=!nav.childElementCount;
  body.replaceChildren(staticFrame(sheet.name,sheet.body));
  tabs.scrollLeft=tabs.children[active].offsetLeft-tabs.offsetLeft;
  if(focus){
    const button=nav.querySelector('[data-sheet-step="'+focus+'"]');
    (button && !button.disabled?button:button?.parentElement.querySelector('button:enabled') || tabs.children[active]).focus();
  }
}
function sheetView(from){
  return from?.sheetPage?{sheetPage:{...from.sheetPage},sheetPositions:new Map(from.sheetPositions)}:{};
}
const filePreviews=new Map();
async function showPreview(host,ref,existing){
  const project=state.project;
  const area=document.createElement('div');area.className='preview-area';area.textContent='Загрузка…';host.replaceChildren(area);
  const side=host===el('artifact-body');
  const view=existing || {ref,project};
  if(!side && !ref.id){
    view.area=area;
    view.loading=true;
    filePreviews.set(host,view);
  }
  try{
    if(!side && !ref.id)view.stamp=await window.dock('preview-stamp',{project,ref:{path:ref.path}}).catch(()=>'missing');
    const owner=side && artifact?artifact:view;
    const load=sheetPage=>window.dock('preview',{project,ref:sheetPage?{...ref,sheetPage}:ref});
    const p=await load(owner.sheetPage);
    if(!area.isConnected || project!==state.project)return;
    if(view.stamp){
      view.related=p.related;
      view.stamp=[view.stamp,...(p.revisions || [])].join('|');
    }
    if(host===el('artifact-body') && artifact){
      artifact.launch=p.launch;
      if(typeof artifact.stamp==='string'){
        artifact.related=p.related;
        artifact.stamp=[artifact.stamp.split('|')[0],...(p.revisions || [])].join('|');
      }
      el('artifact-play').hidden=!p.launch && !/\.html?$/i.test(ref.path || ref.name);
    }
    if(host===el('file-body')){
      el('file-play').hidden=!p.launch && !/\.html?$/i.test(ref.path || ref.name);
      if(p.launch)el('file-play').onclick=()=>{el('file-dialog').close();openArtifact(ref);artifact.launch=p.launch;playArtifact(artifact);};
    }
    if(p.kind==='deck'){
      showDeck(area,p.slides,owner.deck||={});return;
    }
    if(p.kind==='sheets'){showSheets(area,p.sheets,owner,load);return;}
    if(p.kind==='html'){area.replaceChildren(staticFrame(p.name,p.body));return;}
    const element=document.createElement(p.kind==='image'?'img':'pre');
    if(p.kind==='pdf'){await pdfPreview(area,p.bytes);return;}
    if(p.kind==='image'){element.src=p.url;element.alt=p.name;}
    else if(p.kind==='text')element.textContent=p.body+(p.truncated?'\n… Показаны первые 400 000 символов.':'');
    else element.textContent='Для этого формата доступно вложение без предпросмотра.';
    area.replaceChildren(element);
  }catch(e){
    if(host===el('file-body') && area.isConnected)el('file-play').hidden=true;
    area.textContent=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');
  }finally{view.loading=false;}
}
async function updateFilePreviews(){
  for(const [host,view] of filePreviews){
    const current=()=>view.area.isConnected && view.project===state.project && filePreviews.get(host)===view;
    if(!current()){filePreviews.delete(host);continue;}
    if(view.loading)continue;
    const ref={path:view.ref.path,related:view.related};
    const stamp=await window.dock('preview-stamp',{project:view.project,ref}).catch(()=>'missing');
    if(current() && view.stamp!==stamp)await showPreview(host,view.ref,view);
  }
}
function supportsWindows(ref){
  return !ref.id && /\.(?:txt|md|markdown|csv|tsv|pdf|docx|xlsx|pptx|odt|ods|odp|png|jpe?g|gif|webp|bmp)$/i.test(ref.path || '');
}
async function requestDocument(ref){
  const project=state.project;
  try{
    const result=await window.dock('open-document',{project,path:ref.path});
    if(project===state.project)el('message').textContent=result.message;
  }catch(e){fileMessage(e);}
}
async function requestCst(ref){
  const project=state.project;
  try{
    const result=await window.dock('open-cst',{project,path:ref.path});
    el('message').textContent=result.message;
  }catch(e){fileMessage(e);}
}
function revealFileButton(path){
  const project=state.project;
  const reveal=button('Показать в Проводнике',()=>window.dock('reveal-file',{project,path}).catch(fileMessage));
  reveal.type='button';reveal.className='reveal-file';reveal.title=path;
  return reveal;
}
function publicationCard(details){
  const block=document.createElement('section');
  block.className='publication';
  const title=document.createElement('strong');title.textContent=details.title || 'Claude Design';
  const heading=document.createElement('div');heading.append(title);block.append(heading);
  if(details.path){
    const path=document.createElement('small');path.textContent=details.path;heading.append(path);
    const show=button('Предпросмотр',()=>openArtifact(details));
    show.type='button';block.append(show,revealFileButton(details.path));
  }
  if(details.url){
    const open=projectLink(details.url);open.textContent='Открыть в Claude ↗';block.append(open);
    if(/^https:\/\/(?:www\.)?claude\.ai\/(?:(?:public|code)\/)?(?:artifacts?|design|share)\/[a-z0-9_-]+\/?(?:[?#].*)?$/i.test(details.url)){
      const project=state.project;
      const guest=button('Открыть без входа',async()=>{
        guest.disabled=true;
        try{await window.dock('guest-result',{project,url:details.url});}
        catch(error){fileMessage(error);}
        finally{guest.disabled=false;}
      });
      guest.type='button';guest.className='guest-result';
      guest.title='Посмотреть ссылку в отдельном окне без учётных данных проекта. Права доступа не изменятся.';
      block.append(guest);
    }
  }
  return block;
}
function fileCard(ref){
  const card=document.createElement('details'),head=document.createElement('summary'),host=document.createElement('div');
  const view={ref,project:state.project};
  card.className='file-card';head.textContent=(ref.id || ref.link?'Вложение · ':'Результат · ')+(ref.source || ref.path || ref.name);
  const hint=document.createElement('small');hint.textContent=deliveryLabels[ref.delivery] || 'Предпросмотр';head.append(hint);
  card.append(head,host);
  const oversized=ref.link && ref.size>20*1024*1024;
  if(!oversized){
    const side=button('Рядом с чатом',()=>openArtifact(ref,view));side.type='button';side.className='open-side';card.append(side);
  }
  if(!oversized && /\.html?$/i.test(ref.path || ref.name || '')){
    const full=button('Развернуть макет',()=>openProjectFile(ref,true));full.type='button';card.append(full);
  }
  if(supportsWindows(ref)){const b=button('Открыть в Windows…',()=>requestDocument(ref));b.type='button';card.append(b);}
  if(!ref.id && /\.cst$/i.test(ref.path || '')){const b=button('Открыть в CST…',()=>requestCst(ref));b.type='button';card.append(b);}
  if(ref.path && !ref.id)card.append(revealFileButton(ref.path));
  if(oversized)host.textContent='Файл больше 20 МиБ. В чат передан путь к текущей версии в проекте.';
  else card.ontoggle=()=>{if(card.open)showPreview(host,ref,view);else host.replaceChildren();};
  return card;
}
function projectLink(url){
  const project=state.project,link=document.createElement('a');
  link.href=url;link.textContent=url;link.title='Открыть в браузере проекта';
  link.onclick=event=>{
    event.preventDefault();
    window.dock('browser-link',{project,url}).catch(fileMessage);
  };
  return link;
}
function appendLinkedText(row,text){
  let start=0;
  for(const match of text.matchAll(/https?:\/\/[^\s<>"`\[\]]+/gi)){
    let url=match[0].replace(/[.,;:!?»]+$/u,'');
    if(url.endsWith(')') && url.split(')').length>url.split('(').length)url=url.slice(0,-1);
    try{new URL(url);}catch{continue;}
    row.append(document.createTextNode(text.slice(start,match.index)),projectLink(url));
    start=match.index+url.length;
  }
  row.append(document.createTextNode(text.slice(start)));
}
function browserShot(entry){
  const project=state.project,figure=document.createElement('figure');
  figure.className='browser-shot';
  const zoom=button('Загрузка снимка…',()=>{});
  zoom.type='button';zoom.disabled=true;
  const caption=document.createElement('figcaption');
  if(entry.pageUrl)caption.append(projectLink(entry.pageUrl));
  else caption.textContent=entry.tool || entry.status || entry.text || 'Изображение инструмента';
  figure.append(zoom,caption);
  window.dock('preview',{project,ref:entry.screenshot}).then(preview=>{
    if(!figure.isConnected || state.project!==project)return;
    const img=document.createElement('img');
    img.alt=entry.text || caption.textContent;img.src=preview.url;
    zoom.replaceChildren(img);zoom.disabled=false;zoom.title='Увеличить снимок';
    zoom.onclick=()=>{
      const dialog=el('shot-dialog'),full=el('shot-image');
      el('shot-title').textContent=entry.text || caption.textContent;
      full.alt=img.alt;full.src=img.src;
      dialog.showModal();
      window.dock('preview-fullscreen',true).catch(fileMessage);
    };
  }).catch(()=>{zoom.textContent='Не удалось загрузить снимок';});
  return figure;
}
function openProjectFile(ref,wide=false,from){
  const dialog=el('file-dialog'),project=state.project;
  const view={ref,project,...sheetView(from)};
  if(!wide && dialog.classList.contains('wide-preview'))window.dock('preview-fullscreen',false).catch(fileMessage);
  dialog.classList.toggle('wide-preview',wide);
  el('file-title').textContent=ref.source || ref.path || ref.name;
  el('file-side').onclick=()=>{dialog.close();openArtifact(ref,view);};
  const play=el('file-play');play.hidden=!/\.html?$/i.test(ref.path || ref.name);
  play.onclick=()=>{dialog.close();openArtifact(ref);playArtifact(artifact);};
  const nativeOpen=el('file-open');nativeOpen.hidden=!supportsWindows(ref);
  nativeOpen.onclick=()=>{dialog.close();requestDocument(ref);};
  const cst=el('file-cst');cst.hidden=!/\.cst$/i.test(ref.path);cst.onclick=()=>{dialog.close();requestCst(ref);};
  const attach=el('file-add'),pathOnly=el('file-link');
  attach.hidden=pathOnly.hidden=Boolean(ref.id);
  attach.disabled=pathOnly.disabled=busy;
  const add=async link=>{
    attach.disabled=pathOnly.disabled=true;
    try{
      const saved=await window.dock('attach-project',{project,path:ref.path,link,existing:attachments});
      if(project===state.project){commitAttachments([saved]);dialog.close();}
    }catch(e){fileMessage(e);dialog.close();}
    finally{attach.disabled=pathOnly.disabled=busy;}
  };
  attach.onclick=()=>add(false);
  pathOnly.onclick=()=>add(true);
  if(!dialog.open)dialog.showModal();
  if(wide)window.dock('preview-fullscreen',true).catch(fileMessage);
  showPreview(el('file-body'),ref,view);
}
// An open folder retains its DOM until the directory entry list changes. This also
// keeps expanded subfolders and the focused row intact while polling other branches.
async function directoryRows(project,dir,since){
  const result=await window.dock('files',{project,path:dir,since});
  return Array.isArray(result)?{entries:result,version:''}:result;
}
const fileTree=new WeakMap();
// The creation target follows the last opened branch, independent of DOM order.
function markDirectory(branch){
  const tree=el('tree');
  if(!tree.contains(branch))return;
  const current=tree.querySelector('details[aria-current]');
  if(!branch.open && !branch.contains(current))return;
  current?.removeAttribute('aria-current');
  const next=branch.open?branch:branch.parentElement.closest('details[data-dir]');
  if(next && !next.closest('details:not([open])'))next.setAttribute('aria-current','location');
}
function creationDirectory(){
  const branch=el('tree').querySelector('details[open][aria-current=location]');
  return branch && !branch.closest('details:not([open])')?branch.dataset.dir:'';
}
async function fillDirectory(host,dir,refresh=false){
  const project=state.project;
  if(!project){host.textContent='Выберите папку проекта.';return;}
  let node=fileTree.get(host);
  if(!node || node.project!==project || node.dir!==dir || !host.firstChild){
    node={project,dir,count:100,version:''};
    fileTree.set(host,node);
    host.textContent='Читаем папку…';
  }
  if(node.loading)return;
  node.loading=true;
  const current=()=>project===state.project && host.isConnected && fileTree.get(host)===node;
  try{
    const {entries,version}=await directoryRows(project,dir,refresh?node.version:'');
    if(!current() || !entries)return;
    node.version=version;
    if(!entries.length){host.textContent='Папка пуста';return;}
    const previous=new Map(Array.from(host.children).map(row=>[row.dataset.dir || row.title,row]));
    const content=document.createDocumentFragment();
    for(const entry of entries.slice(0,node.count)){
      const row=previous.get(entry.path);
      if(row && row.matches(entry.dir?'details':'button')){content.append(row);continue;}
      if(entry.dir){
        const branch=document.createElement('details'),title=document.createElement('summary'),children=document.createElement('div');
        branch.dataset.dir=entry.path;
        title.textContent=entry.name;
        branch.append(title,children);
        branch.ontoggle=()=>{
          markDirectory(branch);
          if(branch.open)fillDirectory(children,entry.path);
        };
        content.append(branch);
      }else{
        const open=button(entry.name,()=>openProjectFile(entry));
        open.title=entry.path;
        content.append(open);
      }
    }
    if(entries.length>node.count){
      const more=button('Показать ещё',()=>{node.count+=100;fillDirectory(host,dir);});
      more.removeAttribute('title');
      content.append(more);
    }
    host.replaceChildren(content);
  }catch(e){
    node.version='';
    if(current())host.textContent=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');
  }finally{node.loading=false;}
}
function refreshFiles(){return fillDirectory(el('tree'),'');}
async function updateTree(){
  if(!el('files').open || !state.project)return;
  const tree=el('tree');
  await fillDirectory(tree,'',true);
  for(const branch of tree.querySelectorAll('details[open]')){
    if(branch.isConnected && !branch.closest('details:not([open])'))
      await fillDirectory(branch.lastElementChild,branch.dataset.dir,true);
  }
}

let picker=null;
function openAttachmentPicker(design=false){
  if(!state.project || picker || busy)return;
  const project=state.project,dialog=el('attachment-picker'),list=el('picker-files');
  const search=el('picker-search'),note=el('picker-note'),submit=el('picker-attach'),pathOnly=el('picker-link');
  const chosen=new Set();
  const current=()=>session===picker && dialog.open && project===state.project;
  const session=picker={refresh:()=>load(directory)};
  let directory,rows=[],version='',reading=false,saving=false,limit=150;
  function message(error){
    if(current())note.textContent=error.message.replace(/^Error invoking remote method 'dock': Error: /,'');
  }
  function selection(){
    const tokens=el('picker-selected');
    tokens.replaceChildren();
    for(const path of chosen){
      const remove=button(path+' ×',()=>{
        chosen.delete(path);
        selection();
      });
      remove.type='button';
      remove.setAttribute('aria-label','Убрать '+path);
      tokens.append(remove);
    }
    for(const box of list.querySelectorAll('input[type=checkbox]'))box.checked=chosen.has(box.value);
    submit.textContent=chosen.size?'Прикрепить ('+chosen.size+')':'Прикрепить';
    submit.disabled=pathOnly.disabled=!chosen.size || saving;
  }
  function render(){
    const query=search.value.trim().toLocaleLowerCase('ru');
    const matches=rows.filter(row=>row.name.toLocaleLowerCase('ru').includes(query));
    const content=document.createDocumentFragment();
    for(const entry of matches.slice(0,limit)){
      if(entry.dir){
        const open=button(entry.name,()=>load(entry.path));
        open.className='picker-folder';
        open.type='button';
        content.append(open);
      }else{
        const label=document.createElement('label'),box=document.createElement('input');
        box.type='checkbox';
        box.value=entry.path;
        box.checked=chosen.has(entry.path);
        box.onchange=()=>{
          note.textContent='';
          if(!box.checked)chosen.delete(entry.path);
          else{
            const paths=new Set(attachments.map(attachmentKey));
            for(const path of chosen)paths.add('project:'+path);
            paths.add('project:'+entry.path);
            if(paths.size>10)note.textContent='К сообщению можно прикрепить до 10 файлов.';
            else chosen.add(entry.path);
          }
          selection();
        };
        label.append(box,document.createTextNode(entry.name));
        content.append(label);
      }
    }
    if(matches.length>limit){
      const more=button('Показать ещё',()=>{limit+=150;render();});
      content.append(more);
    }
    if(!matches.length)content.append(query?'Нет совпадений':design?'В папке нет макетов.':'Папка пуста.');
    list.replaceChildren(content);
  }
  async function load(path){
    if(saving || !current() || (reading && path===directory))return;
    if(path!==directory){
      directory=path;
      el('picker-explorer').title='Открыть в Проводнике\n'+(path || project);
      rows=[];
      version='';
      search.value='';
      note.textContent='';
      limit=150;
      list.textContent='Читаем папку…';
      list.scrollTop=0;
      const parts=path?path.split('/'):[];
      const root=button(project.split(/[\\/]/).at(-1),()=>load(''));
      const crumbs=el('picker-breadcrumbs');
      crumbs.replaceChildren(root);
      for(const [index,name] of parts.entries()){
        const folder=parts.slice(0,index+1).join('/');
        crumbs.append(' / ',button(name,()=>load(folder)));
      }
      crumbs.lastElementChild.setAttribute('aria-current','page');
      crumbs.scrollLeft=crumbs.scrollWidth;
    }
    reading=true;
    try{
      const data=await directoryRows(project,path,version);
      if(!current() || path!==directory || !data.entries)return;
      version=data.version;
      rows=data.entries.filter(row=>!design || row.dir || /\.(?:html?|pdf|pptx|png|jpe?g|webp|json)$/i.test(row.name));
      render();
    }catch(error){
      if(current() && path===directory){
        version='';
        rows=[];
        list.textContent='Папка недоступна.';
        message(error);
      }
    }finally{if(path===directory)reading=false;}
  }
  search.oninput=()=>{limit=150;list.scrollTop=0;render();};
  const attach=async link=>{
    if(!current() || saving || !chosen.size)return;
    saving=true;
    submit.disabled=pathOnly.disabled=true;
    note.textContent=link?'Проверяем пути…':'Копируем файлы…';
    list.inert=el('picker-selected').inert=true;
    try{
      const refs=await window.dock('attach-project',{project,paths:[...chosen],link,existing:attachments});
      if(!current())return;
      commitAttachments(refs);
      dialog.close();
      el('draft').focus();
    }catch(error){message(error);}
    finally{
      saving=false;
      if(current()){
        list.inert=el('picker-selected').inert=false;
        selection();
      }
    }
  };
  submit.onclick=()=>attach(false);
  pathOnly.onclick=()=>attach(true);
  el('picker-explorer').onclick=()=>window.dock('explorer',{project,path:directory}).catch(message);
  el('picker-cancel').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    if(dialog.open || picker!==session)return;
    picker=null;
    list.replaceChildren();
    el('picker-selected').replaceChildren();
    list.inert=el('picker-selected').inert=false;
  };
  el('picker-title').textContent=design?'Макет из проекта':'Прикрепить файлы проекта';
  dialog.showModal();
  selection();
  load('');
}

async function refreshOpenFiles(){
  try{
    if(picker)await picker.refresh();
    await updateTree();
    await updateFilePreviews();
  }finally{setTimeout(refreshOpenFiles,1500);}
}
function installFileControls(){
  el('files').ontoggle=()=>{if(el('files').open)refreshFiles();};
  el('refresh-files').onclick=refreshFiles;
  el('shot-close').onclick=()=>el('shot-dialog').close();
  el('shot-image').onclick=()=>el('shot-dialog').classList.toggle('original-size');
  el('shot-dialog').onclose=()=>{
    if(el('shot-dialog').open)return;
    el('shot-image').removeAttribute('src');
    el('shot-dialog').classList.remove('original-size');
    if(!document.body.classList.contains('expanded-artifact'))window.dock('preview-fullscreen',false).catch(fileMessage);
  };
  el('file-close').onclick=()=>el('file-dialog').close();
  el('file-dialog').onclose=()=>{
    const dialog=el('file-dialog');
    // An earlier close event may still be queued when another file has opened.
    if(dialog.open)return;
    el('file-body').replaceChildren();
    if(dialog.classList.contains('wide-preview')){
      dialog.classList.remove('wide-preview');
      window.dock('preview-fullscreen',false).catch(fileMessage);
    }
  };
  el('attach').onclick=()=>openAttachmentPicker();
  setTimeout(refreshOpenFiles,1500);
}
