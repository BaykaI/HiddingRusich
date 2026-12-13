// node test/spec195/contract-audit.cjs — isolated CLI response and publication checks.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const output=path.resolve(__dirname,process.argv.includes('--v21')?'../spec21':process.argv.includes('--v203')?'../spec203':process.argv.includes('--v202')?'../spec202':process.argv.includes('--v201')?'../spec201':process.argv.includes('--v20')?'../spec20':'../spec196');
const local=name=>require(path.join(root,name));

if(process.argv[2]==='--fixture'){
  process.stdin.once('data',data=>{
    const {request_id}=JSON.parse(data);
    const bad=process.argv[3]==='object';
    console.log(JSON.stringify(process.argv[3]==='null'?null:{
      type:'control_response',response:{request_id,subtype:'success',response:{models:bad?{}:[]}}
    }));
    process.stdin.destroy();
  });
}else if(process.argv[2]==='--usage'){
  const spec={exe:process.execPath,prefixArgs:[__filename,'--fixture',process.argv[3]]};
  local('account.cjs').usage(spec,false).then(()=>console.log('handled'),()=>console.log('rejected'));
}else{
  const log={};
  for(const sample of ['valid','null','object']){
    const child=spawnSync(process.execPath,[__filename,'--usage',sample,...process.argv.slice(2)],{encoding:'utf8',timeout:26000,windowsHide:true});
    if(child.error)throw child.error;
    log[sample]={status:child.status,message:child.stdout.trim()||child.stderr.split('\n').find(row=>row.startsWith('TypeError:'))};
  }
  assert.equal(log.valid.message,'handled');
  const d=local('design-results.cjs');
  log.kind=d.toolKind('UnpublishArtifact',{});
  log.control=d.toolKind('PublishArtifact',{});
  log.card=d.resultCard(root,'publish',{},{url:'https://claude.ai/chat/test'});
  assert.equal(log.control,'publish');
  console.log(JSON.stringify(log));
  fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(output,'contract.json'),JSON.stringify(log,null,2));
  assert.equal(log.null.status,0);
  assert.equal(log.null.message,'rejected');
  assert.equal(log.object.status,0);
  assert.equal(log.object.message,'handled');
  assert.equal(log.kind,'unpublish');
  assert.equal(log.card?.kind,'link');
  assert.notEqual(log.card.title,'Опубликованный результат');
  console.log('PASS malformed CLI responses handled, unpublish and chat links never treated as public results');
}
