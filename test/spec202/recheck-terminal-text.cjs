// Replay the packaged text viewer with a delayed JSONL writer, without a live CLI.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../win-x64/resources/app/workspace-panel.js'),'utf8');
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
  const report={afterTenRefreshes:thread.text,reads};
  term.shown=null;term.stamp=null;
  await update(term);
  console.log('QA '+JSON.stringify({...report,afterReopening:thread.text}));
})().catch(err=>{console.error(err);process.exitCode=1;});
