function taskOptions(){
  const model=el('task-model').value;
  const mode=taskMode(el('task-mode').value);
  if(missingModel(model))return {model:'',effort:'',mode};
  return {model,effort:validEffort(model,el('task-effort').value),mode};
}
const taskMode=value=>value==='plan' || value==='acceptEdits' && provider==='claude'?value:'default';
let modelCatalog=[],modelProfile;
const builtInModels=new Map(Array.from(document.getElementById('task-model').options,o=>[o.value,o.text]));
const effortNames={none:'Без рассуждений',minimal:'Минимальное',low:'Низкое',medium:'Среднее',high:'Высокое',xhigh:'Очень высокое',max:'Максимум'};
const modelId=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9.[\]_-]{0,100}$/.test(value);
const missingModel=model=>model && modelCatalog.length && !modelCatalog.some(item=>item.value===model);
const modelKey=()=> 'rusich.model.'+(provider==='codex'?'codex.':'')+state.profileKey;
function modelDefaults(){
  if(state.profileKey)try{
    const saved=JSON.parse(localStorage.getItem(modelKey()));
    if(saved && (saved.model==='' || modelId(saved.model)))
      return {model:saved.model,effort:Object.hasOwn(effortNames,saved.effort)?saved.effort:''};
  }catch{}
  return {model:'',effort:''};
}
// Permission grants belong to an individual conversation, never to the profile.
function rememberModelDefaults({model='',effort=''}){
  if(!state.profileKey || missingModel(model))return;
  try{
    localStorage.setItem(modelKey(),JSON.stringify({model,effort:validEffort(model,effort)}));
  }catch{}
}
const catalogEfforts=model=>modelCatalog.find(m=>m.value===(model || 'default'))?.effort;
function effortLevels(model){return catalogEfforts(model) || (provider==='codex'?[]:['low','medium','high']);}
function validEffort(model,value){
  // While the catalog is loading, keep the user's saved choice. An explicit [] means Auto only.
  const levels=catalogEfforts(model);
  return value && (!levels || levels.includes(value))?value:'';
}
function showEfforts(model,chosen){
  const select=el('task-effort'),levels=effortLevels(model);
  select.replaceChildren(new Option('Авто',''),...levels.map(level=>new Option(effortNames[level],level)));
  if(chosen && !validEffort(model,chosen)){
    if(live){
      // Refreshing the account must not reconfigure a task that is already running.
      const current=new Option((effortNames[chosen] || chosen)+' · текущая задача',chosen);
      current.disabled=true;select.add(current);
    }else{
      chosen='';
      const saved=drafts.get(draftKey(state.project,selected));
      if(saved?.settings?.model===model){
        saved.settings.effort='';persistDrafts();
      }
      el('message').textContent='Выбранное усилие недоступно для модели. Установлено «Авто».';
    }
  }else if(chosen && !levels.includes(chosen))select.add(new Option(effortNames[chosen] || chosen,chosen));
  select.value=chosen || '';
}
function setTaskOptions(settings){
  settings ||= selected?{}:modelDefaults();
  let {model='',effort=''}=settings;
  const select=el('task-model');
  // A model saved in one conversation must never join the account catalog.
  const names=modelCatalog.length || provider==='codex'?new Map([['',builtInModels.get('')]]):new Map(builtInModels);
  for(const item of modelCatalog)names.set(item.value,item.name || item.value);
  if(missingModel(model) && !live){
    const saved=drafts.get(draftKey(state.project,selected));
    if(saved?.settings?.model===model){
      saved.settings.model='';saved.settings.effort='';persistDrafts();
    }
    el('message').textContent='Модели «'+model+'» нет в списке аккаунта. Выбраны модель по умолчанию и усилие «Авто».';
    model='';effort='';
  }
  if(model && !names.has(model))names.set(model,model+(modelCatalog.length?' · текущая задача':''));
  for(const option of Array.from(select.options))option.remove();
  for(const [value,name] of names){
    const option=new Option(name,value);
    if(missingModel(value))option.disabled=true;
    select.add(option);
  }
  select.value=model;
  select.title=names.get(model);
  showEfforts(model,effort);
  el('task-mode').value=taskMode(settings.mode);
}
function showModels(models,pending=false){
  const profile=JSON.stringify([state.profileKey || state.project,provider]);
  if(pending && modelProfile===profile){
    if(!modelCatalog.length)el('account-models').textContent='Проверяем список моделей…';
    return;
  }
  const current=live?.settings || (modelProfile===profile?taskOptions():undefined);
  modelProfile=profile;
  modelCatalog=Array.isArray(models)?models.filter(item=>modelId(item?.value)):[];
  setTaskOptions(current);
  const saved=modelDefaults();
  if(missingModel(saved.model))rememberModelDefaults({});
  else if(saved.effort && !validEffort(saved.model,saved.effort))rememberModelDefaults(saved);
  el('account-models').textContent=modelCatalog.length?'Модели · '+modelCatalog.map(m=>m.name || m.value).join(', '):
    pending?'Проверяем список моделей…':state.project?'Список моделей не получен. Показаны настройка по умолчанию и сохранённый выбор.':'';
}
let otherChats=[],historyGeneration=0;
async function refreshOtherHistory(){
  const generation=++historyGeneration;
  const scope=el('history-scope');
  scope.hidden=(state.projectLibrary || []).length<2;
  el('history-note').textContent='';
  otherChats=[];renderHistory();
  if(scope.hidden || scope.value!=='all')return;
  try{
    el('history-note').textContent='Загружаем историю…';
    const apply=result=>{
      if(generation!==historyGeneration)return;
      otherChats=result.rows;
      el('history-note').textContent=result.errors.length?'Не удалось прочитать некоторые проекты.':'';
      renderHistory();
    };
    apply(await window.dock('other-history'));
    if(generation===historyGeneration && state.engineReady)apply(await window.dock('other-history',{terminals:true}));
  }catch(error){if(generation===historyGeneration)el('history-note').textContent=error.message;}
}
function renderHistory(){
  el('terminal-resume').hidden=!list.find(row=>row.id===selected && (providerOf(row)==='codex'?row.codexThreadId:row.isolated && row.session));
  el('rename-chat').hidden=!selected;
  el('forget-approvals').hidden=!list.find(row=>row.id===selected)?.fileApprovals?.length;
  const query=el('history-search').value.trim().toLocaleLowerCase('ru');
  const all=el('history-scope').value==='all';
  const matches=[...list,...terminalHistoryRows(),...(all?otherChats.filter(row=>row.folder!==state.project):[])].filter(row=>
    [row.title,all?(row.folder || state.project):''].some(text=>text?.toLocaleLowerCase('ru').includes(query)));
  if(all)matches.sort((a,b)=>(b.updatedAt || b.time || 0)-(a.updatedAt || a.time || 0));
  el('history').replaceChildren(...matches.map(row=>{
    const folder=row.folder || state.project;
    const job=activeChat(folder,row.id);
    const label=unread.has(row.id)?'● '+row.title:row.title;
    const open=async()=>{
      if(busy)return;
      if(folder!==state.project)await run('recent',folder);
      if(folder===state.project)switchChat(row.id);
    };
    const node=row.terminal?button((row.terminalId?'● ':'')+'Терминал · '+row.title,()=>openTerminalHistory(row).catch(fileMessage))
      :jobButton(label,job,open,folder===state.project && row.id===selected);
    if(providerOf(row)==='codex'){
      const mark=document.createElement('small');mark.textContent='Codex';
      node.append(mark);node.title='Codex · '+node.title;
    }
    if(all && folder){
      const caption=document.createElement('small');
      caption.textContent=projectLabel(folder);
      node.append(caption);node.title=folder+' · '+row.title;
    }
    return node;
  }));
  if(query && !matches.length)el('history').textContent='Диалогов с таким названием нет.';
}
let connectorView;
function clearConnectorForm(){
  for(const field of ['name','url','token'])el('connector-'+field).value='';
}
function showUpdate(version){
  state.update=version || null;
  const install=el('release-install');
  install.hidden=!version;
  install.textContent=version?'Установить '+version+' и перезапустить':'Обновить и перезапустить';
}
const downloadAgain='Нажмите «Проверить обновления», чтобы загрузить установщик заново.';
async function checkSavedUpdate(){
  const previous=state.update,source=state.releaseSource,dir=state.releaseDir;
  if(!previous)return;
  const saved=await window.dock('release-status').catch(()=>null);
  if(previous!==state.update || source!==state.releaseSource || dir!==state.releaseDir)return;
  showUpdate(saved?.update);
  if(!state.update)el('release-note').textContent='Сохранённое обновление недоступно. '+downloadAgain;
}
function syncWorkspace(){
  el('history-scope').onchange=refreshOtherHistory;
  el('app-version').textContent=state.version?'Версия '+state.version:'';
  const github=state.releaseSource==='github';
  el('release-location').textContent=github?'GitHub · BaykaI/HiddingRusich · '+(state.project?'через Amnezia':'выберите проект для подключения через Amnezia'):state.releaseDir || 'Папка релизов не выбрана.';
  el('release-github').hidden=github;
  const automatic=el('release-auto');
  if(!automatic.dataset.saving)automatic.checked=Boolean(state.auto && state.installed);
  automatic.disabled=!state.installed || Boolean(automatic.dataset.saving);
  showUpdate(state.update);
  el('release-check').disabled=github?!state.project:!state.releaseDir;
  el('terminal-open').disabled=!state.project || !state.engineReady;
  syncPanelTerminal();
  el('design-import').disabled=!state.project;
  if(!connectorView || connectorView.folder!==state.project || connectorView.profile!==state.profileKey){
    connectorView={folder:state.project,profile:state.profileKey};
    clearConnectorForm();
    el('page-mcp').querySelector('details').open=false;
    el('connector-note').textContent='';
    el('connector-project').textContent=state.project || 'Папка не выбрана';
  }
  el('connector-list').replaceChildren();
  for(const row of state.connectors || []){
    const div=document.createElement('div'),name=document.createElement('b'),origin=document.createElement('small');
    name.textContent=row.name;origin.textContent=row.origin;
    const probe=button('Проверить',()=>perform('connector-probe',{name:row.name}));
    const remove=button('Удалить',()=>perform('connector-remove',{name:row.name}));
    div.append(name,origin,probe,remove);el('connector-list').append(div);
  }
}
async function perform(action,params={}){
  const folder=state.project,connector=action.startsWith('connector-'),owner=connectorView;
  const note=el(action==='diagnostics'?'diagnostic-note':connector?'connector-note':action.startsWith('firewall')?'firewall-state':'release-note');
  const toggle=action==='release-auto'?el('release-auto'):null;
  if(toggle){toggle.dataset.saving='1';toggle.disabled=true;}
  note.textContent='';if(['connector-probe','firewall-check','release-check','release-install'].includes(action))note.textContent='Проверяем…';
  try{
    const reply=await window.dock(action,{...params,project:folder});
    if(connector && owner!==connectorView)return;
    if(reply?.connectors){Object.assign(state,reply);syncWorkspace();}
    if(action==='connector-add'){
      clearConnectorForm();
      note.textContent='Коннектор подключён к настройкам проекта.';
    }
    if(action==='connector-probe')note.textContent=params.name+' · доступно инструментов: '+reply.count;
    if(action==='release-check'){
      showUpdate(reply.available?reply.version:null);
      note.textContent=state.update?'Подготовлена версия '+reply.version:'Установлена актуальная версия.';
    }
    if(!reply?.canceled && (action==='release-folder' || action==='release-github' && state.project))await perform('release-check');
    if(action==='diagnostics' && reply.saved)note.textContent='Диагностический отчёт сохранён.';
    if(action.startsWith('firewall')){
      const disabled=reply.filter(row=>!row.enabled).map(row=>({Domain:'доменная',Private:'частная',Public:'общедоступная'}[row.name] || row.name));
      note.textContent=disabled.length?'Выключена защита сетей: '+disabled.join(', '):'Брандмауэр включён для всех сетей.';
      el('firewall-repair').hidden=!disabled.length;
    }
  }catch(error){
    if(connector && owner!==connectorView)return;
    const message=error.message.replace(/^Error invoking remote method 'dock': Error: /,'');
    note.textContent=message;
    if(action==='release-check' || action==='release-install'){
      const previous=state.update;
      await checkSavedUpdate();
      if(action==='release-check'){
        note.textContent=/ENOENT|ENOTDIR/.test(message)?'Не удалось найти файлы релиза в выбранной папке.':message;
        if(state.update)note.textContent+=' Доступна сохранённая версия '+state.update+'.';
        else if(previous)note.textContent+=' '+downloadAgain;
      }
    }
    if(connector && /ENOSPC|EACCES|EPERM|EROFS/.test(message))
      note.textContent='Изменения не сохранены. Проверьте свободное место и права на папку настроек.';
    if(toggle)note.textContent='Изменение не сохранено. '+note.textContent;
  }finally{
    if(toggle){
      delete toggle.dataset.saving;
      toggle.checked=Boolean(state.auto && state.installed);
      toggle.disabled=!state.installed;
    }
  }
}
async function showDiagnostics(){
  const target=el('diagnostic-events');
  const categories={network:'Сеть',timeout:'Истекло время ожидания',auth:'Вход',access:'Нет доступа',storage:'Файлы',environment:'Среда',cancelled:'Отмена',unknown:'Неизвестная ошибка'};
  const names={account:'Аккаунт',send:'Задача',permission:'Разрешение',project:'Папка проекта','tunnel-lost':'Потеря связи','tunnel-restored':'Восстановление связи',
    'release-check':'Проверка обновлений','release-github':'GitHub','release-folder':'Папка релизов','update-source':'Источник обновлений',login:'Вход',logout:'Выход',
    'project-create':'Новый проект','login-tunnel-lost':'Обрыв при входе','login-reconnect':'Повторное подключение при входе',diagnostics:'Отчёт',network:'Проверка сети'};
  const outcomes={ok:'Успешно',error:'Ошибка',unavailable:'Недоступно',verified:'Проверено',cancelled:'Отменено',timeout:'Истекло время ожидания','proxy-lost':'Прокси недоступен','adapter-lost':'VPN отключён'};
  try{
    const rows=await window.dock('diagnostic-events');
    target.replaceChildren();
    for(const row of rows.reverse()){
      const li=document.createElement('li'),time=document.createElement('time');
      time.textContent=new Date(row.time).toLocaleString('ru',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
      if(['error','unavailable'].includes(row.outcome))li.dataset.error='';
      li.append(time,[names[row.action]||row.action,outcomes[row.outcome]||row.outcome,categories[row.category]].filter(Boolean).join(' · '));
      target.append(li);
    }
    if(!rows.length)target.textContent='Событий пока нет.';
  }catch{target.textContent='Не удалось открыть журнал.';}
}
function installWorkspaceControls(){
  el('diagnostic-details').ontoggle=()=>{if(el('diagnostic-details').open)showDiagnostics();};
  document.querySelector('[data-page="release"]').addEventListener('click',checkSavedUpdate);
  window.onReleaseReady(version=>{
    const previous=state.update;
    showUpdate(version);
    if(version)el('release-note').textContent='Подготовлена версия '+version;
    else if(previous)el('release-note').textContent='Сохранённое обновление недоступно. '+downloadAgain;
  });
  el('design-import').onclick=()=>openAttachmentPicker(true);
  el('history-search').oninput=renderHistory;
  for(const action of ['release-folder','release-github','release-check','release-install','diagnostics','firewall-check','firewall-repair'])
    el(action).onclick=()=>perform(action);
  el('release-auto').onchange=()=>perform('release-auto',{enabled:el('release-auto').checked});
  el('connector-add').onclick=()=>perform('connector-add',{name:el('connector-name').value.trim(),url:el('connector-url').value.trim(),token:el('connector-token').value});
  installPanelTerminal();
}

let syncPanelTerminal=()=>{};
let terminalHistoryRows=()=>[];
let openTerminalHistory=async()=>{};
function installPanelTerminal(){
  const dialog=el('terminal-dialog'),view=el('terminal-view'),thread=el('terminal-thread');
  const restore=el('terminal-restore'),open=el('terminal-open'),resume=el('terminal-resume');
  const tabs=el('terminal-tabs'),prompt=el('terminal-prompt'),status=el('terminal-status');
  const sessions=new Map(),last=new Map(),history=new Map(),early=new Map();
  let folder,session,opening=false,attaching=false,scan=0,timer,attachment,ready=false;
  const local=()=>Array.from(sessions.values()).filter(term=>term.folder===state.project);
  const errorText=error=>error.message.replace(/^Error invoking remote method 'dock': Error: /,'');
  const title=term=>(term.attention?'Ждёт ответа · ':'')+providerName(providerOf(term))+' · '+term.title+(term.ended?' · завершён':'');
  function report(error){
    if(dialog.open){status.textContent=errorText(error);status.title=status.textContent;}
    else fileMessage(error);
  }
  function forChat(id){
    const row=list.find(item=>item.id===id);
    if(providerOf(row)==='codex')return row.codexThreadId && local().find(term=>!term.ended && providerOf(term)==='codex' && term.chatId===id);
    return row?.session && local().find(term=>!term.ended && providerOf(term)==='claude' && (term.session===row.session ||
      term.chatId===id && term.source===row.session));
  }
  // Completed sessions remain readable via the separate output button.
  const openTarget=attached=>attached || (session?.ended || providerOf(session)!==provider?null:session);

  // Keep the terminal index separate from saved chats. Import only when the user chooses a row.
  terminalHistoryRows=(project=state.project)=>{
    const known=project===state.project?new Set(list.flatMap(item=>[item.session,item.terminalSource])):new Set();
    return (history.get(project) || []).filter(row=>row.updated || !known.has(row.session));
  };
  async function discover(){
    const project=state.project;
    if(!project || !state.engineReady)return;
    const generation=++scan;
    try{
      const data=await window.dock('terminal-sessions',{project,includeLive:true});
      if(generation!==scan || project!==state.project)return;
      // Reuse the periodic index scan if a log write outlasted the short
      // follow-up checks. No extra WSL polling for an idle console.
      if(dialog.open && session?.reading){
        const row=data.find(row=>row.session===session.session);
        if(row?.revision && row.revision!==session.stamp)session.shown=null;
      }
      const rows=data.filter(row=>providerOf(row)!=='codex').map(row=>({...row,project,terminal:true,id:'terminal:'+row.session}));
      if(JSON.stringify(rows)!==JSON.stringify(history.get(project))){
        history.set(project,rows);
        renderHistory();
      }
    }catch{} // The explicit import dialog reports errors if the Linux environment is unavailable.
  }
  function scheduleScan(){
    clearTimeout(timer);
    timer=setTimeout(discover,750);
  }
  openTerminalHistory=async(row,intoChat=false,isOpen=()=>true)=>{
    if(busy || providerOf(row)==='codex')return;
    const project=row.project || state.project;
    if(project!==state.project)await run('recent',project);
    if(row.terminalId && attaching)await attachment;
    if(project!==state.project || !isOpen())return;
    const current=sessions.get(row.terminalId || row.session);
    if(!intoChat && current?.folder===project && !current.ended){show(current);return;}
    const result=await window.dock('import-session',{project,session:row.session});
    if(project!==state.project || !isOpen())return;
    scan++;
    history.set(project,(history.get(project) || []).filter(item=>item.session!==row.session));
    list=result.list;
    if(dialog.open)dialog.close();
    if(selected===result.id)selectChat(result.id);
    else switchChat(result.id);
    return result;
  };

  function discard(term){
    sessions.delete(term.id);
    term.screen.dispose();
    term.host.remove();
    if(session===term){
      session=local().at(-1);
      if(!session){last.delete(term.folder);dialog.close();}
      else if(dialog.open)show(session);
    }
    syncPanelTerminal();
  }
  async function send(term,action,data){
    if(term.folder!==state.project || term!==session || term.closing || term.ended || !dialog.open)return false;
    try{
      await window.dock(action,{id:term.id,project:term.folder,...data});
      return true;
    }catch(error){
      if(session===term && !term.ended && !term.closing)report(error);
      return false;
    }
  }
  function syncPrompt(term){
    if(term!==session || term.folder!==state.project)return;
    const form=el('terminal-form');
    // Keep an unsent draft selectable after a disconnect. Never move it
    // to the input of an unrelated terminal or send it automatically.
    form.hidden=Boolean(term.closing || term.attention || (term.ended && !term.draft));
    prompt.readOnly=Boolean(term.ended);
    form.querySelector('button[type=submit]').disabled=Boolean(term.ended || term.submitting);
  }
  function requestConsole(term){
    if(term.ended || term.closing || !sessions.has(term.id))return;
    const reading=term.reading;
    term.reading=false;
    term.attention=true;
    if(term.folder!==state.project)return;
    if(reading && session===term && dialog.open)show(term,false);
    else syncPanelTerminal();
  }
  function watchConsole(term){
    const screen=term.screen;
    // Parse the rendered prompt after xterm has joined UTF-8/ANSI fragments. No input is
    // generated in response to CLI output, including notifications and permission prompts.
    let previous;
    function checkPrompt(){
      const buffer=screen.buffer.active;
      let found,remaining=18;
      for(let y=buffer.length-1;y>=buffer.baseY && remaining>0;y--){
        const line=buffer.getLine(y)?.translateToString(true).trim();
        if(!line)continue;
        remaining--;
        if(/^(?:[│┃❯>]\s*)?(?:(?:do you want to|would you like to) (?:proceed|allow|run|make this edit|create|edit|trust)\b|allow this .+\?|enter to (?:confirm|select)\b|esc to cancel\b|разрешить .+\?|подтвердите (?:действие|выбор))/i.test(line)){
          found=y+':'+line;break;
        }
      }
      if(found && found!==previous)requestConsole(term);
      if(previous && !found && term.attention){
        term.attention=false;
        if(term.folder===state.project)syncPanelTerminal();
      }
      previous=found;
    }
    const notify=()=>{queueMicrotask(()=>requestConsole(term));return true;};
    screen.onBell(notify);
    // OSC 9;4 reports progress. It must not interrupt typing in the transcript.
    screen.parser.registerOscHandler(9,data=>!data.startsWith('4;') && notify());
    screen.parser.registerOscHandler(777,data=>data.startsWith('notify;') && notify());
    screen.onWriteParsed(checkPrompt);
    screen.onKey(()=>{
      if(!term.attention)return;
      term.attention=false;syncPanelTerminal();
    });
    checkPrompt();
  }
  function create(project,info){
    if(sessions.has(info.id))return sessions.get(info.id);
    const {output,...details}=info;
    const term={...details,folder:project,host:document.createElement('div'),draft:'',draftRevision:0,revision:0};
    function activate(event,url){
      event.preventDefault();
      if(session===term && state.project===project && /^https?:\/\//i.test(url))
        window.dock('browser-link',{project,url}).catch(error=>{if(session===term)report(error);});
    }
    term.host.hidden=true;
    view.append(term.host);
    const screen=term.screen=new Terminal({cursorBlink:true,scrollback:3000,fontSize:14,linkHandler:{activate},
      theme:{background:'#281d16',foreground:'#faeedc'}});
    term.fit=new FitAddon.FitAddon();
    screen.loadAddon(term.fit);
    screen.open(term.host);
    screen.registerLinkProvider({provideLinks:(line,done)=>done(terminalLinks(screen,line,activate))});
    sessions.set(term.id,term);
    const connect=()=>{
      if(!sessions.has(term.id))return;
      screen.onData(data=>send(term,'terminal-input',{data}));
      watchConsole(term);
    };
    if(output?.length)screen.write(new Uint8Array(output),connect);
    else connect();
    screen.onResize(size=>send(term,'terminal-size',size));
    for(const event of early.get(term.id) || [])receive(event);
    early.delete(term.id);
    return term;
  }
  function receive(event){
    const term=sessions.get(event.id);
    if(!term){
      if(opening || attaching){
        if(!early.has(event.id))early.set(event.id,[]);
        early.get(event.id).push(event);
      }
      return;
    }
    if(term.ended || event.sequence<=term.sequence)return;
    term.sequence=event.sequence;
    if(event.data){
      term.screen.write(new Uint8Array(event.data));
      term.revision++;
    }
    if(event.ended){
      term.ended=true;
      term.attention=false;
      term.revision++;
      if(term.closing)discard(term);
      else{
        term.screen.options.disableStdin=true;
        term.screen.writeln('\r\nСеанс завершён.'+(event.code?' Код выхода '+event.code+'.':''));
      }
      if(term.folder===state.project){syncPanelTerminal();scheduleScan();}
    }
  }
  window.onTerminalOutput(receive);
  async function attach(project){
    attaching=true;
    try{
      const rows=await window.dock('terminal-attach',{project});
      if(state.project!==project)return;
      for(const row of rows)create(project,row);
      session=sessions.get(last.get(project)) || local().at(-1);
    }catch{}finally{
      if(state.project===project){
        attaching=false;
        if(!opening)early.clear();
        syncPanelTerminal();
      }
    }
  }
  function screenText(term){
    const buffer=term.screen.buffer.active;
    let text='';
    for(let i=Math.max(0,buffer.length-500);i<buffer.length;i++){
      const line=buffer.getLine(i);
      if(line)text+=(line.isWrapped?'':'\n')+line.translateToString(true);
    }
    return text.trim();
  }
  async function read(term){
    const visible=()=>dialog.open && term===session && term.reading && term.folder===state.project;
    if(!visible() || term.readingNow)return;
    // Console output can precede the JSONL write. Allow three later timer
    // ticks to catch it even if no further console bytes arrive.
    if(term.shown!==term.revision)term.rechecks=3;
    else if(term.rechecks>0)term.rechecks--;
    else return;
    term.readingNow=true;
    const revision=term.revision;
    try{
      let data;
      try{data=await window.dock('terminal-transcript',{project:term.folder,session:term.session,revision:term.stamp});}catch{}
      if(!visible())return;
      if(data && !data.messages){term.shown=revision;return;}
      const atEnd=thread.scrollHeight-thread.scrollTop-thread.clientHeight<48;
      if(data?.messages?.length){
        thread.replaceChildren(...data.messages.map(rowNode));
        term.stamp=data.revision;
        term.shown=revision;
      }else{
        const pre=document.createElement('pre');
        pre.className='terminal-screen';
        pre.textContent=screenText(term) || 'Ожидаем первое сообщение…';
        thread.replaceChildren(pre);
        term.shown=revision;
      }
      if(atEnd || term.scrollToEnd)thread.scrollTop=thread.scrollHeight;
      term.scrollToEnd=false;
    }finally{term.readingNow=false;}
  }
  setInterval(()=>{if(session && dialog.open && session.reading)read(session);},3000);
  setInterval(()=>{if(!document.hidden && !busy)discover();},60000);
  window.addEventListener('focus',scheduleScan);
  function fit(){
    if(!session || session.reading || !dialog.open || !view.clientWidth)return;
    session.fit.fit();
  }
  new ResizeObserver(fit).observe(view);
  syncPanelTerminal=()=>{
    if(folder!==state.project){
      if(dialog.open)dialog.close();
      for(const [id,term] of sessions){
        if(!term.ended || term.draft)continue;
        term.screen.dispose();term.host.remove();sessions.delete(id);
      }
      folder=state.project;session=sessions.get(last.get(folder)) || local().at(-1);
      history.delete(folder);
      thread.replaceChildren();
      attaching=false;scan++;
      if(folder)attachment=attach(folder);
      ready=false;
    }
    if(state.engineReady && !ready && folder)discover();
    ready=Boolean(state.engineReady);
    const items=local(),attached=forChat(selected),target=openTarget(attached);
    const waiting=items.find(term=>term.attention);
    restore.hidden=!session || dialog.open;
    restore.textContent=waiting?'Терминал ждёт ответа':session?.ended?'Вывод терминала':items.length>1?'Терминалы · '+items.length:'К терминалу';
    restore.title=waiting?title(waiting):session?title(session):'';
    open.title=target?'Вернуться в терминал':'Открыть новый терминал';
    open.setAttribute('aria-label',open.title);
    const canStart=engineReady() && (provider!=='codex' || !chatBlocked());
    open.disabled=busy || opening || !folder || (!target && !canStart);
    resume.disabled=busy || opening || Boolean(!attached && (live || !canStart));
    resume.title=attached?'Вернуться в открытый терминал':'Продолжить в отдельной ветке терминала';
    const caption=resume.lastChild;
    if(caption?.nodeType===Node.TEXT_NODE)caption.textContent=attached?'Вернуться в терминал':'Продолжить в терминале';
    el('terminal-new').disabled=opening || busy || !canStart;
    el('terminal-new').title='Открыть новый терминал · '+providerName();
    if(!session)return;
    const codex=providerOf(session)==='codex';
    el('terminal-chat').hidden=el('terminal-text').hidden=codex;
    if(codex)session.reading=false;
    tabs.replaceChildren(...items.map(term=>new Option(title(term),term.id)));
    tabs.value=session.id;
    tabs.title=title(session);
    el('terminal-title').textContent=folder.split(/[\\/]/).pop();
    const label=session.ended?'Сеанс завершён':session.closing?'Завершаем…':opening?'Подключение…':
      session.attention?'Ждёт ответа в консоли':waiting?'Другой сеанс ждёт ответа':'Работает';
    status.classList.toggle('waiting',Boolean(waiting));
    const mode=session.mode==='plan'?'Только план':'Спрашивать';
    status.textContent=[label,'При запуске «'+mode+'»',session.model,effortNames[session.effort]].filter(Boolean).join(' · ');
    status.title=status.textContent;
    el('terminal-close').disabled=Boolean(session.closing);
    el('terminal-close').textContent=session.ended?'Закрыть':'Завершить';
    syncPrompt(session);
  };
  function show(term,focusConsole=true){
    if(!term || term.folder!==state.project || !sessions.has(term.id))return;
    session=term;
    last.set(term.folder,term.id);
    for(const other of sessions.values())other.host.hidden=other!==term;
    view.hidden=Boolean(term.reading);
    el('terminal-reading').hidden=!term.reading;
    el('terminal-console').setAttribute('aria-pressed',String(!term.reading));
    el('terminal-text').setAttribute('aria-pressed',String(Boolean(term.reading)));
    if(!dialog.open)dialog.showModal();
    syncPanelTerminal();
    thread.replaceChildren();
    prompt.value=term.draft;
    if(term.reading){
      term.shown=null;term.stamp=null;term.scrollToEnd=true;
      if(!el('terminal-form').hidden)prompt.focus();else thread.focus();
      read(term);
    }else{
      fit();
      // Do not redirect a keystroke meant for an unsent message into a permission prompt.
      if(focusConsole)term.screen.focus();else el('terminal-console').focus();
      send(term,'terminal-size',{cols:term.screen.cols,rows:term.screen.rows});
    }
  }
  async function close(term){
    if(term.ended){discard(term);return;}
    term.closing=true;
    syncPanelTerminal();
    try{
      await window.dock('terminal-close',{project:term.folder,id:term.id});
      if(sessions.has(term.id))discard(term);
      scheduleScan();
    }catch(error){
      term.closing=false;
      syncPanelTerminal();report(error);
    }
  }
  async function start(chatId){
    if(!state.project || opening || busy)return;
    const current=chatId && forChat(chatId);
    if(current){show(current);return;}
    const project=state.project,engine=provider;
    const codexThreadId=chatId && engine==='codex'?list.find(row=>row.id===chatId)?.codexThreadId:undefined;
    if(!engineReady() || engine==='codex' && (chatBlocked() || chatId && !codexThreadId))return;
    opening=true;syncPanelTerminal();
    try{
      const started=await window.dock('terminal-open',{project,provider:engine,chatId,settings:taskOptions(),...(codexThreadId?{codexThreadId}:{})});
      const term=create(project,{provider:engine,chatId,...started});
      if(project===state.project){show(term);scheduleScan();}
    }catch(error){if(project===state.project)report(error);}
    finally{
      opening=false;
      if(!attaching)early.clear();
      syncPanelTerminal();
    }
  }
  open.onclick=()=>{
    const term=openTarget(forChat(selected));
    return term?show(term):start();
  };
  const external=document.querySelector('[data-action="terminal"]');
  if(external)external.onclick=()=>{
    if(provider==='codex'){el('settings-dialog').close();return start();}
    run('terminal',{project:state.project,settings:taskOptions()});
  };
  resume.onclick=()=>start(selected);
  restore.onclick=()=>show(local().find(term=>term.attention) || session);
  tabs.onchange=()=>show(sessions.get(tabs.value));
  el('terminal-new').onclick=()=>start();
  el('terminal-console').onclick=()=>{session.reading=false;show(session);};
  el('terminal-text').onclick=()=>{
    if(!session || providerOf(session)==='codex')return;
    session.attention=false;
    session.reading=true;show(session);
  };
  el('terminal-chat').onclick=async()=>{
    const term=session;
    if(!term || providerOf(term)==='codex')return;
    try{await openTerminalHistory({session:term.session,project:term.folder},true,()=>session===term && dialog.open);}
    catch(error){if(session===term)report(error);}
  };
  prompt.oninput=()=>{
    if(!session)return;
    session.draft=prompt.value;
    session.draftRevision++;
  };
  el('terminal-form').onsubmit=async event=>{
    event.preventDefault();
    const term=session,raw=prompt.value,value=raw.replace(/[\x00-\x1f\x7f]/g,'');
    if(!term || !value.trim() || term.ended || term.closing || term.attention || term.submitting)return;
    const revision=term.draftRevision;
    term.draft=raw;
    term.submitting=true;
    syncPrompt(term);
    const accepted=await send(term,'terminal-input',{data:value+'\r'});
    term.submitting=false;
    const unchanged=revision===term.draftRevision;
    if(accepted && unchanged){
      term.draft='';
      if(session===term && prompt.value===raw)prompt.value='';
    }
    syncPrompt(term);
    if(!accepted || !unchanged || session!==term || !dialog.open || !term.reading || term.ended || term.closing || term.attention)return;
    if(value.trimStart().startsWith('/')){term.reading=false;show(term);}
    else prompt.focus();
  };
  el('terminal-minimize').onclick=()=>dialog.close();
  el('terminal-close').onclick=()=>{if(session)close(session);};
  dialog.onclose=()=>{syncPanelTerminal();scheduleScan();};
}

// xterm handles OSC 8 itself. Map plain URLs across wrapped lines to 1-based cells.
function terminalLinks(screen,lineNumber,activate){
  const buffer=screen.buffer.active,links=[];
  let first=lineNumber-1,last=first;
  const limit=Math.ceil(6144/screen.cols)+1;
  while(first>0 && buffer.getLine(first)?.isWrapped && lineNumber-first<=limit)first--;
  while(last-lineNumber<limit && buffer.getLine(last+1)?.isWrapped)last++;
  let text='';
  const cells=[];
  for(let y=first;y<=last;y++){
    const line=buffer.getLine(y);
    if(!line)return [];
    for(let x=0;x<Math.min(line.length,screen.cols);x++){
      const cell=line.getCell(x);
      if(!cell?.getWidth())continue;
      const chars=cell.getChars() || ' ';
      text+=chars;
      for(let i=0;i<chars.length;i++)cells.push({x:x+1,y:y+1});
    }
  }
  for(const match of text.matchAll(/https?:\/\/[^\s<>"\x60\[\]]+/gi)){
    let url=match[0].replace(/[.,;:!?»]+$/u,'');
    if(url.endsWith(')') && url.split(')').length>url.split('(').length)url=url.slice(0,-1);
    if(url.length>6144)continue;
    const start=cells[match.index],end=cells[match.index+url.length-1];
    if(start.y<=lineNumber && end.y>=lineNumber)links.push({text:url,range:{start,end},activate});
  }
  return links;
}
