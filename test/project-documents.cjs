const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const execute=require('node:util').promisify(require('node:child_process').execFile);
const files=require('../project-files.cjs');

async function native(args,input){
  const task=execute(path.join(__dirname,'..','native','host.exe'),args,{windowsHide:true,timeout:10000});
  task.child.stdin.on('error',()=>{});
  task.child.stdin.end(input);
  return task;
}
async function test(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-docs-'));
  const folder=path.join(tmp,'Проект'),sub=path.join(folder,'Материалы');
  const rel='Материалы/Письмо с пробелами.txt';
  const target=path.join(folder,rel);
  const create=(name,content,dir='Материалы')=>files.createEntry(folder,{name,content,kind:'file',dir});
  const current=()=>true;
  const observed=[];
  // Every positive path uses a test double. Tests never invoke shell.openPath.
  const open=async file=>{observed.push(file);return '';};
  const forbidden=()=>{throw Error('Unexpected request for confirmation');};
  try{
    await fs.mkdir(folder);
    await files.createEntry(folder,{kind:'folder',name:'Материалы'});
    await create('пустой.md');
    assert.equal((await fs.stat(path.join(sub,'пустой.md'))).size,0);
    const body='Первая строка\r\nВторая строка\n%Тест% 🚀 '.repeat(3000);
    const item=await create(path.basename(rel),body);
    assert.equal(item.path,rel);
    assert.equal(await fs.readFile(target,'utf8'),body);
    await assert.rejects(create(item.name,'замена'),/уже занято/);
    await assert.rejects(create('nul.txt','bad'));
    await assert.rejects(create('bad.txt','a\0b'));
    await assert.rejects(create('big.txt','ж'.repeat(524289)));
    await assert.rejects(create('out.txt','x','..'));
    const contenders=await Promise.allSettled(['один','два','три'].map(text=>create('заметка.txt',text)));
    assert.equal(contenders.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(await fs.readFile(path.join(sub,'заметка.txt'),'utf8'),['один','два','три'][contenders.findIndex(r=>r.status==='fulfilled')]);
    await assert.rejects(native(['create-text',folder,'partial.txt','100'],'partial'));
    await assert.rejects(fs.stat(path.join(folder,'partial.txt')));
    assert.ok(!(await fs.readdir(sub)).some(name=>name.endsWith('.part')));

    for(const entry of ['../out.txt','a.exe','a.JS','a.hta','a.html','a.url','a.lnk','a.docm','a.docx:fake.txt','a.cmd','a.ps1','x\u202e.pdf']){
      assert.equal(files.canOpenDocument(entry),false);
      await assert.rejects(files.openDocument(folder,entry,forbidden,current,open),/документ или изображение/);
    }
    for(const entry of ['a.PDF','a.jpg','a.xlsx','a.docx','а.pptx','sub/path.md'])assert.ok(files.canOpenDocument(entry));
    const cancelled=await files.openDocument(folder,rel,async file=>{
      assert.equal(file,target);
      await assert.rejects(fs.rename(target,target+'.moved'));
      await assert.rejects(fs.rename(sub,sub+'2'));
      await assert.rejects(fs.writeFile(target,'конкурентная запись'));
      return false;
    },current,open);
    assert.equal(cancelled.opened,false);
    let active=true;
    await assert.rejects(files.openDocument(folder,rel,()=>{active=false;return true;},()=>active,open),/изменился/);
    const alias=path.join(tmp,'alias.txt');
    await fs.link(target,alias);
    await assert.rejects(files.openDocument(folder,rel,forbidden,current,open),/ссылками/);
    await assert.rejects(native(['hold-document',folder,path.normalize(rel)],'done\n'));
    await fs.unlink(alias);
    const external=path.join(tmp,'external');
    await fs.mkdir(external);
    await fs.symlink(external,path.join(folder,'junction'),'junction');
    await assert.rejects(create('out.txt','нет','junction'));
    await assert.rejects(native(['create-text',folder,'junction\\out.txt','2'],'no'));
    assert.deepEqual(await fs.readdir(external),[]);
    const copies=['mirror.txt','Материалы/mirror.txt'];
    const refs=[];
    for(const name of copies){
      const file=path.join(folder,name);
      await fs.writeFile(file,'одинаковый текст');
      refs.push(await files.snapshot(tmp,file,folder));
      await fs.unlink(file); // A real snapshot remains readable even when its source is gone.
    }
    assert.equal(refs[0].id,refs[1].id);
    const sent=await files.payload(tmp,refs,'сравнить',folder);
    assert.deepEqual(sent.refs.map(ref=>ref.source),copies);
    for(const name of copies)assert.ok(sent.content.some(block=>block.text.endsWith('\nПуть в проекте: '+name)));
    assert.equal(sent.content.filter(block=>block.text==='одинаковый текст').length,2);
    const big='Материалы/archive.bin',absolute=path.join(folder,big);
    await fs.writeFile(absolute,'hidden');
    await fs.truncate(absolute,20*1024*1024+1);
    await assert.rejects(files.snapshot(tmp,absolute,folder),/Только путь/);
    await assert.rejects(files.preview(folder,tmp,{path:big}),/20 МиБ/);
    const pointer=await files.link(folder,big);
    assert.deepEqual(pointer,{name:'archive.bin',path:big,link:true,delivery:'path',size:20*1024*1024+1});
    const live=await files.payload(tmp,[{...pointer,name:'fake',size:0,delivery:'full',source:'outside'}],'проверь',folder);
    assert.deepEqual(live.refs,[pointer]);
    assert.deepEqual(live.content,[{type:'text',text:'Путь в проекте: '+big},{type:'text',text:'проверь'}]);
    assert.deepEqual(await fs.readdir(path.join(tmp,'attachments')),[refs[0].id]);
    await assert.rejects(files.payload(tmp,[pointer],'проверь'));
    await assert.rejects(files.payload(tmp,Array(11).fill(pointer),'проверь',folder),/10 вложений/);
    for(const invalid of ['','.',absolute,'Материалы','Материалы/../copy.txt','../external/a','junction/a','./'+big]){
      await assert.rejects(files.payload(tmp,[{link:true,path:invalid}],'проверь',folder));
    }
    await fs.link(absolute,alias);
    await assert.rejects(files.payload(tmp,[pointer],'проверь',folder),/ссылками/);
    await fs.unlink(alias);
    await fs.unlink(absolute);
    await assert.rejects(files.payload(tmp,[pointer],'проверь',folder));
    const updated=path.join(folder,copies[0]);
    await fs.writeFile(updated,'новая копия');
    const replaced=await files.snapshot(tmp,updated,folder);
    const sentAgain=await files.payload(tmp,[...refs,replaced],'сравнить',folder);
    assert.deepEqual(sentAgain.refs,[replaced,refs[1]]);
    assert.equal(sentAgain.content[1].text,'новая копия');
    assert.equal(sentAgain.content[3].text,'одинаковый текст');
    assert.equal((await files.preview(folder,tmp,refs[0])).body,'одинаковый текст');
    const liveAgain=await files.link(folder,copies[0]);
    assert.deepEqual((await files.payload(tmp,[replaced,liveAgain],'путь',folder)).refs,[liveAgain]);
    assert.deepEqual((await files.payload(tmp,[liveAgain,replaced],'копия',folder)).refs,[replaced]);
    console.log('PASS reattaching a changed path replaces its snapshot or live link, preserving history and distinct sources');
    console.log('PASS distinct immutable attachment sources, explicit live paths, large file limit, revalidation at send');
    assert.deepEqual(observed,[]);
    assert.ok((await files.openDocument(folder,rel,()=>true,current,open)).opened);
    assert.deepEqual(observed,[target]);
    assert.equal(await fs.readFile(target,'utf8'),body);
    assert.equal((await native(['preview',folder,path.normalize(rel)])).stdout,body);
    for(const name of ['copy.txt','copy (1).txt']){
      await native(['save',folder,'copy.txt',target],'commit\n');
      assert.equal(await fs.readFile(path.join(folder,name),'utf8'),body);
    }
    console.log('PASS pinned document consent, blocked replacements and links, atomic UTF-8 creation, preview and download collision');
  }finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
}
test().catch(error=>{console.error(error);process.exitCode=1;});
