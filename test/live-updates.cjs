const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const chat=require('../conversations.cjs'),design=require('../design-results.cjs');
const delay=require('node:timers/promises').setTimeout;
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==';
function simulate(){
  const emit=event=>console.log(JSON.stringify(event));
  let first,mode;
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const msg=JSON.parse(line);
    if(msg.type!=='user')return;
    if(!first){
      first=msg.uuid;mode=msg.message.content;
      const stream=event=>emit({type:'stream_event',event});
      stream({type:'message_start',message:{id:'m'}});
      stream({type:'content_block_start',index:0,content_block:{type:'thinking'}});
      stream({type:'content_block_start',index:1,content_block:{type:'tool_use',name:'Read',id:'r'}});
      stream({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:'{"file_path":"/project/note.md",'}});
      emit({type:'control_request',request_id:'r1',request:{subtype:'can_use_tool',tool_name:'Read',input:{file_path:'/project/note.md'}}});
      return;
    }
    const result=(result,ids)=>emit({type:'result',subtype:'success',result,user_message_uuids:ids});
    if(['vpn','crash','eof','refused'].includes(mode)){
      result('Первый ответ',[first]);
      emit({type:'user',uuid:msg.uuid,message:msg.message});
      emit({type:'assistant',message:{id:'b',content:[{type:'text',text:'Начало второго ответа'}]}});
      if(mode==='refused'){
        emit({type:'result',subtype:'error_during_execution',is_error:true,result:'API Error: 403 test fixture'});
      }else{
        process.exitCode=mode==='eof'?0:2;
        process.stdin.destroy();
      }
      return;
    }
    if(mode==='split')result('Первый ответ',[first]);
    emit({type:'assistant',message:{id:'second',content:[
      {type:'tool_use',id:'r',name:'Read',input:{file_path:'/project/note.md'}},
      {type:'tool_use',id:'a',name:'Artifact',input:{root:'/project/demo',file_path:'index.html'}},
      {type:'tool_use',id:'img',name:'mcp__test__chart',input:{}}
    ]}});
    emit({type:'user',message:{content:[
      {type:'tool_result',tool_use_id:'r',content:'note'},
      {type:'tool_result',tool_use_id:'a',content:'https://example.test/guide https://claude.ai/public/artifacts/one https://claude.ai/chat/two'},
      {type:'tool_result',tool_use_id:'img',content:[
        {type:'image',source:{type:'base64',media_type:'image/png',data:png}},
        {type:'image',source:{type:'base64',media_type:'image/svg+xml',data:png}}]}
    ]}});
    result('Ответ на уточнение',[first,msg.uuid]);
  });
}
async function test(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-turn-'));
  const timer=setTimeout(()=>chat.stopAll(),12000);
  try{
    assert.equal(design.toolKind('Artifact',{action:'delete'}),undefined);
    assert.equal(design.toolKind('Artifact',{}),'publish');
    for(const url of ['https://claude.ai.other.test/artifacts/a','https://claude.ai@other.test/abc','http://claude.ai/artifacts/id','https://example.test/'])assert.equal(design.publicationUrl(url),undefined);
    assert.equal(design.resultCard(dir,'publish',{root:'/project/../outside',file_path:'note.html'}),undefined);
    await fs.writeFile(path.join(dir,'note.md'),'OK');
    await fs.mkdir(path.join(dir,'demo'));
    await fs.writeFile(path.join(dir,'demo','index.html'),'hi');
    let resume;
    for(const run of ['split','merged','vpn','crash','eof','refused','retry']){
      const events=[];
      let interrupted=false;
      const done=chat.send(dir,{run,text:run,id:run==='retry'?resume:undefined,routeInterrupted:()=>interrupted},async()=>({exe:process.execPath,env:process.env,cwd:dir,prefixArgs:[__filename,'--simulate'],isolated:true}),e=>{
        events.push(e);
        if(run==='vpn' && e.type==='phase' && e.text==='Отвечает на уточнение')interrupted=true;
      });
      for(let i=0;i<120 && !events.find(e=>e.type==='permission');i++)await delay(30);
      const snap=chat.snapshot(dir,run);
      assert.equal(snap.requests[0].request,'r1');
      assert.ok(snap.item.messages.some(row=>row.text.includes('note.md')));
      assert.ok(events.some(e=>e.type==='phase'));
      chat.answer(dir,{run,request:'r1',allow:true});
      await chat.followUp(dir,{run,text:'уточнение'});
      const {id,list}=await done;
      const item=list.find(x=>x.id===id),rows=item.messages;
      const persisted=(await chat.history(dir)).find(x=>x.id===id);
      assert.equal(persisted.interrupted,item.interrupted);
      assert.equal(persisted.modelAccess,item.modelAccess);
      assert.equal(persisted.interruptionReason,item.interruptionReason);
      if(run==='refused'){
        assert.equal(item.modelAccess,'refused');
        assert.equal(item.interrupted,undefined);
        assert.match(rows.at(-1).text,/403/);
        continue;
      }
      if(['vpn','crash','eof'].includes(run)){
        assert.equal(item.interrupted,true);
        assert.equal(item.interruptionReason,run==='vpn'?'network':'incomplete');
        assert.equal(item.modelAccess,undefined);
        assert.deepEqual(rows.filter(x=>x.role==='Claude').map(x=>x.text),['Первый ответ','Начало второго ответа']);
        assert.equal(rows.filter(x=>x.role==='Вы').at(-1).delivery,'Ответ на уточнение не подтверждён');
        assert.equal(rows.at(-1).role,'Система');
        assert.match(rows.at(-1).text,run==='vpn'?/Amnezia/:/без подтверждения/);
        if(run==='vpn')resume=id;
        continue;
      }
      assert.equal(item.interrupted,undefined);
      assert.equal(item.interruptionReason,undefined);
      assert.equal(item.modelAccess,'ok');
      if(run==='retry'){
        assert.equal(id,resume);
        assert.equal(rows.at(-1).text,'Ответ на уточнение');
        continue;
      }
      assert.deepEqual(rows.filter(x=>x.role==='Вы').map(x=>x.text),[run,'уточнение']);
      assert.deepEqual(rows.filter(x=>x.role==='Claude').map(x=>x.text),[...(run==='split'?['Первый ответ']:[]),'Ответ на уточнение']);
      assert.ok(rows.some(x=>x.files?.[0]?.path==='note.md'));
      const card=rows.find(x=>x.artifact)?.artifact;
      assert.equal(card.path,'demo/index.html');
      assert.equal(card.url,'https://claude.ai/public/artifacts/one');
      const images=rows.find(x=>x.images)?.images;
      assert.equal(images.length,1);
      const image=await require('../project-files.cjs').preview(dir,dir,images[0]);
      assert.equal(image.url,'data:image/png;base64,'+png);
      assert.equal(chat.snapshot(dir,run),undefined);
    }
    console.log('PASS artifact root, URL selection, MCP image, Read, partial details, pending permission, split and merged follow-up');
    console.log('PASS follow-up keeps partial answer on tunnel loss, process crash and early EOF, confirms refusal, clears interruption on retry');
  }finally{clearTimeout(timer);chat.stopAll();if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('rusich-turn-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:5});}
}
if(process.argv.includes('--simulate'))simulate();
else test().catch(error=>{console.error(error);process.exitCode=1;});
