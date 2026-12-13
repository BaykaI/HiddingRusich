const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const net=require('node:net');
const {spawn,execFile}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const readline=require('node:readline');
const native=path.join(__dirname,'native');
const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const wsl=path.join(process.env.SystemRoot,'System32','wsl.exe');
const sessions=new Map();
let confirming=false;
function within(root,file) {
  const relative=path.relative(root,file);
  return relative==='' || (!relative.startsWith('..'+path.sep) && relative!=='..' && !path.isAbsolute(relative));
}
async function checkFolder(folder,data) {
  if(!/^[a-z]:\\/i.test(folder) || path.dirname(folder)===folder || !((await fs.stat(folder)).isDirectory()))throw Error('Выберите отдельную папку проекта на локальном диске Windows.');
  const resolved=await fs.realpath(folder);
  const privateDirs=[data,__dirname,process.resourcesPath,process.env.SystemRoot,process.env.APPDATA,process.env.LOCALAPPDATA,
    process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean);
  for(const reserved of privateDirs){
    const real=await fs.realpath(reserved).catch(()=>reserved);
    if(within(real,resolved) || within(resolved,real))throw Error('Папка пересекается с каталогом программ или настроек. Выберите отдельную папку проекта.');
  }
  if(resolved.toLowerCase()!==folder.toLowerCase())throw Error('Путь проекта изменился. Выберите папку заново.');
}
async function findCst(){
  const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean);
  const matches=[];
  for(const root of roots){
    for(const entry of await fs.readdir(root,{withFileTypes:true})){
      if(entry.isDirectory() && /^CST Studio Suite(?: \d{4})?$/i.test(entry.name))matches.push(path.join(root,entry.name,'CST DESIGN ENVIRONMENT.exe'));
    }
  }
  for(const file of matches.sort().reverse()){
    if(!await fs.stat(file).catch(()=>null))continue;
    const script="$s=Get-AuthenticodeSignature -LiteralPath $env:RUSICH_CST; if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -notmatch '^Dassault Syst[eè]mes'){exit 1}";
    try{
      await execute(ps,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:30000,
        env:{...process.env,RUSICH_CST:file,PSModulePath:path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/Modules')}});
      return file;
    }catch{}
  }
  throw Error('Подписанная установка CST Studio Suite не найдена в Program Files.');
}
async function openCst(folder,relative,confirm,isCurrent,options={}){
  if(typeof relative!=='string' || relative.length>4096 || path.isAbsolute(relative) ||
    !/\.cst$/i.test(relative) || relative.split(/[\\/]/).some(s=>!s || s==='.' || s==='..' || /[\x00-\x1f<>:"|?*]|[ .]$/.test(s)))throw Error('Выберите файл .cst внутри текущего проекта.');
  if(confirming)throw Error('Дождитесь ответа на открытый запрос CST.');
  confirming=true;
  let proc;
  try{
    if(!isCurrent())throw Error('Проект изменился.');
    const exe=await (options.findCst || findCst)();
    proc=spawn(path.join(native,'host.exe'),['cst',folder,path.normalize(relative),exe],{cwd:native,windowsHide:true,stdio:['pipe','pipe','pipe']});
    proc.stdin.on('error',()=>{});
    let error='';
    proc.stderr.on('data',b=>{error=(error+b).slice(-600);});
    const result=new Promise((resolve,reject)=>{proc.once('error',reject);proc.once('close',code=>resolve(code));});
    const lines=readline.createInterface({input:proc.stdout});
    const ready=await Promise.race([new Promise(resolve=>lines.once('line',s=>resolve(s==='ready'))),result.then(()=>false)]);
    if(!ready)throw Error('Не удалось закрепить обычный файл проекта для открытия в CST. '+error);
    const approved=isCurrent() && await confirm(exe,path.join(folder,relative)) && isCurrent();
    proc.stdin.end(approved?'allow\n':'deny\n');
    if(await result!==0)throw Error('CST не удалось запустить. '+error);
    return {opened:approved,message:approved?'Файл передан в CST.':'Запуск CST отменён.'};
  }finally{if(proc && proc.exitCode===null)proc.kill();confirming=false;}
}
async function session({folder,id,engine,oldConfig,relay,mode,confirm,isCurrent,browser,connectors,signal,provider='claude',readOnly=false,temporaryHome=false}) {
  signal?.throwIfAborted();
  if(provider!=='claude' && provider!=='codex')throw Error('Неизвестный движок проекта.');
  if(provider==='codex'){
    oldConfig=undefined;
    connectors=undefined;
  }
  const pipe='rusich-project-'+crypto.randomUUID();
  const sockets=new Set();
  let active=true, bridge;
  const controller=new AbortController();
  const current=()=>active && isCurrent();
  const server=net.createServer(socket=>{
    socket.on('error',()=>{});sockets.add(socket);socket.once('close',()=>sockets.delete(socket));
    let bytes='';
    socket.setEncoding('utf8');
    const onData=async part=>{
      bytes+=part;
      if(Buffer.byteLength(bytes)>65536){socket.destroy();return;}
      if(!bytes.includes('\n'))return;
      socket.off('data',onData);
      try{
        const request=JSON.parse(bytes.trim());
        if(request.op==='lease'){if(!current())throw Error('Сеанс закрыт.');socket.write('ready\n');if(mode==='terminal')socket.once('close',dispose);return;}
        if(request.op==='connectors' && current() && connectors){socket.end(JSON.stringify(connectors)+'\n');return;}
        if(['account','login','probe-mcp'].includes(mode) || !current())throw Error('Задача завершена или проект изменился.');
        if(request.op==='browser'){
          if(mode!=='chat' || !browser)throw Error('Браузер доступен только активной задаче чата.');
          const closed=new AbortController();
          socket.once('close',()=>closed.abort());
          const signal=AbortSignal.any([controller.signal,closed.signal,AbortSignal.timeout(request.name==='attach_files'?600000:45000)]);
          const result=await browser(request.name,request.args,signal,controller.signal);
          if(current() && !socket.destroyed)socket.end(JSON.stringify(result)+'\n');
          return;
        }
        if(request.op!=='open-cst')throw Error('Неизвестный запрос проекта.');
        const response=await openCst(folder,request.path,(exe,file)=>confirm(exe,file,controller.signal),()=>current() && !socket.destroyed);
        socket.end(JSON.stringify(response)+'\n');
      }catch(e){socket.end(JSON.stringify({opened:false,message:e.message})+'\n');}
    };
    socket.on('data',onData);
  });
  const dispose=()=>{
    if(!active)return;
    signal?.removeEventListener('abort',dispose);
    active=false;bridge?.close();controller.abort();sessions.delete(dispose);
    for(const socket of sockets)socket.destroy();
    server.close();
  };
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen('\\\\.\\pipe\\'+pipe,resolve);});
  sessions.set(dispose,{folder,mode});
  try{
    signal?.throwIfAborted();
    signal?.addEventListener('abort',dispose,{once:true});
    const converted=await execute(wsl,['--cd','/','--exec','/usr/bin/wslpath','-a','-u',path.join(native,'sandbox.py')],{windowsHide:true,timeout:15000,signal});
    signal?.throwIfAborted();
    const launcher=converted.stdout.trim();
    if(!launcher.startsWith('/'))throw Error();
    bridge=await require('./transport.cjs').transport(wsl,launcher.replace(/sandbox\.py$/,'transport.py'),relay.port,pipe,dispose,signal);
    if(!active){bridge.close();throw Error('Сеанс уже закрыт.');}
    const config={id,provider,project:folder,engine,oldConfig,secret:relay.secret,mode,browser:Boolean(browser && mode==='chat'),connectors:Boolean(connectors),transport:bridge.dir,readOnly:Boolean(readOnly),temporaryHome:Boolean(temporaryHome)};
    const prefixArgs=['--cd','/','--exec','/usr/bin/python3','-I',launcher,Buffer.from(JSON.stringify(config)).toString('base64')];
    return {exe:wsl,cwd:folder,prefixArgs,env:{...process.env,WSLENV:''},isolated:true,provider,readOnly:config.readOnly,browserTools:config.browser,dispose};
  }catch(e){dispose();signal?.throwIfAborted();throw Error('Не удалось подготовить изоляцию WSL 2. Проверьте Ubuntu, Python 3, bubblewrap и FUSE 3. '+e.message);}
}
function endSessions(folder,{keepChats=false,keepTerminals=false,keepLogin=false}={}){
  for(const [end,owner] of [...sessions]){
    if(folder && folder!==owner.folder)continue;
    if(keepChats && owner.mode==='chat')continue;
    if(keepTerminals && owner.mode==='panel-terminal')continue;
    if(keepLogin && owner.mode==='login')continue;
    end();
  }
}
module.exports={checkFolder,findCst,openCst,session,endSessions};
