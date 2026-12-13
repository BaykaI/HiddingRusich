// node test/spec21/chat.cjs [--source] — isolated app-server fixture; no network.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const chat=require(path.join(root,'conversations.cjs'));
const files=require(path.join(root,'project-files.cjs'));
const {connect}=require(path.join(root,'codex-rpc.cjs'));
function pdf(text){
 const stream='BT /F1 14 Tf 10 60 Td ('+text+') Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 140] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
 let result='%PDF-1.4\n';const offsets=[];
 objects.forEach((v,i)=>{offsets.push(result.length);result+=(i+1)+' 0 obj\n'+v+'\nendobj\n';});
 const xref=result.length;
 result+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
 return Buffer.from(result);
}
async function run(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-chat21-'));
 const project=path.join(dir,'project'),history=path.join(dir,'history');
 const fixture=scenario=>({exe:process.execPath,env:process.env,cwd:project,isolated:true,provider:'codex',readOnly:scenario==='plan',
  browserTools:true,prefixArgs:[path.join(__dirname,'chat-server.cjs'),scenario]});
 try{
  await fs.mkdir(project);
  const control=new AbortController();
  await assert.rejects(connect({...fixture('rpc'),isolated:false}),/изолирован/);
  const client=await connect(fixture('rpc'),{signal:control.signal});
  assert.deepEqual(await Promise.all([client.request('left'),client.request('right')]),[1,2]);
  await assert.rejects(client.request('error'),{code:-32602});
  await assert.rejects(client.request('wait',{},30),/не ответил/);
  const pending=client.request('wait');
  control.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal((await client.closed).error.name,'AbortError');
  client.close();
  const closed=await connect(fixture('rpc'));
  await assert.rejects(closed.request('eof'),/Codex/);
  assert.ok((await closed.closed).error);
  console.log('PASS isolated Codex RPC, initialize, concurrent IDs, timeout, errors, abort and EOF');
  const attachments=[
   await files.storeBytes(history,'note.txt',Buffer.from('snapshot contents')),
   await files.storeBytes(history,'image.png',await fs.readFile(path.join(root,'rusich.png'))),
   await files.storeBytes(history,'text.pdf',pdf('PDF attachment'))
  ];
  const settings={model:'gpt-5.3-codex',effort:'high',mode:'default'};
  async function send(scenario,extra={}){
   const run=crypto.randomUUID(),events=[];
   let disposed=0,follow;
   const prepare=async(_shot,info)=>{
    assert.equal(info.provider,'codex');
    assert.equal(info.settings.mode,scenario==='plan'?'plan':'default');
    return {...fixture(scenario),dispose(){disposed++;}};
   };
   const timer=setTimeout(()=>chat.stop(history,run),10000);
   try{
    const reply=await chat.send(history,{provider:'codex',run,text:'request',project,settings,...extra},prepare,event=>{
     events.push(structuredClone(event));
     if(scenario==='steer' && event.type==='ready')follow=chat.followUp(history,{run,text:'question'});
     if(event.type==='permission'){
      const req=chat.snapshot(history,run).requests[0];
      assert.equal(req.request,event.request);
      assert.equal(req.canRemember,false);
      assert.equal(req.canRememberTool,false);
      if(scenario==='stop')return chat.stop(history,run);
      chat.answer(history,{run,request:event.request,allow:scenario==='approve' && event.tool!=='Bash'});
     }
    });
    if(follow)await follow;
    const row=reply.list.find(item=>item.id===reply.id);
    assert.equal(disposed,1);
    assert.equal(row.provider,'codex');
    assert.equal(row.session,undefined);
    assert.ok(row.codexThreadId,JSON.stringify(row.messages));
    assert.equal(row.running,undefined);
    assert.equal(chat.snapshot(history,run),undefined);
    assert.ok(!row.messages.some(m=>m.text.includes('ignored')));
    return {row,events};
   }finally{clearTimeout(timer);}
  }
  const {row,events}=await send('approve',{attachments});
  assert.equal(row.modelAccess,'ok',JSON.stringify(row.messages));
  assert.equal(row.messages.find(x=>x.role==='Codex').text,'Checking done');
  assert.equal(row.messages[0].attachments.at(-1).delivery,'pdfText');
  assert.equal(row.messages.find(x=>x.status==='Завершено').files[0].path,'example.txt');
  assert.equal(events.filter(x=>x.type==='permission').length,3);
  assert.ok(events.some(x=>x.rows?.some(m=>m.text==='Checking')));
  assert.ok(row.messages.some(m=>m.text.includes('Чтение вкладки')));
  const resumed=await send('resume',{id:row.id});
  assert.equal(resumed.row.modelAccess,'ok');
  assert.equal(resumed.row.codexThreadId,row.codexThreadId);
  assert.equal(resumed.row.messages.length,row.messages.length+2);
  const legacy=await chat.importTerminal(history,crypto.randomUUID(),[{role:'Вы',text:'CLI chat'}]);
  const before=await chat.history(history);
  for(const [id,provider] of [[row.id,undefined],[legacy.id,'codex'],[null,'unknown']]){
   await assert.rejects(chat.send(history,{id,provider,run:crypto.randomUUID(),text:'mixed'},()=>assert.fail(),()=>{}),/помощника|Выберите/);
  }
  const scan=await files.storeBytes(history,'scan.pdf',pdf(''));
  await assert.rejects(chat.send(history,{provider:'codex',text:'scan',attachments:[scan],run:'scan'},()=>assert.fail(),()=>{}),/Только путь/);
  await assert.rejects(chat.send(history,{provider:'codex',text:'auto',settings:{mode:'acceptEdits'},run:'auto'},()=>assert.fail(),()=>{}),/настройки/);
  assert.deepEqual(await chat.history(history),before);
  console.log('PASS streamed items, text, image, PDF and scan handling, branch resume, provider mismatch rejected without history changes');
  const denied=await send('deny');
  assert.ok(denied.row.messages.some(x=>x.status==='Отклонено'));
  const plan=await send('plan',{settings:{...settings,mode:'plan'}});
  assert.equal(plan.row.modelAccess,'ok');
  assert.equal(plan.events.filter(x=>x.type==='permission').length,0);
  const stopped=await send('stop');
  assert.equal(stopped.row.messages.at(-1).text,'Задача остановлена.');
  assert.equal(await fs.readFile(path.join(project,'interrupt.txt'),'utf8'),'received');
  const steered=await send('steer');
  assert.equal(steered.row.messages.find(x=>x.text==='question').delivery,'');
  assert.equal(steered.row.messages.at(-1).text,'steered');
  const failed=await send('failure');
  assert.equal(failed.row.modelAccess,'refused');
  const crashed=await send('crash');
  assert.ok(crashed.row.interrupted && crashed.row.messages.some(x=>x.text==='Checking'));
  console.log('PASS one-shot command, file and browser decisions, plan, interrupt, steer, refusal, partial answer on EOF');
 }finally{
  chat.stopAll();
  if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('rusich-chat21-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
