"""Relay only named sandbox sockets over WSL stdio. No host paths or target addresses in frames."""
import asyncio
import base64
import contextlib
import json
import os
import sys
import tempfile

async def main():
    channels = {}
    next_id = 0
    loop=asyncio.get_running_loop()
    reader=asyncio.StreamReader(limit=100000)
    await loop.connect_read_pipe(lambda:asyncio.StreamReaderProtocol(reader),sys.stdin.buffer)
    transport,protocol=await loop.connect_write_pipe(asyncio.streams.FlowControlMixin,sys.stdout.buffer)
    output=asyncio.StreamWriter(transport,protocol,None,loop)
    async def frame(i,op,value=''):
        output.write((json.dumps([i,op,value])+'\n').encode())
        await output.drain()

    async def client(name,r,w):
        nonlocal next_id
        if len(channels)>=96:
            w.close()
            return
        next_id+=1
        i=next_id
        channels[i]=w
        try:
            await frame(i,'open',name)
            while chunk:=await r.read(32768):
                await frame(i,'data',base64.b64encode(chunk).decode())
            await frame(i,'end')
            # Keep the read side alive until the peer finishes transmitting.
            await w.wait_closed()
        except (ValueError,OSError,asyncio.CancelledError):
            pass
        finally:
            w.close()
            channels.pop(i,None)
    with tempfile.TemporaryDirectory(prefix='rusich-transport-') as tmp:
        servers=[]
        try:
            for name in ('amnezia','project','lease'):
                servers.append(await asyncio.start_unix_server(lambda r,w,n=name:client(n,r,w),os.path.join(tmp,name)))
            await frame(0,'ready',tmp)
            while line:=await reader.readline():
                i,op,data=json.loads(line)
                w=channels.get(i)
                if not w: continue
                try:
                    if op=='data':
                        w.write(base64.b64decode(data,validate=True))
                        await w.drain()
                    elif op=='end': w.close()
                except OSError:
                    w.close()
        finally:
            for s in servers:s.close()
            for w in channels.values():w.close()
asyncio.run(main())
