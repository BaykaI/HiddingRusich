const assert=require('node:assert/strict');
const {lookup}=require('../browser-profile.cjs');
const {checkServices}=require('../vpn.cjs');
const {createRelay}=require('../proxy.cjs');
const http=require('node:http');
async function run(){
  const route={},seen=[];
  const geo=await lookup(route,async(url,r)=>{
    assert.equal(r,route);seen.push(new URL(url).hostname);
    if(seen.length===1)throw Error('offline');
    if(seen.length===2)return {country:'US',timezone:'Invalid'};
    return {ip:'192.0.2.21',country_code:'NL',timezone:'Europe/Amsterdam'};
  });
  assert.equal(geo.locale,'nl-NL');
  assert.deepEqual(seen,['ipwho.is','ipinfo.io','ipapi.co']);
  await assert.rejects(lookup(route,async()=>({})),/сервиса/);
  const ready=await checkServices(route,async(r,url,headers)=>{
    assert.equal(route,r);
    assert.equal(headers.authorization,undefined);
    assert.equal(headers['x-api-key'],undefined);
    return url.includes('api.anthropic.com')?401:200;
  });
  assert.ok(ready.ok && ready.note.includes('401'));
  const limited=await checkServices(route,async()=>403);
  assert.ok(!limited.ok && limited.note.includes('403'));
  assert.equal(limited.summary,'Сайт · HTTP 403');
  const challenge=api=>checkServices(route,async(_r,url)=>url.includes('api.anthropic')?api:{code:403,challenge:true});
  const webCheck=await challenge({code:401,challenge:false});
  assert.equal(webCheck.ok,null);
  assert.match(webCheck.note,/403[\s\S]*401[\s\S]*Cloudflare/);
  assert.equal((await challenge({code:503})).summary,'API · HTTP 503');
  const denied=await checkServices(route,async(_r,url)=>url.includes('api.anthropic')?{code:401}:{code:403,challenge:false});
  assert.equal(denied.ok,false);
  assert.equal(denied.summary,'Сайт · HTTP 403');
  const apiGate=await checkServices(route,async(_r,url)=>url.includes('api.anthropic')?{code:403,challenge:true}:{code:200});
  assert.equal(apiGate.ok,false);
  assert.equal(apiGate.summary,'API · HTTP 403');
  const partial=await checkServices(route,async(_r,url)=>url.includes('api.anthropic')?503:200);
  assert.equal(partial.summary,'API · HTTP 503');
  const proxy=http.createServer(),connections=[];
  proxy.on('connect',(req,sock)=>{
    connections.push(req.url);
    sock.on('error',()=>{});
    sock.end('HTTP/1.1 200 Connection Established\r\n\r\n');
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  let relay;
  try{
    relay=await createRelay('http://127.0.0.1:'+proxy.address().port);
    const broken=await checkServices(relay);
    assert.equal(broken.ok,false);
    assert.ok(broken.note.includes('TLS'));
    assert.deepEqual(connections.sort(),['api.anthropic.com:443','claude.ai:443']);
  }finally{if(relay)await relay.server.close(true);proxy.close();}
  console.log('PASS third region provider, no unverified fallback, TLS failure after CONNECT, API auth status, denied service');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
