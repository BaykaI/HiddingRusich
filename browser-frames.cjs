const browserDocument=require('./browser-document.cjs');

async function world(wc,frameId,sessionId,revision){
  const send=(method,params)=>wc.debugger.sendCommand(method,params,sessionId);
  const {executionContextId}=await send('Page.createIsolatedWorld',{frameId,worldName:'rusich-project-controls'});
  const evaluate=async(action,params,remote=false)=>{
    const expression='('+browserDocument.toString()+')('+JSON.stringify(action)+','+JSON.stringify(params)+','+revision+')';
    const reply=await send('Runtime.evaluate',{contextId:executionContextId,returnByValue:!remote,expression});
    if(reply.exceptionDetails)throw Error((reply.exceptionDetails.exception?.description || 'Вкладка изменилась.').split('\n')[0]);
    return remote ? reply.result.objectId : reply.result.value;
  };
  return {frameId,sessionId,send,executionContextId,evaluate};
}

async function selectedFrame(tab,args,verify){
  const wc=tab.webContents,revision=tab.documentRevision;
  if(tab.frameRevision!==revision || !tab.framePaths){
    tab.frameRevision=revision;
    tab.framePaths=new Map();
  }
  const page=args.page || args.target?.split('-')[0];
  const chooser=args.target && args.target===tab.fileChooser?.target;
  const ref=args.frameId || (chooser ? tab.fileChooser.frameRef : page);
  const path=tab.framePaths.get(ref) || [];
  if(args.frameId && !path.length)throw Error('Встроенная страница изменилась. Прочитайте вкладку заново.');
  const {frameTree}=await wc.debugger.sendCommand('Page.getFrameTree');
  let context=await world(wc,frameTree.frame.id,undefined,revision);
  const parents=[];
  for(const frameId of path){
    verify();
    const objectId=await context.evaluate('frame',{frameId},true);
    let node;
    try{({node}=await context.send('DOM.describeNode',{objectId}));}
    finally{await context.send('Runtime.releaseObject',{objectId}).catch(()=>{});}
    if(!node.frameId)throw Error('Встроенная страница ещё загружается.');
    parents.unshift({context,frameId});
    context=await world(wc,node.frameId,wc.frameSessions?.get(node.frameId) || context.sessionId,revision);
  }
  verify();
  function remember(page){
    if(path.length)tab.framePaths.set(page.page,path);
    if(path.length<12)for(const child of page.frames)tab.framePaths.set(child.frameId,[...path,child.frameId]);
    else page.frames=[];
    while(tab.framePaths.size>1000)tab.framePaths.delete(tab.framePaths.keys().next().value);
  }
  async function toViewport(point,global=false){
    let localPoint;
    for(const parent of parents){
      if(parent.context.sessionId!==context.sessionId && !localPoint)localPoint=point;
      point=await parent.context.evaluate('frame_point',{frameId:parent.frameId,point});
    }
    verify();
    return global ? point : localPoint || point;
  }
  return {...context,ref:path.at(-1),remember,toViewport};
}

module.exports={selectedFrame};
