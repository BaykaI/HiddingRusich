"""Run the official browser login, delivering its one callback in the CLI's network namespace."""
import asyncio
import json
import re
from pathlib import Path
import secrets
import sys
from urllib.parse import parse_qs, urlencode, urlsplit

async def classify_output(stream):
    # Do not log, store, or forward CLI output (it may contain an OAuth link).
    # Only a fixed numeric category can leave this process.
    category = 1
    tail = b''
    while chunk := await stream.read(4096):
        data = (tail + chunk).lower()
        tail = data[-96:]
        if re.search(rb'(?:status(?: code)?|http|error)[: =]+403\b', data):
            category = 35
        elif re.search(rb'(?:status(?: code)?|http|error)[: =]+429\b', data):
            category = 38
        elif b'invalid_grant' in data or b'invalid authorization code' in data:
            category = 34
        elif category == 1 and any(x in data for x in (b'econnreset', b'etimedout', b'fetch failed', b'econnrefused', b'enotfound', b'certificate verify failed')):
            category = 36
        elif category == 1 and any(x in data for x in (b'eacces', b'erofs', b'failed to save credentials')):
            category = 37
    return category

async def login():
    proc = await asyncio.create_subprocess_exec('/opt/claude','auth','login','--claudeai',
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    diagnostic = asyncio.create_task(classify_output(proc.stdout))
    writer = None
    try:
        # xdg-open receives the automatic URL. The URL printed in headless mode is for manual entry.
        launch = Path('/tmp/.rusich-browser-url')
        for _ in range(600):
            if launch.exists(): break
            if proc.returncode is not None: return 1
            await asyncio.sleep(.05)
        else: return 1
        url = launch.read_text(encoding='utf-8')
        auth = urlsplit(url)
        if (auth.scheme,auth.netloc,auth.path) not in (
                ('https','claude.com','/cai/oauth/authorize'), ('https','claude.ai','/oauth/authorize')):
            return 1
        args = parse_qs(auth.query)
        target = urlsplit(args['redirect_uri'][0])
        state = args['state'][0]
        if target.scheme!='http' or target.hostname not in ('localhost','127.0.0.1') or target.path!='/callback' or not target.port or not state:
            return 1
        print(json.dumps({'authorize':url}),flush=True)
        input_stream = asyncio.StreamReader(limit=16384)
        transport, _ = await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(input_stream),sys.stdin.buffer)
        try:
            receive=asyncio.create_task(input_stream.readline())
            exited=asyncio.create_task(proc.wait())
            done,_=await asyncio.wait((receive,exited),return_when=asyncio.FIRST_COMPLETED)
            if exited in done:
                receive.cancel()
                reason = await diagnostic
                return 31 if reason == 1 else reason
            reply=json.loads(receive.result())
        finally:
            transport.close()
        if not secrets.compare_digest(reply['state'],state) or not isinstance(reply['code'],str) or not 0<len(reply['code'])<=8192:
            return 1
        query=urlencode({'code':reply['code'],'state':state})
        try:
            try:
                reader,writer=await asyncio.wait_for(asyncio.open_connection('127.0.0.1',target.port),5)
            except ConnectionRefusedError:
                if target.hostname!='localhost': raise
                reader,writer=await asyncio.wait_for(asyncio.open_connection('::1',target.port),5)
            writer.write(f'GET /callback?{query} HTTP/1.1\r\nHost: {target.netloc}\r\nConnection: close\r\n\r\n'.encode('ascii'))
            await writer.drain()
        except (OSError,asyncio.TimeoutError):
            return 32
        try:
            status = await asyncio.wait_for(proc.wait(),60)
        except asyncio.TimeoutError:
            return 33
        if status == 0:
            return 0
        reason = await diagnostic
        if reason == 1:
            try:
                line = await asyncio.wait_for(reader.readline(),1)
                if re.match(rb'HTTP/1\.[01] 4\d\d ',line):
                    return 32
            except (OSError,asyncio.TimeoutError):
                pass
        return reason
    finally:
        if writer: writer.close()
        diagnostic.cancel()
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
