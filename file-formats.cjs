const path = require('node:path');
const yauzl = require('yauzl');
const {SaxesParser} = require('saxes');
const {parse} = require('csv-parse/sync');
const sanitize = require('sanitize-html');
const {numberFormatter}=require('./excel-format.cjs');

const esc = value => String(value ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const table = rows => '<table>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>').join('')+'</table>';
function csvRows(text,ext){
  const read=(input,delimiter)=>parse(input,{delimiter,bom:true,relax_column_count:true,skip_empty_lines:true,to:501});
  if(ext==='.tsv')return read(text,'\t');
  const marker=text.match(/^\uFEFF?sep=([;,])(?:\r\n|\n|\r)/i);
  if(marker)return read(text.slice(marker[0].length),marker[1]);
  // Parse records, not raw characters. Quoted separators and embedded newlines
  // belong to the field. Prefer the delimiter with a stable multi-column layout.
  function candidate(delimiter){
    const rows=read(text,delimiter);
    const widths=new Map();
    let consistent=0,columns=0,decimal=false;
    for(const row of rows.slice(0,32)){
      if(row.length<2)continue;
      const count=(widths.get(row.length)||0)+1;
      widths.set(row.length,count);
      if(count>consistent){consistent=count;columns=row.length;}
      if(delimiter===';' && row.some(cell=>/^\s*[+-]?\d[\d \u00a0]*,\d+(?:e[+-]?\d+)?\s*%?\s*$/i.test(cell)))decimal=true;
    }
    return {rows,consistent,columns,decimal};
  }
  let comma,semi;
  try{comma=candidate(',');}catch{return read(text,';');}
  try{semi=candidate(';');}catch{return comma.rows;}
  if(semi.consistent!==comma.consistent)return semi.consistent>comma.consistent?semi.rows:comma.rows;
  return semi.decimal || semi.columns>comma.columns?semi.rows:comma.rows;
}
function csv(text,ext) {
  const rows=csvRows(text,ext);
  const limitedRows=rows.length>500,limitedColumns=rows.some(row=>row.length>100);
  const notice=limitedRows && limitedColumns?'Показаны первые 500 строк и 100 столбцов.':
    limitedRows?'Показаны первые 500 строк.':limitedColumns?'Показаны первые 100 столбцов.':'';
  return (notice?'<p>'+notice+'</p>':'')+table(rows.slice(0,500).map(r=>r.slice(0,100)));
}
async function cleanMarkup(html,loadAsset,notes) {
  const requests=new Map();
  if(loadAsset){
    const collect=(tag,attrs)=>{
      const url=tag==='img'?attrs.src:attrs.rel==='stylesheet'?attrs.href:null;
      if(url && !/^(?:[a-z][a-z0-9+.-]*:|[\\/#])/i.test(url) && requests.size<30)requests.set(url,tag);
      return {tagName:tag,attribs:attrs};
    };
    sanitize(html,{transformTags:{img:collect,link:collect}});
  }
  const assets=new Map();
  for(const [url,tag] of requests){const asset=await loadAsset(url,tag);if(asset)assets.set(url,asset);}
  const styles=[...requests].filter(([url,type])=>type==='link' && assets.has(url)).map(([url])=>'<style>'+assets.get(url).replaceAll('<','\\3c ')+'</style>').join('');
  // All URLs and interactive elements are removed. A second boundary is the scriptless, opaque iframe.
  return styles+sanitize(html,{
    allowedTags:[...sanitize.defaults.allowedTags.filter(t=>t!=='a'),'img','style','article','section','header','footer','main','figure','figcaption'],
    allowVulnerableTags:true,
    allowedAttributes:{'*':['class','style','id','colspan','rowspan'],img:['src','alt','width','height']},
    allowedSchemes:['data'],allowProtocolRelative:false,
    exclusiveFilter:frame=>{
      if(!notes || frame.tag!=='aside')return false;
      if(frame.text.trim())notes.push(frame.text.trim());
      return true;
    },
    transformTags:{img:(tag,attrs)=>({tagName:'img',attribs:{...attrs,src:/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(attrs.src||'')?attrs.src:(assets.get(attrs.src)||'')}})}
  });
}
function xmlTree(xml) {
  const doc={tag:'',children:[]}, stack=[doc];
  const parser=new SaxesParser();
  let count=0;
  parser.on('doctype',()=>{throw Error('DTD в документе не поддерживается.');});
  parser.on('opentag',node=>{
    if(++count>350000 || stack.length>100)throw Error('Документ слишком сложен для просмотра.');
    const item={tag:node.name.split(':').pop(),attrs:node.attributes,children:[],text:''};
    stack.at(-1).children.push(item);stack.push(item);
  });
  parser.on('text',str=>{if(stack.length>1)stack.at(-1).text+=str;});
  parser.on('closetag',()=>stack.pop());parser.write(xml).close();return doc;
}
function all(node,tag) {
  const result=[];
  function walk(n){for(const c of n.children){if(c.tag===tag)result.push(c);else walk(c);}}
  walk(node);return result;
}
const words=node=>all(node,'t').map(t=>t.text).join('');
const child=(node,tag)=>node?.children.find(item=>item.tag===tag);
const value=node=>node?.attrs['w:val'] ?? node?.attrs.val;
// Extract text from the original XML nodes, before HTML escaping. The preview
// and model payload share the same source, but only the preview is markup.
function plainDocument(node){
  if(node.tag==='t')return node.text;
  if(node.tag==='br'||node.tag==='cr')return '\n';
  if(node.tag==='tab')return '\t';
  if(node.tag==='noBreakHyphen')return '\u2011';
  if(['pPr','rPr','tblPr','trPr','tcPr','del'].includes(node.tag))return '';
  if(node.tag==='tr')return node.children.filter(item=>item.tag==='tc')
    .map(cell=>plainDocument(cell).replace(/\n$/,'')).join('\t')+'\n';
  const text=node.children.map(plainDocument).join('');
  if(node.tag==='p')return (child(child(node,'pPr'),'numPr')?'• ':'')+text+'\n';
  return text;
}
function wordDocument(body,styleSheet,graphics){
  const styles=new Map(all(styleSheet,'style').map(style=>[style.attrs['w:styleId'],style]));
  const defaults=all(styleSheet,'docDefaults')[0];
  const defaultRun=child(child(defaults,'rPrDefault'),'rPr');
  function styleChain(id){
    const parents=[];
    while(id && styles.has(id) && parents.length<12){
      const style=styles.get(id);
      if(parents.includes(style))break;
      parents.push(style);
      id=value(child(style,'basedOn'));
    }
    return parents;
  }
  function run(node,inherited){
    const direct=child(node,'rPr');
    const character=styleChain(value(child(direct,'rStyle')));
    const layers=[direct,...character.map(style=>child(style,'rPr')),...inherited,defaultRun];
    function prop(tag){
      for(const layer of layers){
        const found=child(layer,tag);
        if(found)return found;
      }
    }
    const on=tag=>Boolean(prop(tag)) && !['false','0','off','none'].includes(value(prop(tag)));
    let text='';
    for(const item of node.children){
      if(item.tag==='t')text+=esc(item.text);
      if(item.tag==='br' || item.tag==='cr')text+='<br>';
      if(item.tag==='tab')text+='\t';
    }
    if(!text)return '';
    const format=[];
    const color=value(prop('color')),size=Number(value(prop('sz'))),shade=value(prop('highlight'));
    if(/^[a-f0-9]{6}$/i.test(color))format.push('color:#'+color);
    if(size>=10 && size<=192)format.push('font-size:'+size/2+'pt');
    if(/^(yellow|green|cyan|magenta|blue|red|black|white|darkBlue|darkCyan|darkGreen|darkRed|darkGray|lightGray)$/i.test(shade))format.push('background-color:'+shade);
    if(on('b'))text='<strong>'+text+'</strong>';
    if(on('i'))text='<em>'+text+'</em>';
    if(on('u'))text='<u>'+text+'</u>';
    if(on('strike'))text='<s>'+text+'</s>';
    const align=value(prop('vertAlign'));
    if(align==='superscript')text='<sup>'+text+'</sup>';
    if(align==='subscript')text='<sub>'+text+'</sub>';
    return format.length?'<span style="'+format.join(';')+'">'+text+'</span>':text;
  }
  function paragraph(node){
    const direct=child(node,'pPr');
    const styleId=value(child(direct,'pStyle')) || 'Normal';
    const inherited=styleChain(styleId);
    const properties=[direct,...inherited.map(style=>child(style,'pPr'))];
    const property=tag=>properties.map(layer=>child(layer,tag)).find(Boolean);
    const name=value(child(inherited[0],'name')) || styleId;
    const depth=Number(value(property('outlineLvl')))+1;
    const heading=depth>=1 && depth<=6 && Number.isInteger(depth)?depth:/^(?:heading|заголовок)\s*([1-6])$/i.exec(name)?.[1];
    const tag=heading?'h'+heading:/^(title|название)$/i.test(name)?'h1':'p';
    const align=value(property('jc'));
    const css=['white-space:pre-wrap'];
    if(['left','center','right','both','justify'].includes(align))css.push('text-align:'+(align==='both'?'justify':align));
    const indent=Number(property('ind')?.attrs['w:left']);
    if(indent>0 && indent<=3600)css.push('margin-left:'+indent/20+'pt');
    const runProperties=inherited.map(style=>child(style,'rPr'));
    const runs=all(node,'r');
    const text=runs.length?runs.map(item=>run(item,runProperties)).join(''):esc(words(node));
    return '<'+tag+' style="'+css.join(';')+'">'+(property('numPr')?'• ':'')+(text || '<br>')+'</'+tag+'>';
  }
  function block(node){
    if(node.tag==='p')return paragraph(node);
    if(node.tag!=='tbl')return all(node,'p').map(paragraph).join('');
    return '<table>'+all(node,'tr').map(row=>'<tr>'+all(row,'tc').map(cell=>
      '<td>'+all(cell,'p').map(paragraph).join('')+'</td>').join('')+'</tr>').join('')+'</table>';
  }
  return body.children.map(node=>block(node)+graphics(node)).join('');
}
const raster={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.bmp':'image/bmp'};
const pageRows=500,pageColumns=100;
function columnName(number){
  let name='';
  while(number>0){
    number--;
    name=String.fromCharCode(65+number%26)+name;
    number=Math.floor(number/26);
  }
  return name;
}
function sheetWindow(sheet,strings,requested,workbook,budget,format,plainText=false){
  // Keep the worksheet sparse, even if the only cell is XFD1048576.
  const rows=new Map();
  let previous=0,lastRow=1,lastColumn=1;
  for(const row of all(sheet,'row')){
    const cells=all(row,'c');
    const first=Number(cells[0]?.attrs.r?.match(/^[A-Z]{1,3}(\d{1,7})$/)?.[1]);
    const number=Number(row.attrs.r) || Math.max(previous+1,first || 0);
    if(!Number.isInteger(number) || number<1 || number>1048576)continue;
    previous=number;
    const values=rows.get(number) || new Map();
    let column=0;
    for(const cell of cells){
      const letters=cell.attrs.r?.match(/^([A-Z]{1,3})\d{1,7}$/)?.[1];
      if(cell.attrs.r && !letters)continue;
      column=letters?[...letters].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0):column+1;
      if(column>16384)continue;
      lastColumn=Math.max(lastColumn,column);
      values.set(column,cell);
    }
    if(values.size){
      lastRow=Math.max(lastRow,number);
      rows.set(number,values);
    }
  }
  const clamp=(n,max)=>Number.isSafeInteger(n)?Math.min(Math.max(0,n),max-1):0;
  const rowCount=Math.ceil(lastRow/pageRows),columnCount=Math.ceil(lastColumn/pageColumns);
  const row=clamp(requested?.row,rowCount),column=clamp(requested?.column,columnCount);
  const fromRow=1+row*pageRows,toRow=Math.min(lastRow,fromRow+pageRows-1);
  const fromColumn=1+column*pageColumns,toColumn=Math.min(lastColumn,fromColumn+pageColumns-1);
  const data=[];
  for(let r=fromRow;r<=toRow;r++){
    const line=rows.get(r);
    if(!line)continue;
    const values=[];
    for(const [c,cell] of line){
      if(c<fromColumn || c>toColumn)continue;
      const val=all(cell,'v')[0]?.text || '';
      const text=cell.attrs.t==='s'?strings[Number(val)]??'':cell.attrs.t==='inlineStr'?words(cell):format(cell,val)||all(cell,'f')[0]?.text||'';
      // Repeated references to one shared string can dwarf the whole ZIP.
      if(text.length>budget.left)throw Error('Книга слишком велика для предпросмотра.');
      const safe=plainText?text:esc(text);
      budget.left-=safe.length;
      values[c-fromColumn]=safe;
    }
    if(!values.length)continue;
    budget.left-=9*(1+values.length);
    if(budget.left<0)throw Error('Книга слишком велика для предпросмотра.');
    if(plainText){data.push(values.join('\t')+'\n');continue;}
    const heading=workbook?'<th scope="row">'+r+'</th>':'';
    const cells=Array.from(values,v=>'<td>'+(v || '')+'</td>').join('');
    data.push('<tr>'+heading+cells+'</tr>');
  }
  if(plainText)return {body:data.join('')+(rowCount>1 || columnCount>1?'Вложение сокращено до 500 строк и 100 столбцов.\n':'')};
  let body='<table>'+data.join('')+'</table>';
  if(!workbook){
    if(rowCount>1 || columnCount>1)body+='<p>Вложение сокращено до 500 строк и 100 столбцов.</p>';
    return {body};
  }
  if(data.length){
    const headings=Array.from({length:toColumn-fromColumn+1},(_,i)=>'<th scope="col">'+columnName(fromColumn+i)+'</th>');
    body='<style>body{margin:0}table{border-collapse:separate;border-spacing:0}td,th{border-width:0 1px 1px 0;white-space:pre;max-width:48rem;overflow:auto}th{position:sticky;left:0;background:#f6f2ec}thead th{top:0;left:auto;z-index:1;min-width:4em}thead th:first-child{left:0;z-index:2;min-width:2em}</style>'+
      '<table><thead><tr><th></th>'+headings.join('')+'</tr></thead><tbody>'+data.join('')+'</tbody></table>';
  }else body='<p>В этом диапазоне нет заполненных ячеек.</p>';
  return {body,row,column,rowCount,columnCount,rowLabel:fromRow+'–'+toRow,columnLabel:columnName(fromColumn)+'–'+columnName(toColumn)};
}
async function office(bytes,ext,{plainText=false,illustrations=!plainText,workbook=false,page}={}) {
  const zip=await yauzl.fromBufferPromise(bytes);
  const parts=new Map(),media=new Map();
  let budget=24*1024*1024;
  let graphicBudget=12*1024*1024;
  const root=ext==='.docx'?'word':ext==='.pptx'?'ppt':null;
  try {
    if(zip.entryCount>12000)throw Error('Слишком много частей документа.');
    for await(const entry of zip.eachEntry()){
      const name=entry.fileName;
      const isPart=/^(?:word\/(?:document|styles)|ppt\/(?:presentation|slides\/[^/]+)|xl\/(?:sharedStrings|styles|workbook|worksheets\/sheet\d+))\.xml$/.test(name) ||
        name==='xl/_rels/workbook.xml.rels' || name==='ppt/_rels/presentation.xml.rels';
      const isRelation=illustrations && /^(?:word\/_rels\/document|ppt\/slides\/_rels\/[^/]+)\.xml\.rels$/.test(name);
      const image=illustrations && root && name.startsWith(root+'/media/') && raster[path.posix.extname(name).toLowerCase()];
      if(!isPart && !isRelation && !image)continue;
      if(image && entry.uncompressedSize>graphicBudget)continue;
      if(!image && entry.uncompressedSize>budget)throw Error('Документ слишком велик для предпросмотра.');
      const chunks=[];
      for await(const buf of await zip.openReadStreamPromise(entry)){
        if(image)graphicBudget-=buf.length;
        else budget-=buf.length;
        if(budget<0 || graphicBudget<0)throw Error('Превышен размер документа.');
        chunks.push(buf);
      }
      const data=Buffer.concat(chunks);
      if(image)media.set(name,'data:'+image+';base64,'+data.toString('base64'));
      else parts.set(name,data.toString('utf8'));
    }
  }finally{zip.close();}
  function part(name){if(!parts.has(name))throw Error('Часть документа не найдена.');return xmlTree(parts.get(name));}
  let rendered=0;
  function illustrationsFor(name){
    const dir=path.posix.dirname(name);
    const rels=dir+'/_rels/'+path.posix.basename(name)+'.rels';
    const images=new Map();
    if(media.size && parts.has(rels)){
      for(const {attrs} of all(part(rels),'Relationship')){
        if(!attrs.Target || attrs.TargetMode==='External' || !attrs.Type?.endsWith('/image'))continue;
        let target;
        try{target=decodeURIComponent(attrs.Target);}catch{continue;}
        const key=path.posix.resolve('/'+dir,target).slice(1);
        if(media.has(key))images.set(attrs.Id,media.get(key));
      }
    }
    return node=>{
      if(!images.size)return '';
      let html='';
      for(const {attrs} of [...all(node,'blip'),...all(node,'imagedata')]){
        const src=images.get(attrs['r:embed'] || attrs['r:id']);
        if(!src || rendered+src.length>20*1024*1024)continue;
        rendered+=src.length;
        html+='<figure><img alt="Иллюстрация" src="'+src+'" style="max-width:100%;height:auto"></figure>';
      }
      return html;
    };
  }
  if(ext==='.docx'){
    const body=all(part('word/document.xml'),'body')[0];
    if(!body)throw Error('Документ не содержит текста.');
    if(plainText)return plainDocument(body);
    const styles=parts.has('word/styles.xml')?part('word/styles.xml'):{children:[]};
    return wordDocument(body,styles,illustrationsFor('word/document.xml'));
  }
  if(ext==='.pptx'){
    // PowerPoint preserves part names when slides are moved. Only the main
    // presentation's slide list defines the displayed order and membership.
    let order;
    if(parts.has('ppt/presentation.xml')){
      const list=child(child(part('ppt/presentation.xml'),'presentation'),'sldIdLst');
      const ids=list?.children.filter(node=>node.tag==='sldId') || [];
      const targets=new Map(),used=new Set();
      if(ids.length){
        for(const {attrs} of all(part('ppt/_rels/presentation.xml.rels'),'Relationship')){
          if(!attrs.Id || !attrs.Target || attrs.TargetMode==='External' || (attrs.Type && !attrs.Type.endsWith('/slide')))continue;
          const target=path.posix.resolve('/ppt',decodeURIComponent(attrs.Target)).slice(1);
          if(/^ppt\/slides\/[^/]+\.xml$/.test(target) && parts.has(target))targets.set(attrs.Id,target);
        }
      }
      order=ids.map(({attrs},i)=>{
        const key=attrs['r:id'] ?? attrs[Object.keys(attrs).find(name=>name.endsWith(':id'))];
        const file=targets.get(key);
        if(!file || used.has(file))throw Error('Не удалось определить файл слайда '+(i+1)+'.');
        used.add(file);
        return file;
      });
    }else{
      // Older partial exports contain standalone slide parts only.
      order=[...parts.keys()].filter(k=>/^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
    }
    return order.map((k,i)=>{
      const slide=part(k);
      if(plainText)return 'Слайд '+(i+1)+'\n'+plainDocument(slide);
      return '<h2>Слайд '+(i+1)+'</h2>'+all(slide,'p').map(p=>'<p>'+esc(words(p))+'</p>').join('')+illustrationsFor(k)(slide);
    }).join('');
  }
  const strings=parts.has('xl/sharedStrings.xml')?all(part('xl/sharedStrings.xml'),'si').map(words):[];
  const book=part('xl/workbook.xml');
  const sheets=all(book,'sheet');
  const styles=parts.has('xl/styles.xml')?part('xl/styles.xml'):null;
  const formats=styles?all(styles,'numFmt'):[];
  const cellXfs=styles?all(styles,'cellXfs')[0]?.children.filter(node=>node.tag==='xf') || []:[];
  const date1904=/^(?:1|true|on)$/i.test(all(book,'workbookPr')[0]?.attrs.date1904 || '');
  const format=numberFormatter(formats,cellXfs,date1904);
  const rels=new Map(all(part('xl/_rels/workbook.xml.rels'),'Relationship').map(r=>[r.attrs.Id,r.attrs.Target]));
  const seen=new Set();
  const cellBudget={left:20*1024*1024};
  const pages=sheets.map(sheet=>{
    const target=rels.get(sheet.attrs['r:id']);
    if(!target)return '';
    const key=target.startsWith('/')?target.slice(1):path.posix.join('xl',target);
    if(!parts.has(key) || !key.startsWith('xl/worksheets/') || seen.has(key))return '';
    seen.add(key);
    return {name:sheet.attrs.name || 'Лист',key};
  }).filter(Boolean);
  if(workbook){
    const active=pages.find(item=>item.name===page?.name) || pages[0];
    return pages.map(item=>item===active?{name:item.name,...sheetWindow(part(item.key),strings,
      item.name===page?.name?page:null,true,cellBudget,format)}:{name:item.name});
  }
  return pages.map(item=>(plainText?item.name+'\n':'<h2>'+esc(item.name)+'</h2>')+
    sheetWindow(part(item.key),strings,null,false,cellBudget,format,plainText).body).join('');
}
module.exports={csv,office,cleanMarkup};
