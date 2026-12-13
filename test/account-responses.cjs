// node test/account-responses.cjs [--packaged] · local stream-json fixture only.
const assert=require('node:assert/strict');

function fixture(mode){
  if(process.argv.includes('auth')){
    console.log(JSON.stringify(mode==='null-auth'?null:{
      loggedIn:true,authMethod:'claude.ai',subscriptionType:'pro'
    }));
    return;
  }
  const input=require('node:readline').createInterface({input:process.stdin});
  input.on('line',line=>{
    const {type,request_id,request}=JSON.parse(line);
    assert.equal(type,'control_request');
    assert.ok(['initialize','get_usage'].includes(request.subtype));
    if(mode==='only-null'){
      console.log('null');
      input.close();process.stdin.destroy();
      return;
    }
    if(mode==='mixed')process.stdout.write('null\ninvalid JSON\n{"type":"control_response","response":null}\n');
    const broken={toString:null};
    let response;
    if(request.subtype==='initialize'){
      const models=mode==='wrong-models'?{}:[
        null,{value:42},{value:'sonnet',displayName:'Sonnet',supportedEffortLevels:['low',null,'medium','unknown']},
        {value:'opus',displayName:broken}
      ];
      response=mode==='empty'?{}:{models,account:{email:'fixture@example.test'}};
    }else{
      response=mode==='no-limits'?null:{subscription_type:broken,rate_limits:{
        five_hour:{utilization:12.5,resets_at:broken},seven_day:{utilization:100}
      }};
    }
    console.log(JSON.stringify({type:'control_response',response:{request_id,subtype:'success',response}}));
  });
}

async function check(){
  const {usage,readAccount}=require(process.argv.includes('--packaged')?'../win-x64/resources/app/account.cjs':'../account.cjs');
  const cli=mode=>({exe:process.execPath,prefixArgs:[__filename,'--fixture',mode]});
  await assert.rejects(readAccount(cli('null-auth')),/Неизвестный ответ Claude Code/);
  await assert.rejects(usage(cli('only-null'),false),/не вернула лимиты/);
  assert.deepEqual((await usage(cli('wrong-models'),false)).models,[]);
  const lost=await readAccount(cli('only-null'));
  assert.equal(lost.loggedIn,true);
  assert.match(lost.note,/не вернула лимиты/);
  const empty=await usage(cli('empty'),false);
  assert.deepEqual(empty.models,[]);
  const unavailable=await readAccount(cli('no-limits'));
  assert.match(unavailable.note,/не предоставил данные о лимитах/);
  assert.equal(unavailable.models.length,2);
  const partial=await readAccount(cli('wrong-models'));
  assert.deepEqual(partial.models,[]);
  assert.match(partial.note,/Не удалось прочитать список моделей/);
  assert.equal(partial.five.remaining,87.5);
  assert.equal(partial.week.remaining,0);
  const fresh=await readAccount(cli('mixed'));
  assert.equal(fresh.email,'fixture@example.test');
  assert.equal(fresh.plan,'pro');
  assert.deepEqual(fresh.models,[{value:'sonnet',name:'Sonnet',effort:['low','medium']},{value:'opus',name:'opus'}]);
  assert.deepEqual(fresh.five,{remaining:87.5,reset:null});
  assert.deepEqual(fresh.week,{remaining:0,reset:null});
  assert.equal(fresh.note,undefined);
  console.log('PASS malformed account and model responses, partial limits, noisy stream and clean refresh without restart');
}
if(process.argv[2]==='--fixture')fixture(process.argv[3]);
else check().catch(error=>{console.error(error);process.exitCode=1;});
