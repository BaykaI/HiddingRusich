const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const chat=require('../conversations.cjs');

async function until(check){
  for(let i=0;i<200;i++){
    if(await check())return;
    await delay(50);
  }
  throw Error('Timed out waiting for chat state');
}

async function test(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-parallel-'));
  const first=path.join(tmp,'first'),second=path.join(tmp,'second'),recovered=path.join(tmp,'recovered');
  const tasks=[];
  const block=Promise.withResolvers();
  function start(root,run,id){
    const events=[];
    const prepare=async (publish,chatInfo)=>{
      assert.equal(events[0].type,'started');
      assert.equal(events[0].id,chatInfo.id);
      assert.equal(events[0].title,chatInfo.title);
      if(run==='wait')await block.promise;
      if(run==='fail')throw Error('Сеть недоступна');
      return {exe:process.execPath,env:process.env,cwd:root,prefixArgs:[path.join(__dirname,'chat-cli.cjs')]};
    };
    const done=chat.send(root,{run,text:run,id},prepare,event=>events.push(event));
    tasks.push(done);
    return {events,done,get id(){return events[0]?.id;}};
  }
  try{
    const a=start(first,'a'),b=start(first,'b'),c=start(second,'a');
    await until(()=>[a,b,c].every(t=>t.events.some(e=>e.type==='permission')));
    assert.notEqual(a.id,b.id);
    for(const task of [a,b,c]){
      for(const event of task.events){
        assert.equal(event.id,task.id);
        assert.equal(event.run,task===b?'b':'a');
      }
    }
    await assert.rejects(start(first,'different',a.id).done,/в этом диалоге/);
    await assert.rejects(start(first,'a').done,/уже запущена/);
    await chat.rename(first,a.id,'Новая тема');
    await chat.configure(first,{run:'b',field:'effort',value:'high'});
    await until(async()=>{
      const current=await chat.history(first);
      return current.length===2 && current.every(item=>item.running && item.messages.some(m=>m.text==='Проверяю файл.')) &&
        current.find(t=>t.id===b.id).settings.effort==='high';
    });
    await fs.mkdir(recovered);
    await fs.copyFile(path.join(first,'conversations.json'),path.join(recovered,'conversations.json'));
    await Promise.all([chat.history(recovered),chat.history(recovered)]);
    for(const item of await chat.history(recovered)){
      assert.ok(item.interrupted && !item.running);
      assert.equal(item.messages.filter(m=>m.text.includes('Задача прервана')).length,1);
      assert.ok(item.messages.every(m=>m.status!=='Запрошено'));
    }
    chat.answer(first,{run:'a',request:'req1',allow:true,remember:true});
    chat.answer(first,{run:'b',request:'req1',allow:false});
    chat.stop(second,'a');
    await Promise.all([a.done,b.done,c.done]);
    const list=await chat.history(first),allowed=list.find(row=>row.id===a.id),denied=list.find(row=>row.id===b.id);
    assert.equal(allowed.title,'Новая тема');
    assert.equal(allowed.settings.effort,'');
    assert.deepEqual(allowed.fileApprovals,[['Edit','example.txt']]);
    assert.equal(allowed.messages.at(-1).text,'Правка применена.');
    assert.equal(denied.fileApprovals,undefined);
    assert.equal(denied.messages.at(-1).text,'Правка отклонена.');
    assert.equal((await chat.history(second))[0].messages.at(-1).text,'Задача остановлена.');
    assert.equal((await chat.history(first)).length,2);
    assert.ok(list.every(row=>!row.running && !row.interrupted));
    const follow=start(first,'follow',allowed.id);
    await follow.done;
    assert.ok(!follow.events.some(e=>e.type==='permission'));
    const failed=await start(second,'fail').done;
    assert.equal(failed.list[0].messages.at(-1).text,'Сеть недоступна');
    const waiting=start(first,'wait');
    await until(()=>waiting.id);
    chat.stop(first,'wait');
    block.resolve();
    assert.equal((await waiting.done).list[0].messages.at(-1).text,'Задача остановлена.');
    const eight=Array.from({length:8},(_,i)=>start(first,String(i)));
    await assert.rejects(start(second,'ninth').done,/до 8 задач/);
    await until(()=>eight.every(t=>t.events.some(e=>e.type==='permission')));
    chat.stopAll();
    await Promise.all(eight.map(t=>t.done));
    assert.equal((await chat.history(first)).filter(t=>t.messages.at(-1).text==='Задача остановлена.').length,9);
    console.log('PASS 8 concurrent chats, live settings, per-dialog decisions, stop and recovery');
  }finally{
    block.resolve();
    chat.stopAll();
    await Promise.allSettled(tasks);
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
