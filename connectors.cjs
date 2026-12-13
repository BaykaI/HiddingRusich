const {spawn}=require('node:child_process');
const readline=require('node:readline');
const {webUrl}=require('./tab-navigation.cjs');

function entry(input,safeStorage){
  const name=String(input.name||'').trim();
  if(!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(name) || ['rusich_browser','constructor','prototype'].includes(name))
    throw Error('Название должно начинаться с латинской буквы. Допускаются буквы, цифры, дефис и подчёркивание.');
  const url=new URL(webUrl(input.url));
  if(url.protocol!=='https:' || url.hash)throw Error('Укажите HTTPS-адрес сервера MCP.');
  const token=input.token || '';
  if(typeof token!=='string' || /[\r\n]/.test(token) || token.length>4096)throw Error('Некорректный токен.');
  if(!safeStorage.isEncryptionAvailable())throw Error('Недоступно хранилище учётных данных Windows.');
  return {name,origin:url.origin,data:safeStorage.encryptString(JSON.stringify({url:url.href,token})).toString('base64')};
}
function config(entries,safeStorage){
  if(!entries?.length)return;
  return Object.fromEntries(entries.map(row=>{
    const {url,token}=JSON.parse(safeStorage.decryptString(Buffer.from(row.data,'base64')));
    const server={type:'http',url};
    if(token)server.headers={Authorization:'Bearer '+token};
    return [row.name,server];
  }));
}
async function probe(spec,name){
  const proc=spawn(spec.exe,[...spec.prefixArgs,'--print','--verbose','--input-format','stream-json','--output-format','stream-json',
    '--no-session-persistence','--strict-mcp-config','--mcp-config','/opt/rusich-browser.json','--setting-sources',''],
    {env:spec.env,cwd:spec.cwd,windowsHide:true,stdio:['pipe','pipe','ignore']});
  let error;
  proc.on('error',e=>{error=e;});proc.stdin.on('error',()=>{});
  const timer=setTimeout(()=>proc.kill(),35000);
  const lines=readline.createInterface({input:proc.stdout});
  function request(subtype){if(proc.stdin.writable)proc.stdin.write(JSON.stringify({type:'control_request',request_id:subtype,request:{subtype}})+'\n');}
  try{
    request('initialize');
    for await(const line of lines){
      const response=JSON.parse(line).response;
      if(response?.request_id==='initialize'){request('mcp_status');continue;}
      if(response?.request_id!=='mcp_status')continue;
      const server=response.response?.mcpServers?.find(row=>row.name===name);
      if(server?.status==='connected')return {count:server.tools?.length ?? 0};
      if(server && !['pending','connecting'].includes(server.status))throw Error('Claude Code не подключился. Проверьте адрес и авторизацию сервиса.');
      await new Promise(resolve=>setTimeout(resolve,300));request('mcp_status');
    }
    throw error || Error('Сервис не подтвердил подключение за 35 секунд.');
  }finally{clearTimeout(timer);lines.close();proc.stdin.end();proc.kill();spec.dispose();}
}
module.exports={entry,config,probe};
