const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {crc32}=require('node:zlib');
const assert=require('node:assert/strict');
const files=require('../project-files.cjs');
const chat=require('../conversations.cjs');
const design=require('../design-results.cjs');
const {office,csv}=require('../file-formats.cjs');

// Small, uncompressed fixture archives, generated in-memory without an Office installation.
function zip(entries){
  const data=[],directory=[];
  let offset=0;
  for(const [name,value] of Object.entries(entries)){
    const bytes=Buffer.from(value),key=Buffer.from(name);
    const local=Buffer.alloc(30),central=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt32LE(crc32(bytes),14);
    local.writeUInt32LE(bytes.length,18);
    local.writeUInt32LE(bytes.length,22);
    local.writeUInt16LE(key.length,26);
    central.writeUInt32LE(0x02014b50);
    local.copy(central,6,4);
    central.writeUInt32LE(offset,42);
    directory.push(central,key);
    data.push(local,key,bytes);
    offset+=local.length+key.length+bytes.length;
  }
  const end=Buffer.alloc(22),index=Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length/2,8);
  end.writeUInt16LE(directory.length/2,10);
  end.writeUInt32LE(index.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...data,index,end]);
}

async function test(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-layout-'));
  const folder=path.join(tmp,'Project');
  const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  const preview=entry=>files.preview(folder,tmp,{path:entry});
  try{
    await fs.mkdir(path.join(folder,'slides'),{recursive:true});
    await fs.writeFile(path.join(tmp,'private.html'),'<p>DO NOT READ</p>');
    await fs.writeFile(path.join(folder,'style.css'),'.cover{color:red}');
    await fs.writeFile(path.join(folder,'pic.png'),image);
    await fs.writeFile(path.join(folder,'slides','intro.html'),'<h1>Обложка</h1><img src="../pic.png"><script>bad()</script>');
    await fs.writeFile(path.join(folder,'slides','end.html'),'<p>Последняя страница</p>');
    await fs.writeFile(path.join(folder,'deck.json'),JSON.stringify({
      title:'Проект',order:['intro.html','end','../../private'],format:{shared:['style.css']}
    }));
    const deck=await preview('deck.json');
    assert.equal(deck.kind,'deck');
    assert.equal(deck.slides.length,3);
    assert.match(deck.body,/Обложка/);
    assert.match(deck.body,/data:image\/png/);
    assert.match(deck.slides[1].body,/color:red/);
    assert.match(deck.slides[1].body,/Последняя страница/);
    assert.doesNotMatch(JSON.stringify(deck),/DO NOT READ|bad\(\)/);
    await fs.writeFile(path.join(folder,'slides','deck.css'),'h1{color:#123456}');
    await fs.writeFile(path.join(folder,'слайды.json'),JSON.stringify({order:['end'],format:{shared:'deck.css'}}));
    assert.match((await preview('слайды.json')).body,/#123456/);
    await fs.writeFile(path.join(folder,'canvas.json'),JSON.stringify({boards:[],launch:{file:'slides/intro.html'}}));
    const canvas=await preview('canvas.json');
    assert.deepEqual(canvas.launch,{path:'slides/intro.html',name:'intro.html'});
    assert.match(canvas.body,/Обложка/);
    await fs.writeFile(path.join(folder,'other.canvas.json'),JSON.stringify({boards:[],order:['slides/end']}));
    assert.equal((await preview('other.canvas.json')).launch.path,'slides/end.html');
    await fs.writeFile(path.join(folder,'canvas.json'),JSON.stringify({boards:[],launch:{file:'../private.html'}}));
    assert.ok(!(await preview('canvas.json')).launch);

    const expanded=zip({
      'xl/workbook.xml':'<workbook><sheets><sheet name="Лист" r:id="a"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml':'<sst><si><t>'+'x'.repeat(32000)+'</t></si></sst>',
      'xl/worksheets/sheet1.xml':'<worksheet>'+('<row>'+'<c t="s"><v>0</v></c>'.repeat(100)+'</row>').repeat(10)+'</worksheet>'
    });
    await assert.rejects(office(expanded,'.xlsx',{workbook:true}),/слишком велика/);

    const reordered={
      'ppt/presentation.xml':'<p:presentation><p:sldIdLst><p:sldId id="257" r:id="second"/><p:sldId id="256" r:id="first"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="first" Target="slides/slide1.xml" Type="a/slide"/><Relationship Id="second" Target="/ppt/slides/slide2.xml" Type="a/slide"/></Relationships>',
      'ppt/slides/slide1.xml':'<p:sld><a:p><a:t>Финал</a:t></a:p></p:sld>',
      'ppt/slides/slide2.xml':'<p:sld><a:p><a:t>Обложка</a:t></a:p></p:sld>',
      'ppt/slides/slide3.xml':'<p:sld><a:p><a:t>Удалённый слайд</a:t></a:p></p:sld>'
    };
    const presentation=path.join(folder,'Порядок.pptx');
    await fs.writeFile(presentation,zip(reordered));
    const copy=await files.snapshot(tmp,presentation,folder);
    const html=(await files.preview(folder,tmp,copy)).body;
    assert.equal(html,'<h2>Слайд 1</h2><p>Обложка</p><h2>Слайд 2</h2><p>Финал</p>');
    const message=await files.payload(tmp,[copy],'Проверь',folder);
    assert.equal(message.content[1].text.trim(),'Слайд 1\nОбложка\nСлайд 2\nФинал');
    const broken={...reordered,'ppt/_rels/presentation.xml.rels':'<Relationships/>'};
    await assert.rejects(office(zip(broken),'.pptx'),/слайда 1/);
    console.log('PASS PPTX preview and Claude payload follow presentation order and exclude unlisted slides');

    await fs.writeFile(path.join(folder,'цены.csv'),'\uFEFF1,25;2,75;4,09\r\n-1,2;1,9;3,0');
    assert.equal((await preview('цены.csv')).body,
      '<table><tr><td>1,25</td><td>2,75</td><td>4,09</td></tr><tr><td>-1,2</td><td>1,9</td><td>3,0</td></tr></table>');
    assert.match(csv('"Текст; из; 3 частей","1,5"\n"Абзац\n№2","3,2"','.csv'),/<td>Текст; из; 3 частей<\/td><td>1,5<\/td>/);
    assert.match(csv('sep=;\nA;B,C,D','.csv'),/<td>A<\/td><td>B,C,D<\/td>/);
    assert.match(csv('1,2\t3;4','.tsv'),/<td>1,2<\/td><td>3;4<\/td>/);
    const wide=Array.from({length:101},(_,i)=>'c'+(i+1)).join(',');
    const capture=csv(wide,'.csv');
    assert.match(capture,/первые 100 столбцов/);
    assert.match(capture,/<td>c100<\/td>/);
    assert.doesNotMatch(capture,/c101/);
    assert.match(csv('1;2\n'.repeat(501),'.csv'),/первые 500 строк\./);
    assert.match(csv((wide+'\n').repeat(501),'.csv'),/первые 500 строк и 100 столбцов/);
    assert.doesNotMatch(csv((wide.slice(0,-5)+'\n').repeat(500),'.csv'),/Показаны/);
    console.log('PASS decimal commas, quoted multiline CSV, Excel separator marker, TSV and row/column truncation notices');

    for(const word of [true,false]){
      const root=word?'word':'ppt',prefix=word?'word/':'ppt/slides/';
      const section=word?'document.xml':'slide1.xml',ext=word?'.docx':'.pptx';
      const zipData=zip({
        [prefix+section]:'<doc><body><p><t>Текст</t><a:blip r:embed="one"/><a:blip r:embed="two"/></p></body></doc>',
        [prefix+'_rels/'+section+'.rels']:'<Relationships><Relationship Id="one" Type="a/image" Target="'+(word?'':'../')+'media/pic.png"/><Relationship Id="two" Type="a/image" TargetMode="External" Target="https://invalid.test/image.jpg"/></Relationships>',
        [root+'/media/pic.png']:image
      });
      const body=await office(zipData,ext);
      assert.match(body,/Текст/);
      assert.equal(body.match(/<img /g).length,1);
      assert.ok(body.includes(image.toString('base64')));
      assert.doesNotMatch(body,/https:/);
      assert.doesNotMatch(await office(zipData,ext,{illustrations:false}),/<img/);
    }

    assert.equal(design.resultCard(folder,'design',{}, {url:'javascript:bad()',file_path:'../secret'}),undefined);
    assert.equal(design.resultCard(folder,'design',{}, 'https://localhost/login'),undefined);
    const publicLink='https://claude.ai/public/artifacts/plan',chatLink='https://claude.ai/chat/test';
    for(const name of ['Artifact.unpublish','UnpublishArtifact','mcp__test__unpublish_artifact','mcp__artifact__unpublish']){
      assert.equal(design.toolKind(name,{}),'unpublish',name);
    }
    for(const name of ['Artifact.publish','PublishArtifact','mcp__test__publish_artifact','mcp__artifact__publish']){
      assert.equal(design.toolKind(name,{}),'publish',name);
    }
    assert.equal(design.toolKind('Artifact',{operation:'unpublish'}),'unpublish');
    assert.equal(design.toolKind('PreviewPublishArtifact',{}),undefined);
    assert.equal(design.resultCard(folder,'unpublish',{file_path:'deck.json'},{url:publicLink}),undefined);
    assert.equal(design.resultCard(folder,'publish',{url:publicLink},'OK'),undefined);
    assert.equal(design.resultCard(folder,'publish',{},publicLink,{isError:true}),undefined);
    assert.equal(design.resultCard(folder,'publish',{},JSON.stringify({published:false,url:publicLink})),undefined);
    assert.equal(design.publicationUrl(publicLink),publicLink);
    assert.equal(design.resultCard(folder,'publish',{},[publicLink,chatLink,'https://claude.ai/artifacts/plan']).title,'Опубликованный результат');
    for(const url of [chatLink,'https://claude.ai/share/test','https://claude.ai/artifacts/private','https://claude.ai/design/private']){
      assert.equal(design.publicationUrl(url),undefined);
      const card=design.resultCard(folder,'publish',{},{url});
      assert.equal(card.url,url);
      assert.notEqual(card.title,'Опубликованный результат');
    }
    assert.equal(design.resultCard(folder,'publish',{},{url:chatLink}).kind,'link');
    const old={role:'Действие',text:'Публикация результата',status:'Завершено',
      artifact:{kind:'publish',title:'Опубликованный результат',url:chatLink}};
    const unknown={...old,artifact:{...old.artifact,url:publicLink}};
    const invalid={...old,artifact:{...old.artifact,url:'https://example.test/other'}};
    await fs.writeFile(path.join(tmp,'conversations.json'),JSON.stringify([{id:'old',messages:[old,unknown,invalid]}]));
    const [restored,legacy,untrusted]=(await chat.history(tmp))[0].messages;
    assert.equal(untrusted.artifact,undefined);
    assert.equal(legacy.artifact.url,publicLink);
    assert.notEqual(legacy.artifact.title,'Опубликованный результат');
    assert.equal(restored.artifact.url,chatLink);
    assert.equal(restored.artifact.kind,'link');
    assert.notEqual(restored.artifact.title,'Опубликованный результат');
    assert.notEqual(restored.text,'Публикация результата');
    console.log('PASS publish vs unpublish, public vs private results, old chat links');
    const cli=[
      {type:'assistant',message:{id:'m1',content:[
        {type:'tool_use',id:'a',name:'Artifact.publish',input:{file_path:'/project/deck.json',title:'Презентация'}},
        {type:'tool_use',id:'b',name:'mcp__ClaudeDesign__create',input:{title:'Макет'}},
        {type:'tool_use',id:'c',name:'UnpublishArtifact',input:{url:publicLink}},
        {type:'tool_use',id:'d',name:'Artifact',input:{action:'unpublish'}},
        {type:'tool_use',id:'e',name:'PublishArtifact',input:{}}
      ]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'a',content:'https://claude.ai/artifacts/deck'}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'b',content:[{type:'text',text:JSON.stringify({url:'https://claude.ai/design/canvas',file_path:'other.canvas.json'})}]}]}},
      {type:'user',message:{content:[
        {type:'tool_result',tool_use_id:'c',content:publicLink},
        {type:'tool_result',tool_use_id:'d',content:publicLink},
        {type:'tool_result',tool_use_id:'e',content:publicLink,is_error:true}
      ]}},
      {type:'result',subtype:'success',result:'Готово'}
    ];
    const code='process.stdin.once("data",()=>{for(const event of '+JSON.stringify(cli)+')console.log(JSON.stringify(event));});';
    const task=await chat.send(tmp,{run:'design',text:'Отчёт'},async publish=>{
      publish({path:'screen.gif',name:'screen.gif'},'Результат','https://example.test');
      return {exe:process.execPath,prefixArgs:['-e',code,'--'],cwd:folder,env:process.env};
    },()=>{});
    const rows=task.list[0].messages;
    assert.ok(rows.some(row=>row.files?.[0]?.path==='screen.gif' && !row.screenshot));
    const [deckCard,canvasCard]=rows.filter(row=>row.artifact);
    assert.equal(rows.filter(row=>row.artifact).length,2);
    assert.equal(rows.filter(row=>row.text==='Снятие с публикации' && row.status==='Завершено').length,2);
    assert.deepEqual(deckCard.artifact,{kind:'publish',title:'Презентация',url:'https://claude.ai/artifacts/deck',path:'deck.json'});
    assert.deepEqual(canvasCard.artifact,{kind:'design',title:'Макет',url:'https://claude.ai/design/canvas',path:'other.canvas.json'});
    assert.equal(canvasCard.files[0].path,'other.canvas.json');
    console.log('PASS publish/Design results, GIF, deck, canvas, local boundaries, DOCX and PPTX images');
  }finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});}
}
if(require.main===module)test().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={zip};
