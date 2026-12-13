const path=require('node:path');
const {webUrl}=require('./tab-navigation.cjs');
const {relative}=require('./project-files.cjs');

function toolKind(name,input){
  // Match a complete verb, including MCP's server__tool convention.
  const parts=String(name).toLowerCase().split('__').map(s=>s.replace(/[^a-z0-9]/g,''));
  const tool=parts.at(-1),server=parts.at(-2);
  const action=String(input?.action || input?.operation || '').trim().toLowerCase();
  const artifact=server==='artifact' && ['publish','unpublish'].includes(tool)?'artifact'+tool:tool;
  if(['artifactunpublish','unpublishartifact'].includes(artifact) ||
     (artifact==='artifact' && action==='unpublish'))return 'unpublish';
  if(parts.some(part=>part.includes('claudedesign')))return 'design';
  if(['artifactpublish','publishartifact'].includes(artifact) ||
     (artifact==='artifact' && (action==='publish' || (!action && parts.length===1))))return 'publish';
}

// A Claude link may open a private document or a conversation.
const LINK=1,DOCUMENT=2,PUBLIC=3;
function resultLink(raw){
  if(!raw)return;
  try{
    const url=new URL(webUrl(raw));
    if(!['https://claude.ai','https://www.claude.ai'].includes(url.origin))return;
    const route=url.pathname.match(/^\/(?:(public|code)\/)?(artifacts?|design|chat|share)\/[^/]/i);
    if(!route)return;
    const priority=/^(chat|share)$/i.test(route[2])?LINK:route[1]==='public'?PUBLIC:DOCUMENT;
    return {url:url.href,priority};
  }catch{}
}
function publicationUrl(raw){
  const link=resultLink(raw);
  if(link?.priority===PUBLIC)return link.url;
}
function finishCard(card){
  const link=resultLink(card.url);
  if(!link)delete card.url;
  if(typeof card.path!=='string')delete card.path;
  if(!card.path && !card.url)return;
  const published=card.kind==='publish' && link?.priority===PUBLIC;
  if(card.kind==='publish' && link?.priority===LINK)card.kind='link';
  if(!card.title || card.title==='Опубликованный результат'){
    card.title=card.path?path.basename(card.path):card.kind==='design'?'Claude Design':
      published?'Опубликованный результат':'Ссылка Claude';
  }
  return card;
}
function restoreResult(row){
  // Older history stored no tool name and could conflate publish with unpublish.
  if(row.role==='Действие' && row.text==='Публикация результата'){
    row.text='Действие с результатом';
    if(row.artifact?.kind==='publish')row.artifact.kind='link';
  }
  if(row.artifact && !finishCard(row.artifact))delete row.artifact;
}

// Claude Code and MCP may send structured output, an array of text blocks or a JSON string.
function resultCard(folder,kind,input,...outputs){
  if(kind!=='publish' && kind!=='design')return;
  const result={kind};
  let count=0,best=0,failed=false;
  function cloud(raw){
    const link=resultLink(raw);
    if(link && link.priority>=best){result.url=link.url;best=link.priority;}
  }
  function local(raw,root=input?.root){
    if(typeof raw!=='string' || raw.length>1024)return;
    try{
      if(root && !path.isAbsolute(raw)){
        if(typeof root!=='string' || root.length>1024)return;
        const base=root==='/project' || root==='/project/' ? '' : relative(folder,root.startsWith('/project/')?root.slice(9):root);
        raw=path.join(base,raw);
      }
      const file=relative(folder,raw.startsWith('/project/')?raw.slice(9):raw);
      if(file)result.path=file;
    }catch{}
  }
  function scan(value,depth=0){
    if(!value || depth>5 || ++count>100)return;
    if(typeof value==='string'){
      const text=value.trim().slice(0,64000);
      if(/^[\[{]/.test(text)){
        try{scan(JSON.parse(text),depth+1);return;}catch{}
      }
      for(const [link] of text.matchAll(/https:\/\/[^\s<>"'()\x60]+/gi))cloud(link.replace(/[.,;:!?\]]+$/,''));
      const file=text.match(/(?:^|[\s\x60"'])(\/project\/[^\r\n\x60"'<>]*?\.(?:html?|json|pdf|pptx?|svg|png|jpe?g|webp))(?=$|[\s\x60"'.,)])/i);
      if(file)local(file[1]);
      return;
    }
    if(Array.isArray(value)){
      for(const entry of value.slice(0,100))scan(entry,depth+1);
      return;
    }
    if(typeof value!=='object')return;
    if(value.isError===true || value.is_error===true || value.success===false ||
       (kind==='publish' && value.published===false))failed=true;
    for(const field of ['text','content','result','artifact','design','structuredContent','structured_content','data']){
      if(value[field])scan(value[field],depth+1);
    }
    local(value.file_path ?? value.filePath ?? value.path,value.root);
    for(const field of ['url','share_url','shareUrl','artifact_url','artifactUrl'])cloud(value[field]);
    const title=value.title || value.name;
    if(typeof title==='string' && title.trim())result.title=title.trim().slice(0,240);
  }
  // A URL passed to the tool cannot prove what the tool returned.
  scan({file_path:input?.file_path ?? input?.filePath,title:input?.title ?? input?.name});
  for(const output of outputs)scan(output);
  if(!failed)return finishCard(result);
}

module.exports={toolKind,resultCard,publicationUrl,restoreResult};
