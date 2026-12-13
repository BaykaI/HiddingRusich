const {spawn}=require('node:child_process');
const net=require('node:net');
const readline=require('node:readline');
async function transport(wsl,script,port,pipe,onExit,signal) {
  signal?.throwIfAborted();
  const proc=spawn(wsl,['--cd','/','--exec','/usr/bin/python3','-I',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const sockets=new Map();
  let resolve,reject;
  const ready=new Promise((res,rej)=>{resolve=res;reject=rej;});
  let error='';
  proc.stderr.on('data',b=>{error=(error+b).slice(-600);});
  proc.stdin.on('error',()=>{});
  const done=()=>{for(const socket of sockets.values())socket.destroy();onExit();};
  proc.once('error',e=>{reject(e);done();});
  proc.once('close',()=>{reject(Error(error || 'Не удалось создать канал WSL 2.'));done();});
  const send=(i,op,data='')=>!proc.stdin.destroyed && proc.stdin.write(JSON.stringify([i,op,data])+'\n');
  const lines=readline.createInterface({input:proc.stdout});
  (async()=>{
    for await(const line of lines){
      if(line.length>70000)throw Error('Неверный размер сообщения WSL.');
      const [id,op,data]=JSON.parse(line);
      if(op==='ready' && id===0 && /^\/tmp\/rusich-transport-[a-zA-Z0-9_-]+$/.test(data)){resolve(data);continue;}
      let socket=sockets.get(id);
      if(op==='open' && !socket && Number.isSafeInteger(id) && sockets.size<96){
        if(!['amnezia','lease','project'].includes(data))throw Error('Неизвестный канал.');
        socket=data==='amnezia'?net.connect(port,'127.0.0.1'):net.connect('\\\\.\\pipe\\'+pipe);
        sockets.set(id,socket);
        socket.on('error',()=>{});
        socket.on('data',chunk=>{
          for(let offset=0;offset<chunk.length;offset+=32768){
            if(!send(id,'data',chunk.subarray(offset,offset+32768).toString('base64'))){
              socket.pause();proc.stdin.once('drain',()=>socket.resume());
            }
          }
        });
        socket.once('close',()=>{sockets.delete(id);send(id,'end');});
      }else if(socket && op==='data'){
        if(!socket.write(Buffer.from(data,'base64')) && !socket.destroyed){
          await new Promise(resolve=>{const ok=()=>{socket.off('drain',ok);socket.off('close',ok);resolve();};socket.once('drain',ok);socket.once('close',ok);});
        }
      }else if(socket && op==='end'){socket.end();}
    }
  })().catch(e=>{reject(e);proc.stdin.end();});
  function cancel(error){
    reject(error);
    // EOF lets the guest remove its temporary socket directory first.
    proc.stdin.end();
    const kill=setTimeout(()=>proc.kill(),1500);
    kill.unref();
    proc.once('close',()=>clearTimeout(kill));
  }
  const abort=()=>cancel(signal.reason);
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>cancel(Error('Канал WSL не ответил.')),15000);
  try{return {dir:await ready,close:()=>proc.stdin.end()};}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
module.exports={transport};
