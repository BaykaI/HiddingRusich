// Inspect only standard, visible UI controls, excluding prompts, titles and profile details.
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function inspect(wc){
  await wait(2400);
  const controls=await wc.executeJavaScript(`(()=>{
    if(location.origin!=='https://claude.ai' || location.pathname!=='/artifacts')return {screen:'different'};
    const labels=[...document.querySelectorAll('button,a,[role=button],[role=tab],h1,h2,h3')].filter(e=>e.getClientRects().length&& !e.closest('nav,aside'))
      .flatMap(e=>[e.innerText,e.getAttribute('aria-label')]).filter(Boolean).map(s=>s.trim());
    const match=re=>labels.some(s=>re.test(s));
    const opts=['New artifact','Create artifact','Create','New','Blank document','New doc','Doc','Document','Slides','Sheet','Sheets','Design','Create new','Start from scratch','Start blank','Start from a template','My artifacts','Your artifacts','Featured','Inspiration','Published','New chat','Upgrade','Create an artifact','Blank','Nieuw artefact','Nieuw','Documenten','Создать','Создать артефакт','Новый артефакт','Документ','Презентация','Таблица','Макет'];
    const actions=labels.filter(l=>/^(?:создать|новый|новое|новая|документ|презентация|nieuw|maken|creëren|artefact|artifact|create|start|new|doc|sheet|slides|design|templates|blank|build|make|begin)/i.test(l) && l.length<45 && !l.includes('@') && !l.includes('/'));
    return {actions:[...new Set(actions)].slice(0,8),lang:document.documentElement.lang,options:opts.filter(name=>labels.some(label=>label.toLowerCase()===name.toLowerCase())),
      newAction:match(/^(create|new|nieuw|создать|новый)/i),planPrompt:match(/^upgrade/i),
      composer:!!document.querySelector('main [contenteditable=true]'),accountMenu:!!document.querySelector('[data-testid="user-menu-button"]'),
      docsLink:!!document.querySelector('a[href^="/artifacts/new"]')};
  })()`);
  console.log('AVAILABLE',JSON.stringify(controls));
  const record=path.join(require('electron').app.getPath('userData'),'empty-doc-test.json');
  if(process.argv.includes('--resume-blank')){
    const saved=JSON.parse(await fs.readFile(record,'utf8'));
    if(!saved.created || !safeDoc(saved.pathname))throw Error('Missing document reference');
    if(process.argv.includes('--open-card')){
      await standalone(wc,saved);
      return;
    }
    await wc.loadURL('https://claude.ai'+saved.pathname);
    await wait(3000);
    await inspectDraft(wc,record,saved);
    if(process.argv.includes('--usage'))await webUsage(wc);
    return;
  }
  if(controls.accountMenu && process.argv.includes('--create-menu')){
    const clicked=await wc.executeJavaScript(`(()=>{
      if(location.origin!=='https://claude.ai'|| location.pathname!=='/artifacts')return false;
      const buttons=[...document.querySelectorAll('button,[role=button]')].filter(e=>e.getClientRects().length && !e.closest('nav,aside') && ['Создать','Create','New artifact'].includes(e.innerText.trim().split('\\n')[0]));
      if(buttons.length!==1)return false;
      buttons[0].click();return true;
    })()`);
    await wait(1500);
    console.log('CREATE',clicked,await wc.executeJavaScript(`(()=>{
      if(location.origin!=='https://claude.ai')return 'external';
      const options=[...document.querySelectorAll('[role=menuitem],[role=option],[role=dialog] button,[role=dialog] h2,[role=menu] button, [data-radix-popper-content-wrapper] button')].filter(e=>e.getClientRects().length)
        .map(e=>e.innerText.trim().split('\\n').find(s=>s.length>1)).filter(s=>s && s.length<64 && !s.includes('@') && !s.includes('/') && !/\\d{4}/.test(s));
      return {options:[...new Set(options)].slice(0,20),newChat:location.pathname==='/new',input:!!document.querySelector('[contenteditable=true][role=textbox],.ProseMirror[contenteditable=true]')};
    })()`));
    if(clicked && process.argv.includes('--doc-menu')){
      const saved={created:Date.now(),tag:'Blank-'+require('node:crypto').randomBytes(4).toString('hex')};
      await fs.writeFile(record,JSON.stringify(saved),{flag:'wx'});
      const chosen=await wc.executeJavaScript(`(()=>{
        if(location.origin!=='https://claude.ai'|| location.pathname!=='/artifacts')return false;
        const opts=[...document.querySelectorAll('[role=menuitem],[role=option],[role=menu] button,[data-radix-popper-content-wrapper] button')].filter(e=>e.getClientRects().length && e.innerText.trim().split('\\n').some(s=>s.trim()==='Документы'));
        if(opts.length!==1)return false;
        opts[0].click();return true;
      })()`);
      console.log('DOC',chosen);
      await wait(3800);
      if(chosen && process.argv.includes('--blank-doc') && wc.getURL().split('?')[0]==='https://claude.ai/new'){
        const composer=await wc.executeJavaScript(`(()=>{
          if(location.origin!=='https://claude.ai'|| location.pathname!=='/new')return false;
          const edits=[...document.querySelectorAll('[contenteditable=true]')].filter(e=>e.getClientRects().length);
          if(edits.length!==1 || edits[0].innerText.trim() || document.querySelector('input[type=file]')?.files?.length)return false;
          edits[0].focus();return true;
        })()`);
        if(composer){
          const text='Создай один пустой документ в Artifacts с названием '+saved.tag+'. Без текста внутри, иллюстраций и данных. Не публикуй, не открывай доступ, не используй коннекторы.';
          await wc.insertText(text);
          await wait(750);
          const sent=await wc.executeJavaScript(`(()=>{
            if(location.origin!=='https://claude.ai' || location.pathname!=='/new' || document.querySelector('[contenteditable=true]')?.innerText.trim()!==${JSON.stringify(text)})return false;
            const control=[...document.querySelectorAll('button')].filter(e=>e.getClientRects().length && !e.disabled && ['Отправить сообщение','Send message'].includes(e.getAttribute('aria-label')));
            if(control.length!==1)return false;
            control[0].click();return true;
          })()`);
          console.log('EMPTY_DOC_REQUEST',sent);
          if(sent){
            for(let i=0;i<30 && !safeDoc(new URL(wc.getURL()).pathname);i++)await wait(400);
            if(safeDoc(new URL(wc.getURL()).pathname)){
              saved.pathname=new URL(wc.getURL()).pathname;
              await fs.writeFile(record,JSON.stringify(saved));
            }
            await wait(22000);
          }
        }else console.log('SKIP missing or non-empty composer');
      }
      await inspectDraft(wc,record,saved);
      if(!saved.pathname)await fs.unlink(record);
    }
  }
}
async function standalone(wc,saved){
  if(!/^Blank-[0-9a-f]{8}$/.test(saved.tag))throw Error('Test title missing');
  if(process.argv.includes('--card-options')){
    const point=await wc.executeJavaScript(`(()=>{
      if(location.origin!=='https://claude.ai'|| location.pathname!=='/artifacts')return;
      const card=[...document.querySelectorAll('button,a,[role=button],h1,h2,h3,[aria-label]')].find(e=>e.getClientRects().length && !e.closest('nav,aside') && [e.innerText?.trim(),e.getAttribute('aria-label')].includes(${JSON.stringify(saved.tag)}))?.closest('a,[role=button],button');
      if(!card)return;
      const r=card.getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
    })()`);
    if(point){
      wc.sendInputEvent({type:'mouseMove',...point});
      await wait(550);
      console.log('CARD_OPTIONS',await wc.executeJavaScript(`(()=>{
        const card=[...document.querySelectorAll('button,a,[role=button],h1,h2,h3,[aria-label]')].find(e=>e.getClientRects().length && !e.closest('nav,aside') && [e.innerText?.trim(),e.getAttribute('aria-label')].includes(${JSON.stringify(saved.tag)}))?.closest('a,[role=button],button');
        if(!card)return {};
        const parent=[card,card.parentElement,card.parentElement.parentElement].find(p=>p.querySelector('button')&&p.querySelectorAll('a[href*="/artifact/"]').length<=1);
        const opts=[...(parent?.querySelectorAll('button')||[])].filter(e=>e.getClientRects().length);
        const btn=opts.find(b=>b.getAttribute('aria-haspopup')==='menu'||/дополнител|ещё|меню|more/i.test(b.getAttribute('aria-label')||''));
        const labels=opts.map(e=>[e.getAttribute('data-testid'),e.getAttribute('aria-label')]).slice(0,6);
        if(btn)btn.click();
        return {labels,opened:!!btn};
      })()`));
      await wait(500);
      console.log('CARD_MENU',JSON.stringify(await menuItems(wc)));
      wc.sendInputEvent({type:'keyDown',keyCode:'Escape'});wc.sendInputEvent({type:'keyUp',keyCode:'Escape'});
      await wait(350);
    }
  }
  const info=await wc.executeJavaScript(`(()=>{
    if(location.origin!=='https://claude.ai' || location.pathname!=='/artifacts')return {found:false};
    const els=[...document.querySelectorAll('button,a,[role=button],h1,h2,h3,[aria-label]')].filter(e=>e.getClientRects().length && !e.closest('nav,aside') && [e.innerText?.trim(),e.getAttribute('aria-label')].includes(${JSON.stringify(saved.tag)}));
    if(els.length!==1)return {found:els.length};
    const el=els[0].closest('a,[role=button],button') || els[0];
    const meta={tag:el.tagName,href:el.pathname?.replace(/[0-9a-z_-]{9,}/ig,'…'),target:el.target};
    if(el.target==='_blank' && el.origin===location.origin && el.pathname.startsWith('/artifacts/'))location.assign(el.href);
    else if(el.target!=='_blank')el.click();
    return meta;
  })()`);
  console.log('TEST_CARD',info);
  await wait(4100);
  const v=await wc.executeJavaScript(`(()=>{
    if(location.origin!=='https://claude.ai')return {external:true};
    const visible=e=>e.getClientRects().length && !e.closest('nav,aside');
    const buttons=[...document.querySelectorAll('button,[role=button]')].filter(e=>visible(e)&&e.getBoundingClientRect().y<180);
    const controls=buttons.map(e=>[e.getAttribute('data-testid'),e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText?.trim()].map(s=>s && s.length<=54 && !s.includes('@') && !s.includes('/')?s:null)).filter(r=>r.some(Boolean)).slice(0,32);
    return {path:location.pathname.replace(/[0-9a-z_-]{9,}/ig,'…'),controls,editors:[...document.querySelectorAll('[contenteditable=true]')].filter(visible).map(e=>[e.tagName,e.innerText.trim().length,e.getAttribute('role')])};
  })()`);
  console.log('CARD',JSON.stringify(v));
  if(v.path!=='/artifact/…' || !v.editors?.length || v.editors.some(e=>e[1]!==0))return;
  const top=await wc.executeJavaScript(`(()=>{
    const menu=document.querySelector('[data-testid="frame-drawer-title-menu"]');
    if(location.origin!=='https://claude.ai' || !menu?.getAttribute('aria-label')?.endsWith(${JSON.stringify(saved.tag)}))return false;
    const note=[...document.querySelectorAll('button')].find(e=>e.getAttribute('aria-label')?.includes('Закрыть баннер'));
    const banner=[note?.parentElement,note?.parentElement?.parentElement,note?.parentElement?.parentElement?.parentElement].map(e=>e?.innerText.trim()).find(s=>s && s.length>22 && s.length<260 && !s.includes('@'));
    const actions=[...document.querySelectorAll('button,a,[role=button]')].filter(e=>e.getClientRects().length&&!e.closest('nav,aside')).flatMap(e=>[e.title,e.getAttribute('aria-label'),e.innerText?.trim()]).filter(s=>s && !s.includes('@') && s.length<53 && /публиков|доступ|поделит|ссылк|обновить план|новый план|подписк|тариф/i.test(s));
    menu.click();
    return {banner,actions:actions.slice(0,7)};
  })()`);
  if(!top)return;
  await wait(600);
  console.log('ACCESS',JSON.stringify(top),JSON.stringify(await menuItems(wc)));
  let link;
  if(process.argv.includes('--check-link')){
    const r=await wc.executeJavaScript(`(async()=>{
      const el=document.querySelector('[data-testid="frame-title-menu-share"]');
      if(!el?.innerText.includes('Копировать ссылку') || location.origin!=='https://claude.ai')return {};
      let copied;
      // Capture only the test artifact URL produced by this one click. No system clipboard access.
      const clipboard=navigator.clipboard;
      if(!clipboard || Object.hasOwn(clipboard,'writeText'))return {};
      Object.defineProperty(clipboard,'writeText',{configurable:true,value:async text=>{
        if(typeof text==='string' && /^https:\\/\\/claude\\.ai\\/(?:public\\/)?artifacts?\\/[a-zA-Z0-9_-]+(?:[?#].*)?$/.test(text))copied=text;
      }});
      try{
        el.click();
        await new Promise(resolve=>setTimeout(resolve,1300));
        const texts=[...document.querySelectorAll('[role=dialog],[role=status],[role=alert],[data-sonner-toast]')].filter(e=>e.getClientRects().length).map(e=>e.innerText);
        const matches=re=>texts.some(s=>re.test(s));
        const notices=[...new Set(texts.filter(s=>/только вы|приватн|ограничен|only you|private|restricted|скопиров|copied/i.test(s) && s.length<260 && !s.includes('@') && !s.includes('http')))];
        return {copied,notices,same:copied===location.origin+location.pathname,private:matches(/только вы|приватн|ограничен|only you|private|restricted/i),access:matches(/у кого есть доступ|все, у кого|доступ по ссылке|anyone with|only you/i),copiedAlert:matches(/скопиров|copied/i),paywall:matches(/перейти на|платный|upgrade/i)};
      }finally{delete clipboard.writeText;}
    })()`);
    link=r.copied;
    delete r.copied;
    console.log('COPY_LINK',JSON.stringify({captured:!!link,...r}),JSON.stringify(await menuItems(wc)));
  }
  if(process.argv.includes('--anonymous-check'))await anonymous(wc,saved,link);
}
async function anonymous(wc,saved,link){
  const {BrowserWindow,session}=require('electron');
  const vpn=require('../vpn.cjs');
  const browser=require('../browser-profile.cjs');
  const current=new URL(wc.getURL());
  if(current.origin!=='https://claude.ai'|| !/^\/artifact\/[a-zA-Z0-9_-]{12,80}$/.test(current.pathname))return;
  const relay=await vpn.vpnRelay();
  let win;
  try{
    const geo=await browser.lookup(relay);
    const id=require('node:crypto').randomBytes(32).toString('hex');
    const profile=session.fromPartition('anon-'+id);
    await browser.configureSession(profile,geo,relay);
    const outcome=require('./claude-page.cjs').watch(profile);
    win=new BrowserWindow(browser.windowOptions(profile,browser.makeProfile(id,[])));
    const web=win.webContents;
    web.setWindowOpenHandler(()=>({action:'deny'}));
    web.on('login',(e,_details,auth,callback)=>{
      e.preventDefault();
      if(auth.isProxy && auth.host==='127.0.0.1' && Number(auth.port)===relay.port)callback('dock',relay.secret);
      else callback();
    });
    await browser.configurePage(web,geo,browser.device(id));
    await web.loadURL(link||current.origin+current.pathname);
    const doc=await outcome(web,7000);
    await wait(4000);
    const detail=await web.executeJavaScript(`(()=>{
      if(location.origin!=='https://claude.ai')return {};
      const text=document.body.innerText.trim();
      return {visible:document.body.innerText.includes(${JSON.stringify(saved.tag)}) || document.title.includes(${JSON.stringify(saved.tag)}),
        screenText:text.replace(/https?:\\/\\/[^\\s]+/g,'…').replace(/[a-zA-Z0-9_-]{18,}/g,'…').slice(0,350),
        requiresAccess:/нет доступа|запросить доступ|request access|no access|private artifact|войдите, чтобы|not shared|not found|не найден|log in om deze pagina|log in to view/i.test(document.body.innerText)};
    })()`);
    console.log('ANONYMOUS',JSON.stringify({...doc,...detail}));
  }finally{if(win && !win.isDestroyed())win.destroy();await relay.close();}
}
const path=require('node:path');
const fs=require('node:fs/promises');
function safeDoc(pathname){return /^\/(?:chat|artifacts)\/(?:[a-z]+\/)?[a-zA-Z0-9_-]{12,80}$/.test(pathname);}
async function inspectDraft(wc,record,saved){
  const url=new URL(wc.getURL());
  if(url.origin!=='https://claude.ai')throw Error('Invalid origin');
  console.log('DOC_VIEW',safeDoc(url.pathname),url.pathname==='/artifacts',url.pathname.replace(/[a-zA-Z0-9_-]{8,}/g,'…').slice(0,40));
  if(safeDoc(url.pathname) && !saved.pathname){
    saved.pathname=url.pathname;
    await fs.writeFile(record,JSON.stringify(saved));
  }
  const info=await wc.executeJavaScript(`(()=>{
    const visible=e=>e.getClientRects().length;
    const labels=[...document.querySelectorAll('button,[role=button],[role=menuitem],[role=option],[role=tab],h1,h2')].filter(e=>visible(e)&&!e.closest('nav,aside'))
      .flatMap(e=>[e.innerText,e.getAttribute('aria-label')]).filter(Boolean).map(s=>s.trim().split('\\n').find(v=>v.length>1)).filter(Boolean);
    const options=labels.filter(l=>/^(?:новый|с нуля|пуст|без названия|начать|документ|создать|поделиться|шаблоны|доступ|опубликовать|публикация|чист|открыть|только я|новая|общий доступ|напиш|расскажите|с чего|редактировать|использовать|создание|выберите|другие шаблоны|добавить|скачать|отправить|написать|загрузить|новое|черновик|отмена|перейти|создай|любой|blank|create|start|new|doc|share|untitled)/i.test(l) && l.length<57 && !l.includes('@') && !l.includes('/'));
    return {options:[...new Set(options)].slice(0,25),menu:!!document.querySelector('[role=menu]'),dialog:!!document.querySelector('[role=dialog]'),editors:[...document.querySelectorAll('[contenteditable=true]')].filter(visible).length};
  })()`);
  console.log('DOC_OPTIONS',JSON.stringify(info));
  if(saved.pathname && saved.tag)await review(wc,saved);
}
async function review(wc,saved){
  if(new URL(wc.getURL()).pathname!==saved.pathname)throw Error('wrong draft');
  const opened=await wc.executeJavaScript(`(()=>{
    const tag=${JSON.stringify(saved.tag)};
    const card=[...document.querySelectorAll('[data-testid="frame-card-open"]')].filter(e=>e.getClientRects().length && e.innerText.trim().includes(tag));
    if(card.length!==1 || location.origin!=='https://claude.ai')return false;
    if([...document.querySelectorAll('[contenteditable=true]')].filter(e=>e.getClientRects().length).length<2)card[0].click();
    return true;
  })()`);
  if(!opened){console.log('SKIP no matching test document');return;}
  await wait(3000);
  const view=await wc.executeJavaScript(`(()=>{
    const visible=e=>e.getClientRects().length && !e.closest('nav,aside');
    const buttons=[...document.querySelectorAll('button,[role=button]')].filter(e=>visible(e)&&e.getBoundingClientRect().x>innerWidth*.45&&e.getBoundingClientRect().y<180);
    return {controls:buttons.map(e=>[e.getAttribute('data-testid'),e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText?.trim(),e.tagName].map(s=>s && s.length<=48 && !s.includes('@') && !s.includes('/')?s:null)).slice(0,32),
      editors:[...document.querySelectorAll('[contenteditable=true]')].filter(visible).map(e=>[e.tagName,e.innerText.trim().length,e.getAttribute('role')]),frame:[...document.querySelectorAll('iframe')].filter(visible).map(e=>e.getAttribute('data-testid'))};
  })()`);
  console.log('VIEW',JSON.stringify(view));
  if(view.editors.length===2 && view.editors.every(e=>e[1]===0)){
    const menu=await wc.executeJavaScript(`(()=>{
      const el=document.querySelector('[data-testid="frame-drawer-title-menu"]');
      if(!el?.getAttribute('aria-label')?.includes(${JSON.stringify(saved.tag)}))return false;
      el.click();return true;
    })()`);
    if(menu){
      await wait(600);
      console.log('DOC_MENU',JSON.stringify(await menuItems(wc)));
      console.log('SHARE_CONTROLS',await wc.executeJavaScript(`[...document.querySelectorAll('button,[role=button],[role=menuitem]')].filter(e=>e.getClientRects().length && [e.innerText,e.title,e.getAttribute('aria-label'),e.getAttribute('data-testid')].some(s=>s && /поделить|доступ|публиков|ссылк|share|publish/i.test(s))).map(e=>[e.getAttribute('data-testid'),e.getAttribute('role'),e.getAttribute('aria-label'),e.innerText?.trim().slice(0,40)]).slice(0,6)`));
    }
  }
  const check=await wc.executeJavaScript(`(()=>{
    const tag=${JSON.stringify(saved.tag)};
    const matches=el=>el.innerText?.trim().toLowerCase().includes(tag.toLowerCase());
    const labels=e=>[e.getAttribute('aria-label'),e.getAttribute('title'),e.innerText?.trim()].filter(Boolean);
    const buttons=[...document.querySelectorAll('button,[role=button],a')].filter(e=>e.getClientRects().length && !e.closest('nav,aside'));
    const shares=buttons.filter(e=>labels(e).some(t=>/^(?:поделиться|share|доступ|опубликовать|публикация)/i.test(t)));
    const markers=e=>[e,e.parentElement,e.parentElement?.parentElement,e.parentElement?.parentElement?.parentElement].filter(Boolean).map(a=>[a.tagName,a.getAttribute('data-testid')?.replace(/[0-9a-f]{6,}/gi,'…'),matches(a)]);
    return {tagged:buttons.filter(matches).map(b=>markers(b)).slice(0,4),share:shares.map(e=>markers(e)),iframe:document.querySelectorAll('iframe').length,
      loading:!!document.querySelector('[data-is-streaming="true"]'),quota:/лимит (?:достигнут|исчерпан)|достиг(?:ли|нут).*лимит|limit reached|upgrade to continue/i.test(document.body.innerText)};
  })()`);
  console.log('DRAFT',JSON.stringify(check));
}
async function menuItems(wc){
  return wc.executeJavaScript(`[...document.querySelectorAll('[role=menuitem],[role=menuitemradio],[role=option],[role=dialog] button,[role=dialog] [role=combobox],[role=menu] button')].filter(e=>e.getClientRects().length).map(e=>[(e.innerText?.trim()||e.getAttribute('aria-label')||'').split('\\n').filter(t=>t.length>1).map(s=>s.includes('@')||s.includes('http')?'…':s.slice(0,55))[0],e.getAttribute('data-testid'),e.getAttribute('aria-checked')]).slice(0,18)`);
}
async function webUsage(wc){
  await wc.loadURL('https://claude.ai/settings/usage');
  await wait(3500);
  const info=await wc.executeJavaScript(`(()=>{
    if(location.origin!=='https://claude.ai')return {external:true};
    const body=document.querySelector('[role=dialog]')||document.querySelector('main')||document.body;
    const lines=body.innerText.split('\\n').map(l=>l.trim()).filter(Boolean);
    return {usagePage:location.pathname==='/settings/usage',path:location.pathname.replace(/[a-zA-Z0-9_-]{13,}/g,'…').slice(0,40),usageLink:!!document.querySelector('a[href="/settings/usage"]'),free:lines.some(l=>/^(?:план |тариф )?(?:free|бесплатный)(?: план| тариф)?$/i.test(l)),
      controls:[...body.querySelectorAll('progress,[role=progressbar]')].filter(e=>e.getClientRects().length).map(e=>[Number(e.getAttribute('aria-valuenow')||e.value),Number(e.getAttribute('aria-valuemax')||e.max)]),
      metrics:lines.filter(l=>/^(?:Текущий сеанс|Текущая сессия|Лимиты плана|Недельные лимиты|Все модели|Лимиты тарифа|Использование|Current session|Weekly limits|Plan usage limits|All models|(?:Использовано |Осталось |Used )?\\d{1,3}%(?: использовано| used| осталось)?)$/i.test(l)).slice(0,10)};
  })()`);
  console.log('WEB_LIMITS',JSON.stringify(info));
}
module.exports={inspect};
