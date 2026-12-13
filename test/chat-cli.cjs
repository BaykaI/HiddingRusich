const fs=require('node:fs');
const readline=require('node:readline');
const assert=require('node:assert/strict');
const emit=m=>process.stdout.write(JSON.stringify(m)+'\n');
const session='2df97d1c-f844-4cf4-8e62-e53387bae539';
const input={file_path:'example.txt',old_string:'старое',new_string:'новое'};
function result(text){
  emit({type:'result',subtype:'success',result:text,session_id:session});
}
let prompt,followUpId;
readline.createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  if(m.type==='user'){
    if(m.message.content==='Уточняю'){
      followUpId=m.uuid;
      emit({...m,isReplay:true});
      return;
    }
    prompt=m.message.content;
    assert.ok(process.argv.includes('--include-partial-messages'));
    assert.equal(process.argv[process.argv.indexOf('--permission-prompt-tool')+1],'stdio');
    if(Array.isArray(prompt)){
      assert.ok(prompt.some(b=>b.type==='text' && b.text==='новое'));
      assert.ok(prompt.some(b=>b.type==='image' && b.source.media_type==='image/png'));
      assert.ok(prompt.some(b=>b.type==='document' && b.source.media_type==='application/pdf'));
      fs.writeFileSync('report.html','<h1>Результат проверки</h1><script>window.unwanted=true</script>');
      result('Готов файл `report.html`.');return;
    }
    if(prompt==='формат'){
      result(['## Итоги','','| Файл | Статус |','| --- | --- |','| Отчёт | **Готов** |','','\u0060\u0060\u0060js','const n = 7;','\u0060\u0060\u0060','','[Макет](report.html) [Страница](https://example.com) [Ссылка](javascript:alert(1))','','<img src=x onerror=alert(1)>'].join('\n'));return;
    }
    if(prompt==='публикация'){
      const file='Летний план.dc.html';
      fs.writeFileSync(file,'<h1>План на июль</h1><script>window.unwanted=true</script>');
      emit({type:'assistant',message:{id:'publication',content:[{
        type:'tool_use',id:'publish-1',name:'Artifact.publish',
        input:{title:'Календарь событий',file_path:'/project/'+file}
      }]}});
      emit({type:'user',message:{content:[{
        type:'tool_result',tool_use_id:'publish-1',content:[{type:'text',text:'{"url":"https://claude.ai/public/artifacts/plan"}'}]
      }]}});
      // Hold the turn open so the UI must display the artifact before the final reply.
      emit({type:'control_request',request_id:'follow-up',request:{subtype:'can_use_tool',tool_name:'Edit',input}});
      return;
    }
    if(prompt==='продолжить'){
      for(const [flag,value] of [['--model','sonnet'],['--effort','high'],['--permission-mode','plan']])assert.equal(process.argv[process.argv.indexOf(flag)+1],value);
      assert.equal(process.argv[process.argv.indexOf('--resume')+1],session);
      result('Продолжение сессии.');return;
    }
    emit({type:'system',subtype:'init',session_id:session});
    emit({type:'stream_event',event:{type:'message_start',message:{id:'m1'}}});
    emit({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text',text:''}}});
    emit({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Проверяю файл.'}}});
    emit({type:'assistant',message:{id:'m1',content:[{type:'text',text:'Проверяю файл.'}]}});
    emit({type:'assistant',message:{id:'m2',content:[{type:'tool_use',id:'op1',name:'Edit',input}]}});
    emit({type:'control_request',request_id:'req1',request:{subtype:'can_use_tool',tool_name:'Edit',input}});
  }else if(m.type==='control_response'){
    if(prompt==='публикация'){
      assert.equal(m.response.request_id,'follow-up');
      assert.equal(m.response.response.behavior,'deny');
      result('План опубликован.');return;
    }
    assert.equal(m.response.request_id,'req1');
    if(followUpId){
      emit({type:'result',subtype:'success',result:'Проверка',user_message_uuids:[]});
      emit({type:'result',subtype:'success',result:'Правка отклонена.',user_message_uuids:[followUpId]});
      return;
    }
    const allowed=m.response.response.behavior==='allow';
    if(allowed){assert.deepEqual(m.response.response.updatedInput,input);fs.writeFileSync(input.file_path,input.new_string);}
    emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'op1',is_error:!allowed}]}});
    result(allowed?'Правка применена.':'Правка отклонена.');
  }else if(m.type==='control_request'){
    if(m.request.subtype!=='interrupt'){
      assert.ok(['set_model','set_permission_mode','apply_flag_settings'].includes(m.request.subtype));
      emit({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{}}});return;
    }
    assert.equal(m.request.subtype,'interrupt');
    if(prompt!=='принудительно')result('Interrupted');
  }
});
