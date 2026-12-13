#!/usr/bin/python3 -I
"""Fixture CLI, only for the temporary projects of terminal-panel.cjs."""
import json
import sys
import uuid
from pathlib import Path

if sys.argv[1:] == ['--version']:
    print('2.1.1 (Claude Code)')
    sys.exit()
if '-p' in sys.argv and '--no-session-persistence' in sys.argv:
    probe = json.loads(input())
    assert probe['type'] == 'control_request' and probe['request']['subtype'] == 'initialize'
    models = [{'value':'sonnet','displayName':'Sonnet','supportedEffortLevels':['medium','high']}]
    print(json.dumps({'type': 'control_response', 'response': {'request_id': probe['request_id'], 'subtype':'success','response':{'models':models}}}))
    sys.exit()

if sys.argv[1:] == ['auth', 'status']:
    print('{"loggedIn":true,"authMethod":"api_key"}')
    sys.exit()

assert Path.cwd() == Path('/project') and not Path('/mnt/c').exists()
if not sys.stdin.isatty():
    assert '--resume' in sys.argv and '--fork-session' in sys.argv
    assert json.loads(input())['type'] == 'user'
    print(json.dumps({'type':'result', 'subtype':'success', 'session_id':str(uuid.uuid4()), 'result':'Ответ в новой ветке'}))
    sys.exit()

def option(name):
    return sys.argv[sys.argv.index(name)+1] if name in sys.argv else ''

session = str(uuid.UUID(option('--session-id')))
if '--resume' in sys.argv:
    assert '--fork-session' in sys.argv and session != option('--resume')
directory = Path.home()/'.claude/projects/-project'
directory.mkdir(parents=True, exist_ok=True)
log = directory/(session+'.jsonl')

def append(role, data, **extra):
    with log.open('a') as stream:
        stream.write(json.dumps({'type':role, 'cwd':'/project', 'sessionId':session, 'message':{'content':data}, **extra})+'\n')

image = {'type':'image', 'source':{'type':'base64', 'media_type':'image/png',
    'data':'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQImWNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg=='}}
append('user','PRIVATE',cwd='/other')
append('user','PRIVATE',cwd='/project/../other')
append('assistant','PRIVATE',isSidechain=True)
append('assistant','PRIVATE',sessionId=str(uuid.uuid4()))
append('user',[{'type':'text','text':'Начало '+session[:8]},image])
append('assistant',[{'type':'tool_use','name':'Read','id':'read','input':{'file_path':'/project/заметки.md'}}])
append('user',[{'type':'tool_result','tool_use_id':'read','content':[image,{'type':'text','text':'PRIVATE'}]}])
append('assistant',[{'type':'tool_use','name':'Read','id':'bad','input':{'file_path':'/project/../other'}}])
append('user',[{'type':'tool_result','tool_use_id':'bad','content':[]}])
append('assistant',[{'type':'text','text':'**Готово**'}])
print('READY',session,option('--model'),option('--effort'),option('--permission-mode'),option('--resume'),flush=True)
for line in sys.stdin:
    if line.strip() == 'prompt-test':
        print('\x1b[1mDo you want to proceed?\x1b[0m',flush=True)
        continue
    if line.strip() == 'notify-test':
        print('\x1b]9;Test notification\x07',flush=True)
        continue
    if line.strip() == 'clear-test':
        print('\x1b[2J\x1b[HREADY',flush=True)
        continue
    append('user',line.strip())
    print('REPLY',line.strip(),flush=True)
