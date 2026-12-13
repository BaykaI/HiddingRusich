const fs = require('node:fs/promises');
const {createWriteStream} = require('node:fs');
const {pipeline} = require('node:stream/promises');
const {Transform} = require('node:stream');
const {createHash} = require('node:crypto');
const path = require('node:path');
const https = require('node:https');
const {execFile} = require('node:child_process');
const execute = require('node:util').promisify(execFile);
const {HttpsProxyAgent} = require('https-proxy-agent');
const onboarding = require('./onboarding.cjs');
const isolation = require('./isolation.cjs');
const {usage} = require('./account.cjs');

const windows = path.join(process.env.SystemRoot,'System32');
const wsl = path.join(windows,'wsl.exe');
const powershell = path.join(windows,'WindowsPowerShell','v1.0','powershell.exe');
const ubuntuImage = 'https://cloud-images.ubuntu.com/wsl/releases/24.04/20240423/ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz';
const ubuntuChecksum = '2a790896740b14d637dbdc583cce1ba081ac53b9e9cdb46dc09a2f73abbd9934';
const ubuntuMirror = 'https://archive.ubuntu.com/ubuntu/';
const exists = file=>fs.stat(file).then(stat=>stat.isFile(),()=>false);

function system(exe,args,signal,timeout=45000){
  return execute(exe,args,{signal,timeout,windowsHide:true,cwd:windows,maxBuffer:4*1024**2,
    env:{...process.env,WSLENV:'',PSModulePath:path.join(windows,'WindowsPowerShell','v1.0','Modules')}});
}
async function shell(script,signal){
  const {stdout}=await system(powershell,['-NoProfile','-NonInteractive','-Command',script],signal,900000);
  return stdout.trim();
}
function linux(distro,args,signal,root=false){
  const options=distro?['--distribution',distro]:[];
  if(root)options.push('--user','root');
  return system(wsl,[...options,'--cd','/','--exec',...args],signal,600000).then(r=>r.stdout.trim());
}

async function inspect(signal){
  // The Windows stub can otherwise open the interactive installation prompt on a clean PC.
  const info=JSON.parse(await shell(String.raw`
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
    $id = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).DefaultDistribution
    $item = if($id){ Get-ItemProperty -LiteralPath (Join-Path $key $id) -ErrorAction SilentlyContinue }
    $installed = (Test-Path -LiteralPath "$env:ProgramFiles\WSL\wsl.exe") -or [bool](Get-AppxPackage MicrosoftCorporationII.WindowsSubsystemForLinux)
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    @{installed=$installed; distro=$item.DistributionName; version=$item.Version} | ConvertTo-Json -Compress
  `,signal));
  if(!info.distro){
    if(!info.installed)return {step:'wsl',note:'Нужна WSL 2. Русич загрузит подписанный пакет Microsoft через Amnezia. Windows запросит права администратора для установки и включения виртуализации. Может потребоваться перезагрузка.'};
    return {step:'ubuntu',note:'Через Amnezia загрузим Ubuntu 24.04 и зависимости. В новом дистрибутиве Rusich-Ubuntu назначим обычного пользователя rusich по умолчанию.'};
  }
  if(info.version===1)return {step:'unsupported',note:'Переведите дистрибутив по умолчанию в WSL 2 или выберите Ubuntu 24.04 с WSL 2.'};
  const distro=info.distro;
  let result;
  try{
    result=await linux(distro,['/bin/sh','-ec',String.raw`
      . /etc/os-release
      echo "$ID $VERSION_CODENAME $(id -u) $(uname -r) $(uname -m)"
      [ -x /usr/bin/python3 ] || echo python3
      [ -x /usr/bin/bwrap ] || echo bubblewrap
      [ -x /usr/bin/fusermount3 ] || echo fuse3
      [ -x /usr/bin/git ] || echo git
      [ -x /usr/bin/script ] || echo util-linux
      [ -e /usr/lib/x86_64-linux-gnu/libseccomp.so.2 ] || echo libseccomp2
      [ -e /usr/lib/x86_64-linux-gnu/libfuse3.so.3 ] || echo libfuse3-3
      [ -e /etc/ssl/certs/ca-certificates.crt ] || echo ca-certificates
      [ -c /dev/fuse ] || echo no-fuse
    `],signal);
  }catch{
    signal?.throwIfAborted();
    return {step:'restart',note:'Не удалось запустить '+distro+'. Проверьте виртуализацию, перезагрузите Windows и нажмите «Проверить среду».'};
  }
  const [header,...missing]=result.split(/\r?\n/);
  const [os,release,uid,kernel,cpu]=header.split(' ');
  if(!kernel?.includes('microsoft-standard-WSL2') || cpu!=='x86_64' || missing.includes('no-fuse'))
    return {step:'unsupported',note:'Требуется WSL 2 x64 с поддержкой /dev/fuse. Проверьте дистрибутив '+distro+'.'};
  if(uid!=='0' && !missing.length)
    return {step:'ready',note:distro+' · WSL 2, обычный пользователь, Python 3, bubblewrap и FUSE 3 готовы.'};
  if(os!=='ubuntu' || !['jammy','noble'].includes(release))
    return {step:'unsupported',note:distro+' · автоматическая установка пакетов доступна для Ubuntu 22.04 и 24.04.'};
  const note=[distro,uid==='0'?'Сейчас выбран root. При подготовке создадим или выберем пользователя rusich и назначим его по умолчанию в '+distro+'.':'',
    missing.length?'Установим через Amnezia пакеты '+missing.join(', ')+'.':''].filter(Boolean).join(' · ');
  return {step:'packages',distro,release,missing,root:uid==='0',note};
}

// All external downloads, including redirects from GitHub, stay on the authenticated project relay.
async function download(relay,url,file,signal,limit,checksum,allowedHosts){
  const agent=new HttpsProxyAgent(relay.cliUrl);
  const timeout=AbortSignal.timeout(900000);
  const cancel=signal?AbortSignal.any([signal,timeout]):timeout;
  try{
    for(let redirects=0;redirects<5;redirects++){
      cancel.throwIfAborted();
      const target=new URL(url);
      if(target.protocol!=='https:' || target.username || target.password)throw Error('Некорректный адрес загрузки.');
      if(allowedHosts && (target.port || !allowedHosts.has(target.hostname)))throw Error('Адрес загрузки не принадлежит GitHub.');
      const response=await new Promise((resolve,reject)=>{
        https.get(target,{agent,signal:cancel,headers:{'User-Agent':'PM-Dock'}},resolve).on('error',reject);
      });
      if([301,302,303,307,308].includes(response.statusCode) && response.headers.location){
        response.resume();
        url=new URL(response.headers.location,target).href;
        continue;
      }
      if(response.statusCode!==200){response.resume();throw Error('Ошибка загрузки с '+target.hostname+' · HTTP '+response.statusCode);}
      const hash=createHash('sha256');
      let size=0;
      const meter=new Transform({transform(chunk,encoding,done){
        size+=chunk.length;
        if(size>limit){done(Error('Пакет превысил допустимый размер.'));return;}
        hash.update(chunk);
        done(null,chunk);
      }});
      await pipeline(response,meter,createWriteStream(file,{flags:'wx'}),{signal:cancel});
      const digest=hash.digest('hex');
      if(!size || (checksum && digest!==checksum))throw Error('Ошибка контрольной суммы загрузки.');
      return digest;
    }
    throw Error('Слишком много перенаправлений при загрузке.');
  }finally{agent.destroy();}
}

async function installWsl(relay,tmp,signal,progress){
  progress('Загрузка установщика WSL через Amnezia…');
  const release=path.join(tmp,'wsl.json');
  await download(relay,'https://api.github.com/repos/microsoft/WSL/releases/latest',release,signal,1024**2);
  const packages=JSON.parse(await fs.readFile(release,'utf8')).assets;
  const item=packages.find(file=>/^wsl\.[\d.]+\.x64\.msi$/i.test(file.name));
  if(!item || !/^https:\/\/github\.com\/microsoft\/WSL\/releases\/download\//i.test(item.browser_download_url))
    throw Error('Пакет WSL для Windows x64 не найден.');
  const installer=path.join(tmp,'wsl.msi');
  const hash=await download(relay,item.browser_download_url,installer,signal,1024**3,item.digest?.replace(/^sha256:/,''));
  progress('Подтвердите установку WSL в окне Windows.');
  const script=String.raw`
    $ErrorActionPreference='Stop'
    $msi='${installer.replaceAll("'","''")}'
    $lock=[IO.File]::Open($msi,'Open','Read','Read')
    try {
      $sig=Get-AuthenticodeSignature -LiteralPath $msi
      if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Microsoft Corporation'){exit 5}
      if((Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash -ne '${hash}'){exit 6}
      & "$env:SystemRoot\System32\dism.exe" /Online /Enable-Feature /FeatureName:VirtualMachinePlatform /All /NoRestart /LimitAccess
      if($LASTEXITCODE -notin 0,3010){exit 7}
      $install=Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList ('/i "'+$msi+'" /qn /norestart') -PassThru -Wait -WindowStyle Hidden
      if($install.ExitCode -notin 0,3010){exit 8}
    } finally { $lock.Dispose() }
    exit 0
  `;
  const encoded=Buffer.from(script,'utf16le').toString('base64');
  const status=await shell(String.raw`
    $ErrorActionPreference='Stop'
    $p=Start-Process -FilePath "$PSHOME\powershell.exe" -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}'
    $p.ExitCode
  `,signal).catch(()=>{throw Error('Windows не подтвердила установку WSL. Повторите с правами администратора.');});
  if(status!=='0')throw Error('Ошибка установки WSL · код '+status+'. Проверьте компоненты Windows.');
}

async function installUbuntu(relay,tmp,signal,progress){
  progress('Загрузка Ubuntu 24.04 через Amnezia…');
  const archive=path.join(tmp,'ubuntu.tar.gz');
  await download(relay,ubuntuImage,archive,signal,600*1024**2,ubuntuChecksum);
  progress('Регистрация Ubuntu в WSL 2…');
  const dest=path.join(process.env.LOCALAPPDATA,'PM-Dock','Ubuntu-24.04');
  await fs.mkdir(dest,{recursive:true});
  await system(wsl,['--import','Rusich-Ubuntu',dest,archive,'--version','2'],signal,600000).catch(()=>{
    throw Error('Не удалось зарегистрировать Ubuntu. Проверьте свободное место и поддержку виртуализации. После перезагрузки повторите подготовку.');
  });
}

// Stage only the signed indexes and dependency closure. APT verifies Ubuntu signatures and
// package hashes offline, without inheriting the distro's network or adding system sources.
async function installPackages(info,relay,tmp,signal,progress){
  const {distro,release,missing}=info;
  const root=args=>linux(distro,args,signal,true);
  const local=await root(['/usr/bin/wslpath','-a','-u',tmp]);
  const staging=await root(['/usr/bin/mktemp','-d','/tmp/rusich-apt-XXXXXXXX']);
  if(!/^\/tmp\/rusich-apt-[\w]{8}$/.test(staging))throw Error('Не удалось создать временную папку Ubuntu.');
  try{
    const suites=[release,release+'-updates',release+'-security'];
    const mirror=path.join(tmp,'mirror');
    const source=suites.map(name=>'deb [arch=amd64 by-hash=no signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] file:'+staging+'/mirror '+name+' main universe');
    await fs.writeFile(path.join(tmp,'local.list'),source.join('\n')+'\n');
    async function stage(relative,limit){
      const file=path.join(mirror,relative);
      await fs.mkdir(path.dirname(file),{recursive:true});
      await download(relay,ubuntuMirror+relative,file,signal,limit);
    }
    progress('Получаем индексы пакетов Ubuntu через Amnezia…');
    for(const name of suites){
      const dir='dists/'+name+'/';
      await stage(dir+'InRelease',4*1024**2);
      for(const component of ['main','universe'])await stage(dir+component+'/binary-amd64/Packages.xz',100*1024**2);
    }
    await root(['/usr/bin/cp','-R',local+'/local.list',local+'/mirror',staging]);
    await root(['/usr/bin/mkdir','-p',staging+'/lists/partial',staging+'/archives/partial']);
    const apt=(...args)=>root(['/usr/bin/unshare','--net','--','/usr/bin/env','DEBIAN_FRONTEND=noninteractive',
      'LC_ALL=C','/usr/bin/apt-get','-o','Dir::Etc::sourcelist='+staging+'/local.list','-o','Dir::Etc::sourceparts=-',
      '-o','Dir::State::lists='+staging+'/lists','-o','Dir::Cache::archives='+staging+'/archives',
      '-o','Acquire::Languages=none','-o','Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false',
      '-o','Acquire::IndexTargets::deb::CNF::DefaultEnabled=false','--no-install-recommends','--no-remove','-y',...args]);
    await apt('-o','APT::Update::Error-Mode=any','update');
    const requested=await apt('--print-uris','install',...missing);
    const packages=new Set();
    for(const row of requested.split('\n')){
      const url=row.match(/^'([^']+)'/);
      if(!url)continue;
      const item=decodeURIComponent(new URL(url[1]).pathname);
      if(!item.startsWith(staging+'/mirror/pool/'))throw Error('Пакет вне временного репозитория Ubuntu.');
      const relative=item.slice((staging+'/mirror/').length);
      if(!/^pool\/[a-z0-9+._/~-]+\.deb$/i.test(relative) || relative.includes('..'))
        throw Error('Некорректное имя пакета Ubuntu.');
      packages.add(relative);
    }
    let count=0;
    for(const file of packages){
      progress('Загрузка пакета Ubuntu '+(++count)+' из '+packages.size+'…');
      await stage(file,128*1024**2);
    }
    if(packages.size)await root(['/usr/bin/cp','-R',local+'/mirror/pool',staging+'/mirror']);
    progress('Проверка подписей и установка зависимостей…');
    await apt('install',...missing);
  }catch(error){
    signal?.throwIfAborted();
    if(error.stderr)throw Error('Ubuntu не смогла установить пакеты. '+error.stderr.trim().split('\n').at(-1).slice(0,320));
    throw error;
  }finally{
    await linux(distro,['/usr/bin/rm','-rf','--',staging],undefined,true).catch(()=>{});
  }
}

async function prepareUbuntu(info,relay,tmp,signal,progress){
  if(info.missing.length)await installPackages(info,relay,tmp,signal,progress);
  if(!info.root)return;
  progress('Настраиваем обычную учётную запись Linux…');
  await linux(info.distro,['/bin/sh','-ec',
    'if ! id rusich >/dev/null 2>&1; then /usr/sbin/useradd -m -s /bin/bash rusich; fi\n'+
    'test "$(id -u rusich)" -ge 1000 && test "$(id -u rusich)" -lt 65534'],signal,true);
  await system(wsl,['--manage',info.distro,'--set-default-user','rusich'],signal).catch(()=>{
    throw Error('Не удалось выбрать пользователя rusich. Обновите WSL 2 или выберите обычного пользователя Ubuntu по умолчанию.');
  });
}

async function verifyChat(spec,signal){
  const {stdout}=await execute(spec.exe,[...spec.prefixArgs,'--version'],
    {cwd:spec.cwd,env:spec.env,windowsHide:true,timeout:45000,signal});
  const version=stdout.match(/^(\d+\.\d+\.\d+)\b/m)?.[1];
  if(!version)throw Error('Не удалось определить версию изолированного Claude Code.');
  signal?.throwIfAborted();
  const cancel=()=>spec.dispose();
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    // Use the same stream-json handshake as the account panel without sending a prompt.
    await usage(spec,false);
    signal?.throwIfAborted();
    return version;
  }finally{signal?.removeEventListener('abort',cancel);}
}

class Environment{
  constructor({data,getRelay,profileId,progress}){
    this.data=data;
    this.getRelay=getRelay;
    this.profileId=profileId;
    this.progress=progress;
    this.pending=false;
    this.installed=false;
    this.info={step:'unknown',note:'Проверьте WSL 2 и компоненты Linux перед установкой.'};
  }
  get ready(){return this.installed && this.info.step==='ready' && Boolean(this.version);}
  get marker(){return path.join(this.data(),'prepare-wsl.pending');}
  async init(){
    this.pending=await exists(this.marker);
    this.installed=await exists(onboarding.guestExe(this.data()));
    this.previous=await exists(onboarding.guestExe(this.data())+'.previous');
    if(this.pending)this.info={step:'pending',note:'Продолжите подготовку после перезагрузки. Нажмите «Проверить среду».'};
  }
  state(){
    const {step,note}=this.info;
    return {environment:{step,note,installed:this.installed,version:this.version,stable:this.stable,previous:this.previous,engineNote:this.engineNote}};
  }
  async mark(pending){
    if(pending)await fs.writeFile(this.marker,'1');
    else await fs.rm(this.marker,{force:true});
    this.pending=pending;
  }
  async probe(folder,relay,file,signal){
    this.progress('Проверяем запуск изолированного чата…');
    const id=this.profileId(folder);
    await isolation.checkFolder(folder,this.data());
    const spec=await isolation.session({folder,id,engine:file,oldConfig:path.join(this.data(),'profiles',id,'claude'),
      relay,mode:'chat',confirm:async()=>false,isCurrent:()=>!signal?.aborted});
    try{
      return await verifyChat(spec,signal);
    }catch(error){
      signal?.throwIfAborted();
      throw Error('Не удалось запустить изолированный чат. '+(error.stderr?.trim().split('\n').at(-1)?.slice(0,300) ||
        (error.code?'Проверьте версию CLI и компоненты Linux.':error.message)));
    }finally{spec.dispose();}
  }
  async checkInstalled(folder,signal){
    this.version=undefined;
    this.engineNote=undefined;
    if(!this.installed || !folder || this.info.step!=='ready')return;
    try{
      const relay=await this.getRelay(folder);
      this.version=await this.probe(folder,relay,onboarding.guestExe(this.data()),signal);
      this.engineNote='Запуск изолированного чата проверен.';
      return relay;
    }catch(error){
      signal?.throwIfAborted();
      this.engineNote=error.message;
    }
  }
  async run(action,folder,signal,provider='claude'){
    this.progress('Проверяем WSL 2 и компоненты Linux…');
    const data=this.data(),engine=onboarding.guestExe(data),shown=this.info;
    this.installed=await exists(engine);
    try{this.info=await inspect(signal);}
    catch(error){
      signal?.throwIfAborted();
      this.info={step:'unavailable',note:'Не удалось проверить WSL 2. Проверьте доступность PowerShell и повторите проверку.'};
    }
    if(!this.installed || this.info.step!=='ready'){
      this.version=undefined;
      this.engineNote=undefined;
    }
    if(action==='environment-check' || action==='engine-check'){
      if(this.info.step==='ready' && this.pending)await this.mark(false);
      if(provider==='codex')return;
      const relay=await this.checkInstalled(folder,signal);
      if(action==='engine-check' && relay){
        this.stable=undefined;
        try{this.stable=await onboarding.guestVersion(relay,signal);}
        catch(error){signal?.throwIfAborted();this.engineNote+=' Не удалось проверить обновления. '+error.message;}
      }
      return;
    }
    if(!folder)throw Error('Сначала выберите проект.');
    if(['environment-wsl','environment-prepare'].includes(action) &&
       (shown.step!==this.info.step || shown.note!==this.info.note))return;
    if(!['environment-wsl','environment-prepare'].includes(action) && this.info.step!=='ready')return;
    const relay=await this.getRelay(folder);
    if(action==='environment-wsl' || action==='environment-prepare'){
      await fs.mkdir(data,{recursive:true});
      const tmp=await fs.mkdtemp(path.join(data,'wsl-install-'));
      try{
        if(action==='environment-wsl'){
          if(this.info.step!=='wsl')return;
          await this.mark(true);
          await installWsl(relay,tmp,signal,this.progress);
          this.info={step:'restart',note:'Перезагрузите Windows, откройте Русич и нажмите «Проверить среду».'};
          return;
        }
        if(this.info.step==='ubuntu'){
          await this.mark(true);
          await installUbuntu(relay,tmp,signal,this.progress);
          this.info=await inspect(signal);
          if(this.info.distro!=='Rusich-Ubuntu')return;
        }
        if(this.info.step==='packages'){
          await this.mark(true);
          await prepareUbuntu(this.info,relay,tmp,signal,this.progress);
          this.info=await inspect(signal);
        }
      }finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
      if(this.info.step==='ready')await this.mark(false);
      if(provider!=='codex')await this.checkInstalled(folder,signal);
      return;
    }
    let next;
    const verify=async candidate=>{
      next=await this.probe(folder,relay,candidate,signal);
      return next;
    };
    if(action==='engine-rollback')await onboarding.rollbackGuest(data,verify,signal);
    else if(action==='install-engine'){
      this.progress('Получаем манифест Anthropic…');
      await onboarding.installGuest(data,relay,this.progress,signal,verify);
      this.stable=next;
    }else throw Error('Неизвестное действие мастера.');
    this.installed=await exists(engine);
    this.version=next;
    this.previous=await exists(engine+'.previous');
    this.engineNote='Запуск изолированного чата проверен.';
  }
}
module.exports={Environment,download};
