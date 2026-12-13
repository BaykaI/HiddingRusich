const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DiagnosticLog}=require('../diagnostic-log.cjs');

async function test(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-log-'));
  const file=path.join(dir,'diagnostics.json');
  const secret='fixture-secret';
  const privateText='C:\\users\\private\\notes.txt 192.0.2.41 https://example.test/?token='+secret;
  const safe=rows=>assert.doesNotMatch(JSON.stringify(rows),/fixture-secret|192\.0\.2\.41|private|example\.test|notes\.txt/);
  try{
    const log=new DiagnosticLog(dir);
    await log.load();
    for(const action of ['terminal-input','terminal-size','status','region','account',secret])log.record(action,'ok');
    log.record('send',privateText);
    assert.deepEqual(log.events,[]);
    log.record('login-tunnel-lost','adapter-lost');
    log.record('login-reconnect','verified');
    log.record('tunnel-lost','proxy-lost');
    log.record('tunnel-restored','verified');
    for(const [code,category] of [['ECONNRESET','network'],['ENOSPC','storage'],['ETIMEDOUT','timeout'],
      ['EPERM','access'],['ABORT_ERR','cancelled'],[privateText,'unknown']]){
      log.record('send','error',Object.assign(Error(privateText),{code,path:privateText}));
      assert.equal(log.events.at(-1).category,category);
    }
    log.record('account','error',Object.assign(Error(privateText),{statusCode:401}));
    log.record('environment-prepare','error',Error('WSL '+privateText));
    assert.deepEqual(log.events.slice(-2).map(row=>row.category),['auth','environment']);
    const copy=log.events;
    copy[0].action=secret;
    assert.equal(await log.flush(),true);
    safe(log.events);
    const disk=JSON.parse(await fs.readFile(file,'utf8'));
    assert.deepEqual(disk,log.events);
    assert.ok(disk.every(row=>new Date(row.time).toISOString()===row.time));

    // Merge events received during startup and scrub old unexpected fields.
    const row=disk.at(-1);
    await fs.writeFile(file,JSON.stringify([{...row,category:secret,stack:privateText},
      {...row,time:privateText},{...row,action:secret},{...row,outcome:secret},null]));
    const next=new DiagnosticLog(dir);
    const started=next.load();
    next.record('project','ok');
    await started;
    assert.equal(await next.flush(),true);
    assert.deepEqual(next.events.map(event=>event.action),['environment-prepare','project']);
    assert.equal(next.events[0].category,'unknown');
    safe(next.events);
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),next.events);
    for(let i=0;i<200;i++){
      next.record(i===50?'login':'send','ok');
      if(i%20===0)await new Promise(resolve=>setImmediate(resolve));
    }
    assert.equal(await next.flush(),true);
    const restored=new DiagnosticLog(dir);
    await restored.load();
    assert.equal(restored.events.length,150);
    assert.equal(restored.events[0].action,'login');
    assert.deepEqual(restored.events,next.events);
    assert.deepEqual(await fs.readdir(dir),['diagnostics.json']);
    for(const broken of ['{"truncated":','x'.repeat(65537)]){
      await fs.writeFile(file,broken);
      const damaged=new DiagnosticLog(dir);
      await damaged.load();
      assert.deepEqual(damaged.events,[]);
      assert.equal(await damaged.flush(),true);
      assert.equal(await fs.readFile(file,'utf8'),'[]');
    }
    const unavailable=new DiagnosticLog(file);
    unavailable.record('network','ok');
    assert.equal(await unavailable.flush(),false);
    assert.equal(unavailable.events[0].action,'network');
    console.log('PASS diagnostic log allowlist, private error categories, sanitized restart, atomic rotation, damaged or inaccessible storage');
  }finally{
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('rusich-log-'))
      await fs.rm(dir,{recursive:true,force:true});
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
