// node test/spec21/identity.cjs [--source] [--binary=path/to/codex]
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const crypto=require('node:crypto');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const local=name=>require(path.join(root,name));
const engine=process.argv.find(arg=>arg.startsWith('--binary='))?.slice(9);
const account=local('codex-account.cjs'),rpc=local('codex-rpc.cjs');
async function run(){
 const {connect}=rpc;
 const original={type:'chatgptDeviceCode',loginId:'L',verificationUrl:'https://auth.openai.com/codex/device',userCode:'QA-0123'};
 try{
   for(const bad of [{verificationUrl:'https://auth.openai.com.example.test/codex/device'},{verificationUrl:'http://auth.openai.com/codex/device'},{userCode:'<bad>'},{loginId:null}]){
     let closed=false;
     rpc.connect=async()=>({request:async()=>({...original,...bad}),close(){closed=true;}});
     const login=new account.DeviceLogin('folder',()=>assert.fail('opened'),()=>assert.fail('prompt'));
     await assert.rejects(login.run({}),/не предоставил/);
     assert.ok(closed && !login.code);
   }
   assert.deepEqual(account.meters({rateLimits:{primary:{usedPercent:101},secondary:{usedPercent:-1}}}),[]);
   assert.deepEqual(account.meters({rateLimitsByLimitId:{codex:{primary:{usedPercent:47.5,windowDurationMins:15,resetsAt:1810000000}}}}),
     [{label:'15 мин',remaining:52.5,reset:1810000000000}]);
   let seen=0;
   rpc.connect=async()=>({request:async(method,params)=>{
     if(method==='account/read')return {account:{type:'chatgpt',email:'qa@example.test'}};
     if(method==='account/rateLimits/read')throw Error('offline');
     assert.equal(method,'model/list');seen++;
     if(!params.cursor)return {data:[{model:'hidden',hidden:true},{model:'visible'}],nextCursor:'two'};
     return {data:[{id:'another'}]};
   },close(){}});
   const info=await account.readAccount({});
   assert.ok(info.loggedIn && info.note.includes('лимиты'));
   assert.deepEqual(info.models.map(m=>m.value),['visible','another']);assert.equal(seen,2);
   console.log('PASS device prompt URL validation, malformed codes, quota boundaries, partial data and catalog paging');
 }finally{rpc.connect=connect;}
 if(!engine)return;
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-id21-'));
 const server=net.createServer(socket=>{socket.on('error',()=>{});socket.destroy();});
 const isolation=local('isolation.cjs');
 try{
   await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
   const opts={provider:'codex',id:crypto.randomBytes(32).toString('hex'),folder,temporaryHome:true,
    relay:{port:server.address().port,secret:'mock'},isCurrent:()=>true,engine:path.resolve(engine),mode:'account'};
   const cli=async args=>{
     const spec=await isolation.session(opts);
     try{
       const {stdout}=await execute(spec.exe,[...spec.prefixArgs,...args],{env:spec.env,cwd:spec.cwd,windowsHide:true,timeout:25000});
       return stdout;
     }finally{spec.dispose();}
   };
   const version=await cli(['--version']);
   assert.match(version,/\bcodex(?:-cli)?\s+(\d+\.\d+\.\d+)\b/i);
   const usage=await cli(['--no-daemon','--ask-for-approval','on-request','--sandbox','read-only','--model','gpt-test','-c','model_reasoning_effort="high"','fork','--help']);
   assert.match(usage,/SESSION_ID|THREAD_ID/i);
   const spec=await isolation.session(opts);
   try{assert.deepEqual(await account.readAccount(spec),{loggedIn:false,models:[]});}finally{spec.dispose();}
   console.log('PASS official CLI version, terminal fork options and isolated signed-out account via production RPC');
 }finally{
   server.close();isolation.endSessions();
   if(path.dirname(folder)===os.tmpdir() && path.basename(folder).startsWith('rusich-id21-'))
    await fs.rm(folder,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
