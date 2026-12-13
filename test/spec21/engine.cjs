// node test/spec21/engine.cjs --source [--archive-dir=...]
// Offline installer fixtures. Optional directory contains a previously downloaded
// official GitHub release (code.json and codex.zst), never credentials or a profile.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,process.argv.includes('--source')?'../..':'../../win-x64/resources/app');
const engine=require(path.join(root,'codex-engine.cjs'));
const environment=require(path.join(root,'environment.cjs'));
const archiveDir=process.argv.find(arg=>arg.startsWith('--archive-dir='))?.slice(14);
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const zip=b=>require('node:zlib').zstdCompressSync(b);
const relay={cliUrl:'http://dock:fixture@127.0.0.1:8888'};
const name='codex-x86_64-unknown-linux-musl.zst';

// A non-runnable ELF fixture with one executable segment.
function fixture(){
  const elf=Buffer.alloc(128);
  Buffer.from('7f454c4602010100','hex').copy(elf);
  elf.writeUInt16LE(3,16);elf.writeUInt16LE(62,18);elf.writeUInt32LE(1,20);
  elf.writeBigUInt64LE(64n,32);elf.writeUInt16LE(64,52);elf.writeUInt16LE(56,54);elf.writeUInt16LE(1,56);
  elf.writeUInt32LE(1,64);elf.writeUInt32LE(5,68);elf.writeBigUInt64LE(128n,96);
  return elf;
}
async function run(){
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-engine-'));
  const original=environment.download;
  const target=engine.exe(data),old=fixture();
  let packed=zip(old),release,alter={},calls=0;
  try{
    environment.download=async(options,url,file,signal,limit,checksum,hosts)=>{
      calls++;
      assert.equal(options,relay);
      assert.ok(hosts.has(new URL(url).hostname));
      assert.ok(signal instanceof AbortSignal);
      if(url==='https://api.github.com/repos/openai/codex/releases/latest'){
        const asset={name,size:packed.length,digest:'sha256:'+sha(packed),
          browser_download_url:'https://github.com/openai/codex/releases/download/rust-v1.2.3/'+name,...alter};
        await fs.writeFile(file,JSON.stringify(release || {tag_name:'rust-v1.2.3',assets:[asset]}));
      }else{
        assert.ok(url.endsWith('/'+name));
        assert.equal(limit,packed.length);
        assert.equal(checksum,(release?.assets.find(a=>a.name===name)?.digest || 'sha256:'+sha(packed)).slice(7));
        await fs.writeFile(file,packed);
        return sha(packed);
      }
    };
    assert.equal(await engine.installed(data),false);
    await assert.rejects(engine.install({data,relay:{...relay,paused:true}}),/Amnezia/);
    await assert.rejects(engine.install({data,relay:{}}),/Amnezia/);
    await assert.rejects(engine.install({data,relay,signal:AbortSignal.abort()}),{name:'AbortError'});
    assert.equal(calls,0);
    const result=await engine.install({data,relay});
    assert.equal(result.version,'1.2.3');
    assert.equal(result.exe,target);
    assert.ok(await engine.installed(data));
    console.log('PASS verified Zstandard release via project relay, no requests without a tunnel');
    const unchanged=async()=>{
      assert.deepEqual(await fs.readFile(target),old);
      assert.deepEqual(await fs.readdir(path.dirname(target)),[path.basename(target)]);
    };
    for(const field of [{browser_download_url:'https://example.test/other'},{digest:'sha256:'+'1'.repeat(64)},{size:2**30}]){
      alter=field;await assert.rejects(engine.install({data,relay}));await unchanged();
    }
    alter={};
    const arm=fixture();arm.writeUInt16LE(183,18);
    for(const bytes of [Buffer.from('bad archive'),zip(arm),zip(old.subarray(0,121))]){
      packed=bytes;
      await assert.rejects(engine.install({data,relay}));
      await unchanged();
    }
    packed=zip(old);
    const abort=new AbortController();
    await assert.rejects(engine.install({data,relay,signal:abort.signal,progress:text=>{if(text.includes('Распаковываем'))abort.abort();}}),{name:'AbortError'});
    await unchanged();
    console.log('PASS wrong URL, digest, size, malformed archives, incorrect ELF, truncation and cancellation preserve existing installation');
    if(archiveDir){
      release=JSON.parse(await fs.readFile(path.join(archiveDir,'code.json')));
      packed=await fs.readFile(path.join(archiveDir,'codex.zst'));
      const result=await engine.install({data,relay});
      assert.equal('rust-v'+result.version,release.tag_name);
      assert.ok(await engine.installed(data));
      console.log('PASS official Linux Codex '+result.version+' digest, streaming extraction and atomic replacement');
    }
  }finally{
    environment.download=original;
    if(path.dirname(data)===os.tmpdir() && path.basename(data).startsWith('rusich-engine-'))
      await fs.rm(data,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
