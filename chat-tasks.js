const jobs=new Map();
const unread=new Set();
function activeChat(folder,id){
  for(const job of jobs.values())if(job.project===folder && job.id===id)return job;
  return null;
}
// A project switch returns the history checked before the settings commit.
// Retain jobs for this transition only, so a response completed while
// another project was visible cannot be lost behind that older snapshot.
function mergeFinishedChats(pending){
  const finished=[...pending].filter(job=>job.project===state.project && job.completedItem)
    .map(job=>job.completedItem).sort((a,b)=>a.updatedAt-b.updatedAt);
  for(const item of finished){
    const index=list.findIndex(row=>row.id===item.id);
    if(index>=0){
      if(!list[index].running && list[index].updatedAt>=item.updatedAt)continue;
      list.splice(index,1);
    }
    list.unshift(item);
  }
}
function chatLabel(job){
  if(job.stopping)return 'Останавливаем…';
  if(job.requests.size)return 'Нужно решение';
  if(!job.ready)return 'Запуск';
  return job.phase || (providerOf(job)==='codex'?'Codex работает':'Claude работает');
}
function timeLabel(job){
  const seconds=Math.floor((Date.now()-job.start)/1000);
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}
function updateTimers(){
  for(const node of document.querySelectorAll('time[data-run]')){
    const job=jobs.get(node.dataset.run);
    if(job)node.textContent=timeLabel(job);
  }
  if(live)el('hint').textContent=chatLabel(live)+' · '+timeLabel(live);
}
setInterval(updateTimers,1000);

async function visitJob(job){
  if(busy)return;
  if(state.project!==job.project)await run('recent',job.project);
  if(state.project===job.project)switchChat(job.id);
}
function jobButton(title,job,onClick,active){
  const node=button(title,onClick,active);
  if(!job)return node;
  const line=document.createElement('span'),clock=document.createElement('time');
  line.className='job-state';
  if(job.requests.size)line.classList.add('waiting');
  clock.dataset.run=job.run;clock.textContent=timeLabel(job);
  line.append(clock,chatLabel(job));node.append(line);
  return node;
}
function taskIndicators(){
  const others=Array.from(jobs.values()).filter(job=>job.project!==state.project && job.id && job.item);
  const remote=el('running-projects');
  remote.hidden=!others.length;
  remote.replaceChildren(...others.map(job=>jobButton(projectLabel(job.project)+' / '+job.item.title,job,()=>visitJob(job))));
  const pending=Array.from(jobs.values()).find(job=>job!==live && job.requests.size);
  const alert=el('pending-task');
  alert.hidden=!pending;
  alert.textContent=pending?'Нужно решение · '+pending.item.title:'';
  alert.onclick=pending?()=>visitJob(pending):null;
}
function bindJob(job){
  live=job;
  el('permissions').replaceChildren();
  if(!job)return;
  job.nodes.clear();
  for(const request of job.requests.values())permissionCard(request);
}
function refreshTaskList(){
  for(const job of jobs.values()){
    if(job.project!==state.project || !job.id || !job.item)continue;
    const index=list.findIndex(row=>row.id===job.id);
    if(index>=0)list[index]=job.item;
    else list.unshift(job.item);
  }
  renderHistory();
  taskIndicators();
}
function reconnectChats(snapshots){
  for(const snapshot of snapshots || []){
    if(jobs.has(snapshot.run))continue;
    const item=snapshot.item;
    jobs.set(snapshot.run,{...snapshot,started:Boolean(snapshot.started && item),reconnected:true,
      provider:providerOf(item || snapshot),
      settings:item?.settings || snapshot.settings || {},nodes:new Map(),
      entries:new Map((item?.messages || []).map(row=>[row.key,row])),
      requests:new Map(snapshot.requests.map(r=>[r.request,r]))});
  }
}
async function refineTask(job){
  if(!job.ready || job.stopping || job.sending)return;
  const text=el('draft').value;
  const files=attachments;
  job.sending=true;controls();el('message').textContent='';
  try{
    await window.dock('follow-up',{run:job.run,id:job.id,project:job.project,text,attachments:files});
    drafts.delete(draftKey(job.project,job.id));
    persistDrafts(job.project);
    if(selected===job.id && state.project===job.project && el('draft').value===text){
      el('draft').value='';clearAttachments();
    }
  }catch(error){if(selected===job.id && state.project===job.project)fileMessage(error);}
  finally{job.sending=false;controls();}
}
async function sendTask(){
  if(busy || historyBlocked || !state.project || !engineReady() || chatBlocked())return;
  if(live)return refineTask(live);
  const text=el('draft').value;
  const job={run:crypto.randomUUID(),id:selected,project:state.project,provider,start:Date.now(),settings:taskOptions(),
    item:list.find(row=>row.id===selected),nodes:new Map(),requests:new Map(),entries:new Map()};
  jobs.set(job.run,job);
  bindJob(job);controls();el('message').textContent='';
  try{
    const reply=await window.dock('send',{project:job.project,provider:job.provider,id:job.id,text,attachments,run:job.run,settings:job.settings});
    const result=reply.list.find(row=>row.id===reply.id);
    job.completedItem=result;
    if(job!==live)unread.add(reply.id);
    if(state.project===job.project && result){
      noteModelAccess(result);
      list=[result,...list.filter(row=>row.id!==result.id)];
      if(el('files').open)refreshFiles();
      if(job===live && artifact)refreshArtifact(artifact,!artifact.playId);
      if(provider===job.provider)refreshAccount();
    }
  }catch(e){
    if(job===live)fileMessage(e);
    if(job.item && job.id && job.started)job.item.messages.push({role:'Система',text:e.message});
  }finally{
    jobs.delete(job.run);
    if(live===job){
      bindJob(null);
      if(job.started && state.project===job.project)selectChat(job.id);
    }
    refreshTaskList();controls();
  }
}
function receiveChatUpdate(update){
  const job=jobs.get(update.run);
  if(!job)return;
  const visible=job===live && state.project===job.project;
  if(update.type==='complete' && job.reconnected){
    job.completedItem=update.item;
    jobs.delete(job.run);
    if(job.project===state.project && update.item){
      noteModelAccess(update.item);
      list=[update.item,...list.filter(row=>row.id!==job.id)];
      if(el('files').open)refreshFiles();
      if(provider===job.provider)refreshAccount();
    }
    if(visible){
      bindJob(null);selectChat(job.id);
      if(update.error)fileMessage(update.error);
    }else if(job.id)unread.add(job.id);
    refreshTaskList();controls();return;
  }
  if(update.type==='phase')job.phase=update.text;
  if(update.type==='started'){
    job.started=true;
    drafts.delete(draftKey(job.project,job.id,job.provider));
    persistDrafts(job.project);
    job.id=update.id;
    job.item ||= {id:job.id,title:update.title,messages:[],provider:job.provider,settings:job.settings};
    if(visible){
      selected=job.id;
      rememberSelection();
      el('draft').value='';clearAttachments();
      el('thread').querySelector('.empty')?.remove();
      setLocation(job.item.title);
    }
  }
  if(update.type==='ready')job.ready=true;
  if(update.type==='permission' && !job.stopping){
    job.requests.set(update.request,update);
    if(visible)permissionCard(update);
  }
  if(update.type==='dismiss'){
    job.requests.delete(update.request);
    if(visible)for(const card of Array.from(el('permissions').children))if(card.dataset.request===update.request)card.remove();
  }
  if(update.type==='rows'){
    const thread=el('thread');
    const follow=visible && thread.scrollHeight-thread.scrollTop-thread.clientHeight<60;
    const before=job.phase;
    for(const entry of update.rows){
      const existing=job.entries.get(entry.key);
      if(existing)Object.assign(existing,entry);
      else{job.entries.set(entry.key,entry);job.item.messages.push(entry);}
      if(entry.role==='Действие')job.phase=entry.status==='Запрошено'?entry.text.split(' · ')[0].slice(0,42):job.provider==='codex'?'Codex работает':'Claude работает';
      if(assistantRole(entry.role))job.phase='Пишет ответ';
      if(!visible)continue;
      if(entry.artifact?.path && entry.status==='Завершено' && !job.opened?.has(entry.key)){
        job.opened ||= new Set();
        job.opened.add(entry.key);
        if(artifact?.ref.path===entry.artifact.path && artifact.ref.title===entry.artifact.title && artifact.ref.url===entry.artifact.url)refreshArtifact(artifact,true);
        else openArtifact(entry.artifact);
      }
      const node=rowNode(entry),old=job.nodes.get(entry.key);
      if(old)old.replaceWith(node);else thread.append(node);
      job.nodes.set(entry.key,node);
    }
    if(follow)thread.scrollTop=thread.scrollHeight;
    if(before===job.phase)return;
  }
  refreshTaskList();controls();
}
