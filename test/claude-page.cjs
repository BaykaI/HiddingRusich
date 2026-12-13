// Observe public navigation outcomes only. Never log URLs, form values or OAuth codes.
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function watch(session){
  const responses=new Map();
  session.webRequest.onResponseStarted({urls:['https://claude.ai/*','https://claude.com/*','https://www.claude.com/*','https://platform.claude.com/*']},event=>{
    if(event.resourceType!=='mainFrame')return;
    const mark=Object.entries(event.responseHeaders||{}).find(([key])=>key.toLowerCase()==='cf-mitigated')?.[1];
    responses.set(event.webContentsId,{status:event.statusCode,challenge:String(mark).toLowerCase()==='challenge'});
  });
  return async function outcome(wc,ms=26000){
    const limit=Date.now()+ms;
    let last;
    do{
      if(wc.isDestroyed())return {screen:'closed'};
      const response=responses.get(wc.id);
      if(response && !wc.isLoadingMainFrame()){
        const screen=await wc.executeJavaScript(`(()=>{
          if(!['https://claude.ai','https://claude.com','https://www.claude.com','https://platform.claude.com'].includes(location.origin))return 'external';
          const visible=e=>!!e?.getClientRects().length;
          const nodes=[...document.querySelectorAll('button,a,[role=button]')].filter(visible);
          const has=re=>nodes.some(e=>re.test(e.innerText));
          if(location.pathname.startsWith('/artifacts') && (has(/^(new artifact|create artifact|nieuw artefact|создать артефакт)$/i) ||
            visible(document.querySelector('[data-testid="user-menu-button"],a[href="/new"]'))))return 'artifacts';
          if(visible(document.querySelector('input[type=email],input[autocomplete=email],input[name=email]'))||
              [...document.querySelectorAll('button,[role=button]')].some(e=>visible(e)&&/\\b(?:google|apple)\\b/i.test(e.innerText)))return 'sign-in';
          if(has(/^(authorize|allow access|toestaan|autoriseren|разрешить)$/i))return 'consent';
          if(visible(document.querySelector('[contenteditable=true][role=textbox],.ProseMirror[contenteditable=true]')))return 'composer';
          if(/unsupported (region|country)|unavailable in your (region|country)|not available in your (region|country)/i.test(document.body?.innerText))return 'region-restriction';
          return 'unknown';
        })()`).catch(()=>null);
        if(screen){
          last={...response,screen};
          if(!response.challenge && response.status>=200 && response.status<300 && ['sign-in','consent','composer','artifacts'].includes(screen))return last;
          if(screen==='region-restriction')return last;
        }
      }
      await wait(400);
    }while(Date.now()<limit);
    return last||{screen:'no-response'};
  };
}
module.exports={watch};
