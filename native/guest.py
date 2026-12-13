"""Entry point inside the Linux namespaces. Only the two mapped Unix sockets leave them."""
import asyncio
import json
import os
import signal
import shlex
import sys

async def copy(reader, writer):
    while chunk := await reader.read(65536):
        writer.write(chunk)
        await writer.drain()
    if writer.can_write_eof():
        writer.write_eof()

async def relay(reader, writer):
    upstream = None
    try:
        remote, upstream = await asyncio.open_unix_connection('/run/amnezia.sock')
        await asyncio.gather(copy(reader, upstream), copy(remote, writer))
    except (OSError, ConnectionError):
        pass
    finally:
        writer.close()
        if upstream:
            upstream.close()

async def main():
    server = await asyncio.start_server(relay, '127.0.0.1', 0)
    port = server.sockets[0].getsockname()[1]
    password = os.environ.pop('RUSICH_PROXY_SECRET')
    for key in ('http_proxy', 'https_proxy', 'all_proxy'):
        os.environ[key] = os.environ[key.upper()] = f'http://dock:{password}@127.0.0.1:{port}'
    if os.environ.pop('RUSICH_LOGIN','') == '1':
        import runpy
        async with server:
            return await runpy.run_path('/opt/login.py')['login']()
    if 'CODEX_HOME' in os.environ:
        command = ['/opt/codex', '-c', 'check_for_update_on_startup=false']
        if os.path.isfile('/opt/rusich-browser.json'):
            # Per-launch overrides only. No project configuration or secrets in argv.
            with open('/opt/rusich-browser.json') as file:
                browser = json.load(file)['mcpServers']['rusich_browser']
            for key, value in {'command':browser['command'], 'args':browser['args'],
                               'default_tools_approval_mode':'prompt', 'tool_timeout_sec':660,
                               'enabled':True}.items():
                command += ['-c', 'mcp_servers.rusich_browser.'+key+'='+json.dumps(value)]
        command += sys.argv[1:]
    else:
        command = ['/opt/claude', *sys.argv[1:]]
    if os.environ.pop('RUSICH_PANEL_TERMINAL','') == '1':
        import runpy
        async with server:
            return await runpy.run_path('/opt/panel-terminal.py')['run'](command)
    if os.isatty(0) and os.isatty(1):
        # Give interactive Claude its own controlling terminal inside the namespace.
        command = ['/usr/bin/script', '--quiet', '--return', '--flush', '--command', shlex.join(command), '/dev/null']
    proc = await asyncio.create_subprocess_exec(*command)
    # The CLI also receives keyboard signals from the terminal.
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, lambda s=sig: proc.send_signal(s) if proc.returncode is None else None)
    async with server:
        return await proc.wait()

sys.exit(asyncio.run(main()))
