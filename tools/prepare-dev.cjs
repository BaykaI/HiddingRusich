// Prepare an unpacked Windows build from npm ci, without the publisher's key.
const fs=require('node:fs/promises');
const path=require('node:path');
const {prepare}=require('../build-release.cjs');
const {packages}=require('../package-lock.json');
const {productName}=require('../package.json');
const root=path.resolve(__dirname,'..');

async function main(){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('Use Node.js for Windows x64.');
  const target=path.join(root,'win-x64');
  if(await fs.stat(target).catch(()=>null))throw Error('win-x64 already exists. Use node build-release.cjs --prepare to refresh the application.');
  const dist=path.dirname(require('electron'));
  const stage=await fs.mkdtemp(path.join(root,'.prepare-win-'));
  try{
    await fs.cp(dist,stage,{recursive:true});
    const exe=path.join(stage,productName+'.exe');
    await fs.rename(path.join(stage,'electron.exe'),exe);
    const {rcedit}=await import('rcedit');
    await rcedit(exe,{icon:path.join(root,'rusich.ico')});
    const app=path.join(stage,'resources/app');
    await fs.mkdir(app,{recursive:true});
    // Copy nested packages at their locked paths. Skip optional binaries for other platforms.
    for(const [rel,pkg] of Object.entries(packages)){
      if(!rel.startsWith('node_modules/')||pkg.dev)continue;
      if(pkg.os&&!pkg.os.includes(process.platform)||pkg.cpu&&!pkg.cpu.includes(process.arch))continue;
      await fs.cp(path.join(root,rel),path.join(app,rel),{
        recursive:true,filter:file=>path.basename(file)!=='node_modules'
      });
    }
    await prepare(stage);
    await fs.rename(stage,target);
    console.log(path.join(target,path.basename(exe)));
  }finally{
    await fs.rm(stage,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
