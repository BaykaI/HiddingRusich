const el = id => document.getElementById(id);
let state = {}, list = [], selected = null, busy = false, historyBlocked = false;
let provider='claude';
const providerOf=item=>item?.provider==='codex'?'codex':'claude';
const providerName=(engine=provider)=>engine==='codex'?'Codex':'Claude Code';
const engineReady=(engine=provider)=>Boolean(engine==='codex'?state.codexReady:state.engineReady);
const assistantRole=role=>role==='Claude' || role==='Codex';
const projectProviders=new Map();
function preferredProvider(){
  const key=state.profileKey || state.project;
  if(!key)return;
  if(projectProviders.has(key))return projectProviders.get(key);
  if(state.profileKey)try{
    const saved=localStorage.getItem('rusich.provider.'+state.profileKey);
    if(['codex','claude'].includes(saved))return saved;
  }catch{}
}
function setProvider(engine,remember=false){
  provider=engine==='codex'?'codex':'claude';
  const codex=provider==='codex',name=providerName();
  if(remember && state.project){
    projectProviders.set(state.profileKey || state.project,provider);
    if(state.profileKey)try{localStorage.setItem('rusich.provider.'+state.profileKey,provider);}catch{}
  }
  el('task-provider').value=el('setup-provider').value=provider;
  el('draft').setAttribute('aria-label','Сообщение '+name);
  el('account-engine').textContent=el('settings-engine').textContent=el('setup-engine-title').textContent=name;
  el('account-title').textContent=codex?'Аккаунт OpenAI':'Аккаунт Claude';
  el('setup-account-title').textContent='Аккаунт '+name;
  el('account-logout').title='Выйти из '+name;
  el('account-logout').setAttribute('aria-label','Выйти из '+name);
  document.querySelector('.account-logo use').setAttribute('href',codex?'#s-code':'#s-spark');
  el('web-chat-label').textContent=codex?'Веб-чат ChatGPT':'Веб-чат Claude';
  el('terminal-sessions').textContent=codex?'Диалоги Claude из терминала…':'Диалоги из терминала…';
  el('settings-terminal').textContent=codex?'Терминал в Русиче':'Отдельное окно терминала';
  el('settings-windows').hidden=codex;
  el('cli').textContent=engineReady()?name+' · WSL 2':'Откройте мастер настройки';
  const edits=el('task-mode').querySelector('[value=acceptEdits]');
  edits.hidden=edits.disabled=codex;
}
function chooseProvider(next){
  if(busy || historyBlocked || loginProject || live && !live.started || next===provider){
    setProvider(provider);return;
  }
  closeArtifact();
  rememberDraft(state.project,selected);
  el('message').textContent='';
  selectChat(null,next);restoreDraft(null);persistDrafts();controls();
}
function button(text, fn, active=false) {
  const b=document.createElement('button'); b.textContent=text; b.title=text; b.onclick=fn;
  b.classList.toggle('active',active); return b;
}
let live=null;
const drafts=new Map();
const draftProfiles=new Map();
const openedDrafts=new Set(),draftSelections=new Map(),writtenDrafts=new Map();
const temporaryDrafts=new Set(),draftWarnings=new Map();
function showDraftNotice(){
  const notice=el('draft-notice'),text=draftWarnings.get(state.profileKey) || '';
  notice.textContent=text;
  notice.hidden=!text;
}
// Existing chats have unique IDs. Unsent new chats need a separate slot per
// assistant. Keep null for old Claude drafts in both encrypted and session storage.
const draftKey=(folder,id,engine=provider)=>JSON.stringify([draftProfiles.get(folder) || folder,
  id===null && engine==='codex'?'new:codex':id]);
try{
  for(const [key,draft] of JSON.parse(sessionStorage.getItem('rusich.drafts') || '[]'))drafts.set(key,draft);
}catch{}
async function loadDrafts(){
  const profile=state.profileKey;
  if(!state.durableDrafts || !profile || openedDrafts.has(profile) || temporaryDrafts.has(profile))return;
  try{
    const data=await window.dock('drafts-load',{profile});
    if(data?.damaged){
      draftWarnings.set(profile,'Старые черновики не открылись. При записи нового черновика сохраним исходный файл отдельно.');
    }else if(data){
      for(const [id,draft] of data.items)drafts.set(draftKey(state.project,id,'claude'),draft);
      draftSelections.set(profile,data.selected);
      writtenDrafts.set(profile,JSON.stringify(data));
    }
    openedDrafts.add(profile);
  }catch{
    temporaryDrafts.add(profile);
    draftWarnings.set(profile,'Хранилище недоступно. Новые черновики останутся только в этом окне. Скопируйте текст перед закрытием.');
  }
}
function rememberSelection(){
  if(state.profileKey)draftSelections.set(state.profileKey,selected);
  try{sessionStorage.setItem('rusich.selection',JSON.stringify({project:state.project,id:selected}));}catch{}
}
function saveDrafts(){
  rememberDraft(state.project,selected);
  persistDrafts();
}
function persistDrafts(folder=state.project){
  const profile=draftProfiles.get(folder);
  if(!openedDrafts.has(profile)){
    // Never put durable drafts or their fallback into unencrypted web storage.
    if(state.durableDrafts)return;
    try{sessionStorage.setItem('rusich.drafts',JSON.stringify([...drafts]));}catch{}
    return;
  }
  const items=[];
  for(const [key,draft] of drafts){
    const [owner,id]=JSON.parse(key);
    if(owner===profile)items.push([id,draft]);
  }
  const data={profile,selected:draftSelections.get(profile)??null,items};
  const signature=JSON.stringify(data);
  if(writtenDrafts.get(profile)===signature)return;
  writtenDrafts.set(profile,signature);
  window.dock('drafts-save',data).then(()=>{
    if(items.length && writtenDrafts.get(profile)===signature && draftWarnings.delete(profile) && state.profileKey===profile)showDraftNotice();
  }).catch(()=>{
    if(writtenDrafts.get(profile)!==signature)return;
    writtenDrafts.delete(profile);
    draftWarnings.set(profile,'Черновики не сохранены на диске. Проверьте свободное место и доступ к хранилищу Windows. До закрытия окна можно скопировать текст.');
    if(state.profileKey===profile)showDraftNotice();
  });
}
window.addEventListener('pagehide',saveDrafts);
function rememberDraft(folder,id){
  const profile=draftProfiles.get(folder);
  if(!folder || historyBlocked || state.durableDrafts && !openedDrafts.has(profile) && !temporaryDrafts.has(profile))return;
  const key=draftKey(folder,id);
  // The running task owns its live configuration. Only unsent tasks use draft options.
  const settings=live?undefined:taskOptions();
  const last=id?list.find(row=>row.id===id)?.settings:modelDefaults();
  const changed=settings && (settings.model!==(last?.model||'') || settings.effort!==(last?.effort||'') || settings.mode!==(last?.mode||'default'));
  if(el('draft').value || attachments.length || changed)drafts.set(key,{text:el('draft').value,files:[...attachments],settings});
  else drafts.delete(key);
}
function restoreDraft(id){
  const saved=drafts.get(draftKey(state.project,id));
  clearAttachments();
  el('draft').value=saved?.text || '';
  if(saved?.files.length)addAttachments(saved.files);
}
function switchChat(id){
  if(!busy && !historyBlocked && selected!==id){
    closeArtifact();
    rememberDraft(state.project,selected);
    selectChat(id);restoreDraft(id);persistDrafts();controls();
  }
}
function rowNode(entry){
  const row=document.createElement('div'), label=document.createElement('b');
  row.className='bubble'+(entry.role==='Вы'?' mine':entry.role==='Действие'?' activity':entry.role==='Система'?' notice':'');
  label.textContent=entry.status || entry.role;
  if(entry.status)row.dataset.status=entry.status;
  row.append(label);
  if(assistantRole(entry.role))row.append(chatMarkdown(entry.text));
  else if(entry.role==='Вы')appendLinkedText(row,entry.text);
  else row.append(document.createTextNode(entry.text));
  if(entry.screenshot)row.append(browserShot(entry));
  for(const screenshot of entry.images || [])row.append(browserShot({text:entry.text,screenshot}));
  if(entry.delivery){
    const receipt=document.createElement('small');receipt.className='receipt';
    receipt.textContent=entry.delivery;row.append(receipt);
  }
  if(entry.artifact)row.append(publicationCard(entry.artifact));
  for(const ref of [...(entry.attachments||[]),...(entry.files||[])]){
    if(!entry.artifact || entry.artifact.path!==ref.path)row.append(fileCard(ref));
  }
  return row;
}
// Include just enough of each parent path to disambiguate equal folder names.
function projectLabels(paths){
  const labels=new Map();
  const parts=[...new Set(paths.filter(Boolean))].map(path=>({path,segments:path.split(/[\\/]/).filter(Boolean)}));
  for(let depth=1,pending=parts;pending.length;depth++){
    const groups=new Map();
    for(const entry of pending){
      const label=entry.segments.slice(-depth).join(' / ') || entry.path;
      const key=label.toLowerCase();
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(entry);labels.set(entry.path,label);
    }
    pending=[];
    for(const group of groups.values())if(group.length>1){
      for(const entry of group)if(entry.segments.length>depth)pending.push(entry);
    }
  }
  return labels;
}
let folderLabels=new Map();
function projectLabel(path){
  return folderLabels.get(path) || path?.split(/[\\/]/).pop() || path;
}
function setLocation(title){
  const folder=projectLabel(state.project);
  const name=folder || 'Выбрать папку';
  const pick=el('folder-pick');
  pick.querySelector('span').textContent=name;
  pick.title=state.project || name;
  const label=document.createElement('span'),subject=document.createElement('strong');
  label.textContent=folder || 'Проект';
  subject.textContent=title || 'Новый диалог';
  el('location').replaceChildren(label,' / ',subject);
  el('location').title=el('location').textContent;
}

function installLayout(){
  const wheel=el('brand-motion');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  function setMotion(spinning){
    wheel.setAttribute('aria-pressed',String(spinning));
    wheel.title=spinning?'Остановить вращение знака':'Включить вращение знака';
  }
  function restoreMotion(){
    let preference;
    try{preference=localStorage.getItem('rusich.motion');}catch{}
    setMotion(preference===null || preference===undefined ? !reduced.matches : preference==='on');
  }
  restoreMotion();
  reduced.addEventListener('change',restoreMotion);
  wheel.onclick=()=>{
    const spinning=wheel.getAttribute('aria-pressed')!=='true';
    setMotion(spinning);
    try{localStorage.setItem('rusich.motion',spinning?'on':'off');}catch{}
  };
  const settings=el('settings-dialog');
  function page(name){
    for(const button of settings.querySelectorAll('[data-page]')){
      const selected=button.dataset.page===name;
      button.setAttribute('aria-pressed',String(selected));
      el('page-'+button.dataset.page).hidden=!selected;
    }
    settings.querySelector('.settings-body').scrollTop=0;
    if(name==='release' && el('diagnostic-details').open)showDiagnostics();
    el('settings-note').textContent='';
  }
  for(const button of settings.querySelectorAll('[data-page]'))button.onclick=()=>page(button.dataset.page);
  el('settings-open').onclick=()=>{page('project');settings.showModal();};
  el('settings-close').onclick=()=>settings.close();
  el('route-open').onclick=()=>{page('network');settings.showModal();};
  el('chat-options').addEventListener('click',e=>{
    if(e.target.closest('button'))el('chat-options').hidePopover();
  });
  const search=el('history-search');
  el('search-toggle').onclick=()=>{
    search.hidden=!search.hidden;
    el('search-toggle').setAttribute('aria-expanded',String(!search.hidden));
    if(search.hidden){search.value='';renderHistory();}
    else search.focus();
  };
  search.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();el('search-toggle').click();el('search-toggle').focus();}
  });
  el('browser-direct').onclick=()=>el('watch-browser').click();
  const narrow=matchMedia('(max-width: 1030px)');
  function fit(){
    document.body.classList.toggle('closed',narrow.matches);
    el('toggle').setAttribute('aria-expanded',String(!narrow.matches && !artifact));
  }
  fit();narrow.addEventListener('change',fit);
  const close=()=>{document.body.classList.add('closed');el('toggle').setAttribute('aria-expanded','false');};
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && narrow.matches && !document.querySelector('dialog[open],:popover-open'))close();
  });
  document.addEventListener('pointerdown',event=>{
    if(narrow.matches && !event.target.closest('.inspector,dialog,#toggle') && !document.querySelector('dialog[open]'))close();
  });
}

function selectChat(id,engine=provider) {
  selected=id;
  rememberSelection();
  unread.delete(id);
  bindJob(activeChat(state.project,id));
  const item=live?.item || list.find(x=>x.id===id);
  const next=item?providerOf(item):engine;
  const changed=next!==provider;
  setProvider(next,true);
  if(changed){
    syncSetup('provider');
    refreshAccount();
  }
  setLocation(item?.title);
  const thread=el('thread'); thread.replaceChildren();
  if(item) {
    for(const entry of item.messages) {
      const node=rowNode(entry);thread.append(node);
      if(live && entry.key)live.nodes.set(entry.key,node);
      if(assistantRole(entry.role) && !entry.files && /[`\[]/.test(entry.text)){
        window.dock('references',{project:state.project,text:entry.text}).then(refs=>{
          entry.files=refs;
          if(node.isConnected)for(const ref of refs)node.append(fileCard(ref));
        }).catch(()=>{});
      }
    }
    if(item.interrupted && !live){
      const resume=button('Подготовить продолжение',()=>{
        const draft=el('draft');
        if(!draft.value.trim() && !attachments.length){
          draft.value='Продолжи с последнего подтверждённого шага. Сначала проверь, что уже выполнено. Не повторяй отправку форм и команд без моего подтверждения.';
          draft.dispatchEvent(new Event('input'));
        }
        draft.focus();
        el('message').textContent='Проверьте текст перед отправкой.';
      });
      resume.id='resume-chat';thread.append(resume);
    }
    thread.scrollTop=thread.scrollHeight;
  } else {
    const empty=document.createElement('div');empty.className='empty';
    const title=document.createElement('h2'),mark=document.createElement('span');
    mark.textContent='?';title.append('С чего начнём',mark);
    const p=document.createElement('p');
    p.textContent=state.project?'Опишите задачу или прикрепите файл из проекта.':'Выберите папку проекта и опишите задачу для '+providerName()+'.';
    empty.append(title,p);
    if(state.project){
      const sign=button('Войти в '+providerName(),()=>!engineReady() || signedOut()?el('account-login').click():refreshAccount(true));
      sign.id='chat-login';sign.className='primary';sign.hidden=true;empty.append(sign);
    }else{
      const first=button('Создать первый проект',()=>run('project-create'));
      first.id='first-project';first.className='primary';empty.append(first);
    }
    thread.append(empty);refreshAccessControls();
  }
  refreshTaskList();
  setTaskOptions(live?.settings || drafts.get(draftKey(state.project,id))?.settings || item?.settings);
}
function controls(){
  const blocked=busy || Boolean(live);
  const starting=live && !live.started;
  const locked=Boolean(busy || historyBlocked || starting || live?.stopping || live?.sending);
  el('watch-browser').disabled=el('browser-direct').disabled=!state.project;
  el('stop').hidden=!live;
  el('send').title=live?'Отправить уточнение · Enter':'Отправить · Enter';
  el('draft').placeholder=live?'Уточните задачу…':'Напишите задачу…';
  el('stop').disabled=Boolean(live?.stopping);
  if(el('first-project'))el('first-project').disabled=busy;
  if(el('resume-chat'))el('resume-chat').disabled=locked || !state.project || Boolean(state.route?.recovering || state.route?.error);
  el('send').disabled=locked || chatBlocked() || Boolean(live && !live.ready) || !(state.project && engineReady() && (el('draft').value.trim() || attachments.length));
  if(live)updateTimers();
  else el('hint').textContent=busy?'Выполняется…':!state.project?'Выберите папку проекта':!engineReady()?
    'Настройте '+providerName()+' в мастере':state.route?.recovering?'Восстанавливаем соединение…':
      signedOut()?'Войдите в '+providerName():chatBlocked()?(accountLoading || loginProject?'Проверяем вход…':'Проверьте вход в '+providerName()):'';
  el('hint').title=el('hint').textContent;
  for(const b of document.querySelectorAll('[data-action]')) {
    const a=b.dataset.action;
    b.disabled=busy || starting || (['terminal','chat','design','explorer','proxy','network'].includes(a) && !state.project) ||
      (a==='terminal' && (!engineReady() || provider==='codex' && chatBlocked()));
  }
  el('terminal-sessions').disabled=blocked || !state.project || provider==='codex' && !state.engineReady;syncPanelTerminal();
  el('history-search').disabled=busy;el('forget-approvals').disabled=blocked;
  el('task-provider').disabled=el('setup-provider').disabled=Boolean(busy || historyBlocked || starting || loginProject);
  for(const b of document.querySelectorAll('.task-settings select'))b.disabled=busy || Boolean(live && (provider==='codex' || !live.ready || live.stopping || live.changing));
  for(const b of document.querySelectorAll('#recent button,#history button,#new')) b.disabled=busy || starting;
  el('create-entry').disabled=busy || !state.project;
  el('connector-add').disabled=busy || !state.project;
  el('rename-chat').hidden=!selected;
  el('rename-chat').disabled=blocked;
  el('relocate-profile').disabled=busy || jobs.size>0;
  setupControls();
  el('draft').disabled=locked;el('attach').disabled=locked || !state.project;
  for(const b of el('chips').querySelectorAll('button'))b.disabled=locked;
}
function showRecovery(problems){
  const dialog=el('recovery'),reset=el('recovery-reset'),cancel=el('recovery-cancel'),info=el('recovery-info');
  const blocked=problems.filter(p=>p.blocked);
  const write=blocked.find(p=>p.writeFailed);
  el('recovery-title').textContent=write?'Не удалось сохранить настройки':'Восстановление настроек';
  el('recovery-files').textContent=write?'Русич не смог записать '+write.name+'. Прежние настройки сохранены.':
    'Не удалось прочитать '+blocked.map(p=>p.name+(p.missing?'.bak':'')).join(', ')+'. Исходные файлы оставлены на месте.';
  el('recovery-advice').hidden=Boolean(write);
  el('recovery-retry').textContent=write?'Повторить сохранение':'Повторить чтение';
  reset.hidden=blocked.some(p=>p.unreadable || p.writeFailed);
  dialog.oncancel=e=>e.preventDefault();
  const clear=()=>{
    cancel.hidden=true;reset.textContent='Начать с чистых настроек…';
    info.textContent=write?(write.full?'Освободите место на диске и повторите сохранение.':
      'Закройте программы, которые используют файл, и проверьте права на запись в папку настроек.'):
      'Проекты и переписки останутся на диске.';
  };
  clear();cancel.onclick=clear;
  for(const action of ['recovery-folder','recovery-retry','recovery-reset']){
    el(action).onclick=async()=>{
      if(action==='recovery-reset' && cancel.hidden){
        cancel.hidden=false;reset.textContent='Подтвердить сброс';
        info.textContent='Сохраним повреждённые файлы с пометкой .damaged и сбросим только их настройки. Может потребоваться заново привязать профили и настроить подключение.';
        cancel.focus();return;
      }
      const buttons=dialog.querySelectorAll('button');
      for(const b of buttons)b.disabled=true;
      try{
        const error=await window.dock(action);
        if(action==='recovery-folder'){if(error)info.textContent=error;return;}
        await run('status');
      }catch(e){info.textContent=e.message;}
      finally{for(const b of buttons)b.disabled=false;}
    };
  }
  if(!dialog.open)dialog.showModal();
}
async function run(action,value) {
  if(busy)return;
  if(action==='send')return sendTask();
  busy=true;controls();el('message').textContent='';
  try{
    {
      const previous=state.project,previousCli=state.cli,previousProfile=state.profileKey;
      const pendingChats=new Set(jobs.values());
      if(action==='relocate-profile')saveDrafts();
      const {projectHistory,...nextState}=await window.dock(action,action==='proxy'?el('proxy').value.trim():value);
      if(nextState.recoveryOnly){showRecovery(nextState.problems);return;}
      if(el('recovery').open)el('recovery').close();
      const relocated=action==='relocate-profile' && (previousProfile!==nextState.profileKey || previous!==nextState.project);
      if(previous!==nextState.project || relocated){
        if(previous && !relocated)saveDrafts();
        // Never let an old composer be saved under a new profile, even if rendering fails.
        selected=null;list=[];bindJob(null);clearAttachments();el('draft').value='';
        el('thread').replaceChildren();el('tree').replaceChildren();
      }
      state=nextState;
      const switching=previous!==state.project || relocated;
      const preference=preferredProvider();
      setProvider(switching?(preference ?? (previous?'claude':provider)):provider);
      showDraftNotice();
      folderLabels=projectLabels([state.project,...(state.recent||[]),...(state.projectLibrary||[])]);
      if(state.project && state.profileKey)draftProfiles.set(state.project,state.profileKey);
      if(action==='status'){
        reconnectChats(state.liveChats);delete state.liveChats;
        for(const job of jobs.values())pendingChats.add(job);
      }
      syncSetup(action);
      syncWorkspace();
      if(previous!==state.project || previousCli!==state.cli || action==='status' || action==='proxy' || ['install-engine','install-codex','codex-check','environment-prepare','engine-rollback'].includes(action))refreshAccount();
      el('project').textContent=state.project || 'Папка не выбрана';
      el('endpoint').textContent=state.project ? state.endpoint : 'Выберите проект';
      el('window-profile').textContent=state.browser ? 'Окно профиля · '+state.browser.width+' × '+state.browser.height+' · '+state.browser.font : '';
      showRoute(state.route);
      if(state.project && (previous!==state.project || action==='status' || action==='proxy'))refreshRegion();
      el('recent').replaceChildren(...(state.recent||[]).map(f=>{
        const pick=button(projectLabel(f),()=>run('recent',f),f===state.project);
        pick.title=f;
        return pick;
      }));
      if(previous!==state.project || action==='status' || relocated || (historyBlocked && projectHistory)){
        if(relocated){
          closeArtifact();el('proxy').value='';refreshAccount();
          if(state.project)refreshRegion();
        }
        if(previous!==state.project){el('history-search').value='';closeArtifact();}
        // A project switch carries the exact history checked by the main process.
        // A fresh start may still encounter an unreadable saved profile.
        try{
          list=projectHistory ?? (state.project?await window.dock('history'):[]);
          mergeFinishedChats(pendingChats);
          historyBlocked=false;
        }catch(error){
          historyBlocked=true;
          list=[];selected=null;bindJob(null);clearAttachments();el('draft').value='';
          el('thread').replaceChildren();el('tree').replaceChildren();setLocation();
          refreshOtherHistory();
          throw error;
        }
        await loadDrafts();
        showDraftNotice();
        let next=(preference || !previous && provider==='codex') && providerOf(list[0])!==provider?null:list[0]?.id || null;
        const restored=draftSelections.get(state.profileKey);
        const selectable=id=>id===null || activeChat(state.project,id) || list.some(x=>x.id===id);
        if(restored!==undefined && selectable(restored))next=restored;
        if(action==='status')try{
          const previous=JSON.parse(sessionStorage.getItem('rusich.selection'));
          if(previous?.project===state.project && selectable(previous.id))next=previous.id;
        }catch{}
        selectChat(next);
        restoreDraft(selected);el('proxy').value='';el('tree').replaceChildren();
        refreshOtherHistory();
        if(el('files').open)refreshFiles();
      }
      if(action==='network')el('message').textContent=state.route?.diagnosis?.note || state.route?.error || 'Проверка не завершена.';
      if(action==='proxy'){el('proxy').value='';el('message').textContent='Маршрут сохранён. Откройте сеансы заново.';}
      if(action==='terminal')el('message').textContent='Терминал открыт в режиме «'+(value?.settings?.mode==='plan'?'Только план':'Спрашивать')+'».';
      if(action==='status' && state.recoveryProblems?.length){
        const note=state.recoveryProblems.map(p=>p.name+(p.restored?' восстановлен из .bak.'+(p.missing?'':' Оригинал сохранён с пометкой .damaged.'):' не удалось скопировать в .bak.')).join(' ');
        el('message').textContent=note;el('setup-note').textContent=note;
      }
    }
  }catch(e){
    const text=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');
    el('message').textContent=text;
    if(el('setup-dialog').open)el('setup-note').textContent=text;
  }
  finally{
    if(el('settings-dialog').open)el('settings-note').textContent=el('message').textContent;
    busy=false;controls();
  }
}
for(const b of document.querySelectorAll('[data-action]'))b.onclick=()=>run(b.dataset.action,b.dataset.action==='chat'?{provider}:undefined);
for(const id of ['task-provider','setup-provider'])el(id).onchange=event=>chooseProvider(event.target.value);
el('composer').onsubmit=e=>{e.preventDefault();if(!el('send').disabled)run('send');};
// Chromium focuses the select on a label click but only opens it on a direct click.
document.querySelector('.task-settings').addEventListener('click',event=>{
  if(!event.isTrusted || event.target.closest('select'))return;
  const control=event.target.closest('label')?.control;
  if(!control || control.disabled || control.matches(':open'))return;
  event.preventDefault();
  control.focus({preventScroll:true});
  control.showPicker();
});
for(const field of ['model','effort','mode']){
  el('task-'+field).onchange=async()=>{
    const value=el('task-'+field).value,job=live;
    if(job && provider==='codex'){setTaskOptions(job.settings);return;}
    if(!job){
      if(field==='model'){
        const next=taskOptions();
        if(!effortLevels(value).includes(next.effort))next.effort='';
        setTaskOptions(next);
      }
      if(field!=='mode')rememberModelDefaults(taskOptions());
      saveDrafts();
      return;
    }
    job.changing=true;controls();
    try{
      const change=(field,value)=>window.dock('configure-task',{project:job.project,run:job.run,field,value});
      if(field==='model' && job.settings.effort && !effortLevels(value).includes(job.settings.effort))job.settings=await change('effort','');
      job.settings=await change(field,value);
      if(job===live && field!=='mode')rememberModelDefaults(job.settings);
      if(job===live)el('message').textContent='Claude Code применил настройки.';
    }catch(error){if(job===live)fileMessage(error);}
    finally{job.changing=false;if(job===live){setTaskOptions(job.settings);controls();}}
  };
}
el('watch-browser').onclick=()=>window.dock('watch-browser',{project:state.project,chatId:live?.id || selected}).catch(fileMessage);
el('draft').oninput=()=>{controls();saveDrafts();};
el('draft').onkeydown=e=>{if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();el('composer').requestSubmit();}};
el('new').onclick=()=>{switchChat(null);el('draft').focus();};
el('toggle').onclick=()=>{if(artifact){closeArtifact();document.body.classList.remove('closed');el('toggle').setAttribute('aria-expanded','true');return;}const closed=document.body.classList.toggle('closed');el('toggle').setAttribute('aria-expanded',String(!closed));};
window.onChatUpdate(receiveChatUpdate);
function permissionCard({request,tool,input,tab,canRemember,canRememberTool,run}){
  const card=document.createElement('section');card.dataset.request=request;
  const title=document.createElement('strong');const browserLabels={
    Edit:'изменить файл',Write:'записать файл',MultiEdit:'изменить файл',Read:'прочитать файл',Bash:'выполнить команду',
    mcp__rusich_browser__start_recording:'начать запись вкладки в GIF',mcp__rusich_browser__stop_recording:'сохранить запись в проекте',
    mcp__rusich_browser__drag:'перетащить элемент',mcp__rusich_browser__console_errors:'прочитать ошибки консоли',mcp__rusich_browser__list_tabs:'показать вкладки проекта',mcp__rusich_browser__switch_tab:'переключить вкладку',mcp__rusich_browser__close_tab:'закрыть вкладку',
    mcp__rusich_browser__navigate:'перейти по адресу в текущей вкладке',mcp__rusich_browser__go_back:'вернуться назад',
    mcp__rusich_browser__go_forward:'перейти вперёд',mcp__rusich_browser__reload:'обновить страницу',
    mcp__rusich_browser__open_url:'открыть новую вкладку',mcp__rusich_browser__read_tab:'прочитать вкладку',mcp__rusich_browser__screenshot:'снять вкладку',
    mcp__rusich_browser__click:'нажать на странице',mcp__rusich_browser__fill:'ввести текст в поле',mcp__rusich_browser__scroll:'прокрутить страницу',
    mcp__rusich_browser__list_options:'прочитать пункты списка',mcp__rusich_browser__select_option:'выбрать пункт списка',
    mcp__rusich_browser__set_checked:input.checked?'поставить галочку':'снять галочку',mcp__rusich_browser__press_key:'нажать '+input.key,
    mcp__rusich_browser__attach_files:'прикрепить файлы проекта к форме',mcp__rusich_browser__download_file:'скачать файл в проект'};
  title.textContent='Требуется разрешение · '+(browserLabels[tool]||tool);card.append(title);
  function field(label,value){
    const heading=document.createElement('b'),pre=document.createElement('pre');
    heading.textContent=label;pre.textContent=value;card.append(heading,pre);
  }
  if(tool==='Edit' && typeof input.old_string==='string' && typeof input.new_string==='string'){
    field('Файл',input.file_path);field('Было',input.old_string);field('Станет',input.new_string);
    if(input.replace_all)field('Область правки','Все совпадения');
  }else if(tool==='Write' && typeof input.content==='string'){field('Записать в файл',input.file_path);field('Содержимое',input.content);}
  else if(tool==='Codex · правка файлов'){
    if(input.reason)field('Причина',input.reason);
    if(input.grantRoot)field('Папка',input.grantRoot);
    const changeNames={add:'Создать',delete:'Удалить',update:'Изменить'};
    for(const change of input.changes || []){
      field(changeNames[change.kind?.type] || 'Файл',change.path);
      if(change.kind?.movePath)field('Переместить в',change.kind.movePath);
      if(change.diff)field('Изменения',change.diff);
    }
  }
  else if(tool==='Bash' && live?.provider==='codex'){
    field('Команда',input.command);
    if(input.cwd)field('Рабочая папка',input.cwd);
    if(input.reason)field('Причина',input.reason);
  }
  else if(tab){
    field('Вкладка',tab.title || tab.url);if(tab.title)field('Адрес',tab.url);
    if(tool==='mcp__rusich_browser__navigate')field('Куда перейти',input.url);
    if(tool==='mcp__rusich_browser__attach_files' && Array.isArray(input.paths))field('Файлы для передачи',input.paths.join('\n'));
    if(tool==='mcp__rusich_browser__download_file' && input.url)field('Адрес файла',input.url);
    if(tool==='mcp__rusich_browser__fill' && typeof input.text==='string')field('Вводимый текст',input.text);
  }
  else field('Параметры действия',JSON.stringify(input,null,2));
  const actions=document.createElement('div');
  const choices=[['Разрешить один раз',true,false]];
  if(canRemember)choices.push(['Разрешать для этого файла в диалоге',true,true]);
  if(canRememberTool)choices.push(['Разрешить '+tool+' в проекте до конца задачи',true,false,true]);
  choices.push(['Отклонить',false,false]);
  for(const [text,allow,remember,rememberTool=false] of choices){
    const b=button(text,async()=>{
      for(const child of actions.children)child.disabled=true;
      try{await window.dock('permission',{run,request,allow,remember,rememberTool});}
      catch(e){el('message').textContent=e.message;for(const child of actions.children)child.disabled=false;}
    });
    b.type='button';actions.append(b);
  }
  card.append(actions);el('permissions').append(card);
}
el('stop').onclick=async()=>{
  if(!live || live.stopping)return;
  const job=live;job.stopping=true;refreshTaskList();controls();
  try{await window.dock('stop',{run:job.run});}
  catch(e){job.stopping=false;controls();el('message').textContent=e.message;}
};
function showRoute(route){
  const issue=route?.diagnosis?.ok===false;
  el('guard-state').textContent=route?.recovering?'Переподключение':issue?(route.diagnosis.summary || 'Сбой связи с Claude'):route?.ip && !route.error?'Через Amnezia':route?.error?'Маршрут недоступен':state.project?'Проверка маршрута':'Проект не выбран';
  const brief=el('guard-state').parentElement;
  brief.classList.toggle('connected',Boolean(route?.ip && !route.error && !issue));
  brief.classList.toggle('offline',Boolean(route?.error || issue));
  el('guard-country').textContent=route?.ip && !route.error ? route.country || '' : '';
  brief.title=[el('guard-state').textContent,route?.country,route?.ip].filter(Boolean).join(' · ');
  el('exit-info').hidden=!route?.ip;
  el('exit-ip').textContent=route?.ip || '';
  el('exit-country').textContent=route?.country || '';
  el('exit-locale').textContent=route?.locale || '';
  el('exit-zone').textContent=route?.timeZone || '';
  el('route-note').textContent=route?.error || (route?.diagnosis?
    route.diagnosis.note+'\nПроверено '+new Date(route.diagnosis.time).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'}):'') || (route?.checking?'Определяем выходной IP…':
    route?.checkedAt?'Проверено '+new Date(route.checkedAt).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'}):'');
}
function refreshRegion(){
  const folder=state.project;
  if(!folder)return;
  window.dock('region',{project:folder}).catch(e=>{
    if(state.project===folder && !state.route?.recovering)showRoute({error:e.message.replace(/^Error invoking remote method 'dock': Error: /,'')});
  });
}
window.onRouteUpdate(({folder,route})=>{
  if(folder!==state.project)return;
  state.route=route;showRoute(route);controls();
  if(route?.restored){
    el('message').textContent='Связь через Amnezia восстановлена. Запросы повторно не отправлялись.';
    if(!accountLoading && !loginProject)refreshAccount();
  }
});

installLayout();
installWorkspaceControls();
installSetupControls();
installFileControls();
installProjectPanel();
run('status');
