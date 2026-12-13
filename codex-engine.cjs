// Official single-file Linux x64 build. No package scripts, installer or Windows CLI.
const fs=require('node:fs/promises');
const {createReadStream,createWriteStream}=require('node:fs');
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');
const {createZstdDecompress,constants}=require('node:zlib');
const path=require('node:path');

const latest='https://api.github.com/repos/openai/codex/releases/latest';
const hosts=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com']);
const archiveName='codex-x86_64-unknown-linux-musl.zst';
const archiveLimit=256*1024**2,binaryLimit=768*1024**2;
const exe=data=>path.join(data,'tools','isolated-linux-x64','codex','codex');

function selectAsset(info){
  const version=/^rust-v(\d{1,5}\.\d{1,5}\.\d{1,5})$/.exec(info?.tag_name)?.[1];
  const asset=Array.isArray(info?.assets) && info.assets.find(a=>a?.name===archiveName);
  const digest=/^sha256:([a-f0-9]{64})$/.exec(asset?.digest)?.[1];
  const url='https://github.com/openai/codex/releases/download/'+info?.tag_name+'/'+archiveName;
  if(!version || info.draft || info.prerelease || !digest || asset.browser_download_url!==url ||
     !Number.isSafeInteger(asset.size) || asset.size<=0 || asset.size>archiveLimit)
    throw Error('В релизе OpenAI нет проверяемой сборки Codex для Linux x64.');
  return {version,url,digest,size:asset.size};
}

async function validExecutable(file){
  const stat=await fs.lstat(file);
  if(!stat.isFile() || stat.nlink!==1 || stat.size<64 || stat.size>binaryLimit)return false;
  const fd=await fs.open(file,'r');
  try{
    // ELF64 little-endian, x86-64 executable or position-independent executable.
    const h=Buffer.alloc(64);
    if((await fd.read(h,0,h.length,0)).bytesRead!==64 || h.readUInt32LE(0)!==0x464c457f ||
       h[4]!==2 || h[5]!==1 || h[6]!==1 || ![2,3].includes(h.readUInt16LE(16)) ||
       h.readUInt16LE(18)!==62 || h.readUInt32LE(20)!==1 || h.readUInt16LE(52)!==64)return false;
    const start=Number(h.readBigUInt64LE(32)),count=h.readUInt16LE(56);
    const sections=Number(h.readBigUInt64LE(40))+h.readUInt16LE(58)*h.readUInt16LE(60);
    if(start<64 || !count || count>1024 || h.readUInt16LE(54)!==56 || start+56*count>stat.size || sections>stat.size)return false;
    const table=Buffer.alloc(56*count);
    if((await fd.read(table,0,table.length,start)).bytesRead!==table.length)return false;
    let executable=false;
    for(let i=0;i<table.length;i+=56){
      const size=Number(table.readBigUInt64LE(i+32));
      if(Number(table.readBigUInt64LE(i+8))+size>stat.size)return false;
      if(table.readUInt32LE(i)===1 && size && (table.readUInt32LE(i+4)&1))executable=true;
    }
    return executable;
  }finally{await fd.close();}
}
async function installed(data){
  return validExecutable(exe(data)).catch(()=>false);
}

async function install({data,relay,signal,progress=()=>{}}){
  let proxy;
  try{proxy=new URL(relay?.cliUrl);}catch{}
  if(relay?.paused || proxy?.protocol!=='http:' || proxy.hostname!=='127.0.0.1' || !proxy.port ||
    proxy.username!=='dock' || !proxy.password)throw Error('Для загрузки Codex подключите Amnezia.');
  const cancel=AbortSignal.any([signal,relay.signal].filter(Boolean));
  cancel.throwIfAborted();
  const {download}=require('./environment.cjs');
  const target=exe(data),dir=path.dirname(target);
  await fs.mkdir(dir,{recursive:true});
  const staging=await fs.mkdtemp(path.join(dir,'.install-'));
  try{
    const manifest=path.join(staging,'release.json'),archive=path.join(staging,'codex.zst'),candidate=path.join(staging,'codex');
    progress('Проверяем официальный релиз OpenAI Codex…');
    await download(relay,latest,manifest,cancel,4*1024**2,null,new Set(['api.github.com']));
    const {version,url,digest,size}=selectAsset(JSON.parse(await fs.readFile(manifest,'utf8')));
    progress('Загружаем Codex '+version+' через Amnezia…');
    const checksum=await download(relay,url,archive,cancel,size,digest,hosts);
    if(checksum!==digest || (await fs.stat(archive)).size!==size)throw Error('Проверка загрузки Codex не пройдена.');
    cancel.throwIfAborted();
    progress('Распаковываем и проверяем Codex для Linux x64…');
    // A .zst asset is one stream. Write it to a fixed path and cap both window and output size.
    let bytes=0;
    const meter=new Transform({transform(chunk,_,done){
      bytes+=chunk.length;
      if(bytes>binaryLimit)return done(Error('Превышен размер файла Codex.'));
      done(null,chunk);
    }});
    const unpack=createZstdDecompress({params:{[constants.ZSTD_d_windowLogMax]:27}});
    await pipeline(createReadStream(archive),unpack,meter,createWriteStream(candidate,{flags:'wx',mode:0o700}),{signal:cancel});
    if(!await validExecutable(candidate))throw Error('Полученный файл Codex не подходит для Linux x64.');
    cancel.throwIfAborted();
    await fs.rename(candidate,target);
    return {version,exe:target};
  }finally{
    if(path.dirname(staging)===dir && path.basename(staging).startsWith('.install-'))
      await fs.rm(staging,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
  }
}
module.exports={exe,installed,install};
