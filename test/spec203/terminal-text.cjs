// node test/spec203/terminal-text.cjs [--source] — local viewer, delayed transcript, no WSL.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../..',process.argv.includes('--source')?'':'win-x64/resources/app','workspace-panel.js'),'utf8');
const read=source.slice(source.indexOf('  async function read(term){'),source.indexOf('  setInterval(()=>{if(session && dialog.open && session.reading)'));
const term={folder:'test',reading:true,revision:1,session:'fixture'};
const thread={replaceChildren(...out){this.text=out.join(' ');},scrollHeight:10,clientHeight:10,scrollTop:0};
let reads=0,revision='1';
const context={dialog:{open:true},state:{project:'test'},session:term,thread,rowNode:row=>row.text,window:{
  async dock(_,input){
    reads++;
    if(revision===input.revision)return {revision};
    return {revision,messages:[{text:revision==='1'?'question':'question and answer'}]};
  }
}};
const update=vm.runInNewContext(read+';read',context);
(async()=>{
  await update(term);
  term.revision++;
  await update(term);
  revision='2';
  for(let i=0;i<10;i++)await update(term);
  assert.equal(thread.text,'question and answer');
  assert.ok(reads>2 && reads<=5,'follow-up checks must be bounded');
  const idleReads=reads;
  for(let i=0;i<20;i++)await update(term);
  assert.equal(reads,idleReads,'idle console kept polling');
  term.revision++;
  await update(term);
  await update(term);
  revision='3';
  await update(term);
  assert.equal(term.stamp,'3','late log update after more than one poll');
  const activeReads=reads;
  context.dialog.open=false;
  await update(term);
  assert.equal(reads,activeReads);
  context.dialog.open=true;
  term.shown=null;term.stamp=null;
  await update(term);
  assert.equal(thread.text,'question and answer');
  assert.equal(reads,activeReads+1);
  console.log('PASS delayed terminal transcript, bounded idle reads, hidden dialog and reopening');
})().catch(err=>{console.error(err);process.exitCode=1;});
