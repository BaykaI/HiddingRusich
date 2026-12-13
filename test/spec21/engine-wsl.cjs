// node test/spec21/engine-wsl.cjs --source [--binary=path/to/codex]
// Hidden WSL sessions. A rejecting local proxy and a disposable HOME avoid real accounts and external requests.
const fs=require('node:fs/promises');
const os=require('node:os');
const net=require('node:net');
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {execFile,spawn}=require('node:child_process');
const execute=require('node:util').promisify(execFile);
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const binary=process.argv.find(arg=>arg.startsWith('--binary='))?.slice(9);
const isolation=require(path.join(root,'isolation.cjs'));

async function appServer(spec,chat){
  const child=spawn(spec.exe,[...spec.prefixArgs,'app-server'],{
    windowsHide:true,cwd:spec.cwd,env:spec.env,stdio:['pipe','pipe','pipe']});
  let error='';
  child.stderr.on('data',data=>{error=(error+data).slice(-2000);});
  child.stdin.on('error',()=>{});
  const end=new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  const messages=require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const timeout=setTimeout(()=>child.kill(),35000);
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
  async function ask(id,method,params){
    send({id,method,params});
    for(;;){
      const line=await messages.next();
      assert.equal(line.done,false,method+': '+error);
      const message=JSON.parse(line.value);
      if(message.id===id){
        assert.ok(!message.error,JSON.stringify(message.error));
        return message.result;
      }
    }
  }
  try{
    const init=await ask(1,'initialize',{clientInfo:{name:'rusich_qa',version:'1.0'},capabilities:{experimentalApi:true}});
    assert.ok(init.userAgent);
    send({method:'initialized',params:{}});
    const account=await ask(2,'account/read',{refreshToken:false});
    assert.equal(account.account,null);
    const config=(await ask(3,'config/read',{includeLayers:false})).config;
    const tools=config.mcp_servers?.rusich_browser;
    if(chat){
      assert.equal(tools?.default_tools_approval_mode,'prompt');
      const status=await ask(4,'mcpServerStatus/list',{});
      const browser=status.data.find(item=>item.name==='rusich_browser');
      assert.ok(browser?.tools?.read_tab && browser?.tools?.screenshot,JSON.stringify(status).slice(0,480));
      console.log('PASS official app-server chat, clean JSONL, project browser MCP tools and per-call approval settings');
    }else{
      assert.equal(tools,undefined);
      console.log('PASS official app-server account, clean JSONL, fresh signed-out profile, no project MCP');
    }
    child.stdin.end();
    assert.equal(await end,0,error);
  }finally{clearTimeout(timeout);if(child.exitCode===null)child.kill();}
}

async function interactive(spec){
  const child=spawn(spec.exe,[...spec.prefixArgs,'--ask-for-approval','on-request','--no-daemon','--sandbox','read-only'],
    {windowsHide:true,cwd:spec.cwd,env:spec.env,stdio:['pipe','pipe','pipe'],timeout:18000});
  const end=new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  const input=data=>child.stdin.write(JSON.stringify({data:Buffer.from(data).toString('base64')})+'\n');
  let output='',stopped=false;
  child.stdin.on('error',()=>{});
  child.stderr.on('data',bytes=>{output+=bytes;});
  child.stdout.on('data',bytes=>{
    output+=bytes;
    if(stopped)return;
    if(bytes.includes('\x1b[6n'))input('\x1b[1;1R');
    if(/OpenAI Codex/i.test(output.replace(/\x1b\[[\d;?<>]*[A-Za-z]/g,''))){
      stopped=true;
      input('\x03');
      child.stdin.end();
    }
  });
  await end;
  assert.ok(stopped,output.slice(0,320));
  console.log('PASS official interactive Codex starts in the panel PTY, stopped before login');
}

async function run(){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-wsl-engine-'));
  const server=net.createServer(socket=>{socket.on('error',()=>{});socket.destroy();});
  try{
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
    const folder=path.join(temp,'Проект'),probe=path.join(temp,'probe');
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,'input.txt'),'project');
    await fs.writeFile(probe,`#!/usr/bin/python3 -I
from pathlib import Path
import os, sys
assert Path.home()==Path('/home/codex')
assert os.environ['CODEX_HOME']=='/home/codex/.codex' and Path(os.environ['CODEX_HOME']).is_dir()
assert 'CLAUDE_CONFIG_DIR' not in os.environ and not Path('/opt/claude').exists()
assert not Path('/home/claude').exists() and not Path('/mnt/c').exists()
assert os.environ['HTTPS_PROXY'].startswith('http://dock:mock@127.0.0.1:')
assert Path('/run/amnezia.sock').is_socket()
if sys.argv[-1] in ('login','account'):
    assert Path.cwd()==Path.home() and not Path('/project').exists() and not Path('/run/project.sock').exists()
elif sys.argv[-1]=='panel-terminal':
    assert os.isatty(0) and os.isatty(1)
else:
    assert Path.cwd()==Path('/project') and Path('input.txt').read_text()=='project'
    if sys.argv[-1]=='plan':
        try: Path('output').write_text('no')
        except OSError: pass
        else: raise AssertionError('plan was writable')
    else:
        Path('output').write_text('allowed')
print('OK')
`);
    const opts={provider:'codex',id:crypto.randomBytes(32).toString('hex'),folder,temporaryHome:true,
      relay:{port:server.address().port,secret:'mock'},isCurrent:()=>true};
    for(const action of ['login','account','plan','chat','panel-terminal']){
      const mode=action==='plan'?'chat':action,readOnly=action==='plan';
      const spec=await isolation.session({...opts,mode,engine:probe,readOnly});
      try{
        assert.equal(spec.readOnly,readOnly);
        const proc=execute(spec.exe,[...spec.prefixArgs,action],{cwd:folder,env:spec.env,windowsHide:true,timeout:25000});
        const result=await proc;
        assert.match(result.stdout,/OK/);
        if(action==='plan')await assert.rejects(fs.stat(path.join(folder,'output')),{code:'ENOENT'});
      }finally{spec.dispose();}
    }
    assert.equal(await fs.readFile(path.join(folder,'output'),'utf8'),'allowed');
    console.log('PASS isolated Codex HOME, private login/account, read-only plan, writable project, real PTY and local-only relay');
    if(binary)for(const mode of ['account','chat']){
      const spec=await isolation.session({...opts,mode,engine:path.resolve(binary),browser:async()=>assert.fail('unexpected browser action')});
      try{await appServer(spec,mode==='chat');}finally{spec.dispose();}
    }
    if(binary){
      const spec=await isolation.session({...opts,mode:'panel-terminal',engine:path.resolve(binary),readOnly:true});
      try{await interactive(spec);}finally{spec.dispose();}
    }
    assert.deepEqual((await fs.readdir(folder)).sort(),['input.txt','output']);
  }finally{
    server.close();
    if(path.dirname(temp)===os.tmpdir() && path.basename(temp).startsWith('rusich-wsl-engine-'))
      await fs.rm(temp,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
