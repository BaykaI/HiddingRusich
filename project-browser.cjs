const {webUrl,historyState,runNavigation}=require('./tab-navigation.cjs');
const {selectedFrame}=require('./browser-frames.cjs');
const {keyCombination,drag}=require('./browser-input.cjs');
const {randomUUID}=require('node:crypto');

const textResult=value=>({content:[{type:'text',text:JSON.stringify(value)}]});

function markClick(tab,point){
  const debug=tab.webContents.debugger;
  const revision=tab.documentRevision;
  if(!tab.overlayReady)tab.overlayReady=debug.sendCommand('DOM.enable').then(()=>debug.sendCommand('Overlay.enable'));
  const mark=Symbol();tab.clickMark=mark;clearTimeout(tab.markTimer);
  tab.overlayReady.then(async()=>{
    if(tab.isDestroyed() || tab.documentRevision!==revision || tab.clickMark!==mark)return;
    await debug.sendCommand('Overlay.highlightRect',{x:Math.max(0,Math.round(point.x)-9),y:Math.max(0,Math.round(point.y)-9),
      width:18,height:18,color:{r:205,g:105,b:36,a:0.22},outlineColor:{r:156,g:67,b:24,a:1}});
    if(tab.clickMark===mark)tab.markTimer=setTimeout(()=>{
      if(!tab.isDestroyed())debug.sendCommand('Overlay.hideHighlight').catch(()=>{});
    },700);
  }).catch(()=>{});
}
async function interceptChooser(win,taskSignal,frame){
  if(win.chooserTask===taskSignal && win.chooserFrame===frame.frameId)return;
  win.endChooser?.();
  taskSignal.throwIfAborted();
  const debug=win.webContents.debugger;
  const listener=(_,method,event,sessionId)=>{
    if((sessionId || undefined)===frame.sessionId && method==='Page.fileChooserOpened' && event.backendNodeId){
      win.fileChooser={target:'chooser-'+randomUUID(),node:event.backendNodeId,frame:event.frameId,
        frameRef:frame.ref,revision:win.documentRevision,url:win.webContents.getURL(),multiple:event.mode==='selectMultiple'};
    }
  };
  const end=()=>{
    taskSignal.removeEventListener('abort',end);
    win.off('closed',end);
    if(win.chooserTask!==taskSignal)return;
    win.fileChooser=null;win.chooserTask=null;win.endChooser=null;
    if(!win.isDestroyed()){
      debug.off('message',listener);
      frame.send('Page.setInterceptFileChooserDialog',{enabled:false}).catch(()=>{});
    }
  };
  win.chooserTask=taskSignal;
  win.chooserFrame=frame.frameId;
  win.endChooser=end;
  debug.on('message',listener);
  win.once('closed',end);
  taskSignal.addEventListener('abort',end,{once:true});
  try{
    await frame.send('Page.enable');
    taskSignal.throwIfAborted();
    await frame.send('Page.setInterceptFileChooserDialog',{enabled:true});
    taskSignal.throwIfAborted();
  }catch(error){taskSignal.removeEventListener('abort',end);end();throw error;}
}

async function operate(name,args,options){
  const {group,open,check}=options;
  if(!args || typeof args!=='object' || Array.isArray(args))throw Error('Некорректные параметры браузера.');
  const keys=Object.keys(args);
  check();
  const activeTab=()=>group()?.active;
  if(name==='list_tabs' && !keys.length)return textResult({tabs:group()?.list() || []});
  if((name==='switch_tab' || name==='close_tab') && keys.length===1 && keys[0]==='tabId'){
    const owner=group();
    if(!owner)throw Error('В проекте нет открытых вкладок.');
    const tab=owner.find(args.tabId);
    if(name==='switch_tab')return textResult(owner.select(tab.tabId));
    await tab.close();
    check();
    return textResult({closedTabId:args.tabId,activeTabId:activeTab()?.tabId || null});
  }
  if(name==='open_url' && keys.length===1 && keys[0]==='url'){
    const tab=await open(webUrl(args.url));
    check();
    if(tab.isDestroyed())throw Error('Вкладка закрыта.');
    return textResult(tab.describe(activeTab()===tab));
  }
  const owner=group();
  const active=owner?.active;
  if(!active || active.isDestroyed())throw Error('В диалоге нет открытой вкладки. Откройте ссылку или выберите свободную вкладку.');
  if(active.busy || active.pendingClose)throw Error('Дождитесь завершения предыдущего действия во вкладке.');
  const win=owner.find(active.tabId);
  win.busy=true;
  try{return await interact(name,args,keys,win,options);}
  finally{win.busy=false;}
}

async function interact(name,args,keys,win,{group,check,saveShot,saveGif,signal,taskSignal}){
  const activeTab=()=>group()?.active;
  const allowed={
    navigate:['tabId','url'],go_back:['tabId'],go_forward:['tabId'],reload:['tabId'],
    list_options:['target','offset'],select_option:['target','option','selected'],set_checked:['target','checked'],press_key:['target','key'],
    attach_files:['target','paths'],download_file:['page','url'],read_tab:['offset','controlOffset','frameId'],screenshot:[],click:['target'],fill:['target','text'],scroll:['page','deltaY','target'],
    drag:['source','target'],console_errors:[],start_recording:[],stop_recording:[]
  };
  if(!Object.hasOwn(allowed,name) || !keys.every(key=>allowed[name].includes(key)))
    throw Error('Неизвестная команда или параметры браузера.');
  const offset=args.offset??0,controlOffset=args.controlOffset??0;
  if(![offset,controlOffset].every(n=>Number.isSafeInteger(n) && n>=0))throw Error('Некорректная позиция на странице.');
  if((allowed[name].includes('target') && name!=='scroll') || Object.hasOwn(args,'target')){
    const target=args.target;
    const valid=typeof target==='string' && (/^[a-f0-9]{32}-[1-9][0-9]{0,15}$/.test(target) ||
      (name==='attach_files' && /^chooser-[a-f0-9-]{36}$/.test(target)));
    if(!valid)throw Error('Выберите элемент из результата чтения вкладки.');
  }
  if(name==='fill' && (typeof args.text!=='string' || args.text.length>8192))throw Error('Введите текст длиной до 8192 символов.');
  if(name==='select_option' && (typeof args.option!=='string' || !/^\d{1,10}-[1-9]\d{0,15}$/.test(args.option) ||
     (Object.hasOwn(args,'selected') && typeof args.selected!=='boolean')))
    throw Error('Выберите пункт из результата чтения списка.');
  if(name==='set_checked' && typeof args.checked!=='boolean')throw Error('Укажите, нужно ли поставить или снять галочку.');
  const key=name==='press_key' && keyCombination(args.key);
  if(name==='drag' && (typeof args.source!=='string' || !/^[a-f0-9]{32}-[1-9][0-9]{0,15}$/.test(args.source) ||
     args.source.split('-')[0]!==args.target.split('-')[0]))throw Error('Укажите два элемента одной страницы.');
  if(name==='scroll' && (typeof args.page!=='string' || !/^[a-f0-9]{32}$/.test(args.page) ||
     !Number.isSafeInteger(args.deltaY) || !args.deltaY || Math.abs(args.deltaY)>10000))
    throw Error('Укажите страницу и расстояние прокрутки от 1 до 10 000 пикселей со знаком.');
  const wc=win.webContents, revision=win.documentRevision;
  if(win.loadingInitial || wc.isLoadingMainFrame())throw Error('Страница ещё загружается. Повторите после загрузки.');
  if(['navigate','go_back','go_forward','reload'].includes(name)){
    if(args.tabId!==win.tabId)throw Error('Активная вкладка изменилась. Обновите список вкладок.');
    await runNavigation(wc,name,args.url,signal);
    check();
    if(win.isDestroyed())throw Error('Вкладка закрыта.');
    webUrl(wc.getURL());
    return textResult(win.describe(activeTab()===win));
  }
  const url=webUrl(wc.getURL());
  const verify=()=>{
    check();
    if(win.isDestroyed() || win!==activeTab() || revision!==win.documentRevision || wc.getURL()!==url)
      throw Error('Вкладка изменилась во время запроса. Повторите действие.');
  };
  const debug=wc.debugger;
  if(name==='start_recording')return textResult(await require('./browser-recording.cjs').start(win,taskSignal));
  if(name==='stop_recording')return textResult(await require('./browser-recording.cjs').stop(win,taskSignal,saveGif,verify));
  if(name==='console_errors')return textResult({tabId:win.tabId,url,errors:win.errors});
  const frame=await selectedFrame(win,args,verify);
  const {evaluate:inDocument,executionContextId,toViewport}=frame;
  const chooser=()=>{
    const c=win.fileChooser;
    return c && c.revision===revision && c.frame===frame.frameId && c.url===url ? c : null;
  };
  if(name==='read_tab'){
    const page=await inDocument(name,{offset,controlOffset});
    verify();
    frame.remember(page);
    const prompt=chooser();
    if(prompt)page.fileChooser={target:prompt.target,multiple:prompt.multiple};
    return textResult({tabId:win.tabId,url,title:wc.getTitle(),...historyState(wc),...page,downloads:win.transfers.list()});
  }
  if(name!=='screenshot'){
    if(name==='download_file'){
      const dest=webUrl(args.url);
      await inDocument('check_page',{page:args.page});
      verify();
      return textResult(win.transfers.request(dest));
    }
    if(name==='attach_files'){
      if(!Array.isArray(args.paths) || !args.paths.length)throw Error('Выберите файлы проекта.');
      const prompt=chooser();
      const fromChooser=args.target.startsWith('chooser-');
      if(fromChooser && prompt?.target!==args.target)throw Error('Диалог выбора файла устарел.');
      const objectId=fromChooser?(await frame.send('DOM.resolveNode',{
        backendNodeId:prompt.node,executionContextId})).object.objectId:await inDocument('upload_input',args,true);
      let staged;
      try{
        const validateInput=async()=>{
          const reply=await frame.send('Runtime.callFunctionOn',{objectId,returnByValue:true,
            functionDeclaration:'function(count){return this instanceof HTMLInputElement && this.type==="file" && !this.matches(":disabled") && !this.webkitdirectory && (count===1 || this.multiple)}',
            arguments:[{value:args.paths.length}]});
          if(!reply.result?.value)throw Error('Поле не принимает выбранные файлы.');
          if(fromChooser && chooser()?.target!==args.target)throw Error('Диалог выбора файла изменился.');
          verify();
        };
        await validateInput();
        staged=await win.transfers.stage(args.paths,verify,signal);
        await validateInput();
        if(!fromChooser){
          // Revalidate the attachment target after the potentially long snapshot copy.
          await inDocument('check_upload',args);
          verify();
        }
        await frame.send('DOM.setFileInputFiles',{objectId,files:staged.files});
        staged=null;win.fileChooser=null;
        return textResult({attached:args.paths});
      }finally{
        if(staged)await staged.discard();
        await frame.send('Runtime.releaseObject',{objectId}).catch(()=>{});
      }
    }
    if(['click','set_checked','press_key'].includes(name)){
      await interceptChooser(win,taskSignal,frame);
      win.fileChooser=null;
      verify();
    }
    const result=await inDocument(name,args);
    if(name==='drag'){
      const source=await inDocument('drag',{target:args.source});
      return textResult(await drag(win,frame,await toViewport(source),await toViewport(result),verify));
    }
    if(name==='press_key'){
      verify();
      await debug.sendCommand('Input.dispatchKeyEvent',key.down);
      // Enter may have submitted and replaced the document during keydown.
      if(!win.isDestroyed() && win.documentRevision===revision)
        await debug.sendCommand('Input.dispatchKeyEvent',key.up);
      check();
      return textResult({pressed:args.key});
    }
    const checkbox=name==='set_checked';
    if(name!=='click' && !checkbox){check();return textResult(result);}
    verify();
    if(checkbox && result.checked===args.checked)return textResult({checked:result.checked,changed:Boolean(result.changed)});
    const mouse=(type,point,buttons)=>frame.send('Input.dispatchMouseEvent',
      {type,...point,button:'left',buttons,clickCount:1});
    const point=await toViewport(checkbox?result.point:result);
    if(group()?.watching)markClick(win,frame.sessionId ? await toViewport(checkbox?result.point:result,true) : point);
    await mouse('mousePressed',point,1);
    // A pointerdown handler can navigate or remove the button before pointerup.
    let released=false;
    try{
      verify();
      const next=await inDocument(checkbox?'checkbox_state':name,args);
      verify();
      if(!checkbox || next.checked!==args.checked){
        await mouse('mouseReleased',await toViewport(checkbox?next.point:next),0);
        released=true;
      }
    }catch{
      // Never repeat a press if it may already have activated the page.
    }finally{
      if(!released && !wc.isDestroyed())await mouse('mouseReleased',{x:-1,y:-1},0).catch(()=>{});
    }
    check();
    if(checkbox){
      verify();
      const {checked}=await inDocument('checkbox_state',args);
      verify();
      if(checked!==args.checked)throw Error('Сайт не установил нужное состояние флажка. Проверьте форму.');
      return textResult({checked,changed:true});
    }
    return textResult({pressed:true,releasedOnTarget:released});
  }
  if(win.clickMark){
    win.clickMark=null;clearTimeout(win.markTimer);
    await debug.sendCommand('Overlay.hideHighlight').catch(()=>{});
  }
  // The compositor may not have a frame immediately after closing another tab.
  let image;
  for(const wait of [0,80,180,350]){
    if(wait)await require('node:timers/promises').setTimeout(wait,undefined,{signal});
    verify();
    try{image=await wc.capturePage(undefined,{stayAwake:true});}
    catch(error){if(!/VizError|ReadbackFailed|SurfaceUnavailable/.test(error.message))throw error;}
    verify();
    if(image && !image.isEmpty())break;
  }
  if(!image || image.isEmpty())throw Error('Не удалось снять содержимое вкладки.');
  const size=image.getSize();
  if(Math.max(size.width,size.height)>1600){
    image=image.resize(size.width>=size.height?{width:1600}:{height:1600});
  }
  let bytes=image.toJPEG(88);
  if(bytes.length>3*1024*1024)bytes=image.toJPEG(65);
  if(!bytes.length || bytes.length>3*1024*1024)throw Error('Снимок слишком велик. Уменьшите окно и повторите.');
  const title=wc.getTitle();
  await saveShot(bytes,title,url,verify);
  verify();
  return {content:[{type:'text',text:JSON.stringify({title,url})},{type:'image',mimeType:'image/jpeg',data:bytes.toString('base64')}]};
}
module.exports={operate,webUrl};
