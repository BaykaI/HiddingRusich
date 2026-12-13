// Real proxy-chain, loopback-only gateways. No Internet, service or adapter changes.
const assert=require('node:assert/strict');
const http=require('node:http');
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const {managedRelay,restoreWhenOnline}=require('../vpn.cjs');
const {ProjectLogin}=require('../login.cjs');
const full=process.argv.includes('--full');
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;};
function gate(){
  let release;
  const opened=new Promise(resolve=>{release=resolve;});
  return {opened,release};
}
const auth=r=>'Basic '+Buffer.from('dock:'+r.secret).toString('base64');
const get=(r,url)=>new Promise((resolve,reject)=>{
  const req=http.get({host:'127.0.0.1',port:r.port,path:url,agent:false,signal:AbortSignal.timeout(2400),
    headers:{'Proxy-Authorization':auth(r)}},res=>{res.resume();resolve(res.statusCode);});
  req.on('error',reject);
});
async function open(r,dest){
  const socket=net.connect(r.port,'127.0.0.1');
  socket.on('error',()=>{});
  await once(socket,'connect');
  socket.write('CONNECT '+dest+' HTTP/1.1\r\nHost: '+dest+'\r\nProxy-Authorization: '+auth(r)+'\r\n\r\n');
  return socket;
}
async function test(){
  let hits=0,losses=0;
  const origin=http.createServer((q,s)=>s.end('direct'));
  origin.on('connection',()=>hits++);
  const dest='127.0.0.1:'+await listen(origin);
  const target='http://'+dest+'/probe';
  const tunnels=[],servers=[],sockets=new Set(),routes=[];
  async function connect(){
    const n=servers.length;
    const upstream=http.createServer((q,s)=>{routes.push(n);s.end('proxy');});
    upstream.on('connect',(_req,socket)=>{
      routes.push(n);
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      socket.on('data',data=>socket.write(data));
    });
    upstream.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));});
    servers.push(upstream);
    const port=await listen(upstream);
    const t={url:'http://127.0.0.1:'+port,closed:false,stop(){t.closed=true;},die(){t.closed=true;t.onExit?.('adapter-lost');}};
    tunnels.push(t);
    return t;
  }
  let relay,login;
  try{
    relay=await managedRelay(connect,reason=>{assert.equal(reason,'adapter-lost');losses++;return true;});
    const {port,secret}=relay;
    assert.equal(await get(relay,target),200);
    const old=await open(relay,dest);
    assert.match((await once(old,'data'))[0].toString(),/200/);
    const closed=once(old,'close');
    tunnels[0].die();await closed;
    assert.ok(relay.paused);
    assert.equal(await get(relay,target),503);
    assert.equal(await get({...relay,secret:'wrong'},target),407);
    const held=await open(relay,dest);
    const got=once(held,'data');
    const signal=AbortSignal.timeout(4500);
    await assert.rejects(relay.restore(async()=>{throw Error('offline');},signal),/offline/);
    assert.ok(tunnels[1].closed);
    const check=gate(),verified=gate();
    const replacing=relay.restore(async candidate=>{
      assert.notEqual(candidate.port,relay.port);
      assert.equal(await get(candidate,target),200);
      check.release();await verified.opened;
      return {ip:'192.0.2.1'};
    },signal);
    await check.opened;
    assert.equal(relay.paused,true);
    assert.deepEqual(routes,[0,0,2]);
    assert.equal(hits,0);
    verified.release();
    await replacing;
    assert.equal(relay.port,port);assert.equal(relay.secret,secret);
    assert.match((await got)[0].toString(),/200/);
    assert.deepEqual(routes,[0,0,2,2]);
    held.destroy();
    tunnels[0].die();
    assert.equal(losses,1);
    assert.equal(await get(relay,target),200);
    tunnels[2].die();
    const first=gate(),second=gate(),controller=new AbortController();
    const stale=relay.restore(async()=>{first.release();await second.opened;return {ip:'192.0.2.1'};},controller.signal);
    await first.opened;controller.abort();second.release();
    await assert.rejects(stale);
    assert.ok(tunnels[3].closed && relay.paused);
    await assert.rejects(relay.restore(async()=>{tunnels[4].die();return {ip:'192.0.2.1'};},signal));
    assert.equal(await get(relay,target),503);
    assert.equal(hits,0);
    console.log('PASS stable proxy endpoint, interrupted stream, blocked HTTP, held CONNECT, failed candidate, verified recovery, stale signal and no direct socket');
    login=new ProjectLogin('fixture');
    const end=gate();
    let delivered=0;
    login.auth={state:'test',callback:'http://localhost:30001/callback'};
    login.send=()=>{delivered++;};
    const start=Date.now();
    let attempts=0;
    const slow={restore:async(_verify,signal)=>{
      attempts++;
      await wait(1000,null,{signal});
      throw Error('VPN still offline');
    }};
    const cancel=outcome=>{relay.close().then(()=>end.release(outcome));};
    assert.ok(login.recover(slow,()=>{},()=>assert.fail(),cancel,full?undefined:{limit:70,delay:5}));
    const blocked=await open(relay,dest);
    const blockedClosed=once(blocked,'close');
    login.receive('http://localhost:30001/callback?state=test&code=sample');
    assert.ok(login.received);
    assert.equal(await end.opened,'timeout');
    await blockedClosed;
    assert.equal(hits,0);
    if(full){
      assert.ok(attempts>1 && Date.now()-start>=44900);
      console.log('PASS production timeout',Date.now()-start,'ms,',attempts,'unsuccessful checks');
    }
    await assert.rejects(login.connected(),/Amnezia/);
    assert.equal(delivered,0);
    assert.ok(!login.pendingConfirmation);
    console.log('PASS extended outage fails closed, no delivery after deadline');

    // Unlike OAuth, normal recovery must never hold requests for replay.
    relay=await managedRelay(connect,()=>'recover');
    const snapshot=routes.slice();
    relay.pause();
    const rejected=await open(relay,dest);
    assert.match((await once(rejected,'data'))[0].toString(),/503/);
    rejected.destroy();
    assert.equal(await get(relay,target),503);
    const isCurrent=()=>!relay.signal.aborted;
    const fast={delay:5,limit:500};
    let checks=0;
    const geo=await restoreWhenOnline(relay,async()=>{
      if(++checks===1)throw Error('IP unavailable');
      return {ip:'192.0.2.2'};
    },isCurrent,fast);
    assert.equal(checks,2);
    assert.equal(geo.ip,'192.0.2.2');
    assert.deepEqual(routes,snapshot,'old traffic was replayed');
    assert.equal(await get(relay,target),200);
    tunnels.at(-1).die();
    const count=tunnels.length;
    let current=true;
    const left=restoreWhenOnline(relay,()=>assert.fail(),()=>current,fast);
    current=false;
    await left;
    assert.equal(tunnels.length,count,'inactive project restarted its tunnel');
    const started=gate(),finished=gate();
    const cancelled=restoreWhenOnline(relay,async candidate=>{
      started.release(candidate.signal);
      await finished.opened;
      return {ip:'192.0.2.3'};
    },isCurrent,fast);
    const pendingSignal=await started.opened;
    await relay.close();
    assert.ok(pendingSignal.aborted && tunnels.at(-1).closed);
    finished.release();
    assert.equal(await cancelled,undefined);
    assert.ok(relay.paused);
    assert.equal(hits,0);
    console.log('PASS ordinary recovery rejects CONNECT, failed IP verification retries without replay, inactive project stops and settings change cancels pending route');
  }finally{
    login?.dispose();
    if(relay)await relay.close();
    for(const s of sockets)s.destroy();
    for(const s of [...servers,origin])s.close();
  }
}
const watchdog=setTimeout(()=>{console.error('Timeout in relay test');process.exit(1);},full?62000:12000);
test().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>clearTimeout(watchdog));
