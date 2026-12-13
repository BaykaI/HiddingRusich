const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile,spawn}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const shipped=path.resolve(__dirname,'../win-x64/resources/app');
const isolate=require(path.join(shipped,'isolation.cjs'));

async function main(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-scope-'));
  const folder=path.join(tmp,'Тест проекта'), oldConfig=path.join(tmp,'legacy');
  const id=crypto.randomBytes(32).toString('hex');
  await fs.mkdir(folder);await fs.mkdir(oldConfig);
  const marker=path.join(tmp,'outside.txt');
  await fs.writeFile(marker,'private');
  await fs.writeFile(path.join(folder,'input.txt'),'project');
  await fs.link(marker,path.join(folder,'hardlink.txt'));
  await fs.symlink(tmp,path.join(folder,'junction'),'junction');
  const model=path.join(folder,'макет 1.cst');await fs.writeFile(model,'fixture');
  const probe=path.join(tmp,'probe');
  await fs.writeFile(probe,`#!/usr/bin/python3 -I
from pathlib import Path
import os, socket, subprocess, sys
p=Path('/project')
assert Path.cwd()==p and not Path('/mnt/c').exists() and not Path('/init').exists()
assert not Path('/run/WSL').exists() and not Path('/dev/dxg').exists()
assert (p/'input.txt').read_text()=='project'
for target in [p/'hardlink.txt',p/'junction/outside.txt',p/'../outside.txt']:
    try: target.read_text()
    except OSError: pass
    else: raise AssertionError(str(target))
assert {entry.name for entry in Path('/home').iterdir()} == {'claude'} and 'WSL_INTEROP' not in os.environ
(p/'sub').mkdir()
(p/'sub/new.txt').write_text('inside')
(p/'sub/new.txt').rename(p/'result.txt')
try: socket.socket(socket.AF_VSOCK,socket.SOCK_STREAM)
except OSError: pass
else: raise AssertionError('vsock')
try: socket.create_connection(('192.0.2.1',443),timeout=.5)
except OSError: pass
else: raise AssertionError('direct network')
r=subprocess.run(['rusich-cst','макет 1.cst'],capture_output=True,text=True,timeout=25)
assert r.returncode==1 and 'отменён' in r.stdout,(r.stdout,r.stderr)
print('ISOLATED')
`);
  let prompts=0;const confirm=async(exe,file)=>{assert.equal(file,model);assert.match(exe,/CST DESIGN ENVIRONMENT\.exe$/i);prompts++;return false;};
  const relay={port:443,secret:'test'};
  const spec=await isolate.session({folder,id,oldConfig,engine:probe,relay,mode:'chat',confirm,isCurrent:()=>true});
  try{
    const out=await execute(spec.exe,spec.prefixArgs,{cwd:folder,env:spec.env,windowsHide:true,timeout:60000});
    assert.match(out.stdout,/ISOLATED/);assert.equal(prompts,1);
    assert.equal(await fs.readFile(marker,'utf8'),'private');assert.equal(await fs.readFile(path.join(folder,'result.txt'),'utf8'),'inside');
    for(const input of ['../outside.cst','junction/other.cst','input.txt','C:\\bad.cst','data:bad.cst']){
      await assert.rejects(isolate.openCst(folder,input,confirm,()=>true));
    }
    assert.equal(prompts,1);
    const recorder=path.join(tmp,'CST DESIGN ENVIRONMENT.exe');
    const source=path.join(tmp,'record.cs');
    // Real Windows CreateProcess, with a harmless recorder in place of the desktop application.
    await fs.writeFile(source,'using System.IO; class Record {static void Main(string[] a){File.WriteAllLines(Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory,"argv.txt"),a);}}');
    await execute(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/target:winexe','/out:'+recorder,source],{windowsHide:true});
    const opened=await isolate.openCst(folder,path.basename(model),async(exe,file)=>exe===recorder && file===model,()=>true,{findCst:async()=>recorder});
    assert.equal(opened.opened,true);
    let argv;
    for(let i=0;i<50 && !argv;i++){argv=await fs.readFile(path.join(tmp,'argv.txt'),'utf8').catch(()=>null);if(!argv)await new Promise(r=>setTimeout(r,40));}
    assert.deepEqual(argv.trim().split(/\r?\n/),[model]);
    const sleeper=path.join(tmp,'sleeper'),started=path.join(folder,'watching');
    await fs.writeFile(sleeper,"#!/usr/bin/python3 -I\nfrom pathlib import Path\nimport time\nPath('/project/watching').touch()\ntime.sleep(5)\nPath('/project/late').touch()\n");
    const lease=await isolate.session({folder,id,oldConfig,engine:sleeper,relay,mode:'chat',confirm,isCurrent:()=>true});
    try{
      const worker=spawn(lease.exe,lease.prefixArgs,{cwd:folder,windowsHide:true,stdio:'ignore'});
      const ended=new Promise(resolve=>worker.once('close',code=>resolve(code)));
      for(let i=0;i<100 && !await fs.stat(started).catch(()=>null);i++)await new Promise(r=>setTimeout(r,50));
      assert.ok(await fs.stat(started));
      lease.dispose();assert.notEqual(await ended,0);
      assert.equal(await fs.stat(path.join(folder,'late')).catch(()=>null),null);
    }finally{lease.dispose();}
    const consoleProbe=path.join(tmp,'console-probe');
    await fs.writeFile(consoleProbe,"#!/usr/bin/python3 -I\nimport os\nassert os.isatty(0) and os.isatty(1)\nassert os.isatty(os.open('/dev/tty',os.O_RDWR))\nprint('PRIVATE_TTY')\n");
    const terminal=await isolate.session({folder,id,oldConfig,engine:consoleProbe,relay,mode:'terminal',confirm,isCurrent:()=>true});
    try{
      const runner="import base64,json,os,pty,sys; argv=json.loads(base64.b64decode(sys.argv[1])); sys.exit(os.waitstatus_to_exitcode(pty.spawn(argv)))";
      const args=terminal.prefixArgs.slice(terminal.prefixArgs.indexOf('--exec')+1);
      const tty=await execute(terminal.exe,['--cd','/','--exec','/usr/bin/python3','-I','-c',runner,Buffer.from(JSON.stringify(args)).toString('base64')],{cwd:folder,windowsHide:true,timeout:25000});
      assert.match(tty.stdout,/PRIVATE_TTY/);console.log('PASS isolated interactive terminal');
    }finally{terminal.dispose();}
    if(process.argv.includes('--live')){
      const real=await require(path.join(shipped,'vpn.cjs')).vpnRelay(null);
      const opts={folder,id,oldConfig,relay:real,mode:'account',confirm,isCurrent:()=>true};
      try{
        const app=await isolate.session({...opts,engine:require(path.join(shipped,'onboarding.cjs')).guestExe(path.join(process.env.APPDATA,'PM-Dock'))});
        try{
          const version=await execute(app.exe,[...app.prefixArgs,'--version'],{cwd:folder,windowsHide:true,timeout:60000});
          console.log('Real isolated CLI',version.stdout.trim());
          const account=await require(path.join(shipped,'account.cjs')).readAccount(app);
          assert.equal(account.loggedIn,false);
        }finally{app.dispose();}
        const mcpSpec=await isolate.session({...opts,mode:'probe-mcp',connectors:{docs:{type:'http',url:'https://mcp.deepwiki.com/mcp'}},
          engine:require(path.join(shipped,'onboarding.cjs')).guestExe(path.join(process.env.APPDATA,'PM-Dock'))});
        const found=await require(path.join(shipped,'connectors.cjs')).probe(mcpSpec,'docs');
        assert.ok(found.count>0);console.log('PASS remote MCP discovery through real Amnezia',found.count);
        const chat=await isolate.session({...opts,mode:'chat',browser:()=>{throw Error('No tab');},engine:require(path.join(shipped,'onboarding.cjs')).guestExe(path.join(process.env.APPDATA,'PM-Dock'))});
        try{
          const request=crypto.randomUUID();
          const cli=spawn(chat.exe,[...chat.prefixArgs,'--model','sonnet','--effort','high','--permission-mode','plan','--print','--verbose','--input-format','stream-json','--output-format','stream-json','--no-session-persistence','--strict-mcp-config','--mcp-config','/opt/rusich-browser.json','--setting-sources',''],{windowsHide:true,stdio:['pipe','pipe','pipe']});
          cli.stdin.on('error',()=>{});
          const lines=require('node:readline').createInterface({input:cli.stdout});
          const timer=setTimeout(()=>{cli.kill();},30000);
          let initialized=false,connected=false;
          const status=()=>cli.stdin.write(JSON.stringify({type:'control_request',request_id:'status',request:{subtype:'mcp_status'}})+'\n');
          try{
            cli.stdin.write(JSON.stringify({type:'control_request',request_id:request,request:{subtype:'initialize'}})+'\n');
            for await(const line of lines){
              const reply=JSON.parse(line);
              if(reply.response?.request_id===request){initialized=reply.response.subtype==='success';status();}
              if(reply.response?.request_id==='status'){
                const servers=reply.response.response?.mcpServers;
                const browser=servers?.find(server=>server.name==='rusich_browser');
                if(browser?.status==='connected'){
                  assert.deepEqual(browser.tools.map(tool=>tool.name).sort(),['attach_files','click','close_tab','console_errors','download_file','drag','fill','go_back','go_forward','list_options','list_tabs','navigate','open_url','press_key','read_tab','reload','screenshot','scroll','select_option','set_checked','start_recording','stop_recording','switch_tab']);
                  connected=true;
                  break;
                }
                if(browser?.status==='failed')throw Error('Browser MCP failed to start.');
                await new Promise(resolve=>setTimeout(resolve,200));
                status();
              }
            }
          }finally{clearTimeout(timer);cli.stdin.end();cli.kill();}
          assert.ok(initialized,'real chat control handshake');assert.ok(connected,'real Claude Code browser tool discovery');console.log('PASS installed Claude Code discovered all project browser tools');
        }finally{chat.dispose();}
        const download=path.join(tmp,'tls-probe');
        await fs.writeFile(download,"#!/usr/bin/python3 -I\nimport urllib.request\nprint(urllib.request.urlopen('https://downloads.claude.ai/claude-code-releases/stable',timeout=15).read().decode())\n");
        const network=await isolate.session({...opts,engine:download});
        try{
          const response=await execute(network.exe,network.prefixArgs,{cwd:folder,windowsHide:true,timeout:60000});
          assert.match(response.stdout,/^\d+\.\d+\.\d+/);console.log('PASS live HTTPS through Amnezia');
        }finally{network.dispose();}
      }finally{await real.close();}
    }
    console.log('PASS project read/write/rename, external files, junction, hard link, Windows interop, network boundary and CST cancellation.');
  }finally{
    spec.dispose();
    if(path.dirname(tmp)===os.tmpdir() && path.basename(tmp).startsWith('rusich-scope-')){
      await fs.unlink(path.join(folder,'junction')).catch(()=>{});
      await fs.rm(tmp,{recursive:true,force:true,maxRetries:12,retryDelay:120});
    }
    await execute('wsl.exe',['--cd','/','--exec','/usr/bin/python3','-I','-c',
      "import pathlib,re,shutil,sys; i=sys.argv[1]; assert re.fullmatch('[a-f0-9]{64}',i); p=pathlib.Path.home()/'.local/share/rusich/projects'/i; assert p==p.resolve(); shutil.rmtree(p,ignore_errors=True)",id],{windowsHide:true});
  }
}
main().catch(e=>{console.error(e.stderr || e.message);process.exitCode=1;});
