// Shared by renderer buttons and main-process result cards. Strip URL
// delimiters before decoding so %23 is still a literal '#' in a filename.
function localChatRef(href){
  if(typeof href!=='string' || /^(?:[a-z][\w+.-]*:|[\\/]{2}|#)/i.test(href))return null;
  try{
    const path=decodeURIComponent(href.split(/[?#]/)[0]).replace(/^\/project\//,'');
    if(!path || /^[\\/]/.test(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes('..'))return null;
    return {path,name:path.split(/[\\/]/).pop()};
  }catch{return null;}
}
if(typeof module!=='undefined' && module.exports)module.exports={localChatRef};

function chatMarkdown(source){
  const root=document.createElement('div');root.className='chat-markdown';
  const project=state.project;
  function render(tokens,parent){
    for(const t of tokens||[]){
      const add=tag=>parent.appendChild(document.createElement(tag));
      switch(t.type){
        case 'space':case 'def':break;
        case 'br':case 'hr':add(t.type);break;
        case 'strong':case 'em':case 'del':case 'paragraph':case 'heading':case 'blockquote':
          render(t.tokens,add(t.type==='paragraph'?'p':t.type==='heading'?'h'+Math.max(2,Math.min(6,t.depth+1)):t.type));break;
        case 'codespan':add('code').textContent=t.text;break;
        case 'code':{
          const group=add('div');group.className='code-block';
          const copy=button('Копировать код',async()=>{
            try{await navigator.clipboard.writeText(t.text);copy.textContent='Скопировано';}catch(e){fileMessage(e);}
          });
          copy.type='button';const pre=document.createElement('pre'),code=document.createElement('code');
          code.textContent=t.text;pre.append(code);group.append(copy,pre);break;
        }
        case 'list':{
          const list=add(t.ordered?'ol':'ul');if(t.ordered && Number.isInteger(t.start))list.start=t.start;
          for(const item of t.items)render(item.tokens,list.appendChild(document.createElement('li')));
          break;
        }
        case 'checkbox':parent.append(t.checked?'☑ ':'☐ ');break;
        case 'table':{
          const wrap=add('div');wrap.className='table-scroll';
          const table=document.createElement('table');wrap.append(table);
          for(const [section,rows,tag] of [[table.createTHead(),[t.header],'th'],[table.createTBody(),t.rows,'td']]){
            for(const cells of rows){const row=section.insertRow();for(const cell of cells)render(cell.tokens,row.appendChild(document.createElement(tag)));}
          }
          break;
        }
        case 'link':case 'image':{
          let url;try{url=new URL(t.href);}catch{}
          if(url && ['http:','https:'].includes(url.protocol) && !url.username && !url.password){
            const link=projectLink(url.href);link.textContent=t.text || url.href;
            if(t.type==='link' && t.tokens){link.replaceChildren();render(t.tokens,link);}
            parent.append(link);break;
          }
          const ref=localChatRef(t.href);
          if(!ref){parent.append(t.text||'');break;}
          const link=button(t.text||ref.name,()=>{if(state.project===project)openArtifact(ref);});
          link.type='button';link.className='file-link';parent.append(link);
          if(t.type==='image' && /\.(?:png|jpe?g|gif|webp|svg)$/i.test(ref.path)){
            // Fetch visible images only. Streaming rows can be replaced before reaching the viewport.
            const observer=new IntersectionObserver(entries=>{
              if(!entries.some(entry=>entry.isIntersecting))return;
              observer.disconnect();
              window.dock('preview',{project,ref}).then(result=>{
                if(!link.isConnected || project!==state.project || result.kind!=='image')return;
                const image=document.createElement('img');image.alt=t.text||ref.name;image.src=result.url;link.replaceChildren(image);
              }).catch(()=>{});
            });
            observer.observe(link);
          }
          break;
        }
        default:if(t.tokens)render(t.tokens,parent);else parent.append(t.text??t.raw??'');
      }
    }
  }
  try{render(marked.lexer(source),root);}catch{root.replaceChildren();appendLinkedText(root,source);}
  return root;
}
