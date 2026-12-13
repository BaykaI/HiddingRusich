"""Trusted WSL supervisor. No project code executes before bubblewrap."""
import asyncio
import base64
import contextlib
import ctypes
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
def linux_path(win):
    if not re.match(r'^[A-Za-z]:[\\/]', win):
        raise ValueError('Требуется папка на локальном диске Windows.')
    return subprocess.check_output(['/usr/bin/wslpath', '-a', '-u', win], text=True).strip()

def guest_home(cfg):
    state = Path.home() / '.local/share/rusich/projects' / cfg['id']
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    if cfg.get('provider') == 'codex':
        home = state / 'codex-home'
        (home / '.codex').mkdir(mode=0o700, parents=True, exist_ok=True)
        return home
    home = state / 'home'
    with (state / 'init.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not home.exists():
            with tempfile.TemporaryDirectory(dir=state) as init:
                fresh = Path(init) / 'home'
                (fresh / '.claude').mkdir(mode=0o700, parents=True)
                previous = Path(linux_path(cfg['oldConfig'])) / '.credentials.json'
                if previous.is_file() and not previous.is_symlink():
                    shutil.copyfile(previous, fresh / '.claude/.credentials.json')
                fresh.rename(home)
    return home

def network_filter(file):
    # WSL has non-IP socket families that are not confined by a network namespace.
    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    class Arg(ctypes.Structure):
        _fields_ = [('arg', ctypes.c_uint), ('op', ctypes.c_uint), ('a', ctypes.c_uint64), ('b', ctypes.c_uint64)]
    lib.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(Arg)]
    lib.seccomp_export_bpf.argtypes = [ctypes.c_void_p, ctypes.c_int]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    ctx = lib.seccomp_init(0x7fff0000)
    if not ctx:
        raise RuntimeError('seccomp init failed')
    def deny(call, args=()):
        num = lib.seccomp_syscall_resolve_name(call.encode())
        if num >= 0 and lib.seccomp_rule_add_array(ctx, 0x50001, num, len(args), (Arg*len(args))(*args)) != 0:
            raise RuntimeError('seccomp rule failed')
    try:
        # Explicitly disallow all families except Unix, IPv4, IPv6 and netlink.
        for call in ('socket', 'socketpair'):
            for family in range(64):
                if family not in (socket.AF_UNIX, socket.AF_INET, socket.AF_INET6, socket.AF_NETLINK):
                    deny(call, [Arg(0,4,family,0)])
            deny(call,[Arg(0,5,64,0)])  # SCMP_CMP_GE
        for call in ('io_uring_setup','io_uring_enter','io_uring_register','mount','setns','bpf','open_by_handle_at','keyctl','add_key','request_key','ptrace'):
            deny(call)
        deny('ioctl',[Arg(1,4,0x5412,0)])  # TIOCSTI
        deny('ioctl',[Arg(1,4,0x541c,0)])  # TIOCLINUX
        if lib.seccomp_export_bpf(ctx,file.fileno()) != 0:
            raise RuntimeError('seccomp export failed')
        file.seek(0)
    finally:
        lib.seccomp_release(ctx)

async def run(cfg, args):
    if not re.fullmatch('[a-f0-9]{64}',cfg['id']):
        raise ValueError('Некорректный профиль.')
    if os.getuid()==0 or 'microsoft-standard-WSL2' not in os.uname().release:
        raise RuntimeError('Нужны WSL 2 и обычная учётная запись Linux.')
    for name in ('/usr/bin/bwrap','/usr/bin/fusermount3'):
        if not os.access(name,os.X_OK): raise RuntimeError('Отсутствует '+name)
    codex = cfg.get('provider') == 'codex'
    home_path = '/home/codex' if codex else '/home/claude'
    engine = linux_path(cfg['engine'])
    with tempfile.TemporaryDirectory(prefix='rusich-') as tmp, tempfile.TemporaryFile() as filter_file, contextlib.ExitStack() as cleanup:
        tmp=Path(tmp)
        if cfg.get('temporaryHome'):
            home = tmp/'home'
            (home / ('.codex' if codex else '.claude')).mkdir(mode=0o700, parents=True)
        else:
            home = guest_home(cfg)
        network_filter(filter_file)
        transport=Path(cfg['transport'])
        private=cfg['mode'] in ('account','login','probe-mcp')
        sockets=['amnezia'] if private else ['amnezia','project']
        params=['/usr/bin/bwrap','--unshare-all','--unshare-user','--disable-userns','--die-with-parent',
            '--new-session','--cap-drop','ALL','--seccomp',str(filter_file.fileno()),'--clearenv',
            '--ro-bind','/usr/bin','/usr/bin','--ro-bind','/usr/lib','/usr/lib','--symlink','usr/bin','/bin',
            '--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--ro-bind','/usr/lib64','/usr/lib64',
            '--ro-bind','/etc/ssl/certs','/etc/ssl/certs','--proc','/proc','--dev','/dev','--tmpfs','/tmp',
            '--bind',str(home),home_path,'--ro-bind',engine,'/opt/codex' if codex else '/opt/claude',
            '--ro-bind',str(HERE/'guest.py'),'/opt/guest.py','--ro-bind',str(HERE/'rusich-cst'),'/usr/local/bin/rusich-cst']
        for name in ('git-core','git','terminfo','zoneinfo','locale'):
            source='/usr/share/'+name
            if os.path.isdir(source): params+=['--ro-bind',source,source]
        for name in sockets:
            params+=['--ro-bind',str(transport/name),'/run/'+name+'.sock']
        if cfg.get('browser') or cfg.get('connectors'):
            servers = {}
            if cfg.get('browser'):
                servers.update(json.loads((HERE/'browser-mcp.json').read_text())['mcpServers'])
                params+=['--ro-bind',str(HERE/'browser-mcp.py'),'/opt/rusich-browser.py']
            if cfg.get('connectors'):
                reader, writer = await asyncio.open_unix_connection(transport/'project', limit=512*1024)
                try:
                    writer.write(b'{"op":"connectors"}\n')
                    await writer.drain()
                    extra = json.loads(await asyncio.wait_for(reader.readline(), 10))
                    if not isinstance(extra,dict) or 'message' in extra:
                        raise ValueError('Настройки коннекторов недоступны.')
                    servers.update(extra)
                finally:
                    writer.close()
                    await writer.wait_closed()
            config_file = tmp/'mcp.json'
            config_file.write_text(json.dumps({'mcpServers':servers}))
            config_file.chmod(0o600)
            params+=['--ro-bind',str(config_file),'/opt/rusich-browser.json']
        if cfg['mode']=='login' and not codex:
            params+=['--ro-bind',str(HERE/'login.py'),'/opt/login.py','--ro-bind',str(HERE/'login-browser'),'/usr/local/bin/xdg-open','--setenv','BROWSER','/usr/local/bin/xdg-open','--setenv','RUSICH_LOGIN','1']
        if cfg['mode']=='panel-terminal':
            params+=['--ro-bind',str(HERE/'panel-terminal.py'),'/opt/panel-terminal.py','--setenv','RUSICH_PANEL_TERMINAL','1']
        if not private:
            mount=tmp/'project'
            mount.mkdir()
            fsproc=subprocess.Popen([str(HERE/'projectfs'),linux_path(cfg['project']),str(mount)],cwd='/',stdin=subprocess.DEVNULL)
            def unmount():
                subprocess.run(['/usr/bin/fusermount3','-uz',str(mount)],stderr=subprocess.DEVNULL)
                fsproc.terminate()
                fsproc.wait()
            cleanup.callback(unmount)
            for _ in range(150):
                if os.path.ismount(mount): break
                if fsproc.poll() is not None: raise RuntimeError('Не удалось подключить файлы проекта.')
                await asyncio.sleep(.025)
            else: raise RuntimeError('Не удалось подключить файлы проекта.')
            params+=['--ro-bind' if cfg.get('readOnly') else '--bind',str(mount),'/project','--chdir','/project']
        else:
            params+=['--chdir',home_path]
        env={'PATH':'/usr/local/bin:/usr/bin','HOME':home_path,
            'TERM':'xterm-256color','LANG':'C.UTF-8','DISABLE_AUTOUPDATER':'1','RUSICH_PROXY_SECRET':cfg['secret']}
        if codex:
            env.update(CODEX_HOME=home_path+'/.codex',SHELL='/bin/bash',USER='codex')
        else:
            env['CLAUDE_CONFIG_DIR']=home_path+'/.claude'
        for k,v in env.items():
            params+=['--setenv',k,v]
        params+=['--','/usr/bin/python3','-I','/opt/guest.py',*args]
        lease_in,lease_out=await asyncio.open_unix_connection(transport/'lease')
        try:
            lease_out.write(b'{"op":"lease"}\n')
            await lease_out.drain()
            if await asyncio.wait_for(lease_in.readline(),8)!=b'ready\n':
                raise RuntimeError('Русич закрыл канал проекта.')
            proc=await asyncio.create_subprocess_exec(*params,pass_fds=(filter_file.fileno(),))
            wait=asyncio.create_task(proc.wait())
            lost=asyncio.create_task(lease_in.read(1))
            try:
                done,_=await asyncio.wait([wait,lost],return_when=asyncio.FIRST_COMPLETED)
                if wait in done: return wait.result()
                return 1
            finally:
                lost.cancel()
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
        finally:
            lease_out.close()
            await lease_out.wait_closed()

if __name__=='__main__':
    try:
        cfg=json.loads(base64.b64decode(sys.argv[1]))
        sys.exit(asyncio.run(run(cfg,sys.argv[2:])))
    except Exception as exc:
        print('Изолированная среда Русича: '+(str(exc) or type(exc).__name__), file=sys.stderr)
        sys.exit(1)
