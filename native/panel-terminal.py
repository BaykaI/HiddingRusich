"""One controlling PTY for the interactive CLI inside the project namespace."""
import asyncio
import base64
import contextlib
import fcntl
import json
import os
import signal
import struct
import sys
import termios

async def run(command):
    def size(fd, cols, rows):
        dims = struct.pack('HHHH', max(2,min(200,int(rows))), max(10,min(500,int(cols))), 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, dims)
    pid, fd = os.forkpty()
    if pid == 0:
        size(0, 92, 28)
        os.environ['TERM'] = 'xterm-256color'
        os.execv(command[0], command)
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=100000)
    transport,_ = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    async def inputs():
        while line := await reader.readline():
            msg = json.loads(line)
            if 'data' in msg:
                raw = base64.b64decode(msg['data'], validate=True)
                while raw:
                    raw = raw[os.write(fd,raw):]
            else:
                size(fd,msg['cols'],msg['rows'])
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGHUP)
    task = asyncio.create_task(inputs())
    ended = loop.create_future()
    def output():
        try:
            data = os.read(fd,32768)
            if data:
                sys.stdout.buffer.write(data)
                sys.stdout.buffer.flush()
                return
        except OSError:
            pass
        loop.remove_reader(fd)
        if not ended.done():
            ended.set_result(None)
    loop.add_reader(fd,output)
    try:
        await ended
    finally:
        task.cancel()
        transport.close()
        loop.remove_reader(fd)
        os.close(fd)
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid,signal.SIGHUP)
    _,status = os.waitpid(pid,0)
    return os.waitstatus_to_exitcode(status)
