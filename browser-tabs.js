const strip=document.getElementById('tabs'),message=document.getElementById('message');
const closeIcon=document.getElementById('close-icon').content;
const recordingIcon=document.getElementById('recording-icon').content;
function showNotice(text){
  message.textContent=text;
  message.title=text;
}
function showError(error){
  showNotice(error.message.replace(/^.*?Error: /,''));
}
function action(fn,id){
  showNotice('');
  fn(id).catch(showError);
}
const actions={click:'нажимает кнопку',fill:'вводит текст',scroll:'прокручивает страницу',read_tab:'читает страницу',screenshot:'делает снимок',navigate:'переходит по ссылке',open_url:'открывает вкладку',switch_tab:'переключает вкладку',close_tab:'закрывает вкладку',reload:'обновляет страницу',select_option:'выбирает пункт',set_checked:'меняет флажок',press_key:'нажимает клавишу',attach_files:'прикрепляет файл',download_file:'скачивает файл',list_options:'читает список',go_back:'переходит назад',go_forward:'переходит вперёд',list_tabs:'смотрит вкладки'};
const address=document.getElementById('address');
const navigation=document.getElementById('navigation');
const submitAddress=navigation.querySelector('button[type=submit]');
Object.assign(actions,{drag:'перетаскивает элемент',console_errors:'читает ошибки',start_recording:'начинает запись GIF',stop_recording:'сохраняет GIF'});
let editing=false,newTab=false,currentAddress='',pendingOwner='',listedChats='';
const assignment=document.getElementById('assignment');
const help=document.getElementById('access-help');
const draft=document.getElementById('draft-tab');
const waiting=document.getElementById('waiting');
const waitingText=document.getElementById('waiting-text'),defaultText=waitingText.textContent;
let current,submission=null;
function setSubmission(request){
  submission=request;
  submitAddress.disabled=Boolean(request);
  address.readOnly=assignment.disabled=Boolean(request?.create);
  navigation.setAttribute('aria-busy',String(Boolean(request)));
}
// Chromium puts the picker in the renderer's top layer. The page itself is a
// separate native child, so reserve the matching area in the host window.
function fitPanel(){
  window.projectTabs.layout(newTab,help.offsetHeight).catch(showError);
}
new ResizeObserver(fitPanel).observe(help);
function refreshNavigation(){
  draft.hidden=!newTab;
  document.getElementById('new-tab').hidden=newTab;
  document.getElementById('back').disabled=newTab || !current?.canGoBack;
  document.getElementById('forward').disabled=newTab || !current?.canGoForward;
  document.getElementById('reload').disabled=newTab || !current || current.loading;
  waiting.hidden=Boolean(current && !newTab);
  waitingText.textContent=submission?.create?'Открываем страницу…':newTab?'Введите адрес и выберите, кому будет доступна новая вкладка.':defaultText;
  for(const node of strip.querySelectorAll('.tab')){
    const active=!newTab && current?.tabId===node.firstChild.dataset.id;
    node.classList.toggle('active',active);
    node.firstChild.setAttribute('aria-pressed',String(active));
  }
}
function refreshOwner(){
  const pending=newTab || !assignment.dataset.tab;
  const owner=pending?pendingOwner:assignment.dataset.chat;
  if(assignment.value!==owner)assignment.value=owner;
  const label=assignment.selectedOptions[0]?.text || 'Свободная вкладка';
  assignment.parentElement.dataset.mode=owner===':manual'?'manual':owner?'chat':'free';
  const title=pending?'Доступ к новой вкладке':'Доступ к текущей вкладке';
  document.getElementById('access-title').textContent=title;
  assignment.setAttribute('aria-label',title);
  assignment.title=(pending?'Новая вкладка':'Текущая вкладка')+' · '+label+
    (assignment.value===':manual'?' · Claude не может читать эту вкладку и управлять ею':!assignment.value?' · Доступна диалогам проекта':'');
}
function focusAddress(){address.focus();address.select();}
window.projectTabs.onAddressFocus(focusAddress);
address.oninput=()=>{
  if(submission && !submission.create)setSubmission(null);
  editing=true;
};
address.onblur=()=>{if(!editing)address.value=currentAddress;};
function resetAddress(){
  setSubmission(null);
  editing=false;newTab=false;address.value=currentAddress;
  refreshOwner();refreshNavigation();fitPanel();
}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && !assignment.matches(':open') && (newTab || e.target===address)){
    e.preventDefault();resetAddress();address.blur();
  }
});
document.getElementById('cancel-draft').onclick=()=>{resetAddress();document.getElementById('new-tab').focus();};
document.getElementById('new-tab').onclick=()=>{
  setSubmission(null);
  editing=true;newTab=true;address.value='';
  pendingOwner=assignment.value===':manual'?':manual':'';
  showNotice('');refreshNavigation();refreshOwner();fitPanel();focusAddress();
};
function addressUrl(raw){
  // A dotted host followed by a numeric port also matches the URI scheme
  // grammar. Preserve explicit schemes for validation by webUrl in main.
  const hostPort=/^(?:[a-z0-9-]+\.)+[a-z0-9-]+:\d+(?:[/?#]|$)/i.test(raw);
  return !hostPort && /^[a-z][a-z0-9+.-]*:/i.test(raw)?raw:'https://'+raw;
}
navigation.onsubmit=async e=>{
  e.preventDefault();
  const raw=address.value.trim();
  if(submission || !raw)return;
  const request={create:newTab || !assignment.dataset.tab};
  setSubmission(request);
  showNotice('');refreshNavigation();
  try{
    await window.projectTabs.navigate(request.create?'new':'navigate',addressUrl(raw),request.create?pendingOwner:undefined);
    // A previous navigation cannot clear a newer draft or a different tab.
    if(submission!==request)return;
    resetAddress();address.blur();showNotice('');
  }catch(error){
    if(submission!==request)return;
    setSubmission(null);refreshNavigation();showError(error);
  }
};
for(const [id,command] of [['back','go_back'],['forward','go_forward'],['reload','reload']])
  document.getElementById(id).onclick=()=>{
    resetAddress();address.blur();
    action(()=>window.projectTabs.navigate(command));
  };
let activityTimer;
window.projectTabs.onActivity(name=>{
  const label=document.getElementById('activity');clearTimeout(activityTimer);
  label.title=label.textContent=actions[name]?'Claude '+actions[name]:'';
  activityTimer=setTimeout(()=>{label.textContent='';},2400);
});
assignment.onchange=async()=>{
  if(newTab || !assignment.dataset.tab){
    pendingOwner=assignment.value;
    refreshOwner();
    return;
  }
  const tab=assignment.dataset.tab;
  showNotice('');
  try{await window.projectTabs.assign(tab,assignment.value);}
  catch(error){
    if(tab===assignment.dataset.tab && !newTab){refreshOwner();showError(error);}
  }
};
window.projectTabs.onChange((tabs,notice,chats)=>{
  const previousId=current?.tabId,previousAddress=currentAddress;
  current=tabs.find(t=>t.active);currentAddress=current?.url || '';
  const region=document.getElementById('region');
  region.title=current?.regionNotice || '';
  region.setAttribute('aria-label',region.title);
  region.textContent=region.title?'Прежний регион · сохраните изменения':'';
  assignment.hidden=false;
  if(!current && assignment.dataset.tab && !newTab)pendingOwner=assignment.dataset.chat===':manual'?':manual':'';
  assignment.dataset.tab=current?.tabId || '';
  assignment.dataset.chat=current?.manualOnly?':manual':current?.chatId || '';
  const signature=JSON.stringify(chats);
  if(listedChats!==signature){
    listedChats=signature;
    assignment.replaceChildren(assignment.firstElementChild,new Option('Свободная вкладка',''),new Option('Только для меня',':manual'),
      ...chats.map(chat=>new Option(chat.title,chat.id)));
    document.documentElement.style.setProperty('--access-height',Math.min(272,Math.max(146,26+38*assignment.options.length))+'px');
  }
  refreshOwner();
  // Address edits belong to the active tab. The new-tab form has its own draft.
  const switched=previousId!==current?.tabId;
  if(switched && submission && !submission.create)setSubmission(null);
  if(!newTab && (switched || (document.activeElement!==address && (!editing || previousAddress!==currentAddress)))){
    editing=false;
    address.value=currentAddress;
  }
  if(notice)showNotice(notice);
  const focused=document.activeElement;
  const nodes=[];
  const groups=new Map(chats.map(chat=>[chat.id,chat.title]));
  groups.set(null,'Вручную');
  groups.set(':manual','Только для меня');
  for(const [id,title] of groups){
    const members=tabs.filter(tab=>(tab.manualOnly?':manual':tab.chatId)===id);
    if(!members.length)continue;
    if(chats.length || id===':manual'){
      const label=document.createElement('span');
      label.className='group';label.textContent=label.title=title;
      nodes.push(label);
    }
    for(const tab of members)nodes.push(tabNode(tab));
  }
  function tabNode(tab){
    const row=document.createElement('span');
    row.className='tab';
    const select=document.createElement('button'),close=document.createElement('button');
    for(const button of [select,close]){button.type='button';button.dataset.id=tab.tabId;}
    const name=tab.title || tab.url;
    const caption=document.createElement('span');
    caption.className='tab-name';
    caption.textContent=name;
    if(tab.recording){
      if(!tab.paused)select.append(recordingIcon.cloneNode(true));
      caption.textContent=(tab.paused?'GIF готов · ':'GIF · ')+name;
      select.setAttribute('aria-label',(tab.paused?'GIF готов, ':'Идёт запись GIF, ')+name);
    }
    select.append(caption);
    select.title=tab.regionNotice?tab.url+'\n'+tab.regionNotice:tab.url;
    select.setAttribute('aria-pressed',String(tab.active && !newTab));
    select.onclick=()=>{if(newTab)resetAddress();action(window.projectTabs.select,tab.tabId);};
    close.append(closeIcon.cloneNode(true));
    close.title='Закрыть вкладку «'+name+'»';close.setAttribute('aria-label',close.title);
    close.onclick=()=>action(window.projectTabs.close,tab.tabId);
    row.append(select,close);
    return row;
  }
  const restore=focused.dataset.id && nodes.flatMap(row=>[...row.children]).find(b=>
    b.dataset.id===focused.dataset.id && b.hasAttribute('aria-pressed')===focused.hasAttribute('aria-pressed'));
  strip.replaceChildren(...nodes);
  refreshNavigation();
  restore?.focus({preventScroll:true});
  strip.querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
});
