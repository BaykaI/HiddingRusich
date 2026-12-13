const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {promisify}=require('node:util');
const {execFile,spawn}=require('node:child_process');
const execute=promisify(execFile);
const connectors=require('./connectors.cjs');
const releases=require('./releases.cjs');
const {ConfigStore}=require('./config-store.cjs');
const {DiagnosticLog}=require('./diagnostic-log.cjs');
const powershell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
const fixedModules=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/Modules');
async function firewall(repair){
  const flags=['-NoProfile','-NonInteractive','-Command'];
  const options={windowsHide:true,timeout:repair?120000:20000,env:{...process.env,PSModulePath:fixedModules}};
  if(repair){
    const command="$ErrorActionPreference='Stop'; $env:PSModulePath=[Environment]::SystemDirectory+'\\WindowsPowerShell\\v1.0\\Modules'; Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled True";
    const encoded=Buffer.from(command,'utf16le').toString('base64');
    await execute(powershell,[...flags,"$p=Start-Process ([Environment]::SystemDirectory+'\\WindowsPowerShell\\v1.0\\powershell.exe') -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -EncodedCommand "+encoded+"' -Wait -PassThru;exit $p.ExitCode"],options);
  }
  const {stdout}=await execute(powershell,[...flags,"$ErrorActionPreference='Stop'; @(Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name,@{Name='On';Expression={($_.Enabled -eq 'True')}}) | ConvertTo-Json -Compress"],options);
  const rows=JSON.parse(stdout);if(!Array.isArray(rows) || rows.length!==3)throw Error('Не удалось определить состояние брандмауэра.');
  return rows.map(row=>({name:row.Name,enabled:row.On===true}));
}

class WorkspaceServices {
  constructor({app,dialog,safeStorage,panel,folder,profileId,status,prepare,getRelay,canUpdate=()=>true}){
    Object.assign(this,{app,dialog,safeStorage,panel,folder,profileId,status,prepare,getRelay,canUpdate});
    this.executable=process.execPath;
    this.store=new ConfigStore(app.getPath('userData'),'workspace.json');
    this.log=new DiagnosticLog(app.getPath('userData'));
    this.generation=0;
    this.settingsWrite=Promise.resolve();
    this.settings={projects:{},releaseDir:'',source:'folder',auto:true};
  }
  async load(){
    await this.log.load();
    this.settings={projects:{},releaseDir:'',source:'folder',auto:true,...await this.store.load()};
    this.installed=false;
    const bin=path.dirname(this.executable);
    // Installed versions live under Programs/Rusich/app-X.Y.Z. The installer records its source beside the version directories.
    if(path.basename(bin)==='app-'+this.app.getVersion() && await fs.stat(path.join(bin,'../uninstall.exe')).catch(()=>null)){
      this.installed=true;
      this.defaultDir=(await fs.readFile(path.join(bin,'../release-source.txt'),'utf16le').catch(()=>'' )).replace(/^\uFEFF/,'').trim();
    }else{
      const local=path.resolve(bin,'../releases');
      if(await fs.stat(path.join(local,'release.json')).catch(()=>null))this.defaultDir=local;
    }
    this.ready=null;
    if(!this.store.problem?.blocked){
      try{
        await releases.cleanupInstalled(this.app.getPath('userData'),this.app.getVersion(),await this.releaseKey(),
          [this.settings.releaseDir,this.defaultDir]);
      }catch(error){this.record('update','error',error);}
    }
    if(!this.store.problem?.blocked && (this.github || this.dir)){
      try{this.ready=await this.prepared();}
      catch(error){this.record('update','error',error);}
    }
  }
  save(changes){
    // Commit the in-memory settings only after the matching disk write succeeds.
    // Sequential changes must see the last committed settings after a failed write.
    const saved=this.settingsWrite.then(async()=>{
      const patch=typeof changes==='function'?changes(this.settings):changes;
      const next={...this.settings,...patch};
      await this.store.save(next);
      this.settings=next;
    });
    this.settingsWrite=saved.catch(()=>{});
    return saved;
  }
  get cache(){return path.join(this.app.getPath('userData'),'updates');}
  releaseKey(){return fs.readFile(path.join(__dirname,'release-public.pem'));}
  async prepared(){
    return releases.prepared(this.cache,this.github?null:this.dir,await this.releaseKey(),this.app.getVersion());
  }
  async verifiedUpdate(item){
    try{
      const verified=await this.prepared();
      if(!verified || item.version!==verified.version || item.sha256!==verified.sha256 || item.local!==verified.local)
        throw Error('Установщик изменился. Проверьте релиз ещё раз.');
      return verified;
    }catch(error){
      if(this.ready===item)this.ready=null;
      if(error.code==='ENOENT' || error.code==='ENOTDIR')
        throw Error('Сохранённый установщик не найден. Нажмите «Проверить обновления», чтобы загрузить его заново.');
      throw error;
    }
  }
  async releaseStatus(){
    if(this.ready)await this.verifiedUpdate(this.ready).catch(()=>{});
    return {update:this.ready?.version || null};
  }
  get github(){return this.settings.source==='github';}
  get dir(){return this.settings.releaseDir || this.defaultDir || '';}
  rows(folder){return folder?this.settings.projects[this.profileId(folder)] || []:[];}
  servers(folder){return connectors.config(this.rows(folder),this.safeStorage);}
  publicState(){
    return {version:this.app.getVersion(),installed:this.installed,releaseDir:this.dir,releaseSource:this.settings.source,auto:this.settings.auto,
      connectors:this.rows(this.folder()).map(({name,origin})=>({name,origin})),update:this.ready?.version || null};
  }
  record(...args){this.log.record(...args);}
  async check(){
    const github=this.github,folder=this.folder();
    if(github && !folder)throw Error('Для GitHub выберите проект с подключением через Amnezia.');
    if(!github && !this.dir)return {};
    if(this.checking)return this.checking;
    const gen=this.generation,dir=this.dir;
    const controller=this.controller=new AbortController();
    const run=(async()=>{
      const key=await this.releaseKey();
      const cache=this.cache,current=this.app.getVersion();
      const result=github
        ?await releases.github(cache,key,current,await this.getRelay(folder),controller.signal)
        :await releases.stage(dir,cache,key,current);
      if(gen!==this.generation || github && folder!==this.folder())throw Error('Сменился источник обновлений или проект.');
      this.ready=result?.local?result:null;
      return {version:result?.version || current,available:Boolean(this.ready)};
    })();
    this.checking=run;
    // Keep an offline download only while its local signed copy is still intact.
    try{return await run;}
    catch(error){
      if(gen===this.generation)await this.releaseStatus();
      throw error;
    }finally{if(this.checking===run)this.checking=null;}
  }
  async launchUpdate(restart){
    const item=this.ready;
    if(!item)throw Error('Нет подготовленного обновления. Проверьте релизы.');
    await this.settingsWrite;
    if(!this.github && !this.settings.releaseDir && this.dir)await this.save({releaseDir:this.dir});
    const verified=await this.verifiedUpdate(item);
    if(item!==this.ready || this.launching)throw Error('Источник обновления изменился. Проверьте релиз ещё раз.');
    if(!restart && !this.settings.auto)return;
    if(restart && !this.canUpdate())throw Error('Завершите задачи и сеансы терминала перед обновлением.');
    this.launching=true;
    const args=['/S','/UPDATE','/WAITPID='+process.pid];
    if(restart)args.push('/RESTART');
    if(this.installed)args.push('/D='+path.resolve(path.dirname(this.executable),'..'));
    try{
      const child=spawn(verified.local,args,{detached:true,windowsHide:true,windowsVerbatimArguments:true,stdio:'ignore'});
      await new Promise((ok,fail)=>{child.once('spawn',ok);child.once('error',fail);});
      child.unref();this.ready=null;
    }finally{this.launching=false;}
  }
  async report(){
    const state=this.status(),geo=state.route;
    const data={time:new Date().toISOString(),version:this.app.getVersion(),platform:process.platform,os:os.release(),arch:process.arch,
      electron:process.versions.electron,projectSelected:Boolean(this.folder()),engineReady:state.engineReady,
      route:geo?.ip?'verified':geo?.error?'unavailable':'unchecked',extraProxy:state.endpoint?.includes('→')||false,
      firewall:await firewall(false).catch(()=>null),connectors:this.rows(this.folder()).length,events:this.log.events};
    const result=await this.dialog.showSaveDialog(this.panel(),{title:'Сохранить диагностический отчёт',defaultPath:'Русич-диагностика.json',filters:[{name:'JSON',extensions:['json']}]});
    if(result.canceled)return {saved:false};
    await fs.writeFile(result.filePath,JSON.stringify(data,null,2),'utf8');return {saved:true};
  }
  async action(action,value={}){
    if(action==='firewall-check' || action==='firewall-repair')return firewall(action==='firewall-repair');
    if(action==='diagnostics')return this.report();
    if(action==='diagnostic-events')return this.log.events;
    if(action==='release-folder' || action==='release-github'){
      const github=action==='release-github';
      const next={source:github?'github':'folder'};
      if(!github){
        const result=await this.dialog.showOpenDialog(this.panel(),{title:'Папка релизов Русича',properties:['openDirectory']});
        if(result.canceled)return {canceled:true};
        next.releaseDir=result.filePaths[0];
      }
      await this.save(next);
      this.controller?.abort();this.generation++;this.ready=null;this.checking=null;
      const gen=this.generation;
      try{
        const cached=await this.prepared();
        if(gen===this.generation && !this.ready)this.ready=cached;
      }catch(error){this.record('update','error',error);}
      return this.publicState();
    }
    if(action==='release-auto'){await this.save({auto:value.enabled===true});return this.publicState();}
    if(action==='release-status')return this.releaseStatus();
    if(action==='release-check')return this.check();
    if(action==='release-install'){await this.launchUpdate(true);this.app.quit();return {};}
    const folder=this.folder();
    if(!folder || folder!==value?.project)throw Error('Проект изменился.');
    const id=this.profileId(folder);
    if(action==='connector-probe'){
      if(!this.rows(folder).some(r=>r.name===value.name))throw Error('Коннектор не найден.');
      const spec=await this.prepare(folder,'probe-mcp');return connectors.probe(spec,value.name);
    }
    if(!['connector-add','connector-remove'].includes(action))throw Error('Неизвестная настройка.');
    const addition=action==='connector-add'?connectors.entry(value,this.safeStorage):null;
    // Derive the new list inside the queue. A concurrent change can commit or
    // fail first, and the active connector list must match the committed file.
    await this.save(({projects})=>{
      if(folder!==this.folder() || id!==this.profileId(folder))throw Error('Проект изменился.');
      const rows=projects[id] || [];
      if(addition){
        if(rows.some(r=>r.name===addition.name))throw Error('Коннектор с этим названием уже существует.');
        if(rows.length>=16)throw Error('В проекте уже 16 коннекторов.');
      }
      const next=addition?[...rows,addition]:rows.filter(r=>r.name!==value.name);
      return {projects:{...projects,[id]:next}};
    });
    return this.publicState();
  }
}
module.exports={WorkspaceServices,firewall};
