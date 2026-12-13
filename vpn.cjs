const {spawn,execFile} = require('node:child_process');
const execute = require('node:util').promisify(execFile);
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const {createRelay,parseProxy} = require('./proxy.cjs');
async function adapter(signal) {
  const cmd = [
    "$ErrorActionPreference='Stop'",
    "$a=Get-NetAdapter -Name AmneziaVPN",
    "if($a.Status -ne 'Up'){throw 'offline'}",
    "$ip=Get-NetIPAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 | Where-Object AddressState -eq Preferred | Select-Object -First 1",
    "$dns=@((Get-DnsClientServerAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4).ServerAddresses)",
    "if(!$ip -or !$dns.Count){throw 'no address'}",
    "@{Alias=$a.Name;Index=$a.ifIndex;Source=$ip.IPAddress;DNS=$dns[-1]} | ConvertTo-Json -Compress"
  ].join(';');
  try {
    const {stdout}=await execute(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-Command',cmd],{windowsHide:true,timeout:15000,signal});
    return JSON.parse(stdout);
  } catch {throw Error('Адаптер AmneziaVPN недоступен. Подключите VPN и повторите запуск.');}
}
async function openTunnel(value,signal) {
  const cfg = await adapter(signal);
  signal?.throwIfAborted();
  const url = value && parseProxy(value);
  cfg.Secret = crypto.randomBytes(24).toString('hex');
  if (url) {
    const port = url.port || ({'http:':80,'https:':443,'socks5h:':1080})[url.protocol];
    cfg.Target = url.hostname + ':' + port;
    if (url.protocol === 'https:') cfg.TLSName = url.hostname;
  }
  const helper = spawn(path.join(__dirname,'native','tunnel.exe'),[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  helper.stdin.on('error',()=>{});
  helper.stdin.write(JSON.stringify(cfg)+'\n');
  const tunnel={closed:false,stop(){
    tunnel.onExit=null;
    if(!tunnel.closed)helper.stdin.end();
  }};
  helper.once('exit',(code,killed)=>{
    tunnel.closed=true;
    tunnel.onExit?.(killed?'helper-signal':code===4?'adapter-lost':code===0?'helper-eof':'helper-exit');
  });
  try {
    const port = await new Promise((resolve,reject) => {
      const lines = readline.createInterface({input:helper.stdout});
      const fail = () => reject(Error('Туннель AmneziaVPN недоступен.'));
      helper.once('error',fail);helper.once('exit',fail);
      const timer=setTimeout(()=>helper.kill(),10000);
      helper.once('close',()=>clearTimeout(timer));
      lines.once('line',line => {
        clearTimeout(timer);
        lines.close();
        const port = Number(line);
        if (!Number.isInteger(port) || port < 1 || port > 65535) fail(); else resolve(port);
      });
    });
    let upstream = new URL('http://127.0.0.1:'+port);
    if (url) {
      if (url.protocol === 'socks5h:') upstream = new URL('socks5h://127.0.0.1:'+port);
      upstream.username = url.username; upstream.password = url.password;
    } else {upstream.username='dock';upstream.password=cfg.Secret;}
    tunnel.url=upstream.href;
    signal?.throwIfAborted();
    if(tunnel.closed || helper.exitCode!==null || helper.signalCode!==null)throw Error('Туннель закрыт.');
    return tunnel;
  } catch(e) {helper.kill();throw e;}
}
// Browser and WSL keep the same authenticated loopback endpoint. After a
// disconnect, only the replacement tunnel may reach the region verifier.
async function managedRelay(connect,onExit){
  const lifetime=new AbortController();
  let active=await connect(),bridge,closed=false,replacing=false;
  const close=async()=>{
    if(closed)return;
    closed=true;
    lifetime.abort();
    active?.stop();
    active=null;
    await bridge?.server.close(true);
  };
  function watch(tunnel){
    if(closed || tunnel.closed)throw Error('Туннель закрыт.');
    active=tunnel;
    tunnel.onExit=reason=>{if(active===tunnel)pause(reason);};
  }
  function pause(reason='proxy-lost'){
    if(closed || !active)return;
    const tunnel=active;
    active=null;
    bridge.suspend();
    tunnel.stop();
    // Login alone may hold fresh CONNECTs for its pending OAuth callback.
    // Ordinary pages must fail immediately, even while the route is retried.
    const policy=onExit?.(reason);
    if(policy===true)bridge.holdForLogin();
    else if(policy!=='recover')close().catch(()=>{});
  }
  async function restore(verify,signal){
    if(closed || active || replacing || typeof verify!=='function')throw Error('Маршрут изменился.');
    signal=AbortSignal.any([lifetime.signal,signal]);
    replacing=true;
    let candidate,probe;
    const discard=()=>{candidate?.stop();probe?.server.close(true).catch(()=>{});};
    try{
      signal.throwIfAborted();
      signal.addEventListener('abort',discard,{once:true});
      candidate=await connect(signal);
      signal.throwIfAborted();
      if(closed || candidate.closed)throw Error('Туннель закрыт.');
      probe=await createRelay(candidate.url);
      signal.throwIfAborted();
      if(closed || candidate.closed)throw Error('Туннель закрыт.');
      candidate.onExit=()=>probe.server.close(true).catch(()=>{});
      const geo=await verify({...probe,signal});
      signal.throwIfAborted();
      if(!geo || closed || candidate.closed)throw Error('Маршрут не подтверждён.');
      watch(candidate);
      bridge.resume(candidate.url);
      candidate=null;
      return geo;
    }finally{
      signal.removeEventListener('abort',discard);
      discard();
      replacing=false;
    }
  }
  try{
    bridge=await createRelay(active.url);
    watch(active);
    return {port:bridge.port,secret:bridge.secret,cliUrl:bridge.cliUrl,server:bridge.server,close,restore,pause,
      signal:lifetime.signal,
      get paused(){return active===null;}};
  }catch(error){await close();throw error;}
}
function vpnRelay(value,onExit){
  return managedRelay(signal=>openTunnel(value,signal),onExit);
}
// Never replay a request from a tab or a CLI session. Only the two route
// checks run on a private candidate until the original endpoint can resume.
async function restoreWhenOnline(relay,verify,current,{delay=750,limit=45000}={}){
  const wait=require('node:timers/promises').setTimeout;
  while(current() && !relay.signal.aborted){
    try{await wait(delay,undefined,{signal:relay.signal});}catch{return;}
    if(!current())return;
    try{return await relay.restore(verify,AbortSignal.timeout(limit));}
    catch{delay=Math.min(15000,delay*2);}
  }
}
module.exports = {vpnRelay,adapter,managedRelay,restoreWhenOnline};
async function probe(relay) {
  const net = require('node:net');
  await new Promise((resolve,reject) => {
    const sock = net.connect(relay.port,'127.0.0.1');
    const fail = () => {sock.destroy();reject(Error('Маршрут через AmneziaVPN недоступен.'));};
    sock.setTimeout(15000,fail);sock.on('error',fail);sock.on('end',fail);
    sock.once('connect',() => sock.write('CONNECT claude.ai:443 HTTP/1.1\r\nHost: claude.ai:443\r\nProxy-Authorization: Basic '+Buffer.from('dock:'+relay.secret).toString('base64')+'\r\n\r\n'));
    let line='';sock.on('data',b=>{line+=b;if(line.includes('\r\n')){if(!/^HTTP\/1\.[01] 200 /.test(line))return fail();resolve();sock.destroy();}});
  });
}
module.exports.probe = probe;

// Probe the service endpoints without account cookies, keys or project content.
async function endpointStatus(relay,url,headers){
  const {HttpsProxyAgent}=require('https-proxy-agent');
  const agent=new HttpsProxyAgent(relay.cliUrl);
  try{
    return await new Promise((resolve,reject)=>{
      const request=require('node:https').get(url,{agent,headers,signal:AbortSignal.timeout(9000)},response=>{
        const valid=response.socket.encrypted && response.socket.authorized;
        const code=response.statusCode;
        const challenge=response.headers['cf-mitigated']==='challenge';
        response.destroy();
        if(valid)resolve({code,challenge});else reject(Error('TLS'));
      });
      request.once('error',reject);
    });
  }finally{agent.destroy();}
}
async function checkServices(relay,request=endpointStatus){
  const [site,api]=await Promise.allSettled([
    request(relay,'https://claude.ai/',{}),
    request(relay,'https://api.anthropic.com/v1/models?limit=1',{'anthropic-version':'2023-06-01'})
  ]);
  const siteCode=site.value?.code ?? site.value;
  const apiCode=api.value?.code ?? api.value;
  const challenge=site.value?.challenge===true;
  const siteReady=!challenge && siteCode>=200 && siteCode<400;
  const apiReady=!api.value?.challenge && (apiCode===401 || apiCode===200);
  // A browser challenge says nothing about whether the account can sign in.
  // Keep the route neutral and still surface a simultaneous API failure.
  const ok=apiReady && challenge ? null : siteReady && apiReady;
  const siteFailure=!siteReady && !challenge;
  const service=siteFailure?'Сайт':'API',code=siteFailure?siteCode:apiCode;
  const summary=ok===null?'Нужен браузер':ok?'Через Amnezia':service+(code?' · HTTP '+code:' · сбой TLS');
  const describe=code=>code?'HTTPS '+code:'нет ответа по TLS';
  const hint=challenge?'Cloudflare запросил проверку браузера. Откройте Claude в браузере проекта. Состояние входа проверяется отдельно.':
    siteCode===403?'Сайт отклонил проверочный запрос. В браузере проекта ответ может отличаться.':'Вход в аккаунт проверяется отдельно.';
  return {ok,summary,note:'Сайт Claude · '+describe(siteCode)+'\nAPI · '+describe(apiCode)+
    (apiReady && apiCode===401?' (ожидается без ключа)':'')+'\n'+hint};
}
module.exports.checkServices=checkServices;
