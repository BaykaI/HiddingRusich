const crypto = require('node:crypto');
function parseProxy(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:', 'socks5h:', 'socks5:'].includes(url.protocol) ||
        !url.hostname || !['', '/'].includes(url.pathname) || url.search || url.hash) throw Error();
    if (url.protocol === 'socks5:') return parseProxy(value.replace(/^socks5:/i,'socks5h:'));
    return url;
  } catch { throw Error('Введите URL HTTP, HTTPS или SOCKS5-прокси с адресом сервера.'); }
}
async function createRelay(value) {
  const {Server,RequestError} = await import('proxy-chain');
  let upstream = parseProxy(value).href, holdLogin=false;
  const pending=new Set();
  const secret = crypto.randomBytes(24).toString('hex');
  const server = new Server({host:'127.0.0.1', port:0,
    prepareRequestFunction:async({username,password,isHttp,request}) => {
      if(username!=='dock' || password!==secret)return {requestAuthentication:true};
      // Only a new CONNECT can wait for an interrupted login. Never replay a
      // body or pass an empty upstream URL (proxy-chain would go direct).
      if(!upstream && holdLogin && !isHttp && pending.size<64 && !request.socket.destroyed){
        await new Promise(resolve=>{
          const wake=()=>{pending.delete(wake);request.socket.off('close',wake);resolve();};
          pending.add(wake);
          request.socket.once('close',wake);
        });
      }
      if(!upstream || request.socket.destroyed)throw new RequestError('Project route unavailable',503);
      return {upstreamProxyUrl:upstream};
    }
  });
  await server.listen();
  function suspend(){
    upstream=null;
    holdLogin=false;
    server.closeConnections();
  }
  function resume(url){
    upstream=parseProxy(url).href;
    holdLogin=false;
    for(const wake of pending)wake();
  }
  return {server, secret, port:server.port, cliUrl:'http://dock:' + secret + '@127.0.0.1:' + server.port,suspend,resume,
    holdForLogin(){if(!upstream)holdLogin=true;}};
}
module.exports = {parseProxy,createRelay};
