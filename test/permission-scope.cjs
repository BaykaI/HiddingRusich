// node test/permission-scope.cjs · isolated temporary history and a local Node CLI fixture
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const chat=require('../conversations.cjs');

const requests=[
  ['first','Read',{file_path:'/project/one.md'}],
  ['second','Read',{file_path:'folder/two.md'}],
  ['search','Grep',{pattern:'test',path:'/project'}],
  ['list','Glob',{pattern:'*.md'}],
  ['edit','Edit',{file_path:'/project/one.md'}],
  ['write','Write',{file_path:'/project/save.md'}],
  ['shell','Bash',{command:'echo fixture'}],
  ['outside','Read',{file_path:'/outside/one.md'}],
  ['similar','Read',{file_path:'/project-copy/one.md'}],
  ['parent','Read',{file_path:'/project/../one.md'}],
  ['hidden','Read',{file_path:'/project/.env'}]
];
const session='8135b578-6788-4af8-b94d-67ba5842491f';

function simulate(){
  const send=event=>console.log(JSON.stringify(event));
  const replies=[];
  let queue;
  function next(){
    if(!queue.length){
      send({type:'result',subtype:'success',session_id:session,result:replies.join(' ')});
      return;
    }
    const [request_id,tool_name,input]=queue[0];
    send({type:'control_request',request_id,request:{subtype:'can_use_tool',tool_name,input}});
  }
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const msg=JSON.parse(line);
    if(msg.type==='user'){
      const run=msg.message.content;
      if(run!=='scope')assert.equal(process.argv[process.argv.indexOf('--resume')+1],session);
      if(run==='refused'){
        send({type:'result',subtype:'error_during_execution',is_error:true,result:'API Error: 403 synthetic private detail'});
        return;
      }
      queue=run==='scope'?[...requests]:requests.slice(0,1);
      next();
    }else if(msg.type==='control_response'){
      const [id,,input]=queue.shift();
      const {request_id,response}=msg.response;
      assert.equal(request_id,id);
      if(response.behavior==='allow')assert.deepEqual(response.updatedInput,input);
      replies.push(id+'='+response.behavior);
      next();
    }
  });
}

async function test(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-permissions-'));
  const timer=setTimeout(()=>chat.stopAll(),12000);
  const prepare=async()=>({exe:process.execPath,env:process.env,cwd:root,prefixArgs:[__filename,'--simulate'],isolated:true});
  let id;
  async function turn(run){
    const seen=[],snapshots=[],rejected=[];
    const result=await chat.send(root,{run,id,text:run},prepare,event=>{
      if(event.type!=='permission')return;
      const {request,canRememberTool}=event;
      seen.push([request,canRememberTool]);
      snapshots.push(...chat.snapshot(root,run).requests.map(r=>[r.request,r.canRememberTool]));
      if(!canRememberTool){
        try{chat.answer(root,{run,request,allow:true,rememberTool:true});}
        catch(error){rejected.push([request,error.message]);}
      }
      const grant=run==='scope' && request==='first';
      chat.answer(root,{run,request,allow:grant,rememberTool:grant});
    });
    id ||= result.id;
    assert.equal(result.id,id);
    assert.equal(chat.snapshot(root,run),undefined);
    assert.deepEqual(snapshots,seen);
    const item=result.list.find(row=>row.id===id);
    assert.equal(item.fileApprovals,undefined);
    assert.equal(item.readTools,undefined);
    return {item,seen,rejected};
  }
  try{
    const first=await turn('scope');
    const blocked=['edit','write','shell','outside','similar','parent','hidden'];
    assert.deepEqual(first.seen,[['first',true],['search',true],['list',true],...blocked.map(key=>[key,false])]);
    assert.deepEqual(first.rejected.map(([key])=>key),blocked);
    for(const [,reason] of first.rejected)assert.match(reason,/разовое разрешение/);
    assert.equal(first.item.modelAccess,'ok');
    assert.equal(first.item.messages.filter(row=>row.status==='Разрешено до конца задачи').length,2);
    assert.equal(first.item.messages.at(-1).text,requests.map(([key],i)=>key+(i<2?'=allow':'=deny')).join(' '));
    const next=await turn('next');
    assert.deepEqual(next.seen,[['first',true]]);
    assert.equal(next.item.messages.at(-1).text,'first=deny');
    console.log('PASS explicit Read grant, automatic second Read, other tools and paths still prompt, grant expires on resume');

    const denied=await turn('refused');
    assert.equal(denied.item.modelAccess,'refused');
    const notice=denied.item.messages.at(-1);
    assert.equal(notice.role,'Система');
    assert.match(notice.text,/403.*подключение.*доступ аккаунта к модели/);
    assert.doesNotMatch(JSON.stringify(denied.item),/synthetic private detail/);
    const retry=await turn('retry');
    assert.equal(retry.item.modelAccess,'ok');
    assert.equal((await chat.history(root)).find(item=>item.id===id).modelAccess,'ok');
    console.log('PASS modelAccess ok → refused on 403 with a safe hint → ok after successful retry');
  }finally{
    clearTimeout(timer);
    chat.stopAll();
    if(path.dirname(root)===os.tmpdir() && path.basename(root).startsWith('rusich-permissions-'))
      await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  }
}
if(process.argv.includes('--simulate'))simulate();
else test().catch(error=>{console.error(error);process.exitCode=1;});
