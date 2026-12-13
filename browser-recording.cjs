const {Worker,isMainThread,parentPort}=require('node:worker_threads');
const {once}=require('node:events');

const delay=350;
const limit=120;
const maxBytes=8*1024*1024;
const recordings=new WeakMap();
if(!isMainThread){
  const {GIFEncoder,quantize,applyPalette}=require('gifenc');
  const gif=GIFEncoder();
  parentPort.on('message',frame=>{
    if(frame==='finish'){
      gif.finish();
      const buffer=gif.bytes();
      parentPort.postMessage(buffer,[buffer.buffer]);
      return;
    }
    const {rgba,width,height}=frame;
    // NativeImage on Windows uses BGRA pixels.
    for(let i=0;i<rgba.length;i+=4){
      const blue=rgba[i];
      rgba[i]=rgba[i+2];
      rgba[i+2]=blue;
    }
    const palette=quantize(rgba,128,{format:'rgb444'});
    const pixels=applyPalette(rgba,palette,'rgb444');
    gif.writeFrame(pixels,width,height,{palette,delay});
    parentPort.postMessage(gif.bytesView().length);
  });
}

async function start(tab,task){
  if(tab.recording)throw Error('Для этой вкладки уже начата запись.');
  if(recordings.has(task))throw Error('Завершите запись в предыдущей вкладке этой задачи.');
  task.throwIfAborted();
  const worker=new Worker(__filename);
  const controller=new AbortController();
  const clip={task,frames:0,paused:false};
  recordings.set(task,clip);
  tab.recording=clip;
  const signal=controller.signal;
  let size,timer,pending;
  const cleanup=()=>{
    clearTimeout(timer);
    task.removeEventListener('abort',cleanup);
    tab.off('closed',cleanup);
    controller.abort();
    worker.terminate().catch(()=>{});
    if(recordings.get(task)===clip)recordings.delete(task);
    if(tab.recording===clip){
      tab.recording=null;
      tab.emit('recording');
    }
  };
  task.addEventListener('abort',cleanup,{once:true});
  tab.once('closed',cleanup);
  worker.on('error',cleanup);
  async function send(frame){
    const result=once(worker,'message',{signal});
    worker.postMessage(frame);
    return (await result)[0];
  }
  async function capture(){
    const image=await tab.webContents.capturePage(undefined,{stayAwake:true});
    signal.throwIfAborted();
    if(image.isEmpty())return;
    if(!size){
      const {width,height}=image.getSize();
      const scale=Math.min(1,640/Math.max(width,height));
      size={width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
    }
    const rgba=image.resize(size).toBitmap({scaleFactor:1});
    if(rgba.length!==size.width*size.height*4)throw Error('Не удалось получить кадр вкладки.');
    const bytes=await send({...size,rgba});
    clip.frames++;
    clip.paused=clip.frames>=limit || bytes>=maxBytes;
    if(clip.paused)tab.emit('recording');
  }
  function schedule(){
    if(signal.aborted || clip.paused || clip.stopping)return;
    timer=setTimeout(()=>{
      pending=capture().then(schedule,cleanup);
    },delay);
  }
  clip.finish=async()=>{
    clearTimeout(timer);
    clip.stopping=true;
    try{
      await pending;
      if(!clip.paused)await capture();
      if(!clip.frames)throw Error('Нет кадров для сохранения.');
      return Buffer.from(await send('finish'));
    }finally{cleanup();}
  };
  try{
    await capture();
    if(!clip.frames)throw Error('Не удалось снять вкладку.');
    tab.emit('recording');
    schedule();
    return {recording:true,tabId:tab.tabId,maxFrames:limit};
  }catch(error){cleanup();throw error;}
}
async function stop(tab,task,saveGif,verify){
  const clip=tab.recording;
  if(!clip || clip.task!==task)throw Error('В текущей вкладке нет записи этой задачи.');
  const bytes=await clip.finish();
  verify();
  const wc=tab.webContents;
  const saved=await saveGif(bytes,wc.getTitle(),wc.getURL(),verify);
  return {...saved,frames:clip.frames,limitReached:clip.paused};
}
module.exports={start,stop};
