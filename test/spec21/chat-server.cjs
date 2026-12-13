// A deterministic app-server peer for chat.cjs. It does not execute tools.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const scenario=process.argv[2];
assert.equal(process.argv[3],'app-server');
const send=m=>console.log(JSON.stringify(m));
const threadId='01932b25-e6dc-7a95-85c3-c467700df7f0',turnId='turn-1';
const emit=(method,p)=>send({method,params:{threadId,turnId,...p}});
const reply=(id,result={})=>send({id,result});
const permission=(id,method,p)=>send({id,method,params:{threadId,turnId,...p}});
const finish=(status='completed',error)=>emit('turn/completed',{turn:{id:turnId,status,error}});
const change={type:'fileChange',id:'change',changes:[{path:'/project/example.txt',kind:{type:'update'},diff:'-before\n+after'}]};
let ready=false,waiting;
function handle({method,params:p,id,result}){
 if(method==='initialize'){
  assert.equal(p.clientInfo.name,'rusich');
  assert.ok(p.clientInfo.version);
  return reply(id,{userAgent:'test'});
 }
 if(method==='initialized'){ready=true;return;}
 assert.ok(ready);
 if(method==='wait')return;
 if(method==='left'){waiting=id;return;}
 if(method==='right'){reply(id,2);reply(waiting,1);return;}
 if(method==='error'){send({id,error:{code:-32602,message:'invalid params'}});return;}
 if(method==='eof'){process.exit(0);}
 if(method==='thread/start' || method==='thread/resume'){
  assert.equal(p.cwd,'/project');
  assert.equal(p.sandbox,'read-only');
  assert.equal(p.approvalPolicy,scenario==='plan'?'never':'on-request');
  assert.equal(p.approvalsReviewer,'user');
  assert.equal(p.model,'gpt-5.3-codex');
  if(scenario==='resume'){
   assert.equal(method,'thread/resume');
   assert.equal(p.threadId,threadId);
  }else assert.equal(method,'thread/start');
  reply(id,{thread:{id:threadId}});
  return;
 }
 if(method==='turn/start'){
  assert.equal(p.threadId,threadId);
  assert.equal(p.effort,'high');
  if(scenario==='plan')assert.deepEqual(p.sandboxPolicy,{type:'externalSandbox',networkAccess:'restricted'});
  else assert.equal(p.sandboxPolicy,undefined);
  if(scenario==='approve'){
   assert.ok(p.input.some(x=>x.type==='image' && x.url.startsWith('data:image/png;base64,')));
   assert.ok(p.input.some(x=>x.type==='text' && x.text.includes('snapshot contents')));
   assert.ok(p.input.some(x=>x.type==='text' && x.text.includes('PDF attachment')));
  }
  const turn={id:turnId,status:'inProgress'};
  reply(id,{turn});emit('turn/started',{turn});
  emit('item/agentMessage/delta',{itemId:'msg',delta:'ignored',threadId:'unrelated'});
  emit('item/agentMessage/delta',{itemId:'msg',delta:'ignored',turnId:'another'});
  emit('item/agentMessage/delta',{itemId:'msg',delta:'Checking'});
  if(scenario==='failure')return finish('failed',{message:'403 request refused'});
  if(scenario==='crash')return process.exit(0);
  if(scenario==='resume')return finish();
  if(scenario==='steer')return;
  emit('item/started',{item:change});
  return permission(42,'item/fileChange/requestApproval',{itemId:change.id});
 }
 if(method==='turn/interrupt'){
  assert.deepEqual(p,{threadId,turnId});
  fs.writeFileSync('interrupt.txt','received');
  reply(id);finish('interrupted');return;
 }
 if(method==='turn/steer'){
  assert.equal(p.expectedTurnId,turnId);
  assert.equal(p.input[0].text,'question');
  reply(id,{turnId});
  emit('item/agentMessage/delta',{itemId:'msg2',delta:'steered'});
  return finish();
 }
 if(!method && id===42){
  assert.equal(result.decision,scenario==='approve'?'accept':'decline');
  emit('item/completed',{item:{...change,status:result.decision==='accept'?'completed':'declined'}});
  emit('item/started',{item:{id:'cmd',type:'commandExecution',command:'cat example.txt',cwd:'/project'}});
  return permission('cmd','item/commandExecution/requestApproval',{itemId:'cmd'});
 }
 if(!method && id==='cmd'){
  assert.equal(result.decision,'decline');
  emit('item/completed',{item:{id:'cmd',type:'commandExecution',command:'cat example.txt',status:'declined'}});
  return permission('permissions','item/permissions/requestApproval',{permissions:{network:{enabled:true}}});
 }
 if(!method && id==='permissions'){
  assert.deepEqual(result.permissions,{});
  return permission('browser','mcpServer/elicitation/request',{serverName:'rusich_browser',message:'Read the tab?',mode:'form',requestedSchema:{}});
 }
 if(!method && id==='browser'){
  assert.equal(result.action,scenario==='approve'?'accept':'decline');
  if(result.action==='accept'){
   const item={id:'mcp',type:'mcpToolCall',server:'rusich_browser',tool:'read_tab',arguments:{}};
   emit('item/started',{item});
   emit('item/completed',{item:{...item,status:'completed',result:{content:[]}}});
  }
  emit('item/agentMessage/delta',{itemId:'msg',delta:' done'});
  emit('item/completed',{item:{id:'msg',type:'agentMessage',text:'Checking done'}});
  return finish();
 }
 throw Error('Unexpected request '+method);
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>handle(JSON.parse(line)));
