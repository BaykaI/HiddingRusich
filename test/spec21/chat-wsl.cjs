// node test/spec21/chat-wsl.cjs [--source] --engine=...  (official Linux CLI)
// Fresh isolated home, temporary project, loopback-only fake Responses service.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const chat=require(path.join(root,'conversations.cjs'));
const isolation=require(path.join(root,'isolation.cjs'));
const engine=process.argv.find(arg=>arg.startsWith('--engine='))?.slice(9);
const debug=(...args)=>{if(process.argv.includes('--debug'))console.log(...args);};
const marker='marker-'+crypto.randomUUID();
async function sampleProfile(id,create){
 // Only use a fresh, reserved test profile for the cross-process resume case.
 const script="import pathlib,sys,re,shutil; root=pathlib.Path.home()/'.local/share/rusich/projects'; ident=sys.argv[1]; folder=root/ident; assert re.fullmatch('[a-f0-9]{64}',ident) and folder.resolve()==folder; "+
  (create?'folder.mkdir(parents=True,exist_ok=False,mode=0o700)':'shutil.rmtree(folder)');
 await execute(path.join(process.env.SystemRoot,'System32','wsl.exe'),['--cd','/','--exec','/usr/bin/python3','-I','-c',script,id],{windowsHide:true,timeout:12000});
}
async function run(){
 assert.ok(engine && (await fs.stat(engine)).isFile(),'Pass --engine=<Linux Codex binary>');
 const dir=await fs.mkdtemp(path.join(os.homedir(),'.rusich-rpc-test-'));
 const project=path.join(dir,'project'),history=path.join(dir,'state');
 let requests,outputs,mode,scenario,profile,continued=false;
 const server=http.createServer(async(req,res)=>{
  debug('request',req.method,req.url);
  if(req.method!=='POST' || !/^http:\/\/fixture\.test\/v1\/responses/.test(req.url)){res.writeHead(404);res.end();return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  debug(data.tools?.map(item=>[item.name,item.type]),data.input.slice(-1));
  requests++;
  const send=event=>res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'close'});
  const response={id:'resp_'+requests,object:'response',model:data.model,status:'in_progress',output:[]};
  send({type:'response.created',response});
  if(requests===1 && scenario!=='resume' || scenario==='retry' && requests===2){
   const name=data.tools.some(t=>t.name==='exec_command')?'exec_command':'shell_command';
   const edit=['patch','plan-edit','deny'].includes(scenario);
   const args={[name==='exec_command'?'cmd':'command']:edit?'echo "approved change" > result.txt':'cat example.txt'};
   if(mode==='default' && (scenario!=='retry' || requests===2))Object.assign(args,{sandbox_permissions:'require_escalated',justification:edit?'Write to result.txt?':'Read the fixture marker?'});
   const item={type:'function_call',name,id:'fc_'+requests,call_id:'call_'+requests,arguments:JSON.stringify(args),status:'completed'};
   if(scenario==='browser')Object.assign(item,{namespace:'mcp__rusich_browser',name:'list_tabs',arguments:'{}'});
   send({type:'response.output_item.done',output_index:0,item});
   response.output.push(item);
  }else{
   if(scenario==='resume')continued=JSON.stringify(data.input).includes('Fixture answer');
   outputs.push(...data.input.filter(x=>x.type==='function_call_output' || x.type==='custom_tool_call_output'));
   const item={type:'message',id:'msg_1',role:'assistant',content:[],status:'in_progress'};
   send({type:'response.output_item.added',output_index:0,item});
   send({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'Fixture answer'});
   item.status='completed';item.content=[{type:'output_text',text:'Fixture answer',annotations:[]}];
   send({type:'response.output_item.done',output_index:0,item});
   response.output.push(item);
  }
  response.status='completed';
  send({type:'response.completed',response});
  res.end();
 });
 server.on('connect',(_req,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
 try{
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,'example.txt'),marker);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const cases=process.argv.find(arg=>arg.startsWith('--cases='))?.slice(8).split(',') || ['default','plan','plan-edit','deny','patch','browser','retry','resume'];
  for(scenario of cases){
   mode=scenario.startsWith('plan')?'plan':'default';
   const run=crypto.randomUUID(),id=crypto.randomBytes(32).toString('hex');
   requests=0;outputs=[];
   let decisions=0;
   if(scenario==='resume'){await sampleProfile(id,true);profile=id;}
   const prepare=async(_shot,info,signal)=>{
    const browser=scenario==='browser'?async name=>{
     assert.equal(name,'list_tabs');
     return {content:[{type:'text',text:marker}]};
    }:undefined;
    const spec=await isolation.session({provider:'codex',engine,id,folder:project,browser,readOnly:info.settings.mode==='plan',
     mode:'chat',temporaryHome:scenario!=='resume',signal,isCurrent:()=>true,relay:{port:server.address().port,secret:'local'}});
    spec.prefixArgs.push('-c','model_provider="fixture"','-c','model_providers.fixture.name="Fixture"',
     '-c','model_providers.fixture.base_url="http://fixture.test/v1"','-c','model_providers.fixture.wire_api="responses"',
     '-c','model_providers.fixture.requires_openai_auth=false','-c','model_providers.fixture.request_max_retries=0',
     '-c','model_providers.fixture.stream_max_retries=0');
    return spec;
   };
   const timer=setTimeout(()=>chat.stop(history,run),40000);
   try{
    const reply=await chat.send(history,{provider:'codex',settings:{model:'gpt-5.3-codex',mode},project,text:'Read example.txt',run},prepare,event=>{
     debug(event);
     if(event.type==='permission'){
      if(scenario==='default' || scenario==='retry')assert.equal(event.input.command.includes('cat example.txt'),true);
      else if(scenario==='browser')assert.ok(event.tool.includes('rusich_browser'));
      else assert.ok(JSON.stringify(event.input).includes('result.txt'));
      decisions++;
      chat.answer(history,{run,request:event.request,allow:scenario!=='deny'});
     }
    });
    const row=reply.list[0];
    assert.equal(row.modelAccess,'ok',JSON.stringify(row.messages));
    assert.equal(row.messages.at(-1).text,'Fixture answer');
    if(scenario==='resume'){
     const next=await chat.send(history,{provider:'codex',id:row.id,project,text:'Follow up',run},prepare,event=>debug(event));
     assert.equal(next.list[0].modelAccess,'ok',JSON.stringify(next.list[0].messages));
     assert.equal(next.list[0].codexThreadId,row.codexThreadId);
     assert.equal(continued,true,'app-server did not reload the first answer from the guest profile');
     assert.equal(requests,2);
     console.log('PASS real cross-process thread/resume, same isolated profile and prior response in model context');
     continue;
    }
    assert.equal(requests,scenario==='retry'?3:2);
    if(scenario==='retry')assert.ok(row.messages.some(m=>m.role==='Система' && m.text.includes('WSL')),JSON.stringify(row.messages));
    assert.equal(decisions,mode==='default'?1:0,JSON.stringify(outputs));
    if(scenario==='deny' || scenario==='plan-edit')await assert.rejects(fs.stat(path.join(project,'result.txt')),{code:'ENOENT'});
    else if(scenario==='patch')assert.equal((await fs.readFile(path.join(project,'result.txt'),'utf8')).trim(),'approved change');
    else assert.ok(JSON.stringify(outputs).includes(marker),JSON.stringify(outputs));
    console.log('PASS real isolated Codex app-server '+scenario+', decisions '+decisions+', local Responses endpoint only');
   }finally{clearTimeout(timer);}
  }
 }finally{
  chat.stopAll();isolation.endSessions();
  server.closeAllConnections();server.close();
  if(profile)await sampleProfile(profile,false);
  if(path.dirname(dir)===os.homedir() && path.basename(dir).startsWith('.rusich-rpc-test-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
