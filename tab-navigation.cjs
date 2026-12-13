function webUrl(value){
  if(typeof value!=='string' || value.length>6144)throw Error('Укажите ссылку на веб-страницу.');
  let url;
  try{url=new URL(value);}catch{throw Error('Укажите полный адрес страницы.');}
  const host=url.hostname.replace(/\.+$/,'');
  // WHATWG URL turns IPv4-mapped IPv6 loopback addresses into hex words.
  const loopback=host==='localhost' || host.endsWith('.localhost') || host==='[::1]' || /^127\./.test(host) ||
    /^\[::(?:ffff:)?7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host);
  if(!['https:','http:'].includes(url.protocol) || url.username || url.password ||
     loopback || host==='0.0.0.0' || host==='[::]')
    throw Error('Открыть можно веб-ссылку без встроенного пароля и адреса localhost.');
  return url.href;
}

// The bootstrap about:blank entry and non-web entries are outside the project browser.
function historyIndex(wc,offset){
  const history=wc.navigationHistory;
  if(!history.canGoToOffset(offset))return null;
  const index=history.getActiveIndex()+offset;
  try{webUrl(history.getEntryAtIndex(index)?.url);return index;}catch{return null;}
}
function historyState(wc){
  return {canGoBack:historyIndex(wc,-1)!==null,canGoForward:historyIndex(wc,1)!==null};
}

function runNavigation(wc,action,address,signal){
  const destination=action==='navigate'?webUrl(address):null;
  const offset=action==='go_back'?-1:action==='go_forward'?1:0;
  const index=offset?historyIndex(wc,offset):null;
  if(offset && index===null)throw Error(offset<0?'Предыдущей страницы в истории вкладки нет.':'Следующей страницы в истории вкладки нет.');
  if(action==='reload')webUrl(wc.getURL());
  signal.throwIfAborted();

  // History traversal and reload return void. Listen before dispatch so cached
  // documents and same-document transitions cannot complete between the two.
  return new Promise((resolve,reject)=>{
    let settled=false,committed=false,loaded=false;
    const finish=error=>{
      if(settled)return;
      settled=true;
      for(const [event,listener] of listeners)wc.off(event,listener);
      signal.removeEventListener('abort',cancel);
      if(error)reject(error);else resolve();
    };
    const complete=()=>{
      if(settled || wc.isLoadingMainFrame())return;
      if(index!==null && wc.navigationHistory.getActiveIndex()!==index){
        finish(Error('Переход по истории был заменён другим переходом.'));
      }else finish();
    };
    const cancel=()=>{
      finish(Error('Переход отменён.'));
      if(!wc.isDestroyed())wc.stop();
    };
    const failed=(_,code,description,_url,main)=>{
      if(main)finish(Error(code===-3?'Переход отменён.':'Не удалось загрузить страницу: '+(description || code)));
    };
    const listeners=[
      ['destroyed',()=>finish(Error('Вкладка закрыта.'))],
      ['render-process-gone',()=>finish(Error('Страница была закрыта браузером.'))],
      ['will-prevent-unload',()=>finish(Error('Страница запросила остаться открытой. Проверьте несохранённые изменения.'))],
      ['did-fail-load',failed],['did-fail-provisional-load',failed]
    ];
    if(destination){
      listeners.push(['did-stop-loading',()=>{if(loaded)complete();}]);
    }else{
      listeners.push(
        ['did-navigate',()=>{committed=true;}],
        ['did-navigate-in-page',(_,url,main)=>{
          if(main){committed=true;if(!wc.isLoadingMainFrame())complete();}
        }],
        ['did-finish-load',complete],
        ['did-stop-loading',()=>{
          if(committed || (index!==null && wc.navigationHistory.getActiveIndex()===index))complete();
          else finish(Error('Переход прерван до загрузки страницы.'));
        }]
      );
    }
    for(const [event,listener] of listeners)wc.on(event,listener);
    signal.addEventListener('abort',cancel,{once:true});
    try{
      if(destination)wc.loadURL(destination).then(()=>{loaded=true;complete();},error=>finish(Error('Не удалось открыть страницу: '+(error.code || error.message))));
      else if(index!==null)wc.navigationHistory.goToIndex(index);
      else wc.reload();
    }catch(error){finish(error);}
  });
}
module.exports={webUrl,historyState,runNavigation};
