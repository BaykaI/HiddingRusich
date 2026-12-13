let artifact=null;
function playLabel(on){
  const button=el('artifact-play');
  button.textContent=on?'Остановить макет':'Запустить макет';
  button.setAttribute('aria-pressed',String(on));
}
function placeArtifact(){
  if(!artifact?.playId)return;
  const host=el('artifact-body'),r=host.getBoundingClientRect();
  const rect=document.querySelector('dialog[open]') || host.closest('[hidden]')?null:{x:r.x,y:r.y,width:r.width,height:r.height};
  window.dock('interactive-bounds',{id:artifact.playId,rect}).catch(fileMessage);
}
function stopArtifact(item){
  if(item?.playId){
    window.dock('interactive-close',{id:item.playId}).catch(fileMessage);
    item.playId=null;playLabel(false);
  }
}
async function playArtifact(item){
  if(!item || item!==artifact)return;
  stopArtifact(item);const id=item.playId=crypto.randomUUID();
  const host=el('artifact-body');host.textContent='Открываем макет…';playLabel(true);
  try{
    await window.dock('interactive-open',{project:item.project,ref:item.launch || item.ref,id});
    if(artifact!==item || item.playId!==id){window.dock('interactive-close',{id}).catch(fileMessage);return;}
    host.replaceChildren();placeArtifact();
  }catch(error){
    if(item===artifact && item.playId===id){stopArtifact(item);host.textContent=error.message.replace(/^Error invoking remote method 'dock': Error: /,'');}
  }
}
function closeArtifact(){
  stopArtifact(artifact);
  if(document.body.classList.contains('expanded-artifact'))expandArtifact(false);
  if(artifact)clearTimeout(artifact.timer);
  artifact=null;el('artifact-view').hidden=true;el('artifact-body').replaceChildren();
  document.body.classList.remove('has-artifact');
  el('toggle').setAttribute('aria-expanded',String(!document.body.classList.contains('closed')));
}
async function refreshArtifact(item,force=false){
  if(item!==artifact)return;
  clearTimeout(item.timer);
  const revision=++item.revision;
  try{
    let stamp=item.ref.id;
    if(!stamp){try{stamp=await window.dock('preview-stamp',{project:item.project,ref:{path:item.ref.path,related:item.related}});}catch{stamp='missing';}}
    if(item!==artifact || revision!==item.revision)return;
    if(force || item.stamp!==stamp){
      const initial=item.stamp===null;item.stamp=stamp;
      if(item.playId && !initial){
        if(item.launch){
          const current=await window.dock('preview',{project:item.project,ref:item.ref}).catch(()=>null);
          if(item!==artifact || revision!==item.revision || !item.playId)return;
          if(!current?.launch){stopArtifact(item);await showPreview(el('artifact-body'),item.ref);return;}
          item.launch=current.launch;item.related=current.related;
          item.stamp=[stamp.split('|')[0],...(current.revisions||[])].join('|');
        }
        await playArtifact(item);
      }else if(item.playId)return;
      else await showPreview(el('artifact-body'),item.ref);
    }
  }finally{
    if(item===artifact && revision===item.revision && !item.ref.id)item.timer=setTimeout(()=>refreshArtifact(item),1200);
  }
}
function openArtifact(ref,from){
  closeArtifact();
  artifact={ref,project:state.project,revision:0,stamp:null,...sheetView(from)};
  el('artifact-title').textContent=ref.title || ref.source || ref.path || ref.name;
  el('artifact-title').title=ref.source || ref.path || ref.name || ref.title;
  el('artifact-cloud').hidden=!ref.url;
  el('artifact-cloud').onclick=()=>window.dock('browser-link',{project:state.project,url:ref.url}).catch(fileMessage);
  el('artifact-play').hidden=!/\.html?$/i.test(ref.path || ref.name);playLabel(false);
  el('artifact-reveal').hidden=!ref.path || Boolean(ref.id);
  document.body.classList.add('has-artifact');el('artifact-view').hidden=false;
  el('toggle').setAttribute('aria-expanded','false');
  refreshArtifact(artifact,true);
}
function expandArtifact(expanded){
  document.body.classList.toggle('expanded-artifact',expanded);el('artifact-expand').textContent=expanded?'Свернуть':'Развернуть';
  window.dock('preview-fullscreen',expanded).catch(fileMessage);placeArtifact();
}
function installProjectPanel(){
  const observer=new ResizeObserver(placeArtifact);observer.observe(el('artifact-body'));
  const dialogs=new MutationObserver(placeArtifact);
  for(const d of document.querySelectorAll('dialog'))dialogs.observe(d,{attributes:true,attributeFilter:['open']});
  window.addEventListener('resize',placeArtifact);
  el('artifact-play').onclick=()=>{
    if(artifact?.playId){stopArtifact(artifact);refreshArtifact(artifact,true);}else playArtifact(artifact);
  };
  const divider=el('artifact-divider');
  const widthKey='rusich.artifactWidth';
  let share=39;
  try{
    const saved=Number(localStorage.getItem(widthKey));
    if(Number.isInteger(saved) && saved>=25 && saved<=55)share=saved;
  }catch{}
  function rememberWidth(){
    try{localStorage.setItem(widthKey,String(share));}catch{}
  }
  function width(value){
    share=Math.min(55,Math.max(25,Math.round(value)));
    document.body.style.setProperty('--artifact-width',share+'vw');divider.setAttribute('aria-valuenow',String(share));
  }
  width(share);
  divider.title='Потяните разделитель или используйте стрелки ← и →. Ширина сохранится.';
  divider.onpointerdown=e=>{divider.setPointerCapture(e.pointerId);e.preventDefault();};
  divider.onpointermove=e=>{if(divider.hasPointerCapture(e.pointerId))width(100*(innerWidth-e.clientX)/innerWidth);};
  divider.onlostpointercapture=rememberWidth;
  divider.onkeydown=e=>{
    if(e.key==='ArrowLeft' || e.key==='ArrowRight'){e.preventDefault();width(share+(e.key==='ArrowLeft'?2:-2));rememberWidth();}
  };
  el('rail-toggle').onclick=()=>{
    const collapsed=document.body.classList.toggle('rail-closed');
    const toggle=el('rail-toggle');toggle.setAttribute('aria-expanded',String(!collapsed));
    toggle.title=collapsed?'Показать список проектов':'Свернуть список проектов';toggle.setAttribute('aria-label',toggle.title);
  };
  el('artifact-close').onclick=closeArtifact;
  el('artifact-refresh').onclick=()=>{if(artifact)refreshArtifact(artifact,true);};
  el('artifact-expand').onclick=()=>{if(artifact?.playId || artifact?.deck || document.body.classList.contains('expanded-artifact'))expandArtifact(!document.body.classList.contains('expanded-artifact'));else if(artifact)openProjectFile(artifact.ref,true,artifact);};
  el('artifact-reveal').onclick=()=>{if(artifact)window.dock('reveal-file',{project:artifact.project,path:artifact.ref.path}).catch(fileMessage);};
  el('forget-approvals').onclick=async()=>{
    const project=state.project,id=selected;
    try{const updated=await window.dock('forget-approvals',{project,id});if(project===state.project && id===selected){list=updated;renderHistory();}}
    catch(e){fileMessage(e);}
  };
  const sessions=el('sessions-dialog'),sessionsList=el('sessions-list');
  el('sessions-close').onclick=()=>sessions.close();
  el('terminal-sessions').onclick=async()=>{
    const project=state.project;sessionsList.textContent='Читаем историю проекта…';sessions.showModal();
    try{
      const rows=await window.dock('terminal-sessions',{project});
      if(!sessions.open || project!==state.project)return;
      sessionsList.replaceChildren();
      if(!rows.length)sessionsList.textContent='Новых диалогов в терминале этого проекта пока нет.';
      for(const row of rows){
        const date=new Date(row.time).toLocaleString('ru',{dateStyle:'short',timeStyle:'short'});
        const pick=button(row.title+' · '+date,async()=>{
          for(const b of sessionsList.children)b.disabled=true;
          try{
            const result=await openTerminalHistory({...row,project},true,()=>sessions.open);
            if(result && sessions.open)sessions.close();
          }catch(e){if(sessions.open)sessionsList.textContent=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');}
        });
        sessionsList.append(pick);
      }
    }catch(e){if(sessions.open)sessionsList.textContent=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');}
  };
  const relocate=el('relocate-dialog'),oldFolder=el('relocate-source');
  el('relocate-profile').onclick=()=>{
    const options=new Set([state.project,...(state.projectLibrary || state.recent || [])].filter(Boolean));
    oldFolder.replaceChildren(...Array.from(options,folder=>new Option(folder,folder)));
    for(const entry of state.archivedProfiles || [])oldFolder.add(new Option('Архив · '+new Date(entry.when).toLocaleString('ru')+' · '+entry.folder,entry.key));
    oldFolder.add(new Option('Указать прежний путь…',''));
    oldFolder.onchange=()=>{
      const manual=oldFolder.value==='';
      el('relocate-path-label').hidden=!manual;el('relocate-path').required=manual;
    };
    el('relocate-path').value='';oldFolder.onchange();
    relocate.showModal();
  };
  el('relocate-cancel').onclick=()=>relocate.close();
  el('relocate-form').onsubmit=event=>{
    event.preventDefault();
    relocate.close();run('relocate-profile',oldFolder.value || el('relocate-path').value.trim());
  };
  const entry=el('entry-dialog'),rename=el('rename-dialog');
  const showEntryContent=()=>{el('entry-content-wrap').hidden=el('entry-kind').value!=='file';};
  el('entry-kind').onchange=showEntryContent;
  el('create-entry').onclick=()=>{
    el('entry-form').reset();showEntryContent();el('entry-error').textContent='';
    el('entry-dir').value=creationDirectory();
    entry.showModal();el('entry-name').focus();
  };
  el('entry-cancel').onclick=()=>entry.close();
  el('entry-form').onsubmit=async e=>{
    e.preventDefault();const project=state.project,submit=e.submitter || e.target.querySelector('[type=submit]');
    if(submit.disabled)return;submit.disabled=true;
    try{
      const result=await window.dock('create-entry',{project,dir:el('entry-dir').value,kind:el('entry-kind').value,name:el('entry-name').value,...(el('entry-kind').value==='file'?{content:el('entry-content').value}:{})});
      entry.close();if(state.project!==project)return;
      await refreshFiles();
      if(!result.dir)openArtifact(result);
      else el('message').textContent='Создана папка '+result.path;
    }catch(error){el('entry-error').textContent=error.message.replace(/^Error invoking remote method 'dock': Error: /,'');}
    finally{submit.disabled=false;}
  };
  el('rename-chat').onclick=()=>{
    const item=list.find(row=>row.id===selected);if(!item)return;
    el('rename-title-input').value=item.title;el('rename-error').textContent='';rename.showModal();el('rename-title-input').select();
  };
  el('rename-cancel').onclick=()=>rename.close();
  el('rename-form').onsubmit=async e=>{
    e.preventDefault();const project=state.project,id=selected;
    try{
      const updated=await window.dock('rename-chat',{project,id,title:el('rename-title-input').value});
      rename.close();
      if(project!==state.project || id!==selected)return;
      list=updated;
      setLocation(list.find(row=>row.id===id)?.title);
      refreshTaskList();
    }catch(error){el('rename-error').textContent=error.message.replace(/^Error invoking remote method 'dock': Error: /,'');}
  };
}
