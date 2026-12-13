// Node-only local fixtures. --packaged verifies the same logic from a prepared release.
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const base=path.resolve(__dirname,process.argv.includes('--packaged')?'../win-x64/resources/app':'..');
const files=require(path.join(base,'project-files.cjs'));
const {localChatRef}=require(path.join(base,'chat-markdown.js'));
const {zip}=require('./design-results.cjs');

const custom=['yyyy-mm-dd hh:mm:ss','0.0%;[Red](0.0%)','0.00&quot;%&quot;','dd.mm.yyyy','[h]:mm:ss'];
const ids=[0,14,9,10,20,22,164,165,166,167,168];
function spreadsheet(cells,date1904=false){
  return zip({
    'xl/workbook.xml':'<workbook><workbookPr date1904="'+Number(date1904)+'"/><sheets><sheet name="План &amp; факт" r:id="main"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="main" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml':'<styleSheet><numFmts>'+custom.map((format,index)=>'<numFmt numFmtId="'+(164+index)+'" formatCode="'+format+'"/>').join('')+
      '</numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs>'+ids.map(id=>'<xf numFmtId="'+id+'"/>').join('')+'</cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row r="1">'+cells.map(([style,number],i)=>
      '<c r="'+String.fromCharCode(i+65)+'1" s="'+style+'"><v>'+number+'</v></c>').join('')+
      '<c t="inlineStr" s="1"><is><t>45658</t></is></c><c s="2"><f>15/100</f><v>0.15</v></c></row></sheetData></worksheet>'
  });
}
async function test(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rusich-formats-'));
  const root=path.join(dir,'Работа');
  try{
    await fs.mkdir(root);
    async function read(name,data){
      const ref=await files.storeBytes(dir,name,data);
      const preview=await files.preview(root,dir,ref);
      const payload=await files.payload(dir,[ref],'Проверь',root);
      return {preview,text:payload.content[1].text};
    }
    for(const [date1904,serial] of [[false,45658],[true,44196]]){
      const data=spreadsheet([[1,serial],[2,0.15],[3,0.1536],[4,0.75],[5,serial+0.5],[6,serial+0.75],[7,-0.151],
        [8,0.5],[0,45658],[9,serial],[10,1.25]],date1904);
      const {preview,text}=await read('расчёт.xlsx',data);
      const expected=['01.01.2025','15%','15,36%','18:00','01.01.2025 12:00','2025-01-01 18:00:00','(15,1%)',
        '0.5','45658','01.01.2025','30:00:00','45658','15%'];
      assert.deepEqual([...preview.sheets[0].body.matchAll(/<td>(.*?)<\/td>/g)].map(m=>m[1]),expected);
      assert.equal(text,'План & факт\n'+expected.join('\t')+'\n');
    }
    const leap=await read('даты.xlsx',spreadsheet([[1,59],[1,60],[1,61]]));
    assert.match(leap.text,/28\.02\.1900\t29\.02\.1900\t01\.03\.1900/);
    const epoch=await read('первая.xlsx',spreadsheet([[1,0]],true));
    assert.match(epoch.text,/01\.01\.1904/);
    console.log('PASS Excel dates, 1900/1904 calendars, time, duration, custom and built-in percentages, cached formula and literal fields in preview and prompt');

    const p=value=>'<w:p><w:r><w:t>'+value+'</w:t></w:r></w:p>';
    const word=await read('текст.docx',zip({
      'word/document.xml':'<w:document><w:body>'+
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Глава 1</w:t></w:r></w:p>'+p('Начало')+
        '<w:p><w:r><w:t>Один</w:t><w:br/><w:t>Два</w:t><w:cr/><w:t>Три</w:t><w:tab/><w:t>Четыре</w:t></w:r></w:p>'+
        p('Цена &lt; 100 &amp; скидка &gt; 5%')+p('Буквально &amp;lt;')+
        '<w:tbl><w:tr><w:tc>'+p('Число')+'</w:tc><w:tc>'+p('Месяц')+'</w:tc></w:tr></w:tbl>'+
        '</w:body></w:document>'
    }));
    assert.match(word.preview.body,/<h1 [^>]+>Глава 1<\/h1>/);
    assert.match(word.preview.body,/Один<br>Два/);
    assert.match(word.preview.body,/Цена &lt; 100 &amp; скидка &gt; 5%/);
    assert.equal(word.text,'Глава 1\nНачало\nОдин\nДва\nТри\tЧетыре\nЦена < 100 & скидка > 5%\nБуквально &lt;\nЧисло\tМесяц\n');
    console.log('PASS Word headings, paragraphs, line breaks, tabs, table columns and XML entities decoded once, HTML preview still escaped');

    for(const name of ['План работ.md','План #1 (новый).md','100%.txt'])await fs.writeFile(path.join(root,name),'test');
    const hrefs=['План%20работ.md','План%20работ.md#раздел','/project/План%20работ.md?any#part',
      encodeURIComponent('План работ.md'),'План%20%231%20(новый).md#план'];
    for(const href of hrefs)assert.deepEqual(await files.mentions(root,'[Документ]('+href+')'),[localChatRef(href)]);
    assert.deepEqual((await files.mentions(root,'[План](<План работ.md>) [Тот же](План%20работ.md#часть)')).map(r=>r.path),['План работ.md']);
    assert.deepEqual((await files.mentions(root,'\x60100%.txt\x60')).map(r=>r.path),['100%.txt']);
    await fs.writeFile(path.join(dir,'снаружи.md'),'outside');
    for(const href of ['%2e%2e%2fснаружи.md','%2E%2E%5Cснаружи.md','/project/../снаружи.md','https://example.test/План%20работ.md',
      'file:///План%20работ.md','%2F%2Fother/План.md','%XX.md','%43%3a%5cПлан.md']){
      assert.equal(localChatRef(href),null);
      assert.deepEqual(await files.mentions(root,'[Файл]('+href+')'),[]);
    }
    console.log('PASS identical paths for Markdown buttons and cards, encoded spaces, anchors, literal percent and hash, deduplication and project boundary');
  }finally{
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('rusich-formats-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
