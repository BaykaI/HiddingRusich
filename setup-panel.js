let accountRequest=0, accountLoading=false, loginProject=null,loginProvider=null;
let accountState={},catalogRetry;
const accountOwner=()=>({profile:state.profileKey || state.project,provider});
function sameProfile(){return accountState.profile===(state.profileKey || state.project) && accountState.provider===provider;}
function signedOut(){return sameProfile() && accountState.loggedIn===false;}
function chatBlocked(){
  return !sameProfile() || accountState.loggedIn!==true || !!state.route?.recovering || Boolean(loginProject && loginProject===state.project);
}
function refreshAccessControls(){
  const ready=engineReady() && state.project,name=providerName(),codex=provider==='codex';
  const signedIn=sameProfile() && accountState.loggedIn===true;
  el('setup-finish').textContent=!ready?'Настроить позже':signedIn?'Готово':signedOut()?'Войти позже':'Закрыть мастер';
  el('setup-login').textContent=signedIn?'Войти заново':'Войти в '+name;
  el('setup-login').classList.toggle('primary',!signedIn);
  const intro=el('setup-intro');
  if(!state.project)intro.textContent='Шаг 1 из 3 · Выберите папку проекта. Для следующих шагов подключите AmneziaVPN.';
  else if(!ready)intro.textContent='Шаг 2 из 3 · Подготовьте WSL 2 и '+name+' через AmneziaVPN.'+(codex?'':' Версия для Windows необязательна.');
  else if(!signedIn)intro.textContent='Шаг 3 из 3 · Войдите в '+name+' через браузер проекта или отложите вход.';
  else intro.textContent='Среда готова, вход в '+name+' выполнен. Доступ к модели проверяется при отправке задачи.';
  const sign=el('chat-login');
  if(sign){
    sign.hidden=(!ready && !codex) || signedIn || accountLoading || Boolean(loginProject);
    sign.disabled=busy || Boolean(state.route?.recovering);
    sign.textContent=sign.title=!ready?'Настроить '+name:signedOut()?'Войти в '+name:'Проверить вход';
    sign.previousElementSibling.textContent=sign.hidden?'Опишите задачу или прикрепите файл из проекта.':
      !ready?'Установите и проверьте '+name+' в мастере настройки.':
      signedOut()?'Для отправки войдите в '+name+'. Вход в веб-чат выполняется отдельно.':
        'Не удалось проверить вход в '+name+'. Черновик можно редактировать.';
  }
  el('access-note').textContent=!signedIn || !ready?'':accountState.access==='ok'?'Последняя задача выполнена.':
    accountState.access==='interrupted'?'Ответ прерван. Перед продолжением проверьте историю задачи.':
    accountState.access==='refused'?'Нет доступа. Проверьте права на модель, тариф и лимиты.':
    ['api_key','apiKey'].includes(accountState.method)?'Доступ к модели зависит от прав и баланса API.':
    'Доступ к модели пока не подтверждён. Он зависит от тарифа и лимитов '+name+'.';
}
function noteModelAccess(result){
  if(sameProfile() && accountState.loggedIn && result && providerOf(result)===provider){
    accountState.access=result.interrupted?'interrupted':result.modelAccess || null;
    refreshAccessControls();
  }
}
function setupAction(action){
  return document.querySelector('[data-setup="'+action+'"]');
}
function setupControls(){
  refreshAccessControls();
  const projectActions=['install-engine','install-codex','codex-check','install-cli','environment-wsl','environment-prepare','engine-check','engine-rollback'];
  for(const b of document.querySelectorAll('[data-setup]')){
    b.disabled=busy || Boolean(loginProject) || (projectActions.includes(b.dataset.setup) && !state.project);
  }
  el('open-setup').disabled=busy;
  el('setup-login').disabled=busy || Boolean(loginProject) || !engineReady() || !state.project;
  el('account-login').disabled=busy || Boolean(loginProject);
  el('setup-cancel-login').hidden=!loginProject;
  el('login-tools').hidden=!loginProject || loginProvider==='codex';
  el('setup-check').disabled=busy || accountLoading || Boolean(loginProject);
  el('account-refresh').disabled=busy || Boolean(loginProject) || accountLoading || !engineReady() || !state.project;
  el('account-logout').disabled=el('account-refresh').disabled;
  const wizard=el('setup-dialog');
  if(!busy && wizard.dataset.checkEnvironment){
    delete wizard.dataset.checkEnvironment;
    run('environment-check',{project:state.project,provider});
  }
}
function showEnvironment(info){
  const ready=info.step==='ready';
  el('environment-state').textContent=info.note;
  setupAction('environment-wsl').hidden=info.step!=='wsl';
  setupAction('environment-prepare').hidden=!['ubuntu','packages'].includes(info.step);
  setupAction('environment-prepare').textContent=info.step==='ubuntu'?'Установить Ubuntu и зависимости':'Подготовить Linux';
  setupAction('environment-check').textContent='Проверить среду';
  setupAction('codex-check').hidden=provider!=='codex' || !ready || !state.codexInstalled;
  el('setup-codex').hidden=provider!=='codex' || !ready;
  el('engine-state').classList.remove('setup-error');
  if(provider==='codex'){
    el('setup-engine').hidden=setupAction('engine-check').hidden=setupAction('engine-rollback').hidden=true;
    const installed=state.codexInstalled || state.codexReady;
    el('setup-codex').classList.toggle('primary',!installed);
    el('setup-codex').textContent=installed?'Переустановить Codex':'Установить Codex';
    const note=!ready?'Для Codex нужна готовая среда WSL 2.':state.codexReady?'Codex готов к работе.':
      installed?'Проверьте запуск Codex в WSL 2.':'Загрузите Codex через AmneziaVPN.';
    el('engine-state').textContent=[state.codexVersion && 'Версия '+state.codexVersion,note,state.codexNote].filter(Boolean).join(' · ');
    el('engine-state').classList.toggle('setup-error',Boolean(ready && installed && !state.codexReady && state.codexNote));
    return;
  }
  setupAction('engine-check').hidden=!state.engineReady || !ready;
  setupAction('engine-rollback').hidden=!info.previous || !ready;
  const install=el('setup-engine');
  const retry=ready && info.installed && !state.engineReady && Boolean(state.project && info.engineNote);
  setupAction('environment-check').textContent=retry?'Повторить проверку':'Проверить среду';
  install.hidden=!ready || (state.engineReady && !info.stable) || (info.installed && !state.engineReady && !retry);
  install.textContent=info.installed?'Переустановить Claude Code':'Установить Claude Code';
  el('engine-state').classList.toggle('setup-error',retry);
  if(state.engineReady){
    install.textContent=info.stable && info.stable!==info.version?'Установить версию '+info.stable:'Переустановить Claude Code';
    const installed=info.version?'Claude Code '+info.version:'Изолированный Claude Code установлен.';
    el('engine-state').textContent=[installed,info.stable?'Стабильная версия '+info.stable:'',info.engineNote].filter(Boolean).join(' · ');
  }else if(info.installed){
    el('engine-state').textContent=!state.project?'Выберите папку проекта для проверки запуска.':
      !ready?'Проверим запуск чата, когда среда WSL 2 будет готова.':
      retry?info.engineNote+' Проверьте подключение к Amnezia и повторите проверку.':'Проверяем запуск изолированного чата…';
  }
}
function syncSetup(action){
  const dialog=el('setup-dialog');
  el('setup-account').hidden=!(engineReady() && state.project);
  dialog.querySelector('.setup-windows').hidden=provider==='codex';
  el('setup-engine').hidden=Boolean(state.engineReady);
  el('engine-state').textContent=state.engineReady?'Изолированный Claude Code установлен.':'Для изоляции нужен Claude Code для WSL 2. Загрузка через Amnezia.';
  showEnvironment(state.environment || {step:'ready',note:'Проверьте среду WSL 2.'});
  setupAction('project-create').hidden=Boolean(state.project);
  el('setup-folder').textContent=state.project || 'Создайте папку в RusichProjects в домашнем каталоге или выберите существующую.';
  el('setup-cli').textContent=state.cli || 'Версия для Windows не найдена.';
  el('setup-install').hidden=Boolean(state.cli);
  el('install-info').textContent='Для чата и терминала Русич использует Linux-версию в WSL 2. Установка EXE необязательна.';
  refreshAccessControls();
  el('setup-note').textContent='';
  if(action==='wizard-done')dialog.close();
  else if(action==='status' && state.wizard && !dialog.open){
    dialog.showModal();
    if(state.autoCheckEnvironment!==false)perform('firewall-check');
  }
  const initial=action==='status' && ['unknown','pending'].includes(state.environment?.step);
  const needsProbe=(provider==='codex'?state.codexInstalled:state.environment?.installed) && state.project && !engineReady();
  if(state.autoCheckEnvironment!==false && ((initial && (dialog.open || needsProbe)) ||
     (needsProbe && ['project','project-create','recent','proxy','network'].includes(action)))){
    dialog.dataset.checkEnvironment='1';
  }
  if(action==='environment-check' || action==='engine-check')refreshAccount();
}
function renderAccount(a={}){
  if(!sameProfile() || !engineReady() || !state.project)accountState=accountOwner();
  if(typeof a.loggedIn==='boolean'){
    const same=a.loggedIn && accountState.email===a.email && accountState.method===a.method;
    accountState={...accountOwner(),loggedIn:a.loggedIn,email:a.email,method:a.method,access:same?accountState.access:null};
  }else if(!a.pending && !signedOut())accountState=accountOwner();
  showModels(a.models,a.pending);
  controls();
  el('account-logout').hidden=!a.loggedIn;
  el('account-login').hidden=Boolean(a.loggedIn || a.pending);
  el('account-login').firstChild.textContent=engineReady() && state.project?'Войти в '+providerName()+' ':'Настроить вход ';
  const box=el('account-limits');box.replaceChildren();
  el('account-name').textContent=a.loggedIn ? a.email || (['api_key','apiKey'].includes(a.method)?'Вход по API-ключу':'Вход выполнен') : a.loggedIn===false?'Вход не выполнен':'';
  el('account-plan').textContent=a.plan?'Тариф · '+a.plan:'';
  el('account-note').textContent=a.note || (a.loggedIn===false?'Веб-чат использует отдельный вход в браузере проекта.':'');
  el('setup-account-state').textContent=[el('account-name').textContent,el('account-note').textContent,el('access-note').textContent].filter(Boolean).join(' · ');
  if(!a.loggedIn)return;
  const meters=Array.isArray(a.meters)?a.meters.map(m=>[m.label,m]):[['5 часов',a.five],['7 дней',a.week]];
  for(const [label,item] of meters){
    const meter=Number.isFinite(item?.remaining)?item:null;
    const row=document.createElement('div'),line=document.createElement('span');
    const rest=document.createElement('b');
    rest.textContent=meter ? meter.remaining.toLocaleString('ru')+'%':a.loadingLimits?'загружаем…':'нет данных';
    line.append('Остаток · '+label,rest);
    row.append(line);
    if(meter){
      const bar=document.createElement('progress');bar.max=100;bar.value=meter.remaining;bar.setAttribute('aria-label','Остаток за '+label);row.append(bar);
      if(meter.reset){const date=document.createElement('small');date.textContent='Сброс '+new Date(meter.reset).toLocaleString('ru',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});row.append(date);}
    }
    box.append(row);
  }
  if(a.checkedAt){const time=document.createElement('small');time.textContent='Проверено '+new Date(a.checkedAt).toLocaleTimeString('ru',{hour:'2-digit',minute:'2-digit'});box.append(time);}
}
async function refreshAccount(manual=false,retrying=false){
  if(loginProject===state.project && loginProject)return;
  clearTimeout(catalogRetry);
  const request=++accountRequest;
  accountLoading=Boolean(engineReady() && state.project);
  renderAccount({pending:accountLoading,note:!state.project?'Выберите проект.':!engineReady()?'Настройте '+providerName()+'.':'Проверяем вход…'});
  setupControls();
  if(!accountLoading)return;
  try{
    const account=await window.dock(provider==='codex'?'codex-account':'account',{project:state.project,manual});
    if(request===accountRequest){
      renderAccount(account);
      if(!retrying && account.loggedIn && !modelCatalog.length){
        catalogRetry=setTimeout(()=>{
          if(request===accountRequest && !modelCatalog.length && !busy && !loginProject && !state.route?.recovering)refreshAccount(false,true);
        },12000);
      }
    }
  }catch(e){
    if(request===accountRequest)renderAccount({note:e.message.replace(/^Error invoking remote method 'dock': Error: /,'')});
  }finally{if(request===accountRequest){accountLoading=false;controls();}}
}
async function loginFromWizard(){
  if(loginProject || !state.project || !engineReady())return;
  const folder=loginProject=state.project;
  const engine=loginProvider=provider;
  let completed=false;
  accountState=accountOwner();
  ++accountRequest;
  accountLoading=false;
  el('setup-note').textContent='Открываем браузер проекта через Amnezia…';
  controls();
  try{
    const account=await window.dock(engine==='codex'?'codex-login':'login',{project:folder});
    if(state.project!==folder || engine!==provider)return;
    if(engine==='codex' && !account?.loggedIn)throw Error(account?.note || 'Вход в Codex не подтверждён.');
    renderAccount(account);
    completed=true;
    await run('wizard-done');
  }catch(e){
    if(state.project===folder)el('setup-note').textContent=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');
  }finally{
    loginProject=loginProvider=null;
    el('codex-device').hidden=true;el('codex-device-code').textContent='';
    el('login-confirmation').value='';el('login-tools').querySelector('details').open=false;controls();
    if(!completed && state.project===folder)refreshAccount();
  }
}
function installSetupControls(){
  const dialog=el('setup-dialog');
  el('open-setup').onclick=()=>{
    syncSetup();dialog.showModal();perform('firewall-check');
    if(state.environment)run('environment-check',{project:state.project,provider});
  };
  for(const b of dialog.querySelectorAll('[data-setup]'))b.onclick=()=>{
    if(['install-cli','install-engine'].includes(b.dataset.setup))el('setup-note').textContent='Получаем манифест Anthropic…';
    if(b.dataset.setup==='install-codex')el('setup-note').textContent='Загружаем Codex через AmneziaVPN…';
    run(b.dataset.setup,{project:state.project,provider});
  };
  dialog.addEventListener('cancel',e=>{e.preventDefault();if(loginProject)el('setup-cancel-login').click();else if(!busy)run('wizard-done');});
  el('setup-login').onclick=loginFromWizard;
  el('account-login').onclick=()=>{
    if(!state.project || !engineReady()){el('open-setup').click();return;}
    syncSetup();
    el('setup-dialog').showModal();
    el('setup-account').scrollIntoView({block:'end'});
    loginFromWizard();
  };
  for(const action of ['login-focus','login-confirm','login-copy','login-reopen'])el(action).onclick=async()=>{
    const field=el('login-confirmation'),project=loginProject;
    try{
      await window.dock(action,{project,...(action==='login-confirm'?{confirmation:field.value}:{})});
      if(action==='login-confirm')field.value='';
      if(project===loginProject && action==='login-copy')el('setup-note').textContent='Ссылка скопирована. Не передавайте её другим людям.';
      if(project===loginProject && action==='login-reopen')el('setup-note').textContent='Ссылка заново открыта в браузере проекта.';
    }catch(e){if(project===loginProject)el('setup-note').textContent=e.message.replace(/^Error invoking remote method 'dock': Error: /,'');}
  };
  for(const action of ['codex-copy-code','codex-reopen'])el(action).onclick=async()=>{
    const project=loginProject;
    if(!project || loginProvider!=='codex' || !el('codex-device-code').textContent)return;
    try{
      await window.dock(action,{project});
      if(loginProject===project && loginProvider==='codex')
        el('setup-note').textContent=action==='codex-copy-code'?'Код скопирован. Вставьте его на странице OpenAI.':'Страница входа открыта в браузере проекта.';
    }catch(error){if(loginProject===project)el('setup-note').textContent=error.message;}
  };
  el('setup-cancel-login').onclick=()=>window.dock(loginProvider==='codex'?'codex-cancel-login':'cancel-login',{project:loginProject})
    .catch(error=>{el('setup-note').textContent=error.message;});
  window.onLoginPhase(({project,note,account,phase,code})=>{
    if(!loginProject || loginProject!==project || state.project!==project || loginProvider!==provider)return;
    if(phase==='codex-device'){
      if(loginProvider!=='codex' || typeof code!=='string' || !code)return;
      el('codex-device-code').textContent=code;
      el('codex-device').hidden=false;
      el('codex-device').scrollIntoView({block:'nearest'});
    }
    el('setup-note').textContent=note || '';
    if(account){
      el('setup-dialog').close();
      renderAccount({...account,loadingLimits:true});
    }
  });
  el('setup-check').onclick=()=>refreshAccount(true);
  el('account-refresh').onclick=()=>refreshAccount(true);
  el('account-logout').onclick=async()=>{
    if(busy || accountLoading || loginProject)return;
    const project=state.project;
    ++accountRequest;
    clearTimeout(catalogRetry);
    // Invalidate the previous identity before the confirmation prompt or any
    // delayed reply. A cancelled logout also gets a fresh account check.
    accountState=accountOwner();
    await run(provider==='codex'?'codex-logout':'logout',{project});
    if(project===state.project)refreshAccount(true);
  };
  window.onCliProgress(percent=>{
    el('setup-note').textContent=typeof percent==='string'?percent:percent===100?'Проверяем файл…':'Загрузка · '+percent+'%';
  });
  setInterval(()=>{if(!document.hidden && !busy && !accountLoading && state.project && engineReady())refreshAccount();},5*60*1000);
}
