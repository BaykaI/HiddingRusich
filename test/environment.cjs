// Run with Node. All WSL, package, UAC, network and Claude processes are stand-ins.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {promisify}=require('node:util');
const {EventEmitter}=require('node:events');
const {Readable,PassThrough}=require('node:stream');
const {createHash}=require('node:crypto');

async function load(file,replacements){
  const source=await fs.readFile(path.join(__dirname,'..',file),'utf8');
  const wrapped=vm.runInThisContext('(function(module,require){'+source+'\n})',{filename:file});
  const mod={exports:{}};
  wrapped(mod,key=>replacements[key] || require(key));
  return mod.exports;
}

async function test(data){
  let virtual={installed:false},uid=0,packages=false,commands=[],version='2.1.1',badHandshake=false,downloadCount=0;
  const relay={cliUrl:'http://dock:secret@127.0.0.1:2345'};
  function execFile(){throw Error('Use async command API');}
  execFile[promisify.custom]=async(exe,args,opts)=>{
    assert.equal(opts.windowsHide,true);
    commands.push(args);
    let stdout='';
    if(exe.endsWith('powershell.exe')){
      const command=args.at(-1);
      if(command.includes('DefaultDistribution'))stdout=JSON.stringify(virtual);
      else{
        assert.match(command,/-Verb RunAs/);
        const elevated=Buffer.from(command.match(/EncodedCommand ([\w+/=]+)/)[1],'base64').toString('utf16le');
        assert.match(elevated,/Get-AuthenticodeSignature/);
        assert.match(elevated,/Get-FileHash/);
        assert.match(elevated,/LimitAccess/);
        stdout='0';
      }
    }else if(exe==='fake-claude'){
      assert.equal(args.at(-1),'--version');
      stdout=args[0]+' (Claude Code)';
    }else{
      assert.ok(exe.endsWith('wsl.exe'));
      if(args.includes('--manage')){
        assert.equal(args.at(-1),'rusich');
        uid=1000;
      }else if(args.includes('/bin/sh') && !args.includes('root')){
        stdout='ubuntu noble '+uid+' 6.1-microsoft-standard-WSL2 x86_64\n'+(packages?'':'bubblewrap\nfuse3\n');
      }else if(args.includes('/usr/bin/wslpath'))stdout='/mnt/c/relay';
      else if(args.includes('/usr/bin/mktemp'))stdout='/tmp/rusich-apt-abcdefgh';
      else if(args.includes('/usr/bin/apt-get')){
        assert.ok(args.includes('--net'));
        if(args.includes('--print-uris'))stdout="'file:/tmp/rusich-apt-abcdefgh/mirror/pool/main/b/bubblewrap/bubblewrap_1.deb' name 1 SHA256:test";
        else if(args.includes('install'))packages=true;
      }
    }
    return {stdout};
  };
  function spawn(exe,args,opts){
    assert.equal(exe,'fake-claude');
    assert.ok(args.includes('--no-session-persistence'));
    assert.equal(opts.windowsHide,true);
    const child=new EventEmitter();
    child.stdin=new PassThrough();
    child.stdout=new PassThrough();
    child.stderr=new PassThrough();
    child.kill=()=>child.emit('close');
    child.stdin.once('data',data=>{
      const {request_id,request}=JSON.parse(data);
      assert.equal(request.subtype,'initialize');
      const subtype=badHandshake?'error':'success';
      child.stdout.write(JSON.stringify({type:'control_response',response:{request_id,subtype}})+'\n');
    });
    return child;
  }
  const get=(url,options,resolve)=>{
    assert.equal(options.agent.proxy.href,relay.cliUrl+'/');
    downloadCount++;
    const uri=new URL(url).pathname;
    let payload=version;
    if(uri.endsWith('/releases/latest'))payload=JSON.stringify({assets:[{name:'wsl.3.0.0.0.x64.msi',browser_download_url:'https://github.com/microsoft/WSL/releases/download/3.0.0/wsl.3.0.0.0.x64.msi'}]});
    if(uri.endsWith('/manifest.json')){
      const checksum=createHash('sha256').update(version).digest('hex');
      payload=JSON.stringify({platforms:{'linux-x64':{binary:'claude',size:version.length,checksum}}});
    }
    const response=Readable.from([Buffer.from(payload)]);
    response.statusCode=200;
    resolve(response);
    return new EventEmitter();
  };
  const mocks={'node:https':{get},'node:child_process':{execFile,spawn}};
  const onboarding=await load('onboarding.cjs',mocks);
  const isolation={
    checkFolder:async()=>{},
    session:async({engine,mode})=>{
      assert.equal(mode,'chat');
      return {exe:'fake-claude',prefixArgs:[await fs.readFile(engine,'utf8')],dispose(){}};
    }
  };
  const account=await load('account.cjs',mocks);
  const {Environment}=await load('environment.cjs',{...mocks,'./onboarding.cjs':onboarding,'./isolation.cjs':isolation,'./account.cjs':account});
  let online=true,relayCalls=0;
  const make=()=>new Environment({data:()=>data,profileId:()=>'a'.repeat(64),progress:()=>{},getRelay:async()=>{
    relayCalls++;
    if(!online)throw Error('Amnezia отключена');
    return relay;
  }});
  let env=make();
  const act=action=>env.run(action,'Test',new AbortController().signal);
  await act('environment-check');
  assert.equal(env.state().environment.step,'wsl');
  assert.equal(downloadCount,0);
  await act('environment-wsl');
  env=make();
  await env.init();
  assert.ok(env.pending);
  virtual={installed:true,distro:'Ubuntu',version:2};
  await act('environment-check');
  assert.match(env.state().environment.note,/root/);
  virtual.distro='AnotherUbuntu';
  await act('environment-prepare');
  assert.equal(commands.some(args=>args.includes('--manage')),false);
  await act('environment-prepare');
  assert.equal(commands.filter(args=>args.includes('--manage')).length,1);
  assert.equal(env.state().environment.step,'ready');
  assert.equal(env.pending,false);
  assert.equal(env.ready,false);
  await act('install-engine');
  const current=()=>fs.readFile(onboarding.guestExe(data),'utf8');
  assert.equal(await current(),'2.1.1');
  assert.equal(env.ready,true);
  env=make();
  await env.init();
  assert.equal(env.state().environment.installed,true);
  assert.equal(env.ready,false,'finding a binary is not a successful chat probe');
  const requests=relayCalls,downloads=downloadCount;
  await env.run('environment-check',null);
  assert.equal(env.ready,false);
  assert.equal(relayCalls,requests,'no relay without a project');
  online=false;
  await act('environment-check');
  assert.equal(env.ready,false);
  assert.match(env.state().environment.engineNote,/Amnezia/);
  online=true;
  await act('environment-check');
  assert.equal(env.ready,true);
  badHandshake=true;
  await act('environment-check');
  assert.equal(env.ready,false);
  assert.equal(env.state().environment.version,undefined);
  assert.match(env.state().environment.engineNote,/запустить изолированный чат/);
  assert.equal(downloadCount,downloads,'probing never downloads updates');
  badHandshake=false;
  version='2.1.2';
  await act('engine-check');
  assert.equal(env.ready,true);
  assert.equal(env.state().environment.stable,version);
  assert.equal(env.state().environment.version,'2.1.1');
  badHandshake=true;
  await assert.rejects(act('install-engine'),/запустить изолированный чат/);
  assert.equal(await current(),'2.1.1');
  assert.equal(env.ready,true,'failed candidate leaves the verified version in place');
  badHandshake=false;
  await act('install-engine');
  assert.equal(await current(),'2.1.2');
  badHandshake=true;
  await assert.rejects(act('engine-rollback'),/запустить изолированный чат/);
  assert.equal(await current(),'2.1.2');
  badHandshake=false;
  await act('engine-rollback');
  assert.equal(await current(),'2.1.1');
  assert.equal(env.state().environment.previous,false);
  assert.equal(commands.filter(args=>args.includes('--manage')).length,1);
  virtual.version=1;
  await act('environment-check');
  assert.equal(env.ready,false);
  assert.equal(env.state().environment.step,'unsupported');
  virtual.version=2;
  await act('environment-check');
  assert.equal(env.ready,true);
  await fs.unlink(onboarding.guestExe(data));
  await act('environment-check');
  assert.equal(env.ready,false);
  assert.equal(env.state().environment.installed,false);
  console.log('PASS installed CLI startup, no project, Amnezia retry, handshake failure, missing file and unsupported WSL');
  console.log('PASS mock WSL setup, UAC, reboot marker, distro recheck, apt offline, stable update, chat handshake failure and rollback');
}

(async()=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-wizard-mock-'));
  try{await test(data);}finally{await fs.rm(data,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
