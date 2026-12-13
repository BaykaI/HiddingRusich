// node test/terminal-import-stop.cjs [--packaged] — local fixture, no real Claude or network.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {setImmediate:nextTurn}=require('node:timers/promises');
const base=path.join(__dirname,'..',process.argv.includes('--packaged')?'win-x64/resources/app':'');
const chat=require(path.join(base,'conversations.cjs'));
const session=randomUUID();
const terminal=[{role:'Вы',text:'Запрос в терминале'}];
const cli=String.raw`
  const assert=require('node:assert/strict');
  const args=process.argv;
  assert.ok(args.includes('--fork-session'));
  assert.equal(args[args.indexOf('--resume')+1],args[1]);
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    assert.equal(JSON.parse(line).type,'user');
    console.log(JSON.stringify({type:'result',subtype:'success',result:'Ответ в ветке',session_id:require('node:crypto').randomUUID()}));
  });
`;
const fixture=root=>({exe:process.execPath,env:process.env,cwd:root,prefixArgs:['-e',cli,'--',session],isolated:true});

async function imports(root){
  const first=await chat.importTerminal(root,session,terminal);
  await chat.rename(root,first.id,'Мой диалог');
  const initial=[...terminal,{role:'Claude',text:'Ответ в терминале'}];
  const clean=await chat.importTerminal(root,session,initial);
  assert.equal(clean.id,first.id);
  assert.equal(clean.list[0].title,'Мой диалог');
  assert.deepEqual(clean.list[0].messages,initial);

  const failed=await chat.send(root,{run:'offline',id:first.id,text:'Запрос из чата'},async()=>{throw Error('Нет соединения');},()=>{});
  assert.equal(failed.list[0].forkNext,true);
  assert.deepEqual(failed.list[0].messages.slice(-2).map(row=>row.text),['Запрос из чата','Нет соединения']);
  // An import from 0.20.1 lacks the count of messages from the terminal.
  delete failed.list[0].terminalCount;
  await fs.writeFile(path.join(root,'conversations.json'),JSON.stringify(failed.list));
  assert.equal((await chat.importTerminal(root,session,initial)).id,first.id);
  const extended=[...initial,{role:'Claude',text:'Следующее сообщение'}];
  const afterFailure=await chat.importTerminal(root,session,extended);
  assert.notEqual(afterFailure.id,first.id);
  assert.deepEqual(afterFailure.list[0].messages,extended);
  assert.deepEqual(afterFailure.list[1].messages,failed.list[0].messages);
  assert.equal(afterFailure.list[1].title,'Мой диалог');
  assert.equal(afterFailure.list.length,2);

  const fork=await chat.send(root,{run:'fork',id:afterFailure.id,text:'Продолжить'},async()=>fixture(root),()=>{});
  assert.equal(fork.list[0].messages.at(-1).text,'Ответ в ветке');
  assert.notEqual(fork.list[0].session,session);
  assert.ok(!fork.list[0].forkNext);
  assert.equal((await chat.importTerminal(root,session,extended)).id,fork.id);
  const latest=[...extended,{role:'Claude',text:'После ветвления'}];
  const [fresh,again]=await Promise.all([chat.importTerminal(root,session,latest),chat.importTerminal(root,session,latest)]);
  assert.notEqual(fresh.id,fork.id);
  assert.equal(fresh.id,again.id);
  const saved=await chat.history(root);
  assert.equal(saved.length,3);
  assert.deepEqual(saved[0].messages,latest);
  assert.deepEqual(saved[1].messages,fork.list[0].messages);
  assert.deepEqual(saved[2].messages,failed.list[0].messages);
  assert.equal(saved[0].session,session);
  assert.equal(saved[0].forkNext,true);
}

async function stopPreparing(root,rejection){
  const run=randomUUID();
  const waiting=Promise.withResolvers(),pending=Promise.withResolvers();
  let disposed=0;
  const events=[];
  const request=chat.send(root,{run,text:'Остановить',routeInterrupted:()=>true},async (publish,info,signal)=>{
    waiting.resolve(signal);
    return pending.promise;
  },event=>events.push(event.type));
  const signal=await waiting.promise;
  chat.stop(root,run);
  chat.stop(root,run);
  assert.ok(signal.aborted);
  let timer,result;
  try{
    result=await Promise.race([request,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Стоп ждёт окончания подготовки')),1500);
    })]);
  }finally{clearTimeout(timer);}
  assert.equal(chat.snapshot(root,run),undefined);
  assert.equal(result.list[0].running,undefined);
  assert.ok(!result.list[0].interrupted);
  assert.deepEqual(result.list[0].messages.map(row=>row.text),['Остановить','Задача остановлена.']);
  const before=events.slice();
  if(rejection)pending.reject(Error('Поздний отказ'));
  else pending.resolve({...fixture(root),dispose(){disposed++;}});
  await nextTurn();
  assert.equal(disposed,rejection?0:1);
  assert.deepEqual(events,before);
  assert.ok(!events.includes('ready'));
  assert.deepEqual((await chat.history(root))[0].messages,result.list[0].messages);
}

async function stopTransport(){
  const isolation=require(path.join(base,'isolation.cjs'));
  await assert.rejects(isolation.session({signal:AbortSignal.abort()}),{name:'AbortError'});
  // The fake WSL process stays silent. The startup promise must reject on
  // abort, and the transport must send EOF to close this process only.
  const cp=require('node:child_process');
  const {PassThrough}=require('node:stream');
  const proc=new (require('node:events').EventEmitter)();
  Object.assign(proc,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const spawn=cp.spawn;
  let transport;
  try{
    cp.spawn=()=>proc;
    ({transport}=require(path.join(base,'transport.cjs')));
  }finally{cp.spawn=spawn;}
  const controller=new AbortController();
  let closed=0;
  const starting=transport('fixture','fixture',0,'fixture',()=>closed++,controller.signal);
  controller.abort();
  await assert.rejects(starting,{name:'AbortError'});
  assert.equal(proc.stdin.writableEnded,true);
  proc.stdout.end();
  proc.emit('close');
  assert.equal(closed,1);
}

(async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-chat-import-'));
  try{
    await imports(root);
    await stopPreparing(root,false);
    await stopPreparing(root,true);
    await stopTransport();
    console.log('PASS reimport before and after a fork, failed local request, legacy history, concurrent duplicate import, immediate stop, late disposal/rejection and abort of WSL setup');
  }finally{
    chat.stopAll();
    if(path.dirname(root)===os.tmpdir() && path.basename(root).startsWith('rusich-chat-import-'))await fs.rm(root,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
